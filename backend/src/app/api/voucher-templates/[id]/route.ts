import { getErrorCode } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { requirePermission } from '@/server/middleware/api-auth';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope';
import { canAccessRouter } from '@/server/auth/tenant-scope';
import { saveVoucherTemplate, voucherTemplateSaveFailure } from '@/lib/voucher-template-save';

// GET single template
export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const authCheck = await requirePermission('vouchers.view');
    if (!authCheck.authorized) return authCheck.response;

    const operatorScope = await resolveSessionOperatorScope(authCheck.session);
    if (operatorScope.isDenied) {
      return NextResponse.json({ error: 'ليس لديك صلاحية عرض قوالب الكروت.' }, { status: 403 });
    }

    const { id } = await context.params;
    const template = await prisma.voucherTemplate.findUnique({
      where: { id },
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
    });

    if (!template) {
      return NextResponse.json({ error: 'القالب غير موجود' }, { status: 404 });
    }

    if (template.routerId && !canAccessRouter(operatorScope, template.routerId)) {
      return NextResponse.json({ error: 'ليس لديك صلاحية عرض قالب هذا الراوتر.' }, { status: 403 });
    }

    return NextResponse.json(
      {
        ...template,
        profiles: template.routerId
          ? template.routerProfiles.map((rp) => rp.profile)
          : template.profiles,
      },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    logError('Get template error:', error);
    return NextResponse.json({ error: 'تعذر جلب القالب' }, { status: 500 });
  }
}

// PUT update template (supports per-router ownership, visualConfig, backgroundImage, default toggle, and profile links)
export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const limited = await rateLimit(request, RateLimitPresets.strict);
    if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });
    const authCheck = await requirePermission('hotspot.manage');
    if (!authCheck.authorized) return authCheck.response;

    const operatorScope = await resolveSessionOperatorScope(authCheck.session);
    if (operatorScope.isDenied) {
      return NextResponse.json({ error: 'ليس لديك صلاحية تعديل قوالب الكروت.' }, { status: 403 });
    }

    const { id } = await context.params;
    const existing = await prisma.voucherTemplate.findUnique({
      where: { id },
      select: { id: true, routerId: true },
    });
    if (!existing) {
      return NextResponse.json({ error: 'القالب غير موجود' }, { status: 404 });
    }

    const body = await request.json();
    const targetRouterId =
      body && typeof body === 'object' && typeof (body as Record<string, unknown>).routerId === 'string'
        ? String((body as Record<string, unknown>).routerId).trim() || null
        : existing.routerId;

    if (!existing.routerId && !operatorScope.isGlobal) {
      return NextResponse.json(
        { error: 'تعديل قوالب الكروت العامة متاح للمدير العام فقط لمنع التداخل بين الشبكات.' },
        { status: 403 },
      );
    }
    if (existing.routerId && !canAccessRouter(operatorScope, existing.routerId)) {
      return NextResponse.json({ error: 'ليس لديك صلاحية تعديل قالب هذا الراوتر.' }, { status: 403 });
    }
    if (!targetRouterId && !operatorScope.isGlobal) {
      return NextResponse.json(
        { error: 'تحويل القالب إلى قالب عام متاح للمدير العام فقط.' },
        { status: 403 },
      );
    }
    if (targetRouterId && !canAccessRouter(operatorScope, targetRouterId)) {
      return NextResponse.json({ error: 'ليس لديك صلاحية ربط القالب بهذا الراوتر.' }, { status: 403 });
    }

    const updated = await saveVoucherTemplate(prisma, body, id);
    return NextResponse.json(updated);
  } catch (error) {
    const failure = voucherTemplateSaveFailure(error);
    logError('Update template error:', failure.code);
    return NextResponse.json({ error: failure.error, code: failure.code }, { status: failure.status });
  }
}

// DELETE template (checks linked global & router-scoped profiles first; requires ?force=true to unlink & delete)
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const limited = await rateLimit(request, RateLimitPresets.strict);
    if (limited) return NextResponse.json({ error: 'طلبات كثيرة. حاول مرة أخرى بعد قليل.' }, { status: 429, headers: { 'Cache-Control': 'no-store' } });
    const authCheck = await requirePermission('vouchers.delete');
    if (!authCheck.authorized) return authCheck.response;

    const operatorScope = await resolveSessionOperatorScope(authCheck.session);
    if (operatorScope.isDenied) {
      return NextResponse.json({ error: 'ليس لديك صلاحية حذف قوالب الكروت.' }, { status: 403 });
    }

    const { id } = await context.params;
    const existing = await prisma.voucherTemplate.findUnique({
      where: { id },
      select: { id: true, routerId: true },
    });
    if (!existing) {
      return NextResponse.json({ error: 'القالب غير موجود' }, { status: 404 });
    }
    if (!existing.routerId && !operatorScope.isGlobal) {
      return NextResponse.json(
        { error: 'حذف قوالب الكروت العامة متاح للمدير العام فقط.' },
        { status: 403 },
      );
    }
    if (existing.routerId && !canAccessRouter(operatorScope, existing.routerId)) {
      return NextResponse.json({ error: 'ليس لديك صلاحية حذف قالب هذا الراوتر.' }, { status: 403 });
    }

    const force = request.nextUrl.searchParams.get('force') === 'true';

    const result = await prisma.$transaction(async (tx) => {
      const [linkedGlobal, linkedRouter] = await Promise.all([
        tx.hotspotProfile.findMany({
          where: { voucherTemplateId: id },
          select: { id: true, name: true },
        }),
        tx.routerProfileTemplate.findMany({
          where: { templateId: id },
          select: { profile: { select: { id: true, name: true } } },
        }),
      ]);

      const uniqueMap = new Map<string, { id: string; name: string }>();
      for (const p of linkedGlobal) uniqueMap.set(p.id, p);
      for (const r of linkedRouter) uniqueMap.set(r.profile.id, r.profile);
      const linkedProfiles = Array.from(uniqueMap.values());

      if (linkedProfiles.length > 0 && !force) {
        return { conflict: true as const, linkedProfiles };
      }

      if (linkedGlobal.length > 0 && force) {
        await tx.hotspotProfile.updateMany({
          where: { voucherTemplateId: id },
          data: { voucherTemplateId: null },
        });
      }
      if (linkedRouter.length > 0 && force) {
        await tx.routerProfileTemplate.deleteMany({
          where: { templateId: id },
        });
      }

      await tx.voucherTemplate.delete({ where: { id } });
      return { conflict: false as const };
    });

    if (result.conflict) {
      return NextResponse.json(
        {
          error: `لا يمكن حذف القالب لأنه مرتبط بـ ${result.linkedProfiles.length} باقة (${result.linkedProfiles.map((p) => p.name).join('، ')}). أعد ربط الباقات أو أكد الحذف.`,
          linkedProfiles: result.linkedProfiles,
        },
        { status: 409 },
      );
    }

    return NextResponse.json({ success: true });
  } catch (error: unknown) {
    logError('Delete template error:', error);
    if (getErrorCode(error) === 'P2025') {
      return NextResponse.json({ error: 'القالب غير موجود' }, { status: 404 });
    }
    return NextResponse.json({ error: 'تعذر حذف القالب' }, { status: 500 });
  }
}
