/**
 * Shared, pure MikroTik RouterOS VPN + RADIUS script generator and multi-router
 * safety validators for Hadramout RadiusPlus (Phases 44–51).
 *
 * Enforces:
 * - Strict Split-Tunnel (never 0.0.0.0/0 — subscriber internet always exits local WAN)
 * - Starlink / CGNAT / Dual-WAN resilience (MTU 1380 + MSS clamp + FastTrack exclusion + keepalive=25s)
 * - Crash-proof RouterOS CLI placement (never raw numeric `place-before` index which fails before `print` or on empty tables)
 * - Cross-version RouterOS v7.0–v7.15+ Blast-RADIUS guard via `:do { ... } on-error={ ... }`
 * - Optional Active/Standby Dual-VPS WireGuard + Netwatch Failover (Phase 51)
 * - Zero-Downtime WireGuard Key Rotation script generator (Phase 51)
 * - Strict WireGuard label sanitization (prevents newline / [Peer] / PostUp config injection)
 */

export type MikroTikVpnProfile = 'v7_standard' | 'v7_cgnat_dualwan' | 'v6_l2tp_ipsec';

export interface WireGuardFailoverConfig {
  serverPublicIp: string;
  serverPublicKey: string;
  wgPort?: number;
  gatewayIp: string;
  vpnIp: string;
  presharedKey?: string;
}

export interface WireGuardScriptParams {
  profile: 'v7_standard' | 'v7_cgnat_dualwan';
  label: string;
  serverPublicIp: string;
  serverPublicKey: string;
  wgPort: number;
  gatewayIp: string;
  vpnIp: string;
  clientPrivateKey?: string;
  presharedKey?: string;
  radiusSecret?: string;
  requireMessageAuth?: boolean;
  coaPort?: number;
  failover?: WireGuardFailoverConfig;
}

export interface WireGuardKeyRotationParams {
  label: string;
  serverPublicKey: string;
  newClientPrivateKey: string;
  newPresharedKey?: string;
}

export interface L2tpScriptParams {
  label: string;
  serverPublicIp: string;
  username: string;
  password: string;
  ipsecPsk: string;
  gatewayIp: string;
  vpnIp: string;
  radiusSecret?: string;
  coaPort?: number;
}

/**
 * Strip newlines, control characters, and INI/comment metacharacters so a peer
 * label can never inject extra directives into /etc/wireguard/wg0.conf.
 */
export function sanitizeWgLabel(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ')
    .replace(/[#\[\]=;]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
  return cleaned || 'router';
}

export function toSafeMikroTikIface(prefix: 'wg' | 'l2tp', label: string): string {
  const slug = sanitizeWgLabel(label)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 11);
  return `${prefix}-${slug || 'nas'}`;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.trim().split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255 || String(n) !== p) return null;
    acc = (acc * 256) + n;
  }
  return acc >>> 0;
}

function cidrRange(cidr: string): [number, number] | null {
  const [addr, bitsStr, ...rest] = cidr.trim().split('/');
  if (rest.length > 0 || !bitsStr || !/^\d{1,2}$/.test(bitsStr)) return null;
  const bits = Number(bitsStr);
  if (bits < 0 || bits > 32) return null;
  const ipInt = ipv4ToInt(addr);
  if (ipInt === null) return null;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  const start = (ipInt & mask) >>> 0;
  const end = (start | (~mask >>> 0)) >>> 0;
  return [start, end];
}

/**
 * Returns the first overlapping CIDR pair if any candidate CIDR overlaps any
 * existing peer CIDR (prevents WireGuard AllowedIPs hijacking between routers).
 */
export function findOverlappingCidr(
  candidateCidrs: string[],
  existingCidrs: string[],
): { candidate: string; existing: string } | null {
  const parsedExisting = existingCidrs
    .map((c) => ({ raw: c, range: cidrRange(c) }))
    .filter((x): x is { raw: string; range: [number, number] } => x.range !== null);

  for (const cand of candidateCidrs) {
    const cRange = cidrRange(cand);
    if (!cRange) continue;
    for (const ex of parsedExisting) {
      if (cRange[0] <= ex.range[1] && cRange[1] >= ex.range[0]) {
        return { candidate: cand, existing: ex.raw };
      }
    }
  }
  return null;
}

