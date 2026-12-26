import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server'
import { requirePermission } from '@/server/middleware/api-auth'
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { execFile as execFileCb, execFileSync } from 'child_process'
import { secureRandomAlphaNum, secureRandomPassword } from '@/server/crypto/secure-random'
import { promisify } from 'util'
import { readFile, writeFile } from 'fs/promises'
import { prisma } from '@/server/db/client'
import { randomBytes } from 'crypto'
import { runVpnCtl } from '@/server/services/network/vpn-ctl.service'
import { resolveBlastRadiusPolicy } from '@/lib/radius-security-policy'
import {
  sanitizeWgLabel,
  findOverlappingCidr,
  generateWireGuardMikroTikScript,
  generateWireGuardKeyRotationScript,
  type WireGuardFailoverConfig,
} from '@/lib/mikrotik-vpn-script'

// Fixed DB ID for VPS WireGuard virtual server entry
const VPS_WG_SERVER_ID = '__vps_wg_server__'

function generatePassword(length = 12): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  return secureRandomPassword(length, chars)
}

const execFile = promisify(execFileCb)

const RAW_WG_IFACE = process.env.WG_IFACE || 'wg0'
const WG_IFACE = /^[a-zA-Z0-9_-]{1,15}$/.test(RAW_WG_IFACE) ? RAW_WG_IFACE : 'wg0'

async function syncWireGuardConf(): Promise<void> {
  const { stdout: stripped } = await execFile('wg-quick', ['strip', WG_IFACE], { timeout: 5000 })
  execFileSync('wg', ['syncconf', WG_IFACE, '/dev/stdin'], { input: stripped, encoding: 'utf8', timeout: 5000 })
}

async function ensureIptablesRule(args: string[]): Promise<void> {
  try {
    await execFile('iptables', ['-C', ...args], { timeout: 5000 })
  } catch {
    await execFile('iptables', ['-I', ...args], { timeout: 5000 })
  }
}
const WG_CONF  = `/etc/wireguard/${WG_IFACE}.conf`
const WG_INFO  = '/etc/wireguard/wg-server-info.json'

// WireGuard public keys are always 32 raw bytes, base64-encoded (44 chars incl. padding `=`).
// Validating this before any value reaches a shell string or the wg.conf file blocks both
// command injection (via `exec`) and config injection (extra `[Peer]`/`[Interface]` lines).
const WG_PUBKEY_RE = /^[A-Za-z0-9+/]{42,43}=$/

function isValidWgPublicKey(value: unknown): value is string {
  return typeof value === 'string' && WG_PUBKEY_RE.test(value)
}

// Strict dotted-decimal CIDR — rejects anything containing shell metacharacters.
function isValidCidr(value: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(value)
  if (!m) return false
  const octets = [m[1], m[2], m[3], m[4]].map(Number)
  const prefix = Number(m[5])
  return octets.every((o) => o >= 0 && o <= 255) && prefix >= 0 && prefix <= 32
}

// ─── Helpers ────────────────────────────────────────────────────────────────

/**
 * Read the wg server info file written by install-wg-server.sh
 * Returns null if not installed.
 */
