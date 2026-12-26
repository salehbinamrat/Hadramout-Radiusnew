import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server'
import { checkPermission, requirePermission } from '@/server/middleware/api-auth'
import { runVpnCtl } from '@/server/services/network/vpn-ctl.service'
import { generateL2tpMikroTikScript, sanitizeWgLabel } from '@/lib/mikrotik-vpn-script'
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { execFile as execFileCb } from 'child_process'
import { secureRandomAlphaNum, secureRandomPassword } from '@/server/crypto/secure-random'
import { promisify } from 'util'
import { readFile, writeFile } from 'fs/promises'
import { prisma } from '@/server/db/client'

// Fixed DB ID for VPS L2TP virtual server entry
const VPS_L2TP_SERVER_ID = '__vps_l2tp_server__'
const execFile = promisify(execFileCb)

async function ensureIptablesRule(args: string[]): Promise<void> {
  try {
    await execFile('iptables', ['-C', ...args], { timeout: 5000 })
  } catch {
    await execFile('iptables', ['-I', ...args], { timeout: 5000 })
  }
}
const L2TP_INFO_FILE = '/etc/salfanet/l2tp/l2tp-server-info.json'

// VPN peer usernames are always server-generated (see `nas-<slug>-<rand>` below) —
// this validates any externally-supplied username (e.g. for "remove") matches
// that safe shape before it's ever used in a shell command or file operation.
const SAFE_USERNAME_RE = /^[a-zA-Z0-9_-]{1,64}$/

// Strict dotted-decimal CIDR — rejects anything containing shell metacharacters.
function isValidCidr(value: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(value)
  if (!m) return false
  const octets = [m[1], m[2], m[3], m[4]].map(Number)
  const prefix = Number(m[5])
  return octets.every((o) => o >= 0 && o <= 255) && prefix >= 0 && prefix <= 32
}

function generatePassword(len = 16): string {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'
  return secureRandomPassword(len, chars)
}

async function readL2tpInfo(): Promise<Record<string, any> | null> {
  try {
    const raw = await readFile(L2TP_INFO_FILE, 'utf8')
    return JSON.parse(raw)
  } catch {
    return null
  }
}

