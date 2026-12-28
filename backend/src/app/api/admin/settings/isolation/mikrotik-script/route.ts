import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { requirePermission } from '@/server/middleware/api-auth';
import { getIsolationSettings, getCidrRange, isolationTarget, legacyIsolationRoutes, validIsolationRate } from '@/server/services/isolation.service';
import { formatWIB } from '@/lib/timezone';

// GET - Generate MikroTik script based on current isolation settings
export async function GET(request: NextRequest) {
  try {
    // Verify admin authentication
    const authCheck = await requireGlobalOperation(requirePermission('settings.view'));
    if (!authCheck.authorized) return authCheck.response;
    const _session = authCheck.session;

    const settings = await getIsolationSettings(true);
    
    if (!settings.isolationEnabled) {
      return NextResponse.json({
        success: false,
        error: 'Isolation system is disabled'
      }, { status: 400 });
    }

    const legacy = legacyIsolationRoutes();
    const { searchParams } = new URL(request.url);
    const billingServerIp = isolationTarget(settings.isolationServerIp ||
      (legacy && searchParams.get('billingIp')), settings.isolationIpPool);
    const isolationPageIp = isolationTarget(settings.isolationServerIp ||
      (legacy && searchParams.get('isolationIp')) || billingServerIp, settings.isolationIpPool);
    const invalid = () => NextResponse.json({success:false,error:'راجع عنوان الفوترة ونطاق العزل وسرعته.'},{status:409});
    if (!billingServerIp || !isolationPageIp || !validIsolationRate(settings.isolationRateLimit)) return invalid();
    let ipRange;
    try { ipRange = getCidrRange(settings.isolationIpPool); } catch { return invalid(); }
    const [uploadLimit,downloadLimit] = settings.isolationRateLimit.split('/');

    // Generate MikroTik script
    const script = `# MikroTik Isolation System Configuration
# Generated automatically based on current isolation settings
# IP Pool: ${settings.isolationIpPool}
# Rate Limit: ${settings.isolationRateLimit}
# Generated on: ${formatWIB(new Date())}

# ============================================
# 1. IP Pool for Isolated Users
# ============================================
/ip pool
add name=pool-isolir ranges=${ipRange.startIp}-${ipRange.endIp}

# ============================================
# 2. PPP Profile for Isolation
# ============================================
/ppp profile
add name=isolir local-address=${ipRange.gateway} remote-address=pool-isolir \\
    rate-limit=${uploadLimit}/${downloadLimit} \\
    session-timeout=1d use-compression=no use-encryption=no \\
    comment="SALFANET RADIUS - Isolation Profile"
# أضف dns-server وbridge حسب إعدادات الراوتر عند الحاجة

# ============================================
# 3. Firewall Rules for Isolation
# ============================================
/ip firewall filter
${settings.isolationAllowDns ? `# Allow DNS queries for isolated users
add action=accept chain=forward comment="Allow DNS for isolated users" \\
    dst-port=53 protocol=udp src-address=${settings.isolationIpPool}

add action=accept chain=forward comment="Allow DNS TCP for isolated users" \\
    dst-port=53 protocol=tcp src-address=${settings.isolationIpPool}

` : ''}${settings.isolationAllowPayment ? `# Allow access to billing system for payments
add action=accept chain=forward comment="Allow HTTPS to billing system" \\
    dst-address=${billingServerIp} dst-port=443 protocol=tcp \\
    src-address=${settings.isolationIpPool}

add action=accept chain=forward comment="Allow HTTP to billing system" \\
    dst-address=${billingServerIp} dst-port=80 protocol=tcp \\
    src-address=${settings.isolationIpPool}

` : ''}# Allow isolated users to access isolation page
add action=accept chain=forward comment="Allow access to isolation page" \\
    dst-address=${isolationPageIp} dst-port=80,443 protocol=tcp \\
    src-address=${settings.isolationIpPool}

# Block all other internet access for isolated users
add action=drop chain=forward comment="Block internet for isolated users" \\
    src-address=${settings.isolationIpPool}

# ============================================
# 4. NAT Rules for HTTP Redirect
# ============================================
# DNAT: redirect HTTP traffic from isolated users to billing/isolation page
# اضبط to-addresses على عنوان الخادم داخل شبكة VPN حتى تمر الحركة
# عبر نفق VPN ويستطيع الخادم قراءة عنوان المشترك الأصلي (${settings.isolationIpPool}).
# أدخل عنوان الخادم ضمن VPN في حقل عنوان خادم العزل في الإعدادات.
/ip firewall nat
add action=dst-nat chain=dstnat comment="عزل المشترك بتحويل طلبات HTTP إلى خادم الفوترة" \\
    dst-port=80 protocol=tcp src-address=${settings.isolationIpPool} \\
    to-addresses=${isolationPageIp} to-ports=80

# تجنب تطبيق src-nat/masquerade على حركة 192.168.x.x هذه.
# يحتاج الخادم إلى عنوان المشترك الأصلي للتحويل إلى ‎/isolated.

# ============================================
${legacy ? `# 5. RADIUS Configuration
# ============================================
# Note: Update YOUR_RADIUS_SERVER_IP and YOUR_RADIUS_SECRET
/radius
add address=YOUR_RADIUS_SERVER_IP secret=YOUR_RADIUS_SECRET \\
    service=ppp timeout=3s

/ppp aaa
set accounting=yes interim-update=5m use-radius=yes

# ============================================
# 6. CoA Configuration (for Disconnect)
# ============================================
/radius incoming
set accept=yes port=3799 vrf=main

# ============================================
# 7. Optional: Logging for Monitoring
# ============================================
/system logging
add action=memory topics=radius

# ============================================
# Configuration Complete
# ============================================
# Next steps:
# 1. Replace YOUR_RADIUS_SERVER_IP with your actual RADIUS server IP
# 2. Replace YOUR_RADIUS_SECRET with your actual RADIUS secret
# 3. Verify IP ranges don't conflict with existing networks
# 4. Test isolation by moving a test user to 'isolir' group in RADIUS` : '# راجع إعدادات RADIUS والفصل من صفحة الراوتر. لا تعدّلها ضمن قواعد العزل.'}`;

    return NextResponse.json({
      success: true,
      script: script,
      settings: {
        ipPool: settings.isolationIpPool,
        ipRange: ipRange,
        rateLimit: settings.isolationRateLimit,
        allowDns: settings.isolationAllowDns,
        allowPayment: settings.isolationAllowPayment,
        redirectUrl: settings.isolationRedirectUrl
      }
    }, {headers:{'Cache-Control':'private, no-store'}});

  } catch (error: unknown) {
    logError('Generate MikroTik script error:', error);
    return NextResponse.json(
      { success: false, error: 'Internal server error' },
      { status: 500 }
    );
  }
}