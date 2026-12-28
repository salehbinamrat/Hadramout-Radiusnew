/**
 * Pure topology planner and copyable snippet generator for Hadramout RadiusPlus
 * Remote Site Onboarding (RouterOS v7 direct & RouterOS via Linux relay).
 *
 * Security invariants:
 * - Never hard-codes production IPs; all topology values come from discovery or user input.
 * - Never handles or generates WireGuard private keys.
 * - Defaults to management-only onboarding; RADIUS/CoA snippets are opt-in and separate.
 * - Never emits commands that modify HotSpot, PPPoE, Starlink, NAT, or subscriber profiles.
 */

import { routerOsVersion } from '@/lib/routeros-version';

export type RemoteSiteKind = 'v7' | 'v6_l2tp' | 'relay';
export type RouterOsProfile = 'v7.15+' | 'v7.0-7.14' | 'v6-l2tp' | 'v6-relay' | 'any-relay';

// Keep legacy saved profiles. An exact version identifies the device, while
// the operator explicitly selects an available tunnel. Never infer a tunnel
// from a missing version or automatically fall back to cleartext.
export function resolveRouterProfile(kind: RemoteSiteKind, raw?: string): string | null {
  if (raw === undefined) return kind === 'relay' ? 'any-relay' : kind === 'v6_l2tp' ? 'v6-l2tp' : 'v7';
  if (raw === 'v7.15+' || raw === 'v7.0-7.14') return kind === 'v7' ? raw : null;
  if (raw === 'v6-l2tp') return kind === 'v6_l2tp' ? raw : null;
  if (raw === 'v6-relay' || raw === 'any-relay') return kind === 'relay' ? raw : null;
  const version = routerOsVersion(raw);
  if (!version) return null;
  const major = Number.parseInt(version, 10);
  if ((kind === 'v7' && major < 7) || (kind === 'v6_l2tp' && major < 6)) return null;
  return version;
}

export type OnboardingMode = 'management_only' | 'radius_enabled';

export interface RemoteSitePlanInput {
  name: string;
  slot: number;
  kind: RemoteSiteKind;
  routerOsVersion?: RouterOsProfile | string;
  tunnelIp: string;
  nasSourceIp: string;
  wgPublicKey?: string | null;
  existingPeer?: boolean;
  hubPublicIp: string;
  hubTunnelIp: string;
  dellTunnelIp: string;
  wgInterface: string;
  wgPort: number;
  apiPort: number;
  coaPort: number;
  radiusEnabled: boolean;
  awsOnly?: boolean;
}

export interface RemoteSiteSnippets {
  awsHubSteps: string;
  remoteDeviceSteps: string;
  optionalRadiusSteps: string | null;
  dellSummarySteps: string;
}

const WG_KEY_RE = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const IFACE_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,14}$/;

export function isValidIpv4(value: string): boolean {
  const parts = value.trim().split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = Number(p);
    return n >= 0 && n <= 255 && String(n) === p;
  });
}