async function getNextAvailableIp(subnet: string, poolStart: number | string = 10, poolEnd: number | string = 254): Promise<string> {
  // If poolStart is a full IP, use its /24 prefix as base; else fall back to subnet prefix
  let base: string
  let startOctet: number
  let endOctet: number

  if (typeof poolStart === 'string' && poolStart.includes('.')) {
    const parts = poolStart.split('.')
    base = parts.slice(0, 3).join('.')
    startOctet = parseInt(parts[3]) || 10
  } else {
    base = subnet.split('/')[0].split('.').slice(0, 3).join('.')
    startOctet = typeof poolStart === 'number' ? poolStart : parseInt(String(poolStart)) || 10
  }

  if (typeof poolEnd === 'string' && poolEnd.includes('.')) {
    endOctet = parseInt(poolEnd.split('.')[3]) || 254
  } else {
    endOctet = typeof poolEnd === 'number' ? poolEnd : parseInt(String(poolEnd)) || 254
  }

  // Read current chap-secrets to find used IPs in the same base prefix
  let chap = ''
  try { chap = await readFile('/etc/ppp/chap-secrets', 'utf8') } catch { /* empty */ }
  const used = new Set<number>()
  used.add(1) // gateway
  const escapedBase = base.replace(/\./g, '\\.')
  const re = new RegExp(`${escapedBase}\\.(\\d+)`, 'g')
  let m
  while ((m = re.exec(chap)) !== null) used.add(parseInt(m[1]))
  try {
    const dbClients = await prisma.vpnClient.findMany({
      where: { vpnServerId: VPS_L2TP_SERVER_ID },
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
  throw new Error(`الشبكة الفرعية ممتلئة (النطاق ${base}.${startOctet}–${base}.${endOctet})`)
}

// ─── GET /api/network/vps-l2tp-peer ────────────────────────────────────────
export async function GET() {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.view'))
  if (!authCheck.authorized) return authCheck.response

  const info = await readL2tpInfo()
  if (!info) {
    return NextResponse.json({
      installed: false,
      message: 'L2TP server غير مثبت بعد على هذا الخادم.',
    })
  }

  // List peers from chap-secrets
  let peers: Array<{ username: string; vpnIp: string }> = []
  try {
    const chap = await readFile('/etc/ppp/chap-secrets', 'utf8')
    peers = chap
      .split('\n')
      .filter(l => l.trim() && !l.startsWith('#'))
      .map(l => {
        const parts = l.trim().split(/\s+/)
        return { username: parts[0].replace(/"/g, ''), vpnIp: parts[3] || '*' }
      })
      .filter(p => p.username)
  } catch { /* ignore */ }

  const { authorized: canManage } = await checkPermission(authCheck.userId, 'vpn.manage')
  const { ipsecPsk, ...safeInfo } = info
  return NextResponse.json(
    {
      installed: true,
      ...safeInfo,
      hasIpsecPsk: Boolean(ipsecPsk),
      ipsecPsk: canManage ? (ipsecPsk || '') : (ipsecPsk ? '••••••••' : ''),
      peers,
    },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}

// ─── POST /api/network/vps-l2tp-peer ───────────────────────────────────────
// Body: { action: "add"|"remove", label?, username? (for remove) }
export async function POST(req: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'))
  if (!authCheck.authorized) return authCheck.response

  const body = await req.json()
  const { action, label, username: suppliedUsername } = body

  // Zero-SSH Control Panel Bootstrap for L2TP/IPsec (RouterOS v6 compatibility)
  if (action === 'bootstrap') {
    const res = await runVpnCtl(
      {
        action: 'l2tp_bootstrap',
        subnet: body.subnet || '10.201.0.0/24',
        ipsecPsk: body.ipsecPsk || '',
        publicIp: body.publicIp || '',
      },
      90_000,
    )
    if (!res.ok) {
      return NextResponse.json({ error: res.error || 'تعذر تهيئة خادم L2TP/IPsec من لوحة التحكم.' }, { status: 500 })
    }
    return NextResponse.json({ success: true, ...res.data }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (action === 'health') {
    const vpnIp = String(body.vpnIp || '').trim()
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(vpnIp)) {
      return NextResponse.json({ error: 'عنوان vpnIp غير صالح للفحص.' }, { status: 400 })
    }
    const res = await runVpnCtl({ action: 'health_check', vpnIp }, 12_000)
    if (!res.ok) {
      return NextResponse.json({ error: res.error || 'تعذر فحص حالة نفق L2TP.' }, { status: 503 })
    }
    return NextResponse.json({ success: true, health: res.data }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  const info = await readL2tpInfo()
  if (!info) {
    return NextResponse.json({ error: 'L2TP server غير مثبت بعد. يمكنك تهيئته مباشرة من لوحة التحكم.' }, { status: 400 })
  }

  if (action === 'add') {
    if (!label) return NextResponse.json({ error: 'label مطلوب' }, { status: 400 })

    const { localNetworks } = body
    const parsedLocalNets: string[] = localNetworks
      ? String(localNetworks).split(',').map((s: string) => s.trim()).filter((s: string) => isValidCidr(s))
      : []

    const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20) || 'router'
    const username = `nas-${slug}-${secureRandomAlphaNum(4)}`
    const password = generatePassword(16)
    const vpnIp = await getNextAvailableIp(info.subnet || '10.201.0.0/24', info.poolStart ?? 10, info.poolEnd ?? 254)

    // Zero-downtime chap-secrets update: pppd reads chap-secrets dynamically; NEVER restart xl2tpd!
    const ctlRes = await runVpnCtl({ action: 'l2tp_add_peer', username, password, vpnIp }, 15_000)
    if (!ctlRes.ok) {
      try {
        await execFile('salfanet-l2tp-peer', ['add', username, password, vpnIp])
      } catch {
        const entry = `"${username}" * "${password}" ${vpnIp}\n`
        const { appendFile, chmod } = await import('fs/promises')
        await appendFile('/etc/ppp/chap-secrets', entry, { encoding: 'utf8', mode: 0o600 })
        await chmod('/etc/ppp/chap-secrets', 0o600)
      }
    }

    // Persist local-network routes so they are restored every time PPP comes up.
    // Appends idempotent `ip route replace` lines to ip-up.d/99-vpn-routes for each
    // local network behind this Mikrotik peer. Uses $REMOTE_IP (PPP peer IP) and $IFACE
    // which are provided automatically by the PPP ip-up framework.
    if (parsedLocalNets.length > 0) {
      const IP_UP_SCRIPT = '/etc/ppp/ip-up.d/99-vpn-routes'
      try {
        const { readFile: fsRead, writeFile: fsWrite } = await import('fs/promises')
        let ipUpContent = ''
        try { ipUpContent = await fsRead(IP_UP_SCRIPT, 'utf8') } catch { /* first time */ }

        for (const net of parsedLocalNets) {
          // Marker to avoid duplicate entries
          if (ipUpContent.includes(`# localnet:${net}`)) continue
          const routeLines = [
            `# localnet:${net} peer:${vpnIp}`,
            `ip route replace ${net} via $REMOTE_IP dev $IFACE metric 100 2>/dev/null || \\`,
            `  ip route add ${net} via $REMOTE_IP dev $IFACE metric 100 2>/dev/null || true`,
          ].join('\n')
          ipUpContent = ipUpContent.trimEnd() + '\n' + routeLines + '\n'
        }
        await fsWrite(IP_UP_SCRIPT, ipUpContent, 'utf8')
        const { chmod: fsChmod } = await import('fs/promises'); await fsChmod(IP_UP_SCRIPT, 0o755)
      } catch { /* non-fatal */ }

      // Also persist in a simple route file so vpn-watchdog can restore without re-parsing
      // Format: one line per local net: "net via vpnIp"
      const L2TP_ROUTES_FILE = '/etc/salfanet/l2tp/peer-routes.conf'
      try {
        const { mkdir, readFile: fsRead, writeFile: fsWrite } = await import('fs/promises')
        await mkdir('/etc/salfanet/l2tp', { recursive: true })
        let existing = ''
        try { existing = await fsRead(L2TP_ROUTES_FILE, 'utf8') } catch { /* first time */ }
        for (const net of parsedLocalNets) {
          const line = `${net} via ${vpnIp}`
          if (!existing.includes(line)) {
            existing = existing.trimEnd() + '\n' + line + '\n'
          }
        }
        await fsWrite(L2TP_ROUTES_FILE, existing.trimStart(), 'utf8')
      } catch { /* non-fatal */ }
    }

    // Ensure iptables rules allow PPP traffic to reach RADIUS (idempotent, argv-only)
    const pppRules: string[][] = [
      ['FORWARD', '-i', 'ppp+', '-j', 'ACCEPT'],
      ['FORWARD', '-o', 'ppp+', '-j', 'ACCEPT'],
      ['INPUT', '-i', 'ppp+', '-p', 'udp', '-m', 'multiport', '--dports', '1812,1813,3799', '-j', 'ACCEPT'],
    ]
    for (const ruleArgs of pppRules) {
      try {
        await ensureIptablesRule(ruleArgs)
      } catch { /* ignore */ }
    }

    const routerosScript = generateL2tpMikroTikScript({
      serverPublicIp: info.publicIp || '',
      username,
      password,
      ipsecPsk: info.ipsecPsk || '',
      gatewayIp: info.localIp || info.gateway || '10.201.0.1',
      vpnIp,
      label: sanitizeWgLabel(label),
    })

    // Simpan VPN client ke DB (tanpa auto-create NAS/router)
    let nasSecretForResponse: string | undefined

    try {
      // إنشاء سجل الخادم المحلي عند الحاجة.
      const existingL2tpServer = await prisma.vpnServer.findUnique({ where: { id: VPS_L2TP_SERVER_ID } })
      if (!existingL2tpServer) {
        const poolBase = typeof info.poolStart === 'string' && info.poolStart.includes('.')
          ? info.poolStart.split('.').slice(0, 3).join('.')
          : (info.subnet || '10.201.0.0/24').split('/')[0].split('.').slice(0, 3).join('.')
        await prisma.vpnServer.create({
          data: {
            id: VPS_L2TP_SERVER_ID,
            name: 'VPS L2TP Server',
            host: info.publicIp || 'vps-l2tp',
            username: 'vps',
            password: 'vps',
            subnet: `${poolBase}.0/24`,
            l2tpEnabled: true,
          },
        })
      }

      // تحديث العميل فقط دون إنشاء الراوتر تلقائيًا.
      await prisma.vpnClient.upsert({
        where: { vpnServerId_vpnIp: { vpnServerId: VPS_L2TP_SERVER_ID, vpnIp } },
        create: {
          name: label,
          vpnServerId: VPS_L2TP_SERVER_ID,
          vpnIp,
          username,
          password,
          vpnType: 'L2TP',
          isActive: true,
        },
        update: { name: label, username, password, isActive: true },
      })
    } catch (dbErr) {
      logError('[vps-l2tp-peer] POST: failed to save to DB (non-fatal):', dbErr)
    }

    return NextResponse.json({ success: true, username, password, vpnIp, ipsecPsk: info.ipsecPsk || '', routerosScript, nasSecret: nasSecretForResponse }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (action === 'remove') {
    if (!suppliedUsername) return NextResponse.json({ error: 'username مطلوب' }, { status: 400 })
    if (typeof suppliedUsername !== 'string' || !SAFE_USERNAME_RE.test(suppliedUsername)) {
      return NextResponse.json({ error: 'username غير صالح' }, { status: 400 })
    }
    // Zero-downtime single-peer removal: removes chap-secrets entry and terminates ONLY this peer's pppd PID
    const ctlRes = await runVpnCtl({ action: 'l2tp_remove_peer', username: suppliedUsername }, 15_000)
    if (!ctlRes.ok) {
      try {
        await execFile('salfanet-l2tp-peer', ['remove', suppliedUsername])
      } catch {
        const CHAP_SECRETS = '/etc/ppp/chap-secrets'
        try {
          const content = await readFile(CHAP_SECRETS, 'utf8')
          const filtered = content
            .split('\n')
            .filter((line) => !line.startsWith(`"${suppliedUsername}"`))
            .join('\n')
          await writeFile(CHAP_SECRETS, filtered, { mode: 0o600 })
          await execFile('chmod', ['600', CHAP_SECRETS])
        } catch { /* ignore — file may not exist yet */ }
      }
    }
    return NextResponse.json({ success: true })
  }

  return NextResponse.json({ error: 'إجراء غير صالح. استخدم add | remove' }, { status: 400 })
}

// ─── PATCH /api/network/vps-l2tp-peer ─────────────────────────────
// Update pool config (poolStart, poolEnd, gateway) in l2tp-server-info.json
export async function PATCH(req: NextRequest) {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'))
  if (!authCheck.authorized) return authCheck.response

  const info = await readL2tpInfo()
  if (!info) return NextResponse.json({ error: 'L2TP server غير مثبت بعد على هذا الخادم' }, { status: 400 })

  const body = await req.json()
  const { poolStart, poolEnd, gateway, confirmGatewayChange } = body
  const prevGateway = typeof info.gateway === 'string' ? info.gateway.trim() : (typeof info.localIp === 'string' ? info.localIp.trim() : '')
  const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$/

  if (poolStart !== undefined) {
    const s = String(poolStart).trim()
    if (!IP_RE.test(s)) return NextResponse.json({ error: 'يجب أن يكون poolStart عنوان IP كاملاً، مثل 10.201.0.10' }, { status: 400 })
    info.poolStart = s
  }
  if (poolEnd !== undefined) {
    const s = String(poolEnd).trim()
    if (!IP_RE.test(s)) return NextResponse.json({ error: 'يجب أن يكون poolEnd عنوان IP كاملاً، مثل 10.201.0.254' }, { status: 400 })
    info.poolEnd = s
  }
  if (gateway !== undefined) {
    const trimmed = String(gateway).trim()
    if (trimmed && !IP_RE.test(trimmed)) return NextResponse.json({ error: 'Format gateway غير صالح' }, { status: 400 })
    info.gateway = trimmed || info.gateway
  }

  // Validate poolStart < poolEnd (compare last octets)
  const toOctet = (v: any, def: number) => {
    if (typeof v === 'number') return v
    const s = String(v); return s.includes('.') ? parseInt(s.split('.')[3]) || def : parseInt(s) || def
  }
  if (toOctet(info.poolStart, 10) >= toOctet(info.poolEnd, 254)) {
    return NextResponse.json({ error: 'يجب أن تكون بداية النطاق أصغر من نهايته' }, { status: 400 })
  }

  await writeFile(L2TP_INFO_FILE, JSON.stringify(info, null, 2), 'utf8')

  const nextGateway = typeof info.gateway === 'string' ? info.gateway.trim() : prevGateway
  const gatewayChanged = Boolean(nextGateway && nextGateway !== prevGateway)
  if (gatewayChanged && confirmGatewayChange !== true) {
    return NextResponse.json(
      {
        error: 'تغيير عنوان بوابة L2TP يعيد تشغيل xl2tpd ويفصل راوترات v6 مؤقتاً. أعد الإرسال مع confirmGatewayChange=true للتأكيد.',
        requiresConfirmation: true,
      },
      { status: 409 },
    )
  }
  if (gatewayChanged) {
    try { await execFile('systemctl', ['restart', 'xl2tpd']) } catch { /* non-fatal */ }
    try { await execFile('ipsec', ['reload']) } catch { /* non-fatal */ }
  }

  // Ensure iptables rules allow PPP traffic to reach RADIUS (idempotent, argv-only)
  const pppRules: string[][] = [
    ['FORWARD', '-i', 'ppp+', '-j', 'ACCEPT'],
    ['FORWARD', '-o', 'ppp+', '-j', 'ACCEPT'],
    ['INPUT', '-i', 'ppp+', '-p', 'udp', '-m', 'multiport', '--dports', '1812,1813,3799', '-j', 'ACCEPT'],
  ]
  for (const ruleArgs of pppRules) {
    try {
      await ensureIptablesRule(ruleArgs)
    } catch { /* ignore */ }
  }

  // تُحدّث الشبكة إذا كان سجل الخادم موجودًا.
  // ينشأ سجل الخادم مع أول عميل عبر POST.
  try {
    const poolBase = typeof info.poolStart === 'string' && info.poolStart.includes('.')
      ? info.poolStart.split('.').slice(0, 3).join('.')
      : (info.subnet || '10.201.0.0/24').split('/')[0].split('.').slice(0, 3).join('.')
    const derivedSubnet = `${poolBase}.0/24`
    await prisma.vpnServer.updateMany({
      where: { id: VPS_L2TP_SERVER_ID },
      data: {
        subnet: derivedSubnet,
        ...(info.publicIp ? { host: info.publicIp } : {}),
      },
    })
    const { reloadFreeRadius } = await import('@/server/services/radius/freeradius.service')
    await reloadFreeRadius()
  } catch (e) {
    logError('[vps-l2tp-peer] PATCH: DB/FreeRADIUS sync failed (non-fatal):', e)
  }

  return NextResponse.json({ success: true, poolStart: info.poolStart, poolEnd: info.poolEnd, gateway: info.gateway })
}