async function readWgInfo(reportErrors = false): Promise<Record<string, any> | null> {
  try {
    const raw = await readFile(WG_INFO, 'utf8')
    const info = JSON.parse(raw)
    if (!info || typeof info !== 'object' || Array.isArray(info)) throw Error('Invalid WireGuard settings')
    return info
  } catch (error) {
    if (reportErrors && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return null
  }
}

/**
 * Generate a WireGuard keypair.
 * Returns { privateKey, publicKey }
 */
async function genKeypair(): Promise<{ privateKey: string; publicKey: string }> {
  const { stdout: priv } = await execFile('wg', ['genkey'])
  const privateKey = priv.trim()
  // Pass privateKey via stdin to avoid shell interpolation and ps argument exposure
  const pub = execFileSync('wg', ['pubkey'], { input: `${privateKey}
`, encoding: 'utf8', timeout: 5000 })
  return { privateKey, publicKey: pub.trim() }
}

/**
 * Find the next available VPN IP in the WG subnet.
 * Reads existing [Peer] AllowedIPs from wg.conf, returns first free .x in poolStart–poolEnd.
 * poolStart/poolEnd can be full IPs ("10.200.0.2") or last-octet numbers (2).
 */
async function nextAvailableIp(subnet: string, poolStart: number | string = 2, poolEnd: number | string = 254): Promise<string> {
  // If poolStart is a full IP, use its /24 prefix as base; else fall back to subnet prefix
  let base: string
  let startOctet: number
  let endOctet: number

  if (typeof poolStart === 'string' && poolStart.includes('.')) {
    const parts = poolStart.split('.')
    base = parts.slice(0, 3).join('.')
    startOctet = parseInt(parts[3]) || 2
  } else {
    base = subnet.split('/')[0].split('.').slice(0, 3).join('.')
    startOctet = typeof poolStart === 'number' ? poolStart : parseInt(String(poolStart)) || 2
  }

  if (typeof poolEnd === 'string' && poolEnd.includes('.')) {
    endOctet = parseInt(poolEnd.split('.')[3]) || 254
  } else {
    endOctet = typeof poolEnd === 'number' ? poolEnd : parseInt(String(poolEnd)) || 254
  }

  let conf = ''
  try { conf = await readFile(WG_CONF, 'utf8') } catch { /* new conf */ }

  const used = new Set<number>()
  used.add(1) // VPS gateway
  // Only count IPs within the same base prefix to avoid cross-subnet false conflicts
  const re = new RegExp(`AllowedIPs\\s*=\\s*${base.replace(/\./g, '\\.')}\\.([0-9]+)\\/32`, 'g')
  let m
  while ((m = re.exec(conf)) !== null) used.add(parseInt(m[1]))

  // Also include DB-allocated IPs for atomic multi-router collision prevention
  try {
    const dbClients = await prisma.vpnClient.findMany({
      where: { vpnServerId: VPS_WG_SERVER_ID },
      select: { vpnIp: true },
    })
    for (const c of dbClients) {
      if (c.vpnIp && c.vpnIp.startsWith(`${base}.`)) {
        const oct = parseInt(c.vpnIp.split('.')[3])
        if (!Number.isNaN(oct)) used.add(oct)
      }
    }
  } catch { /* non-fatal */ }

  for (let i = startOctet; i <= endOctet; i++) {
    if (!used.has(i)) return `${base}.${i}`
  }
  throw new Error(`الشبكة الفرعية ممتلئة: لا توجد عناوين IP متاحة (النطاق ${base}.${startOctet}–${base}.${endOctet})`)
}

/**
 * Append a [Peer] block to wg.conf and apply with `wg syncconf`.
 * localNetworks: optional comma-separated CIDRs to add to AllowedIPs (e.g. "192.168.75.0/24,136.1.1.100/32")
 */
async function genPresharedKey(): Promise<string> {
  try {
    const { stdout } = await execFile('wg', ['genpsk'], { timeout: 5000 })
    const psk = stdout.trim()
    if (WG_PUBKEY_RE.test(psk)) return psk
  } catch { /* fallback */ }
  return randomBytes(32).toString('base64')
}

async function addPeerToConf(
  pubKey: string,
  vpnIp: string,
  label: string,
  localNetworks?: string,
  presharedKey?: string,
): Promise<void> {
  let conf = ''
  try { conf = await readFile(WG_CONF, 'utf8') } catch { /* empty */ }

  const safeLabel = sanitizeWgLabel(label)
  // Build AllowedIPs: vpnIp/32 + any caller-provided local networks
  const parsedLocalNets = localNetworks
    ? localNetworks.split(',').map((s) => s.trim()).filter((s) => isValidCidr(s))
    : []

  // Prevent AllowedIPs overlap across routers (WireGuard kicks the older peer on overlap)
  if (parsedLocalNets.length > 0) {
    const existingAllowed: string[] = []
    const allowedRe = /^AllowedIPs\s*=\s*(.+)$/gm
    let m
    while ((m = allowedRe.exec(conf)) !== null) {
      for (const token of m[1].split(',')) {
        const trimmed = token.trim()
        if (isValidCidr(trimmed)) existingAllowed.push(trimmed)
      }
    }
    const overlap = findOverlappingCidr(parsedLocalNets, existingAllowed)
    if (overlap) {
      throw new Error(`تتعارض الشبكة المحلية ${overlap.candidate} مع شبكة مسجّلة لراوتر آخر (${overlap.existing}). خصّص شبكة محلية مختلفة أو اتركها فارغة للـ Split-Tunnel.`)
    }
  }

  const allowedIps = [`${vpnIp}/32`, ...parsedLocalNets].join(', ')
  const pskLine = presharedKey && WG_PUBKEY_RE.test(presharedKey) ? `PresharedKey = ${presharedKey}
` : ''

  const peerBlock = `
# Peer: ${safeLabel}
[Peer]
PublicKey = ${pubKey}
${pskLine}AllowedIPs = ${allowedIps}
`
  await writeFile(WG_CONF, conf + peerBlock, 'utf8')

  // Apply without restarting tunnel (zero-downtime, argv-only — no shell)
  try {
    await syncWireGuardConf()
  } catch {
    // Fallback if syncconf unavailable
    try { await execFile('wg', ['set', WG_IFACE, 'peer', pubKey, 'allowed-ips', allowedIps.replace(/\s/g, '')]) } catch { /* ignore */ }
  }

  // Add ip routes on VPS so local networks behind the peer are reachable via the tunnel
  if (parsedLocalNets.length > 0) {
    for (const net of parsedLocalNets) {
      try {
        // Skip if route already exists (argv-only — no shell)
        const { stdout } = await execFile('ip', ['route', 'show', net], { timeout: 5000 })
        if (!stdout.trim()) {
          await execFile('ip', ['route', 'add', net, 'via', vpnIp, 'dev', WG_IFACE], { timeout: 5000 })
        }
      } catch { /* ignore — route may already exist or net inaccessible */ }
    }

    // Also persist the routes via PostUp in the [Interface] section so they survive
    // wg-quick down/up or VPS reboots (wg syncconf does not restore kernel routes).
    try {
      let updatedConf = await readFile(WG_CONF, 'utf8')
      for (const net of parsedLocalNets) {
        const postUpLine  = `PostUp = ip route replace ${net} via ${vpnIp} dev ${WG_IFACE} 2>/dev/null || true`
        const postDownLine = `PostDown = ip route del ${net} dev ${WG_IFACE} 2>/dev/null || true`
        // Only add if not already present
        if (!updatedConf.includes(`ip route replace ${net} via ${vpnIp}`)) {
          // Insert just before the first [Peer] block (i.e. end of [Interface] section)
          const peerIdx = updatedConf.indexOf('\n[Peer]')
          if (peerIdx !== -1) {
            updatedConf = updatedConf.slice(0, peerIdx) + '\n' + postUpLine + '\n' + postDownLine + updatedConf.slice(peerIdx)
          } else {
            updatedConf = updatedConf.trimEnd() + '\n' + postUpLine + '\n' + postDownLine + '\n'
          }
        }
      }
      await writeFile(WG_CONF, updatedConf, 'utf8')
    } catch { /* non-fatal — ephemeral routes still added above */ }
  }

  // Ensure iptables rules allow WG peer traffic to reach RADIUS and ping gateway (idempotent, argv-only)
  const iptablesRules: string[][] = [
    ['FORWARD', '-i', WG_IFACE, '-j', 'ACCEPT'],
    ['FORWARD', '-o', WG_IFACE, '-j', 'ACCEPT'],
    ['INPUT', '-i', WG_IFACE, '-p', 'udp', '-m', 'multiport', '--dports', '1812,1813,3799', '-j', 'ACCEPT'],
    ['INPUT', '-i', WG_IFACE, '-p', 'icmp', '-j', 'ACCEPT'],
    ['INPUT', '-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'ACCEPT'],
  ]
  for (const ruleArgs of iptablesRules) {
    try {
      await ensureIptablesRule(ruleArgs)
    } catch { /* ignore — may not have iptables */ }
  }
}

/**
 * Remove a [Peer] block from wg.conf and apply.
 */
async function removePeerFromConf(pubKey: string): Promise<void> {
  let conf = ''
  try { conf = await readFile(WG_CONF, 'utf8') } catch { return }

  // Remove peer block: from "# Peer:" or "[Peer]" line that contains pubkey to the next blank line
  const escaped = pubKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(
    `(#[^\n]*\\n)?\\[Peer\\]\\n(?:[^\\n]*\\n)*?PublicKey\\s*=\\s*${escaped}[^\\n]*\\n(?:[^\\n]*\\n)*?(?=\\n|$)`,
    'g'
  )
  const cleaned = conf.replace(re, '')
  await writeFile(WG_CONF, cleaned, 'utf8')

  try {
    await syncWireGuardConf()
  } catch {
    try { await execFile('wg', ['set', WG_IFACE, 'peer', pubKey, 'remove']) } catch { /* ignore */ }
  }
}

/**
 * Parse peer blocks from wg.conf to extract name (from comment), publicKey, and vpnIp.
 * Returns a map: publicKey → { name, vpnIp }
 */
async function parsePeerNamesFromConf(): Promise<Map<string, { name: string; vpnIp: string }>> {
  const map = new Map<string, { name: string; vpnIp: string }>()
  try {
    const conf = await readFile(WG_CONF, 'utf8')
    // Match each peer block (optional leading comment + [Peer] section)
    const blockRe = /(?:# Peer:\s*([^\n]*)\n)?\[Peer\][^\[]*PublicKey\s*=\s*(\S+)[^\[]*AllowedIPs\s*=\s*([\d.]+)\/32/g
    let m
    while ((m = blockRe.exec(conf)) !== null) {
      const [, name, pubKey, ip] = m
      map.set(pubKey.trim(), { name: (name || pubKey.substring(0, 8)).trim(), vpnIp: ip.trim() })
    }
  } catch { /* conf not readable */ }
  return map
}

/**
 * Sync WG peers from conf into the DB so they appear in router VPN-client dropdown.
 * Safe to call every time GET is invoked — no-op if already in DB.
 */
async function _syncPeersToDB(
  info: Record<string, any>,
  confPeers: Map<string, { name: string; vpnIp: string }>,
): Promise<void> {
  if (confPeers.size === 0) return
  try {
    // إنشاء سجل خادم WireGuard من ملف الإعدادات عند الحاجة.
    const serverExists = await prisma.vpnServer.findUnique({ where: { id: VPS_WG_SERVER_ID }, select: { id: true } })
    if (!serverExists) {
      await prisma.vpnServer.create({
        data: {
          id: VPS_WG_SERVER_ID,
          name: 'VPS WireGuard Server',
          host: info.publicIp || 'vps',
          username: 'vps',
          password: 'vps',
          subnet: info.subnet,
          wgEnabled: true,
          wgPublicKey: info.publicKey,
          wgPort: info.listenPort,
        },
      })
    }

    // For each conf peer not yet in DB, create a record
    const existingByPubKey = await prisma.vpnClient.findMany({
      where: { vpnServerId: VPS_WG_SERVER_ID },
      select: { clientPublicKey: true, vpnIp: true },
    })
    const existingIps = new Set(existingByPubKey.map((c) => c.vpnIp))
    const existingKeys = new Set(existingByPubKey.map((c) => c.clientPublicKey).filter(Boolean))

    for (const [pubKey, { name, vpnIp }] of confPeers) {
      if (existingKeys.has(pubKey) || existingIps.has(vpnIp)) continue
      const username = `wg-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${secureRandomAlphaNum(4)}`
      try {
        await prisma.vpnClient.create({
          data: {
            name,
            vpnServerId: VPS_WG_SERVER_ID,
            vpnIp,
            username,
            password: generatePassword(12),
            vpnType: 'WIREGUARD',
            clientPublicKey: pubKey,
            isActive: true,
          },
        })
      } catch { /* might already exist by vpnIp unique constraint */ }
    }
  } catch (e) {
    logError('[vps-wg-peer] syncPeersToDB error (ignored):', e)
  }
}

// ─── GET /api/network/vps-wg-peer ────────────────────────────────────────
// Returns WG server info + list of active peers from `wg show`
export async function GET(request: Request) {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.view'))
  if (!authCheck.authorized) return authCheck.response

  let info
  try {
    info = await readWgInfo(true)
  } catch {
    return NextResponse.json({error:'تعذّرت قراءة إعدادات WireGuard. راجع الملف وصلاحياته.'},{status:503})
  }
  if (!info) {
    return NextResponse.json({
      installed: false,
      message: 'WireGuard server غير مثبت بعد على هذا الخادم. شغّل الإعداد أولًا.',
    })
  }

  const { publicIp, publicKey, listenPort, subnet, poolStart, poolEnd, gatewayIp } = info
  const details = {installed:true, publicIp, publicKey, listenPort, subnet, poolStart, poolEnd, gatewayIp}
  const headers = {'Cache-Control':'private, no-store'}
  if (new URL(request.url).searchParams.get('view') === 'summary')
    return NextResponse.json(details,{headers})

  // Parse conf for peer names (needed for enrichment only)
  const confPeers = await parsePeerNamesFromConf()

  let peersAvailable = true

  let peers: Array<{ publicKey: string; name?: string; endpoint?: string; allowedIps?: string; lastHandshake?: string; handshakeAgeSec?: number | null; online?: boolean; hasPsk?: boolean; transfer?: string }> = []
  try {
    const { stdout } = await execFile('wg', ['show', WG_IFACE, 'dump'], {timeout:3000, maxBuffer:2 * 1024 * 1024})
    const lines = stdout.trim().split('\n').slice(1) // skip server line
    const nowSec = Math.floor(Date.now() / 1000)
    peers = lines
      .filter((l) => l.trim())
      .map((l) => {
        const [publicKey, psk, endpoint, allowedIps, lastHandshake, rxBytes, txBytes] = l.split('\t')
        const hsEpoch = lastHandshake && /^\d+$/.test(lastHandshake) ? parseInt(lastHandshake) : 0
        const handshakeAgeSec = hsEpoch > 0 && nowSec >= hsEpoch ? nowSec - hsEpoch : null
        return {
          publicKey,
          name: confPeers.get(publicKey)?.name,
          endpoint: endpoint !== '(none)' ? endpoint : undefined,
          allowedIps: allowedIps !== '(none)' ? allowedIps : undefined,
          lastHandshake: hsEpoch > 0 ? new Date(hsEpoch * 1000).toISOString() : undefined,
          handshakeAgeSec,
          online: handshakeAgeSec !== null && handshakeAgeSec <= 180,
          hasPsk: Boolean(psk && psk !== '(none)'),
          transfer: rxBytes && txBytes ? `↓${formatBytes(parseInt(rxBytes))} ↑${formatBytes(parseInt(txBytes))}` : undefined,
        }
      })
  } catch { peersAvailable = false }

  return NextResponse.json({ ...details, peersAvailable, peers },{headers})
}

// ─── POST /api/network/vps-wg-peer ───────────────────────────────────────
// Body: { action: "add"|"remove", nasName?, publicKey? (for remove), nasLabel? }
// On "add": generates keypair, assigns vpnIp, appends to wg.conf
// On "remove": removes peer by publicKey from wg.conf
export async function POST(req: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'))
  if (!authCheck.authorized) return authCheck.response

  const body = await req.json()
  const { action, nasName, publicKey: suppliedPubKey, localNetworks, enablePsk, profile } = body

  // Zero-SSH Control Panel Bootstrap: install & configure WireGuard + high-scale sysctl directly
  if (action === 'bootstrap') {
    const res = await runVpnCtl(
      {
        action: 'wg_bootstrap',
        interface: WG_IFACE,
        subnet: body.subnet || '10.200.0.0/24',
        port: body.port || 51820,
        mtu: body.mtu || 1420,
        publicIp: body.publicIp || '',
      },
      90_000,
    )
    if (!res.ok) {
      return NextResponse.json({ error: res.error || 'تعذر تهيئة خادم WireGuard من لوحة التحكم.' }, { status: 500 })
    }
    return NextResponse.json({ success: true, ...res.data }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (action === 'apply_tuning') {
    const res = await runVpnCtl({ action: 'apply_tuning', interface: WG_IFACE }, 20_000)
    if (!res.ok) {
      return NextResponse.json({ error: res.error || 'تعذر تطبيق ضبط النواة للأداء العالي.' }, { status: 500 })
    }
    return NextResponse.json({ success: true, ...res.data }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (action === 'watchdog_status') {
    const { getVpnTunnelQualitySnapshot } = await import('@/server/services/network/vpn-watchdog.service')
    const snapshot = await getVpnTunnelQualitySnapshot()
    return NextResponse.json({ success: true, watchdog: snapshot }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (action === 'watchdog_run') {
    const { runVpnTunnelWatchdog } = await import('@/server/services/network/vpn-watchdog.service')
    const runRes = await runVpnTunnelWatchdog({
      probeLatency: true,
      sendAlerts: Boolean(body.sendAlerts),
    })
    return NextResponse.json({ success: true, watchdog: runRes }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (action === 'health') {
    const vpnIp = String(body.vpnIp || '').trim()
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(vpnIp)) {
      return NextResponse.json({ error: 'عنوان vpnIp غير صالح للفحص.' }, { status: 400 })
    }
    const res = await runVpnCtl(
      {
        action: 'health_check',
        interface: WG_IFACE,
        vpnIp,
        publicKey: suppliedPubKey || '',
      },
      12_000,
    )
    if (!res.ok) {
      return NextResponse.json({ error: res.error || 'تعذر فحص حالة النفق.' }, { status: 503 })
    }
    return NextResponse.json({ success: true, health: res.data }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (action === 'diagnose') {
    const vpnIp = String(body.vpnIp || '').trim()
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(vpnIp)) {
      return NextResponse.json({ error: 'عنوان vpnIp غير صالح للتشخيص.' }, { status: 400 })
    }
    const { runRouterCloudDiagnostics } = await import('@/server/services/network/cloud-diagnostics.service')
    const diagnostics = await runRouterCloudDiagnostics({
      vpnIp,
      publicKey: typeof suppliedPubKey === 'string' ? suppliedPubKey : undefined,
    })
    return NextResponse.json({ success: true, diagnostics }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (action === 'sla_report') {
    const days = Math.min(90, Math.max(1, Number(body.days) || 30))
    const { getVpnSlaReport, formatVpnSlaCsv } = await import('@/server/services/network/vpn-watchdog.service')
    const report = await getVpnSlaReport(days)
    if (body.format === 'csv') {
      const csv = formatVpnSlaCsv(report)
      return NextResponse.json(
        { success: true, report, csv, filename: `hadramout-vpn-sla-${days}d.csv` },
        { headers: { 'Cache-Control': 'private, no-store' } },
      )
    }
    return NextResponse.json({ success: true, report }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  const info = await readWgInfo()
  if (!info) {
    return NextResponse.json({ error: 'WireGuard server غير مثبت بعد. يمكنك تهيئته مباشرة من لوحة التحكم.' }, { status: 400 })
  }

  if (action === 'add') {
    if (!nasName) return NextResponse.json({ error: 'nasName مطلوب' }, { status: 400 })

    // If caller provides a NAS public key (NAS-generated), use it.
    // Otherwise generate a full keypair (VPS manages keys for NAS).
    let clientPrivateKey: string | undefined
    let clientPublicKey: string

    if (suppliedPubKey) {
      if (!isValidWgPublicKey(suppliedPubKey)) {
        return NextResponse.json({ error: 'publicKey غير صالح' }, { status: 400 })
      }
      clientPublicKey = suppliedPubKey
    } else {
      const kp = await genKeypair()
      clientPrivateKey = kp.privateKey
      clientPublicKey = kp.publicKey
    }

    // تنظيف النظراء الذين لم تعد عناوينهم في قاعدة البيانات.
    // يتيح ذلك إعادة تخصيص العناوين المتاحة.
    try {
      const dbClients = await prisma.vpnClient.findMany({
        where: { vpnServerId: VPS_WG_SERVER_ID },
        select: { vpnIp: true },
      })
      const dbIps = new Set(dbClients.map((c: { vpnIp: string }) => c.vpnIp))
      const confPeers = await parsePeerNamesFromConf()
      for (const [pubKey, { vpnIp: peerIp }] of confPeers) {
        if (!dbIps.has(peerIp)) {
          await removePeerFromConf(pubKey)
        }
      }
    } catch (e) {
      logError('[vps-wg-peer] cleanup orphan peers error (متابعة):', e)
    }

    const vpnIp = await nextAvailableIp(info.subnet, info.poolStart ?? 2, info.poolEnd ?? 254)
    const presharedKey = enablePsk === false ? undefined : await genPresharedKey()
    try {
      await addPeerToConf(clientPublicKey, vpnIp, nasName, localNetworks, presharedKey)
    } catch (addErr) {
      const msg = addErr instanceof Error ? addErr.message : 'تعذر إضافة النظير إلى WireGuard'
      return NextResponse.json({ error: msg }, { status: 409 })
    }

    // Persist client to DB so it appears in Router dropdown
    let apiUsernameForResponse: string | undefined
    let apiPasswordForResponse: string | undefined

    // إنشاء سجل خادم WireGuard المدمج عند الحاجة.
    // لا يتطلب ذلك إعدادًا يدويًا من قائمة الخوادم.
    const existingWgServer = await prisma.vpnServer.findUnique({ where: { id: VPS_WG_SERVER_ID } })
    if (!existingWgServer) {
      await prisma.vpnServer.create({
        data: {
          id: VPS_WG_SERVER_ID,
          name: 'VPS WireGuard Server',
          host: info.publicIp || 'vps',
          username: 'vps',
          password: 'vps',
          subnet: info.subnet,
          wgEnabled: true,
          wgPublicKey: info.publicKey,
          wgPort: info.listenPort,
        },
      })
    }

    try {
      // حفظ العميل دون إنشاء الراوتر تلقائيًا.
      const username = `wg-${nasName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${secureRandomAlphaNum(4)}`
      const apiUsername = `api-${nasName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
      const apiPassword = generatePassword(16)
      const dbClient = await prisma.vpnClient.upsert({
        where: {
          vpnServerId_vpnIp: { vpnServerId: VPS_WG_SERVER_ID, vpnIp },
        },
        create: {
          name: nasName,
          vpnServerId: VPS_WG_SERVER_ID,
          vpnIp,
          username,
          password: generatePassword(12),
          apiUsername,
          apiPassword,
          vpnType: 'WIREGUARD',
          clientPublicKey,
          clientPrivateKey: clientPrivateKey || null,
          description: localNetworks ? `localNets=${localNetworks}` : null,
          isActive: true,
        },
        update: {
          name: nasName,
          clientPublicKey,
          clientPrivateKey: clientPrivateKey || null,
          apiUsername,
          apiPassword,
          description: localNetworks ? `localNets=${localNetworks}` : undefined,
          isActive: true,
        },
      })
      void dbClient // used only for vpnClient record, no NAS auto-create
      apiUsernameForResponse = apiUsername
      apiPasswordForResponse = apiPassword
    } catch (dbErr) {
      logError('[vps-wg-peer] تعذر الحفظ في قاعدة البيانات، ستستمر العملية:', dbErr)
    }

    // Derive the pool prefix (may differ from wg interface subnet when user customized it)
    const poolBase = (typeof info.poolStart === 'string' && info.poolStart.includes('.'))
      ? info.poolStart.split('.').slice(0, 3).join('.')
      : info.subnet.split('/')[0].split('.').slice(0, 3).join('.')
    const effectiveVpnSubnet = `${poolBase}.0/24`
    const effectiveGatewayIp = info.gatewayIp || `${poolBase}.1`

    // Optional Active/Standby Dual-VPS Failover config validation
    const IP_SIMPLE_RE = /^(\d{1,3}\.){3}\d{1,3}$/
    let failoverConfig: WireGuardFailoverConfig | undefined
    if (body.failover && typeof body.failover === 'object') {
      const f = body.failover as Record<string, unknown>
      const fIp = String(f.serverPublicIp || '').trim()
      const fPub = String(f.serverPublicKey || '').trim()
      const fGw = String(f.gatewayIp || '').trim()
      const fVpnIp = String(f.vpnIp || '').trim()
      const fPort = Math.min(65535, Math.max(1, Number(f.wgPort) || 51820))
      const fPsk = typeof f.presharedKey === 'string' && WG_PUBKEY_RE.test(f.presharedKey.trim()) ? f.presharedKey.trim() : undefined
      if (IP_SIMPLE_RE.test(fIp) && isValidWgPublicKey(fPub) && IP_SIMPLE_RE.test(fGw) && IP_SIMPLE_RE.test(fVpnIp)) {
        failoverConfig = {
          serverPublicIp: fIp,
          serverPublicKey: fPub,
          wgPort: fPort,
          gatewayIp: fGw,
          vpnIp: fVpnIp,
          presharedKey: fPsk,
        }
      }
    }

    const { requireMessageAuthenticator } = resolveBlastRadiusPolicy()
    const selectedProfile = profile === 'v7_cgnat_dualwan' ? 'v7_cgnat_dualwan' : 'v7_standard'
    const mikrotikScriptStandard = generateWireGuardMikroTikScript({
      profile: 'v7_standard',
      label: sanitizeWgLabel(nasName),
      serverPublicIp: info.publicIp,
      serverPublicKey: info.publicKey,
      wgPort: info.listenPort,
      gatewayIp: effectiveGatewayIp,
      vpnIp,
      clientPrivateKey,
      presharedKey,
      requireMessageAuth: requireMessageAuthenticator !== 'no',
      failover: failoverConfig,
    })
    const mikrotikScriptCgnat = generateWireGuardMikroTikScript({
      profile: 'v7_cgnat_dualwan',
      label: sanitizeWgLabel(nasName),
      serverPublicIp: info.publicIp,
      serverPublicKey: info.publicKey,
      wgPort: info.listenPort,
      gatewayIp: effectiveGatewayIp,
      vpnIp,
      clientPrivateKey,
      presharedKey,
      requireMessageAuth: requireMessageAuthenticator !== 'no',
      failover: failoverConfig,
    })

    return NextResponse.json({
      success: true,
      vpnIp,
      clientPublicKey,
      clientPrivateKey, // undefined if caller supplied the key
      presharedKey: presharedKey || null,
      serverPublicKey: info.publicKey,
      serverEndpoint: `${info.publicIp}:${info.listenPort}`,
      vpnSubnet: effectiveVpnSubnet,       // derived from pool prefix
      gatewayIp: effectiveGatewayIp,       // VPS tunnel IP derived from pool prefix
      allowedIps: `${effectiveGatewayIp}/32`, // strict Split-Tunnel
      wgPort: info.listenPort,
      localNetworks: localNetworks || null,
      apiUsername: apiUsernameForResponse,
      apiPassword: apiPasswordForResponse,
      mikrotikScript: selectedProfile === 'v7_cgnat_dualwan' ? mikrotikScriptCgnat : mikrotikScriptStandard,
      mikrotikScriptStandard,
      mikrotikScriptCgnat,
    }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (action === 'rotate_key') {
    const oldPubKey = typeof suppliedPubKey === 'string' ? suppliedPubKey.trim() : ''
    if (!isValidWgPublicKey(oldPubKey)) {
      return NextResponse.json({ error: 'المفتاح العام القديم (publicKey) غير صالح لتدوير المفتاح.' }, { status: 400 })
    }
    const confPeers = await parsePeerNamesFromConf()
    const existing = confPeers.get(oldPubKey)
    const dbExisting = await prisma.vpnClient
      .findFirst({
        where: { vpnServerId: VPS_WG_SERVER_ID, clientPublicKey: oldPubKey },
        select: { id: true, name: true, vpnIp: true, description: true },
      })
      .catch(() => null)

    const targetVpnIp = existing?.vpnIp || dbExisting?.vpnIp || (typeof body.vpnIp === 'string' ? body.vpnIp.trim() : '')
    if (!targetVpnIp || !/^(\d{1,3}\.){3}\d{1,3}$/.test(targetVpnIp)) {
      return NextResponse.json({ error: 'تعذر العثور على عنوان VPN IP للنظير المطلوب تدوير مفتاحه.' }, { status: 404 })
    }

    const peerLabel = sanitizeWgLabel(existing?.name || dbExisting?.name || targetVpnIp)
    const localNetsMatch = dbExisting?.description?.match(/^localNets=(.+)$/)
    const existingLocalNets = localNetsMatch ? localNetsMatch[1] : undefined

    const newKp = await genKeypair()
    const newPsk = body.rotatePsk === false ? undefined : await genPresharedKey()

    // Swap peer cleanly via wg syncconf (zero downtime for all other routers)
    await removePeerFromConf(oldPubKey)
    await addPeerToConf(newKp.publicKey, targetVpnIp, peerLabel, existingLocalNets, newPsk)

    try {
      if (dbExisting?.id) {
        await prisma.vpnClient.update({
          where: { id: dbExisting.id },
          data: {
            clientPublicKey: newKp.publicKey,
            clientPrivateKey: newKp.privateKey,
          },
        })
      }
      const actor = authCheck.session?.user?.username || authCheck.session?.user?.name || 'admin'
      await prisma.activityLog.create({
        data: {
          username: String(actor),
          action: 'wg_key_rotated',
          module: 'vpn',
          status: 'success',
          description: `تدوير مفتاح WireGuard للراوتر ${peerLabel} (${targetVpnIp}) بدون انقطاع`,
          metadata: JSON.stringify({
            vpnIp: targetVpnIp,
            label: peerLabel,
            oldPublicKeyPrefix: oldPubKey.slice(0, 10),
            newPublicKeyPrefix: newKp.publicKey.slice(0, 10),
            pskRotated: Boolean(newPsk),
          }),
        },
      })
    } catch (dbErr) {
      logError('[vps-wg-peer] rotate_key DB/audit update warning:', dbErr)
    }

    const rotationScript = generateWireGuardKeyRotationScript({
      label: peerLabel,
      serverPublicKey: info.publicKey,
      newClientPrivateKey: newKp.privateKey,
      newPresharedKey: newPsk,
    })

    return NextResponse.json(
      {
        success: true,
        vpnIp: targetVpnIp,
        label: peerLabel,
        clientPublicKey: newKp.publicKey,
        clientPrivateKey: newKp.privateKey,
        presharedKey: newPsk || null,
        rotationScript,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    )
  }

  if (action === 'remove') {
    if (!suppliedPubKey) return NextResponse.json({ error: 'المفتاح العام (publicKey) مطلوب للحذف' }, { status: 400 })
    if (!isValidWgPublicKey(suppliedPubKey)) {
      return NextResponse.json({ error: 'publicKey غير صالح' }, { status: 400 })
    }
    await removePeerFromConf(suppliedPubKey)
    return NextResponse.json({ success: true })
  }

  return NextResponse.json({ error: 'يجب أن يكون الإجراء "add" أو "remove"' }, { status: 400 })
}

// ─── PATCH /api/network/vps-wg-peer ─────────────────────────────────────
// Update pool config (poolStart, poolEnd, gatewayIp) in wg-server-info.json
export async function PATCH(req: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'))
  if (!authCheck.authorized) return authCheck.response

  const info = await readWgInfo()
  if (!info) return NextResponse.json({ error: 'WireGuard غير مثبت بعد على هذا الخادم' }, { status: 400 })

  const body = await req.json()
  const { poolStart, poolEnd, gatewayIp, confirmGatewayChange } = body
  const prevGateway = typeof info.gatewayIp === 'string' ? info.gatewayIp.trim() : ''
  const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$/

  if (poolStart !== undefined) {
    const s = String(poolStart).trim()
    if (!IP_RE.test(s)) return NextResponse.json({ error: 'يجب أن يكون poolStart عنوان IP كاملاً، مثل 10.200.0.2' }, { status: 400 })
    info.poolStart = s
  }
  if (poolEnd !== undefined) {
    const s = String(poolEnd).trim()
    if (!IP_RE.test(s)) return NextResponse.json({ error: 'يجب أن يكون poolEnd عنوان IP كاملاً، مثل 10.200.0.254' }, { status: 400 })
    info.poolEnd = s
  }
  if (gatewayIp !== undefined) {
    const trimmed = String(gatewayIp).trim()
    if (trimmed && !IP_RE.test(trimmed)) return NextResponse.json({ error: 'Format gatewayIp غير صالح' }, { status: 400 })
    info.gatewayIp = trimmed || info.gatewayIp
  }

  // Validate poolStart < poolEnd (compare last octets)
  const toOctet = (v: any, def: number) => {
    if (typeof v === 'number') return v
    const s = String(v); return s.includes('.') ? parseInt(s.split('.')[3]) || def : parseInt(s) || def
  }
  if (toOctet(info.poolStart, 2) >= toOctet(info.poolEnd, 254)) {
    return NextResponse.json({ error: 'يجب أن تكون بداية النطاق أصغر من نهايته' }, { status: 400 })
  }

  // Only bounce wg0 if gatewayIp ACTUALLY changed AND caller explicitly confirmed
  const newGateway = info.gatewayIp as string | undefined
  const gatewayChanged = Boolean(newGateway && IP_RE.test(newGateway) && newGateway !== prevGateway)
  if (gatewayChanged && confirmGatewayChange !== true) {
    return NextResponse.json(
      {
        error: 'تغيير عنوان بوابة WireGuard يعيد تشغيل واجهة wg0 مؤقتاً لكل الراوترات. أعد الإرسال مع confirmGatewayChange=true للتأكيد.',
        requiresConfirmation: true,
      },
      { status: 409 },
    )
  }
  if (gatewayChanged && newGateway) {
    const newBase = newGateway.split('.').slice(0, 3).join('.')
    const newSubnet = `${newBase}.0/24`
    info.subnet = newSubnet
    // Update [Interface] Address in wg0.conf + ensure PostUp/PostDown include RADIUS INPUT rules
    try {
      let conf = await readFile(WG_CONF, 'utf8')
      conf = conf.replace(/^(Address\s*=\s*)[\d./]+/m, `$1${newGateway}/24`)

      // PostUp/PostDown: FORWARD rules for WG + INPUT rules for RADIUS ports from WG peers
      const postUp   = `iptables -I INPUT -p udp --dport 51820 -j ACCEPT; iptables -I FORWARD -i ${WG_IFACE} -j ACCEPT; iptables -I FORWARD -o ${WG_IFACE} -j ACCEPT; iptables -I INPUT -i ${WG_IFACE} -p udp -m multiport --dports 1812,1813,3799 -j ACCEPT`
      const postDown = `iptables -D INPUT -p udp --dport 51820 -j ACCEPT; iptables -D FORWARD -i ${WG_IFACE} -j ACCEPT; iptables -D FORWARD -o ${WG_IFACE} -j ACCEPT; iptables -D INPUT -i ${WG_IFACE} -p udp -m multiport --dports 1812,1813,3799 -j ACCEPT`
      if (/^PostUp\s*=/m.test(conf)) {
        conf = conf.replace(/^PostUp\s*=.*$/m, `PostUp = ${postUp}`)
      } else {
        conf = conf.replace(/^(\[Interface\])$/m, `$1\nPostUp = ${postUp}`)
      }
      if (/^PostDown\s*=/m.test(conf)) {
        conf = conf.replace(/^PostDown\s*=.*$/m, `PostDown = ${postDown}`)
      } else {
        conf = conf.replace(/^(PostUp\s*=.*)$/m, `$1\nPostDown = ${postDown}`)
      }

      await writeFile(WG_CONF, conf, 'utf8')
      // Full restart so the new Interface Address and PostUp rules take effect (argv-only)
      try { await execFile('wg-quick', ['down', WG_IFACE]) } catch { /* ignore if already down */ }
      await execFile('wg-quick', ['up', WG_IFACE])
    } catch (e) {
      logError('[vps-wg-peer] PATCH: failed to update/restart wg interface:', e)
    }
  } else if (info.poolStart && typeof info.poolStart === 'string' && info.poolStart.includes('.')) {
    // Derive subnet from poolStart if no gatewayIp set
    const newBase = (info.poolStart as string).split('.').slice(0, 3).join('.')
    info.subnet = `${newBase}.0/24`

    // gatewayIp unchanged — ensure iptables rules are still active (idempotent, argv-only)
    const wgRules: string[][] = [
      ['FORWARD', '-i', WG_IFACE, '-j', 'ACCEPT'],
      ['FORWARD', '-o', WG_IFACE, '-j', 'ACCEPT'],
      ['INPUT', '-i', WG_IFACE, '-p', 'udp', '-m', 'multiport', '--dports', '1812,1813,3799', '-j', 'ACCEPT'],
    ]
    for (const ruleArgs of wgRules) {
      try {
        await ensureIptablesRule(ruleArgs)
      } catch { /* ignore */ }
    }
  }

  await writeFile(WG_INFO, JSON.stringify(info, null, 2), 'utf8')

  // تُحدّث الشبكة إذا كان سجل الخادم موجودًا.
  // ينشأ سجل الخادم مع أول عميل عبر POST.
  try {
    await prisma.vpnServer.updateMany({
      where: { id: VPS_WG_SERVER_ID },
      data: {
        subnet: info.subnet,
        ...(info.publicIp ? { host: info.publicIp } : {}),
      },
    })
    const { reloadFreeRadius } = await import('@/server/services/radius/freeradius.service')
    await reloadFreeRadius()
  } catch (e) {
    logError('[vps-wg-peer] PATCH: DB/FreeRADIUS sync failed (non-fatal):', e)
  }

  return NextResponse.json({ success: true, poolStart: info.poolStart, poolEnd: info.poolEnd, gatewayIp: info.gatewayIp, subnet: info.subnet })
}

function formatBytes(b: number): string {
  if (b < 1024) return `${b}B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)}KB`
  return `${(b / (1024 * 1024)).toFixed(1)}MB`
}
