import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { requirePermission } from '@/server/middleware/api-auth';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { canAccessRouter } from '@/server/auth/tenant-scope';
import { saveVoucherTemplate, voucherTemplateSaveFailure } from '@/lib/voucher-template-save';

// GET all templates (scoped by operator allowed routers & optional ?routerId= filter)
export async function GET(request: NextRequest) {
  try {
    const authCheck = await requirePermission('vouchers.view');
    if (!authCheck.authorized) return authCheck.response;

    const operatorScope = await resolveSessionOperatorScope(authCheck.session);
    if (operatorScope.isDenied) {
      return NextResponse.json({ error: 'ليس لديك صلاحية عرض قوالب الكروت.' }, { status: 403 });
    }

    const { searchParams } = new URL(request.url);
    const requestedRouterId = searchParams.get('routerId')?.trim() || null;

    if (
      requestedRouterId &&
      requestedRouterId !== 'all' &&
      requestedRouterId !== 'global' &&
      !canAccessRouter(operatorScope, requestedRouterId)
    ) {
      return NextResponse.json({ error: 'ليس لديك صلاحية عرض قوالب هذا الراوتر.' }, { status: 403 });
    }

    const scopeWhere = operatorScope.isGlobal
      ? {}
      : {
          OR: [
            { routerId: null },
            { routerId: { in: operatorScope.allowedRouterIds ?? [] } },
          ],
        };

    const routerFilter =
      requestedRouterId === 'global'
        ? { routerId: null }
        : requestedRouterId && requestedRouterId !== 'all'
          ? { routerId: requestedRouterId }
          : {};

    if (searchParams.get('view') === 'picker') {
      const choices = await prisma.voucherTemplate.findMany({
        where: { isActive: true, ...scopeWhere, ...routerFilter },
        select: { id: true, name: true, routerId: true, isActive: true, isDefault: true },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
      });
      return NextResponse.json(choices, { headers: { 'Cache-Control': 'private, no-store' } });
    }

    const templates = await prisma.voucherTemplate.findMany({
      where: { ...scopeWhere, ...routerFilter },
      include: {
        router: { select: { id: true, name: true } },
        profiles: { select: { id: true, name: true } },
        routerProfiles: {
          select: {
            routerId: true,
            profile: { select: { id: true, name: true } },
          },
        },
      },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'desc' }],
    });

    // Normalize profiles list so per-router templates expose their router-scoped profiles seamlessly
    const normalized = templates.map((t) => ({
      ...t,
      profiles: t.routerId
        ? t.routerProfiles.map((rp) => rp.profile)
        : t.profiles,
    }));

    return NextResponse.json(normalized, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    logError('Get templates error:', error);
    return NextResponse.json({ error: 'تعذر جلب قوالب الكروت' }, { status: 500 });
  }
}

// POST create new template (with per-router authorization check)
export async function POST(request: NextRequest) {
  try {
    const limited = await rateLimit(request, RateLimitPresets.strict);
    if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });
    const authCheck = await requirePermission('hotspot.manage');
    if (!authCheck.authorized) return authCheck.response;

    const operatorScope = await resolveSessionOperatorScope(authCheck.session);
    if (operatorScope.isDenied) {
      return NextResponse.json({ error: 'ليس لديك صلاحية إنشاء قوالب الكروت.' }, { status: 403 });
    }

    const body = await request.json();
    const rawRouterId =
      body && typeof body === 'object' && typeof (body as Record<string, unknown>).routerId === 'string'
        ? String((body as Record<string, unknown>).routerId).trim()
        : '';
    const targetRouterId = rawRouterId && rawRouterId !== 'all' && rawRouterId !== 'global' ? rawRouterId : null;

    if (!targetRouterId && !operatorScope.isGlobal) {
      return NextResponse.json(
        { error: 'إنشاء قوالب الكروت العامة متاح للمدير العام فقط. اختر راوتراً محدداً لإنشاء قالب خاص به.' },
        { status: 403 },
      );
    }
    if (targetRouterId && !canAccessRouter(operatorScope, targetRouterId)) {
      return NextResponse.json({ error: 'ليس لديك صلاحية إنشاء قالب لهذا الراوتر.' }, { status: 403 });
    }

    const template = await saveVoucherTemplate(prisma, body);
    return NextResponse.json(template, { status: 201 });
  } catch (error) {
    logError('Create template error:', error);
    const failure = voucherTemplateSaveFailure(error);
    return NextResponse.json({ error: failure.error, code: failure.code }, { status: failure.status });
  }
}