export function generateWireGuardMikroTikScript(params: WireGuardScriptParams): string {
  const iface = toSafeMikroTikIface('wg', params.label);
  const isCgnat = params.profile === 'v7_cgnat_dualwan';
  const mtu = isCgnat ? 1380 : 1420;
  const mss = isCgnat ? 1340 : 1380;
  const coaPort = params.coaPort || 3799;
  const privKey = params.clientPrivateKey || '<PASTE_ROUTER_PRIVATE_KEY>';
  const pskLine = params.presharedKey ? `  preshared-key="${params.presharedKey}" \\\n` : '';
  const radiusSecret = params.radiusSecret || '<RADIUS_SECRET>';
  const enableBlastRadius = params.requireMessageAuth !== false;

  const lines: string[] = [
    `# ═══════════════════════════════════════════════════════════════`,
    `# حضرموت راديوس — ربط RouterOS v7 عبر WireGuard (${isCgnat ? 'وضع Starlink/CGNAT/Dual-WAN' : 'الوضع القياسي'})`,
    `# نفق Split-Tunnel صارم: إنترنت المشتركين لا يمر عبر الـ VPS أبداً`,
    `# الواجهة: ${iface} | IP الراوتر: ${params.vpnIp} | البوابة: ${params.gatewayIp}`,
    `# ═══════════════════════════════════════════════════════════════`,
    ``,
    `# [1] إنشاء واجهة WireGuard بـ MTU=${mtu} وتعيين عنوان النفق`,
    `/interface/wireguard/add name=${iface} mtu=${mtu} private-key="${privKey}" comment="Hadramout-VPN"`,
    `/ip/address/add address=${params.vpnIp}/24 interface=${iface} comment="Hadramout-VPN-IP"`,
    ``,
    `# [2] إضافة النظير (خادم الـ VPS فقط — Split-Tunnel صارم دون مسار افتراضي)`,
    `/interface/wireguard/peers/add interface=${iface} \\`,
    `  public-key="${params.serverPublicKey}" \\`,
    `${pskLine}  endpoint-address=${params.serverPublicIp} \\`,
    `  endpoint-port=${params.wgPort} \\`,
    `  allowed-address=${params.gatewayIp}/32 \\`,
    `  persistent-keepalive=25s \\`,
    `  comment="Hadramout-VPS-Hub"`,
    ``,
    `# [3] استثناء النفق من FastTrack (بأسلوب آمن لا يتعطل على الجداول الفارغة) وضبط TCP MSS`,
    `{`,
    `  :local ft [/ip/firewall/filter/find action=fasttrack-connection];`,
    `  :if ([:len $ft] > 0) do={`,
    `    /ip/firewall/filter/add chain=forward in-interface=${iface} action=accept place-before=($ft->0) comment="Hadramout-WG-NoFastTrack-In";`,
    `    /ip/firewall/filter/add chain=forward out-interface=${iface} action=accept place-before=($ft->0) comment="Hadramout-WG-NoFastTrack-Out";`,
    `  } else={`,
    `    /ip/firewall/filter/add chain=forward in-interface=${iface} action=accept comment="Hadramout-WG-NoFastTrack-In";`,
    `    /ip/firewall/filter/add chain=forward out-interface=${iface} action=accept comment="Hadramout-WG-NoFastTrack-Out";`,
    `  }`,
    `}`,
    `/ip/firewall/mangle/add chain=forward out-interface=${iface} protocol=tcp tcp-flags=syn action=change-mss new-mss=${mss} passthrough=yes comment="Hadramout-WG-MSS"`,
  ];

  if (isCgnat) {
    lines.push(
      ``,
      `# [3b] حماية Dual-WAN / Starlink: استثناء مسار الـ VPS من PCC Mangle`,
      `{`,
      `  :local fm [/ip/firewall/mangle/find];`,
      `  :if ([:len $fm] > 0) do={`,
      `    /ip/firewall/mangle/add chain=output dst-address=${params.serverPublicIp} protocol=udp dst-port=${params.wgPort} action=accept place-before=($fm->0) comment="Hadramout-WG-Output-Pin";`,
      `  } else={`,
      `    /ip/firewall/mangle/add chain=output dst-address=${params.serverPublicIp} protocol=udp dst-port=${params.wgPort} action=accept comment="Hadramout-WG-Output-Pin";`,
      `  }`,
      `}`,
    );
  }

  lines.push(
    ``,
    `# [4] السماح بـ CoA/Disconnect (${coaPort}/UDP) وAPI من بوابة الخادم فقط`,
    `{`,
    `  :local ff [/ip/firewall/filter/find];`,
    `  :if ([:len $ff] > 0) do={`,
    `    /ip/firewall/filter/add chain=input in-interface=${iface} src-address=${params.gatewayIp} protocol=udp dst-port=${coaPort} action=accept place-before=($ff->0) comment="Hadramout-RADIUS-CoA";`,
    `    /ip/firewall/filter/add chain=input in-interface=${iface} src-address=${params.gatewayIp} protocol=tcp dst-port=8728,8729 action=accept place-before=($ff->0) comment="Hadramout-RADIUS-API";`,
    `  } else={`,
    `    /ip/firewall/filter/add chain=input in-interface=${iface} src-address=${params.gatewayIp} protocol=udp dst-port=${coaPort} action=accept comment="Hadramout-RADIUS-CoA";`,
    `    /ip/firewall/filter/add chain=input in-interface=${iface} src-address=${params.gatewayIp} protocol=tcp dst-port=8728,8729 action=accept comment="Hadramout-RADIUS-API";`,
    `  }`,
    `}`,
    ``,
    `# [5] ربط RADIUS باستخدام src-address=${params.vpnIp} وتفعيل CoA وحماية Blast-RADIUS (v7.15+)`,
    `/radius/add address=${params.gatewayIp} secret="${radiusSecret}" src-address=${params.vpnIp} service=hotspot,ppp authentication-port=1812 accounting-port=1813 timeout=3s comment="Hadramout-RADIUS"`,
  );

  if (enableBlastRadius) {
    lines.push(
      `:do { /radius/set [find comment="Hadramout-RADIUS"] require-message-auth=yes-for-request-response } on-error={ :put "Note: RouterOS < 7.15 (require-message-auth skipped)" }`,
    );
  }

  lines.push(
    `/radius/incoming/set accept=yes port=${coaPort}`,
    `/ppp/aaa/set use-radius=yes accounting=yes interim-update=5m`,
    `# لمشتركي Hotspot: تأكد من تفعيل use-radius=yes radius-accounting=yes radius-interim-update=5m في ملف Hotspot Profile`,
  );

  if (
    params.failover &&
    params.failover.serverPublicIp &&
    params.failover.serverPublicKey &&
    params.failover.gatewayIp &&
    params.failover.vpnIp
  ) {
    const bakIface = `${iface.slice(0, 11)}-bak`;
    const bakPort = params.failover.wgPort || 51820;
    const bakPskLine = params.failover.presharedKey
      ? `  preshared-key="${params.failover.presharedKey}" \\\n`
      : '';
    lines.push(
      ``,
      `# [5b] نفق التبديل التلقائي الاحتياطي (Active/Standby Dual-VPS Failover)`,
      `/interface/wireguard/add name=${bakIface} mtu=${mtu} private-key="${privKey}" comment="Hadramout-VPN-Backup"`,
      `/ip/address/add address=${params.failover.vpnIp}/24 interface=${bakIface} comment="Hadramout-VPN-Backup-IP"`,
      `/interface/wireguard/peers/add interface=${bakIface} \\`,
      `  public-key="${params.failover.serverPublicKey}" \\`,
      `${bakPskLine}  endpoint-address=${params.failover.serverPublicIp} \\`,
      `  endpoint-port=${bakPort} \\`,
      `  allowed-address=${params.failover.gatewayIp}/32 \\`,
      `  persistent-keepalive=25s \\`,
      `  comment="Hadramout-VPS-Backup"`,
      `/ip/firewall/mangle/add chain=forward out-interface=${bakIface} protocol=tcp tcp-flags=syn action=change-mss new-mss=${mss} passthrough=yes comment="Hadramout-WG-Backup-MSS"`,
      `{`,
      `  :local ffb [/ip/firewall/filter/find];`,
      `  :if ([:len $ffb] > 0) do={`,
      `    /ip/firewall/filter/add chain=input in-interface=${bakIface} src-address=${params.failover.gatewayIp} protocol=udp dst-port=${coaPort} action=accept place-before=($ffb->0) comment="Hadramout-RADIUS-CoA-Backup";`,
      `    /ip/firewall/filter/add chain=input in-interface=${bakIface} src-address=${params.failover.gatewayIp} protocol=tcp dst-port=8728,8729 action=accept place-before=($ffb->0) comment="Hadramout-RADIUS-API-Backup";`,
      `  } else={`,
      `    /ip/firewall/filter/add chain=input in-interface=${bakIface} src-address=${params.failover.gatewayIp} protocol=udp dst-port=${coaPort} action=accept comment="Hadramout-RADIUS-CoA-Backup";`,
      `    /ip/firewall/filter/add chain=input in-interface=${bakIface} src-address=${params.failover.gatewayIp} protocol=tcp dst-port=8728,8729 action=accept comment="Hadramout-RADIUS-API-Backup";`,
      `  }`,
      `}`,
      `/radius/add address=${params.failover.gatewayIp} secret="${radiusSecret}" src-address=${params.failover.vpnIp} service=hotspot,ppp authentication-port=1812 accounting-port=1813 timeout=3s disabled=yes comment="Hadramout-RADIUS-Backup"`,
    );
    if (enableBlastRadius) {
      lines.push(
        `:do { /radius/set [find comment="Hadramout-RADIUS-Backup"] require-message-auth=yes-for-request-response } on-error={}`,
      );
    }
    lines.push(
      `/tool/netwatch/add host=${params.gatewayIp} type=icmp interval=10s timeout=2s comment="Hadramout-VPS-Failover" \\`,
      `  down-script="/radius/enable [find comment=\\"Hadramout-RADIUS-Backup\\"]; /radius/disable [find comment=\\"Hadramout-RADIUS\\"]; :log warning \\"Hadramout Failover: switched RADIUS to backup VPS\\"" \\`,
      `  up-script="/radius/enable [find comment=\\"Hadramout-RADIUS\\"]; /radius/disable [find comment=\\"Hadramout-RADIUS-Backup\\"]; :log info \\"Hadramout Failover: restored primary VPS RADIUS\\""`,
    );
  }

  lines.push(
    ``,
    `# [6] التحقق الفوري:`,
    `# /ping ${params.gatewayIp} src-address=${params.vpnIp} count=3`,
    `# /interface/wireguard/peers/print detail where interface=${iface}`,
  );

  return lines.join('\n') + '\n';
}