export function isPrivateIpv4(value: string): boolean {
  if (!isValidIpv4(value)) return false;
  const [a, b] = value.trim().split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function isPublicIpv4(value: string): boolean {
  if (!isValidIpv4(value) || isPrivateIpv4(value)) return false;
  const [a, b, c] = value.trim().split('.').map(Number);
  if (a === 0 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT
  if (a === 169 && b === 254) return false; // Link-local
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

export function isValidWgPublicKey(key: string): boolean {
  return WG_KEY_RE.test(key.trim());
}

export function isValidWgInterface(iface: string): boolean {
  return IFACE_RE.test(iface.trim());
}

export function deriveSubnetPrefix(tunnelIp: string): string | null {
  if (!isPrivateIpv4(tunnelIp)) return null;
  const parts = tunnelIp.trim().split('.');
  return `${parts[0]}.${parts[1]}.${parts[2]}.`;
}

export function suggestNextSlot(usedSlots: number[]): number | null {
  const used = new Set(usedSlots);
  for (let slot = 3; slot <= 254; slot++) {
    if (!used.has(slot)) return slot;
  }
  return null;
}

export function validateRemoteSitePlan(
  input: RemoteSitePlanInput,
  existingSites: Array<{ id?: string; slot: number; tunnelIp: string; nasSourceIp: string }>,
  currentId?: string,
): string[] {
  const errors: string[] = [];

  if (!resolveRouterProfile(input.kind, input.routerOsVersion)) {
    errors.push('تحقّق من رقم RouterOS وطريقة الربط. عند غياب دعم النفق المباشر اختر وسيط Linux.');
  }
  if (!input.name || input.name.trim().length < 2 || /[\r\n\u2028\u2029]/.test(input.name)) {
    errors.push('أدخل اسماً واضحاً للموقع البعيد (حرفين على الأقل).');
  }
  if (!Number.isInteger(input.slot) || input.slot < 3 || input.slot > 254) {
    errors.push('رقم الموقع يجب أن يكون بين 3 و 254.');
  }
  if (!isPublicIpv4(input.hubPublicIp)) {
    errors.push('عنوان بوابة AWS يجب أن يكون IPv4 عاماً صالحاً.');
  }
  if (!isPrivateIpv4(input.hubTunnelIp) || !isPrivateIpv4(input.dellTunnelIp)) {
    errors.push('عناوين النفق لبوابة Hub وخادم Dell يجب أن تكون عناوين IPv4 خاصة (RFC1918).');
  }
  if (!isPrivateIpv4(input.tunnelIp)) {
    errors.push('عنوان النفق للموقع البعيد يجب أن يكون عنوان IPv4 خاصاً صالحاً.');
  }
  if (input.tunnelIp === input.hubTunnelIp || input.tunnelIp === input.dellTunnelIp) {
    errors.push('عنوان نفق الموقع يتعارض مع عنوان بوابة AWS أو خادم Dell.');
  }
  if (!isPrivateIpv4(input.nasSourceIp)) {
    errors.push('عنوان مصدر NAS يجب أن يكون عنوان IPv4 خاصاً صالحاً.');
  }
  if ((input.kind === 'v7' || input.kind === 'v6_l2tp') && input.nasSourceIp !== input.tunnelIp) {
    errors.push('في الربط المباشر (v7 WireGuard أو v6 L2TP/IPsec) يجب أن يطابق عنوان مصدر NAS عنوان نفق الراوتر.');
  }
  if (input.nasSourceIp === input.hubTunnelIp || input.nasSourceIp === input.dellTunnelIp || (input.hubTunnelIp === input.dellTunnelIp) !== !!input.awsOnly) {
    errors.push('يجب ألا يتداخل مصدر NAS أو عنوان البوابة أو الخادم مع الآخر.');
  }
  if (input.kind === 'relay' && input.nasSourceIp === input.tunnelIp) {
    errors.push('في موقع RouterOS عبر وسيط Linux يجب إدخال عنوان مصدر NAS المحلي للراوتر خارج عنوان الوسيط.');
  }
  if (!isValidWgInterface(input.wgInterface)) {
    errors.push('اسم واجهة WireGuard غير صالح.');
  }
  if (!Number.isInteger(input.wgPort) || input.wgPort < 1024 || input.wgPort > 65535) {
    errors.push('منفذ WireGuard يجب أن يكون بين 1024 و 65535.');
  }
  if (input.wgPublicKey && !isValidWgPublicKey(input.wgPublicKey)) {
    errors.push('المفتاح العام لـ WireGuard غير صالح (يجب أن يكون 44 محرف Base64 ينتهي بـ =).');
  }

  for (const peer of existingSites) {
    if (currentId && peer.id === currentId) continue;
    if (peer.slot === input.slot) {
      errors.push(`رقم الموقع ${input.slot} مستخدم مسبقاً لموقع آخر.`);
    }
    if (peer.tunnelIp === input.tunnelIp || peer.nasSourceIp === input.tunnelIp) {
      errors.push(`عنوان النفق ${input.tunnelIp} مستخدم مسبقاً لموقع آخر.`);
    }
    if (peer.nasSourceIp === input.nasSourceIp || peer.tunnelIp === input.nasSourceIp) {
      errors.push(`عنوان مصدر NAS (${input.nasSourceIp}) مستخدم مسبقاً لموقع آخر.`);
    }
  }

  return errors;
}

/**
 * Generates separate, concise, copyable steps for AWS Hub (phone SSH) and Remote Router/Relay.
 * Strictly preserves existing peers, source IPs (no NAT), and isolates sites from each other.
 */
export function generateRemoteSiteSnippets(input: RemoteSitePlanInput): RemoteSiteSnippets {
  const peerKey = input.wgPublicKey?.trim() || `<SITE${input.slot}_PUBLIC_KEY>`;
  const iface = input.wgInterface.trim();
  const wgName = `hr-wg${input.slot}`;
  const l2tpName = `hr-l2tp${input.slot}`;
  const profile = resolveRouterProfile(input.kind, input.routerOsVersion);
  if (!profile) {
    const message = 'راجع توافق إصدار RouterOS مع طريقة الربط قبل توليد الأوامر.';
    return { awsHubSteps: message, remoteDeviceSteps: message, optionalRadiusSteps: null, dellSummarySteps: message };
  }
  const [major, minor, patch = 0] = profile.split('.').map(Number);
  const isV7Modern = profile === 'v7.15+' ||
    (major === 7 && (minor > 15 || (minor === 15 && patch >= 3)) && !/[a-z]/.test(profile));
  const directL2tp = input.kind === 'v6_l2tp';
  const isRelay = input.kind === 'relay';
  const siteAllowed = isRelay ? `${input.tunnelIp}/32,${input.nasSourceIp}/32` : `${input.tunnelIp}/32`;

  const awsLines: string[] = [
    `# خطوات بوابة AWS (من الجوال عبر SSH) — الموقع #${input.slot}: ${input.name.replace(/[\r\n\u2028\u2029]/g, ' ')} (${profile})`,
    `# يحافظ على النظراء الحاليين دون إعادة توليد أي مفاتيح، ويمنع العبور بين المواقع أو استخدام NAT`,
    ``,
  ];

  if (input.awsOnly) {
    awsLines.push(
      '# الخدمات على بوابة AWS نفسها. راجع التهيئة المحلية قبل إضافة الموقع.',
      directL2tp ? '# ثبّت عنوان الموقع في خدمة L2TP/IPsec المصرح بها وتحقق من مسار العودة.'
        : '# راجع النظير على واجهة ' + iface + ' وأضف كتلته مرة واحدة فقط عند الحاجة.',
      ...(directL2tp ? [] : ['# [Peer]', '# PublicKey = ' + peerKey, '# AllowedIPs = ' + siteAllowed]),
      'ip -4 route get ' + input.nasSourceIp,
      '# تحقق من أن مسار العودة عبر النفق ومن عزل المواقع. لا تستخدم المسار الافتراضي.',
      '# اسمح بالوصول إلى API من عنوان الخادم داخل النفق فقط.',
      input.radiusEnabled ? '# اقصر 1812 و1813 على مصدر الموقع داخل النفق وتحقق من منفذ الفصل.' :
        '# إدارة فقط. لا تُفعّل المصادقة أو تفتح منافذها.',
    );
  } else if (directL2tp) {
    awsLines.push(
      `# 1. تعيين عنوان النفق الثابت (${input.tunnelIp}) لمستخدم L2TP/IPsec لهذا الموقع في /etc/ppp/chap-secrets:`,
      `# "<SITE${input.slot}_L2TP_USER>"  *  "<SITE${input.slot}_L2TP_PASS>"  ${input.tunnelIp}`,
      `# (تأكد من تفعيل ipsec/xl2tpd على AWS ومنفذ UDP 500/4500/1701 للموقع، وعدم تطبيق NAT بين ppp+ و ${iface})`,
      ``,
      `# 2. التأكد من تفعيل تمرير IPv4 على البوابة:`,
      `sudo sysctl -w net.ipv4.ip_forward=1`,
      ``,
      `# 3. قواعد التمرير المقيّدة بين واجهة L2TP (ppp+) وواجهة Dell (${iface}) فقط بدون NAT:`,
      `sudo iptables -C FORWARD -i ppp+ -o ${iface} -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT 2>/dev/null || \\`,
      `  sudo iptables -I FORWARD 1 -i ppp+ -o ${iface} -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT`,
      `sudo iptables -C FORWARD -i ${iface} -o ppp+ -s ${input.dellTunnelIp}/32 -d ${input.nasSourceIp}/32 -p tcp --dport ${input.apiPort} -j ACCEPT 2>/dev/null || \\`,
      `  sudo iptables -I FORWARD 2 -i ${iface} -o ppp+ -s ${input.dellTunnelIp}/32 -d ${input.nasSourceIp}/32 -p tcp --dport ${input.apiPort} -j ACCEPT`,
    );
    if (input.radiusEnabled) {
      awsLines.push(
        `# قواعد RADIUS (1812/1813/UDP) و CoA (${input.coaPort}/UDP) الاختيارية لهذا الموقع فقط:`,
        `sudo iptables -C FORWARD -i ppp+ -o ${iface} -s ${input.nasSourceIp}/32 -d ${input.dellTunnelIp}/32 -p udp -m multiport --dports 1812,1813 -j ACCEPT 2>/dev/null || \\`,
        `  sudo iptables -I FORWARD 3 -i ppp+ -o ${iface} -s ${input.nasSourceIp}/32 -d ${input.dellTunnelIp}/32 -p udp -m multiport --dports 1812,1813 -j ACCEPT`,
        `sudo iptables -C FORWARD -i ${iface} -o ppp+ -s ${input.dellTunnelIp}/32 -d ${input.nasSourceIp}/32 -p udp --dport ${input.coaPort} -j ACCEPT 2>/dev/null || \\`,
        `  sudo iptables -I FORWARD 4 -i ${iface} -o ppp+ -s ${input.dellTunnelIp}/32 -d ${input.nasSourceIp}/32 -p udp --dport ${input.coaPort} -j ACCEPT`,
      );
    }
    awsLines.push(
      `# حظر صريح لأي عبور بين مواقع L2TP وبعضها (ppp+ ↔ ppp+):`,
      `sudo iptables -C FORWARD -i ppp+ -o ppp+ -j DROP 2>/dev/null || \\`,
      `  sudo iptables -A FORWARD -i ppp+ -o ppp+ -j DROP`,
      `# لحفظ القواعد عبر إعادة التشغيل: sudo netfilter-persistent save`,
    );
  } else {
    awsLines.push(
      `# 1. إضافة أو تحديث النظير البعيد على واجهة ${iface} دون فصل نفق Dell:`,
      `sudo wg set ${iface} peer "${peerKey}" allowed-ips ${siteAllowed}`,
      `sudo ip -4 route replace ${input.tunnelIp}/32 dev ${iface}`,
      ...(isRelay ? [`sudo ip -4 route replace ${input.nasSourceIp}/32 dev ${iface}`] : []),
      ``,
      `# 2. حفظ النظير في /etc/wireguard/${iface}.conf (بدون استبدال النظراء الحاليين):`,
      `# أضف كتلة [Peer] التالية فقط إذا لم تكن موجودة مسبقاً:`,
      `# [Peer]`,
      `# # ${input.name.replace(/[\r\n\u2028\u2029]/g, ' ')} (Site #${input.slot})`,
      `# PublicKey = ${peerKey}`,
      `# AllowedIPs = ${siteAllowed.replace(',', ', ')}`,
      ``,
      `# 3. التأكد من تفعيل تمرير IPv4 على البوابة (ضروري لحركة Hub-and-Spoke):`,
      `sudo sysctl -w net.ipv4.ip_forward=1`,
      ``,
      `# 4. قواعد التمرير المقيّدة (من الموقع ↔ Dell فقط، بدون NAT، مع حظر صريح للعبور بين المواقع):`,
      `sudo iptables -C FORWARD -i ${iface} -o ${iface} -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT 2>/dev/null || \\`,
      `  sudo iptables -I FORWARD 1 -i ${iface} -o ${iface} -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT`,
      `sudo iptables -C FORWARD -i ${iface} -o ${iface} -s ${input.dellTunnelIp}/32 -d ${input.nasSourceIp}/32 -p tcp --dport ${input.apiPort} -j ACCEPT 2>/dev/null || \\`,
      `  sudo iptables -I FORWARD 2 -i ${iface} -o ${iface} -s ${input.dellTunnelIp}/32 -d ${input.nasSourceIp}/32 -p tcp --dport ${input.apiPort} -j ACCEPT`,
    );
    if (input.radiusEnabled) {
      awsLines.push(
        `# قواعد RADIUS (1812/1813/UDP) و CoA (${input.coaPort}/UDP) الاختيارية لهذا الموقع فقط (يحافظ على مصدر NAS ${input.nasSourceIp}):`,
        `sudo iptables -C FORWARD -i ${iface} -o ${iface} -s ${input.nasSourceIp}/32 -d ${input.dellTunnelIp}/32 -p udp -m multiport --dports 1812,1813 -j ACCEPT 2>/dev/null || \\`,
        `  sudo iptables -I FORWARD 3 -i ${iface} -o ${iface} -s ${input.nasSourceIp}/32 -d ${input.dellTunnelIp}/32 -p udp -m multiport --dports 1812,1813 -j ACCEPT`,
        `sudo iptables -C FORWARD -i ${iface} -o ${iface} -s ${input.dellTunnelIp}/32 -d ${input.nasSourceIp}/32 -p udp --dport ${input.coaPort} -j ACCEPT 2>/dev/null || \\`,
        `  sudo iptables -I FORWARD 4 -i ${iface} -o ${iface} -s ${input.dellTunnelIp}/32 -d ${input.nasSourceIp}/32 -p udp --dport ${input.coaPort} -j ACCEPT`,
      );
    }
    awsLines.push(
      `# حظر صريح لأي عبور بين المواقع البعيدة داخل واجهة ${iface} (حتى لو كانت السياسة الافتراضية ACCEPT):`,
      `sudo iptables -C FORWARD -i ${iface} -o ${iface} -j DROP 2>/dev/null || \\`,
      `  sudo iptables -A FORWARD -i ${iface} -o ${iface} -j DROP`,
      `# لحفظ القواعد عبر إعادة التشغيل (عند توفر iptables-persistent): sudo netfilter-persistent save`,
    );
  }

  const service = input.awsOnly ? 'AWS' : 'Dell';
  const allowed = input.awsOnly ? input.hubTunnelIp + '/32' : input.hubTunnelIp + '/32,' + input.dellTunnelIp + '/32';
  let remoteDeviceSteps: string;
  if (input.kind === 'v7') {
    const existingNote = input.existingPeer
      ? `# نظير قائم مسبقاً: لا تُعد إنشاء الواجهة ولا تُبدّل المفتاح الخاص — تحقّق فقط من العنوان والمسار أدناه.`
      : `# 1. إنشاء واجهة WireGuard جديدة (معطّلة مبدئياً حتى مراجعة المفتاح العام):`;
    const createCmd = input.existingPeer
      ? `# /interface/wireguard/print where name=${wgName}`
      : `/interface/wireguard/add name=${wgName} disabled=yes comment="RadiusPlus-Site-${input.slot}"`;

    remoteDeviceSteps = [
      `# أوامر MikroTik RouterOS ${profile} — وضع الإدارة فقط (Management-Only)`,
      `# لا تعدّل هذه الأوامر HotSpot أو PPPoE أو Starlink أو NAT أو ملفات المشتركين أو الراوتر الرئيسي.`,
      existingNote,
      createCmd,
      `/ip/address/add address=${input.tunnelIp}/32 interface=${wgName} comment="RadiusPlus-Site-${input.slot}"`,
      `/interface/wireguard/peers/add interface=${wgName} public-key="<HUB_PUBLIC_KEY>" endpoint-address=${input.hubPublicIp} endpoint-port=${input.wgPort} allowed-address=${allowed} persistent-keepalive=25s comment="RadiusPlus-Hub"`,
      `/ip/route/add dst-address=${input.hubTunnelIp}/32 gateway=${wgName} comment="RadiusPlus-Hub-Route"`,
      ...(input.awsOnly ? [] : [`/ip/route/add dst-address=${input.dellTunnelIp}/32 gateway=${wgName} comment="RadiusPlus-${service}-Route"`]),
      `# عرض المفتاح العام للراوتر لنسخه إلى بوابة AWS (المفتاح الخاص لا يغادر الراوتر أبداً):`,
      `:put [/interface/wireguard/get [find name="${wgName}"] public-key]`,
      `# السماح لمنفذ API من خادم ${service} فقط داخل النفق (بصيغة RouterOS v7 الرسمية الآمنة حتى لو كانت السلسلة فارغة):`,
      `:if ([:len [/ip/firewall/filter/find chain=input]] > 0) do={ /ip/firewall/filter/add chain=input in-interface=${wgName} src-address=${input.dellTunnelIp} protocol=tcp dst-port=${input.apiPort} action=accept place-before=([find chain=input]->0) comment="RadiusPlus-${service}-API" } else={ /ip/firewall/filter/add chain=input in-interface=${wgName} src-address=${input.dellTunnelIp} protocol=tcp dst-port=${input.apiPort} action=accept comment="RadiusPlus-${service}-API" }`,
      `# ملاحظة MTU: إذا كان خط WAN عبر PPPoE (1492) اضبط mtu=1412 على واجهة ${wgName} لتجنّب تقطّع الحزم.`,
      `# بعد نسخ المفتاح العام إلى بوابة AWS، فعّل الواجهة يدوياً:`,
      `/interface/wireguard/enable [find name="${wgName}"]`,
    ].join('\n');
  } else if (directL2tp) {
    remoteDeviceSteps = [
      `# أوامر MikroTik RouterOS المباشرة (نفق L2TP/IPsec مشفّر بدون وسيط Linux — وضع الإدارة فقط)`,
      `# لا تعدّل هذه الأوامر HotSpot أو PPPoE أو Starlink أو NAT أو المسار الافتراضي أو الراوتر الرئيسي.`,
      `/interface l2tp-client add name=${l2tpName} connect-to=${input.hubPublicIp} user="<SITE${input.slot}_L2TP_USER>" password="<SITE${input.slot}_L2TP_PASS>" use-ipsec=yes ipsec-secret="<IPSEC_PSK>" add-default-route=no disabled=yes comment="RadiusPlus-Site-${input.slot}"`,
      `/ip route add dst-address=${input.dellTunnelIp}/32 gateway=${l2tpName} comment="RadiusPlus-${service}-Route"`,
      `# السماح لمنفذ API من خادم ${service} فقط داخل نفق L2TP (بصيغة RouterOS v6 الآمنة):`,
      `:local inRules [/ip firewall filter find chain=input]; :if ([:len $inRules] > 0) do={ /ip firewall filter add chain=input in-interface=${l2tpName} src-address=${input.dellTunnelIp} protocol=tcp dst-port=${input.apiPort} action=accept place-before=[:pick $inRules 0] comment="RadiusPlus-${service}-API" } else={ /ip firewall filter add chain=input in-interface=${l2tpName} src-address=${input.dellTunnelIp} protocol=tcp dst-port=${input.apiPort} action=accept comment="RadiusPlus-${service}-API" }`,
      `# بعد تجهيز الحساب على بوابة AWS، فعّل النفق يدوياً وتحقق من حصوله على العنوان ${input.tunnelIp}:`,
      `/interface l2tp-client enable [find name="${l2tpName}"]`,
    ].join('\n');
  } else {
    remoteDeviceSteps = [
      `# أوامر موقع RouterOS عبر وسيط Linux WireGuard (تحقّق من دعم الأوامر قبل التنفيذ)`,
      `# 1. على جهاز Linux الوسيط في الموقع (/etc/wireguard/hrwg.conf — صلاحية 0600):`,
      `[Interface]`,
      `Address = ${input.tunnelIp}/32`,
      `PrivateKey = <LOCAL_RELAY_PRIVATE_KEY>`,
      ``,
      `[Peer]`,
      `PublicKey = <HUB_PUBLIC_KEY>`,
      `Endpoint = ${input.hubPublicIp}:${input.wgPort}`,
      `AllowedIPs = ${allowed}`,
      `PersistentKeepalive = 25`,
      ``,
      `# تحقّق من توجيه العودة للعنوان ${input.nasSourceIp}/32 على الوسيط ومن حصر العبور بين الخادم والراوتر دون NAT.`,
      `# 2. على راوتر MikroTik (إضافة مسار واحد نحو ${service} عبر عنوان الوسيط المحلي + السماح لـ API من ${service} فقط):`,
      `/ip route add dst-address=${input.dellTunnelIp}/32 gateway=<LINUX_RELAY_LAN_IP> comment="RadiusPlus-${service}-via-Relay"`,
      `:local inRules [/ip firewall filter find chain=input]; :if ([:len $inRules] > 0) do={ /ip firewall filter add chain=input src-address=${input.dellTunnelIp} protocol=tcp dst-port=${input.apiPort} action=accept place-before=[:pick $inRules 0] comment="RadiusPlus-${service}-API" } else={ /ip firewall filter add chain=input src-address=${input.dellTunnelIp} protocol=tcp dst-port=${input.apiPort} action=accept comment="RadiusPlus-${service}-API" }`,
      `# لا تُعدّل HotSpot أو PPPoE أو NAT. حافظ على عنوان مصدر NAS (${input.nasSourceIp}) دون Masquerade.`,
    ].join('\n');
  }

  let optionalRadiusSteps: string | null = null;
  if (input.radiusEnabled) {
    const secretVal = '<UNIQUE_RADIUS_SECRET>';
    if (input.kind === 'v7') {
      const reqAuth = isV7Modern ? ' require-message-auth=yes' : '';
      const authNote = isV7Modern
        ? `# تحقّق من دعم require-message-auth قبل التفعيل. لا تعطل حماية الخادم`
        : `# تحقّق من دعم Message-Authenticator ومطابقة سياسة الخادم قبل التفعيل`;
      optionalRadiusSteps = [
        `# خطوات تفعيل RADIUS و CoA الاختيارية (تُنفّذ فقط بعد تفعيل RADIUS من لوحة RadiusPlus):`,
        authNote,
        `/radius/add address=${input.dellTunnelIp} secret="${secretVal}" service=hotspot,ppp src-address=${input.nasSourceIp} authentication-port=1812 accounting-port=1813 timeout=3s${reqAuth} comment="RadiusPlus-Site-${input.slot}"`,
        `/radius/incoming/set accept=yes port=${input.coaPort}`,
        `# السماح لطلبات CoA/Disconnect على منفذ ${input.coaPort}/UDP من خادم ${service} فقط داخل النفق:`,
        `:if ([:len [/ip/firewall/filter/find chain=input]] > 0) do={ /ip/firewall/filter/add chain=input in-interface=${wgName} src-address=${input.dellTunnelIp} protocol=udp dst-port=${input.coaPort} action=accept place-before=([find chain=input]->0) comment="RadiusPlus-${service}-CoA" } else={ /ip/firewall/filter/add chain=input in-interface=${wgName} src-address=${input.dellTunnelIp} protocol=udp dst-port=${input.coaPort} action=accept comment="RadiusPlus-${service}-CoA" }`,
        `# تفعيل RADIUS لا يعدّل بروفايلات HotSpot أو PPPoE الحالية تلقائياً؛ راجعها يدوياً عند الجاهزية.`,
      ].join('\n');
    } else {
      const inIfaceFilter = directL2tp ? ` in-interface=${l2tpName}` : '';
      optionalRadiusSteps = [
        `# خطوات تفعيل RADIUS و CoA الاختيارية لـ RouterOS بعد التحقق من توفر الأوامر:`,
        `/radius add address=${input.dellTunnelIp} secret="${secretVal}" service=hotspot,ppp src-address=${input.nasSourceIp} authentication-port=1812 accounting-port=1813 timeout=3s comment="RadiusPlus-Site-${input.slot}"`,
        `/radius incoming set accept=yes port=${input.coaPort}`,
        `# السماح لطلبات CoA/Disconnect على منفذ ${input.coaPort}/UDP من خادم ${service} فقط:`,
        `:local inRules [/ip firewall filter find chain=input]; :if ([:len $inRules] > 0) do={ /ip firewall filter add chain=input${inIfaceFilter} src-address=${input.dellTunnelIp} protocol=udp dst-port=${input.coaPort} action=accept place-before=[:pick $inRules 0] comment="RadiusPlus-${service}-CoA" } else={ /ip firewall filter add chain=input${inIfaceFilter} src-address=${input.dellTunnelIp} protocol=udp dst-port=${input.coaPort} action=accept comment="RadiusPlus-${service}-CoA" }`,
        `# تفعيل RADIUS لا يعدّل بروفايلات HotSpot أو PPPoE الحالية تلقائياً؛ راجعها يدوياً عند الجاهزية.`,
      ].join('\n');
    }
  }

  const dellSummarySteps = input.awsOnly ? 'الخدمات على AWS ولا يلزم خادم محلي.' : [
    `تُطبَّق خطوات خادم Dell تلقائياً من لوحة RadiusPlus عبر الخدمة المحلية المقيّدة (/usr/local/sbin/hadramout-remote-site):`,
    `- إضافة ${siteAllowed} إلى AllowedIPs لنظير بوابة AWS على ${iface} (بدون فصل النفق أو تعديل المسار الافتراضي).`,
    `- إضافة مسار مضيف ثابت ${input.tunnelIp}/32${isRelay ? ` و ${input.nasSourceIp}/32` : ''} عبر ${iface}.`,
    input.radiusEnabled
      ? `- فتح منفذي 1812/UDP و 1813/UDP على واجهة ${iface} حصراً لعنوان المصدر ${input.nasSourceIp}/32.`
      : `- وضع الإدارة فقط: لا تُفتح منافذ RADIUS واردة حتى التفعيل الصريح.`,
  ].join('\n');

  return {
    awsHubSteps: awsLines.join('\n'),
    remoteDeviceSteps,
    optionalRadiusSteps,
    dellSummarySteps,
  };
}

// A gateway descriptor contains public values only. Never interpolate a site name, note,
// password, private key or an unparsed version into RouterOS source.
// A dedicated DNS origin provisioned once. Never interpolate request headers, arbitrary paths or script syntax.
export function validEnrollmentOrigin(value:string) {
  return value.length<=261 && /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value)
    && !/\.(localhost|local|internal)$/.test(value);
}

export function gatewayBootstrap(site: Pick<RemoteSitePlanInput,
  'slot'|'tunnelIp'|'nasSourceIp'|'hubPublicIp'|'dellTunnelIp'|'apiPort'|'wgPort'|'kind'|'existingPeer'>,
  hubKey: string, enrollment?: {origin:string;site:string;request:string;resend:boolean}) {
  const {slot,tunnelIp:ip,nasSourceIp:nas,hubPublicIp:host,dellTunnelIp:dell,apiPort:api,wgPort:port} = site;
  if (!isValidWgPublicKey(hubKey) || !isPublicIpv4(host) || ![ip,nas,dell].every(isPrivateIpv4) ||
      [hubKey,ip,nas,host,dell].some(value=>value.trim()!==value) ||
      !Number.isInteger(slot) || slot<3 || slot>254 ||
      ![api,port].every(n=>Number.isInteger(n) && n>=1024 && n<=65535)) throw Error('INVALID_PLAN');
  if (enrollment && (site.existingPeer || site.kind!=='v7' || api!==8729 ||
      !validEnrollmentOrigin(enrollment.origin) || !/^c[a-z0-9]{24}$/.test(enrollment.site) ||
      !/^[a-f0-9]{48}$/.test(enrollment.request))) throw Error('INVALID_ENROLLMENT');
  if (site.existingPeer) return 'نظير قائم للفحص فقط. لا تنشئ واجهة أخرى. أدخل المفتاح العام الحالي.';
  if (site.kind==='relay') return [
    'وسيط Linux معتمد فقط. احتفظ بالمفتاح الخاص على الوسيط وأرسل مفتاحه العام للمسؤول.',
    'عنوان الوسيط '+ip+'/32. اسمح بمرور '+nas+'/32 فقط مع مسار عودة نحو '+dell+'/32 دون NAT.',
    '[Peer]','PublicKey = '+hubKey,'Endpoint = '+host+':'+port,'AllowedIPs = '+dell+'/32','PersistentKeepalive = 25',
  ].join('\n');
  if (site.kind!=='v7' || nas!==ip || ip===dell) throw Error('UNSUPPORTED');
  const dev='hr-site-'+slot;
  // Post only the locally generated public key. Never evaluate a server reply or follow a redirect.
  const send=enrollment ? [
    '  :local hrPub [/interface/wireguard/get [find where name="'+dev+'"] public-key]',
    '  :local hrBody ("{\\"site\\":\\"'+enrollment.site+'\\",\\"request\\":\\"'+enrollment.request+
      '\\",\\"key\\":\\"" . $hrPub . "\\"}")',
    '  :local hrReply [/tool/fetch url="'+enrollment.origin+'/api/public/site-enrollment" http-method=post check-certificate=yes http-max-redirect-count=0 http-header-field="Content-Type: application/json" http-data=$hrBody output=user as-value]',
    '  :local hrCode ($hrReply->"data")',
    '  :if ((($hrReply->"status") != "finished") || ([:len $hrCode] != 12) || !($hrCode ~ "^[A-F0-9]+\\$")) do={ :error "Enrollment failed" }',
    '  :put ("Hadramout '+dev+' / Code: " . $hrCode)',
  ] : ['  :put [/interface/wireguard/get [find where name="'+dev+'"] public-key]'];
  if (enrollment?.resend) return [
    '{',
    ':if ([:len [/interface/wireguard/find where name="'+dev+'" and comment="'+dev+'" and disabled=no]] != 1) do={ :error "Review site interface" }',
    ':if ([:len [/ip/address/find where interface="'+dev+'" and address="'+ip+'/32"]] != 1) do={ :error "Review site address" }',
    ':if ([:len [/interface/wireguard/peers/find where interface="'+dev+'" and public-key="'+hubKey+'"]] != 1) do={ :error "Review site peer" }',
    ...send,'}',
  ].join('\n');
  const filter='/ip/firewall/filter/add chain=input action=accept in-interface='+dev+' src-address='+dell+
    '/32 dst-address='+ip+'/32 protocol=tcp dst-port='+api+' comment="'+dev+'-api"';
  return [
    '{',
    ':if ([:pick [/system/resource/get version] 0 2] != "7.") do={ :error "Check RouterOS v7 and WireGuard" }',
    ':if ([:len [/interface/find where name="'+dev+'"]] > 0) do={ :error "Existing interface - stop" }',
    ':if ([:len [/ip/address/find where address~"^'+ip.replaceAll('.','[.]')+'/"]] > 0) do={ :error "Address in use" }',
    ':if ([:len [/ip/route/find where dst-address="'+dell+'/32"]] > 0) do={ :error "Existing host route" }',
    '/interface/wireguard/add name='+dev+' disabled=yes comment="'+dev+'"',
    ':do {',
    '  /ip/address/add address='+ip+'/32 interface='+dev+' comment="'+dev+'"',
    '  /interface/wireguard/peers/add interface='+dev+' public-key="'+hubKey+'" endpoint-address='+host+
      ' endpoint-port='+port+' allowed-address='+dell+'/32 persistent-keepalive=25s comment="'+dev+'"',
    '  /ip/route/add dst-address='+dell+'/32 gateway='+dev+' comment="'+dev+'"',
    '  :local hrInput [/ip/firewall/filter/find where chain=input]',
    '  :if ([:len $hrInput] > 0) do={ '+filter+' place-before=($hrInput->0) } else={ '+filter+' }',
    '  /interface/wireguard/enable [find where name="'+dev+'"]',
    ...send,
    '} on-error={',
    '  /ip/firewall/filter/remove [find where in-interface="'+dev+'" and comment="'+dev+'-api"]',
    '  /ip/route/remove [find where gateway="'+dev+'" and comment="'+dev+'"]',
    '  /ip/address/remove [find where interface="'+dev+'" and comment="'+dev+'"]',
    '  /interface/wireguard/peers/remove [find where interface="'+dev+'"]',
    '  /interface/wireguard/remove [find where name="'+dev+'"]',
    '  :error "Site setup failed - inspect before retry"',
    '}','}',
  ].join('\n');
}
