import { distributionAccess, parentSelection, tree } from '@/server/auth/agent-distribution';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { requireAgentAuth } from '@/server/middleware/agent-auth';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';

export const dynamic = 'force-dynamic';

/**
 * GET /api/agent/voucher-templates
 * Active voucher print templates scoped to the agent's assigned router
 * (plus global fallback templates where routerId is null).
 * Router-specific templates appear first, then default, then newest.
 */
export async function GET(request: NextRequest) {
  const limited = await rateLimit(request, RateLimitPresets.moderate);
  if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });
  const auth = await requireAgentAuth(request);
  if (!auth.authorized) return auth.response;
  try {
    const agent = await prisma.agent.findUnique({
      where: { id: auth.agentId },
      select: { ...parentSelection, ...tree, router: { select: {isActive:true, authMode:true} } },
    });
    if (!agent?.routerId || !agent.router?.isActive || agent.router.authMode !== 'radius' ||
        !distributionAccess(agent).canPrint) {
      return NextResponse.json({error:'لا تملك صلاحية الطباعة لهذه الوجهة.'},
        {status:403, headers:{'Cache-Control':'private, no-store'}});
    }
    const agentRouterId = agent.routerId;

    const templates = await prisma.voucherTemplate.findMany({
      where: {
        isActive: true,
        OR: [
          { routerId: null },
          ...(agentRouterId ? [{ routerId: agentRouterId }] : []),
        ],
      },
      select: {
        id: true,
        name: true,
        routerId: true,
        router: { select: { id: true, name: true } },
        isDefault: true,
      },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });

    // Place templates dedicated to the agent's router before global fallback templates.
    templates.sort((a, b) => {
      const aOwn = agentRouterId && a.routerId === agentRouterId ? 1 : 0;
      const bOwn = agentRouterId && b.routerId === agentRouterId ? 1 : 0;
      if (aOwn !== bOwn) return bOwn - aOwn;
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return 0;
    });

    return NextResponse.json(
      { success: true, routerId: agentRouterId, templates },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    logError('[Agent voucher-templates] error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
