import { createHmac } from 'node:crypto';
import { tunnelOrigin } from '@/server/network/tunnel-settings';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { getAppVersion } from '@/server/app-version';
import { MOBILE_PRODUCT, MOBILE_API_VERSION, isMobileRole } from '@/lib/mobile-connection';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store', 'CDN-Cache-Control':'no-store' };
// The configured public service is endorsed through the pinned LAN channel.
// Ignore forwarded Host headers. This opaque identifier grants no access.
function installationPair(companyId:string|undefined,role:string){
  const key=process.env.NEXTAUTH_SECRET;
  const origin=tunnelOrigin(process.env.NEXTAUTH_URL);
  if(!companyId||!key||key.length<32||!origin||!process.env.NEXTAUTH_URL?.startsWith('https://'))return {};
  const installation=createHmac('sha256',key).update(JSON.stringify(['mobile-pair-v1',companyId,role,origin])).digest('hex');
  return {installation,cloudOrigin:origin};
}
export async function GET(request: NextRequest) {
  if (await rateLimit(request, RateLimitPresets.auth)) return NextResponse.json({ success: false, code: 'RATE_LIMITED' }, { status: 429, headers });
  const role = request.nextUrl.searchParams.get('role');
  if (!isMobileRole(role)) return NextResponse.json({ success: false, code: 'INVALID_ROLE' }, { status: 400, headers });
  try {
    const all = role === 'admin' && request.nextUrl.searchParams.get('readiness') === 'all';
    // The installation/update identifier survives the role transition. Availability
    // describes the manager service, never the presence of a particular account.
    const managerReady = process.env.NETWORK_MANAGER_ENABLED === 'true';
    if (managerReady && (role === 'collector' || all)) {
      await prisma.managementMembership.findFirst({ select: { id: true } });
    }
    // Check schema availability without returning any accounts or counts.
    const roleCheck = role === 'customer' ? prisma.pppoeUser.findFirst({ select: { id: true } })
      : role === 'agent' ? prisma.agentLoginCredential.findFirst({ select: { agentId: true } })
      : role === 'technician' ? prisma.technician.findFirst({ select: { id: true } })
      : prisma.adminUser.findFirst({ select: { id: true } });
    const [company, otp] = await Promise.all([
      prisma.company.findFirst({ select: { id:true, name: true } }),
      (all || role === 'customer') ? prisma.whatsapp_reminder_settings.findFirst({ select: { otpEnabled: true } }) : null,
      roleCheck,
      ...(all ? [prisma.pppoeUser.findFirst({select:{id:true}}),
        prisma.agentLoginCredential.findFirst({select:{agentId:true}}),
        prisma.technician.findFirst({select:{id:true}})] : []),
    ]);
    // A distributor's second factor is checked only after password verification.
    const loginConfigured = otp?.otpEnabled !== true ||
      await prisma.whatsapp_providers.findFirst({ where: { isActive: true }, select: { id: true } }) !== null;
    return NextResponse.json({ success: true, product: MOBILE_PRODUCT, apiVersion: MOBILE_API_VERSION,
      ...installationPair(company?.id,role),serverVersion: getAppVersion(), role, companyName: company?.name || 'حضرموت راديوس', databaseReady: true,
      ...(all ? {roles:{admin:true,collector:managerReady,technician:true,agent:true,customer:loginConfigured}} : {}),
      loginConfigured: role === 'collector' ? managerReady : all || loginConfigured, loginVerified: false }, { headers });
  } catch { return NextResponse.json({ success: false, code: 'SERVICE_UNAVAILABLE' }, { status: 503, headers }); }
}