export function generateWireGuardKeyRotationScript(params: WireGuardKeyRotationParams): string {
  const iface = toSafeMikroTikIface('wg', params.label);
  const lines = [
    `# ═══════════════════════════════════════════════════════════════`,
    `# حضرموت راديوس — تدوير مفتاح WireGuard بدون حذف قواعد الجدار الناري أو RADIUS`,
    `# الواجهة المستهدفة: ${iface}`,
    `# ═══════════════════════════════════════════════════════════════`,
    `/interface/wireguard/set [find name="${iface}" or comment="Hadramout-VPN"] private-key="${params.newClientPrivateKey}"`,
  ];
  if (params.newPresharedKey) {
    lines.push(
      `/interface/wireguard/peers/set [find public-key="${params.serverPublicKey}"] preshared-key="${params.newPresharedKey}"`,
    );
  }
  lines.push(
    `# التحقق الفوري من المصافحة الجديدة:`,
    `# /interface/wireguard/peers/print detail where public-key="${params.serverPublicKey}"`,
  );
  return lines.join('\n') + '\n';
}

export function generateL2tpMikroTikScript(params: L2tpScriptParams): string {
  const iface = toSafeMikroTikIface('l2tp', params.label);
  const coaPort = params.coaPort || 3799;
  const radiusSecret = params.radiusSecret || '<RADIUS_SECRET>';

  return [
    `# ═══════════════════════════════════════════════════════════════`,
    `# حضرموت راديوس — ربط RouterOS v6 عبر L2TP/IPsec (Split-Tunnel)`,
    `# ملاحظة: لراوترات RouterOS v7 أو خلف Starlink/CGNAT يُفضّل WireGuard دائماً`,
    `# الواجهة: ${iface} | IP الراوتر: ${params.vpnIp} | البوابة: ${params.gatewayIp}`,
    `# ═══════════════════════════════════════════════════════════════`,
    ``,
    `# [1] إنشاء واجهة L2TP/IPsec بدون مسار افتراضي (add-default-route=no)`,
    `/interface l2tp-client add \\`,
    `  name=${iface} \\`,
    `  connect-to=${params.serverPublicIp} \\`,
    `  user="${params.username}" \\`,
    `  password="${params.password}" \\`,
    `  use-ipsec=yes \\`,
    `  ipsec-secret="${params.ipsecPsk}" \\`,
    `  max-mtu=1400 max-mru=1400 \\`,
    `  profile=default-encryption \\`,
    `  add-default-route=no \\`,
    `  disabled=no \\`,
    `  comment="Hadramout-L2TP-VPN"`,
    ``,
    `# [2] السماح بـ CoA (${coaPort}/UDP) وAPI من بوابة الخادم فقط (بأسلوب آمن)`,
    `{`,
    `  :local ff [/ip firewall filter find];`,
    `  :if ([:len $ff] > 0) do={`,
    `    /ip firewall filter add chain=input in-interface=${iface} src-address=${params.gatewayIp} protocol=udp dst-port=${coaPort} action=accept place-before=($ff->0) comment="Hadramout-RADIUS-CoA";`,
    `    /ip firewall filter add chain=input in-interface=${iface} src-address=${params.gatewayIp} protocol=tcp dst-port=8728,8729 action=accept place-before=($ff->0) comment="Hadramout-RADIUS-API";`,
    `  } else={`,
    `    /ip firewall filter add chain=input in-interface=${iface} src-address=${params.gatewayIp} protocol=udp dst-port=${coaPort} action=accept comment="Hadramout-RADIUS-CoA";`,
    `    /ip firewall filter add chain=input in-interface=${iface} src-address=${params.gatewayIp} protocol=tcp dst-port=8728,8729 action=accept comment="Hadramout-RADIUS-API";`,
    `  }`,
    `}`,
    ``,
    `# [3] ربط RADIUS بـ src-address=${params.vpnIp} وتفعيل CoA`,
    `/radius add address=${params.gatewayIp} secret="${radiusSecret}" src-address=${params.vpnIp} service=hotspot,ppp authentication-port=1812 accounting-port=1813 timeout=3s comment="Hadramout-RADIUS"`,
    `/radius incoming set accept=yes port=${coaPort}`,
    `/ppp aaa set use-radius=yes accounting=yes interim-update=5m`,
    ``,
    `# [4] التحقق الفوري:`,
    `# /interface l2tp-client print`,
    `# /ping ${params.gatewayIp} src-address=${params.vpnIp} count=3`,
  ].join('\n') + '\n';
}
