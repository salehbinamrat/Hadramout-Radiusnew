import { randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { authenticateStaff } from '@/server/auth/config';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import {
  active,
  authority,
  audit,
  deny,
  describe,
  enabled,
  id,
  newSession,
  scoped,
  type Channel,
  type Credential,
} from '@/server/owners/authority';
import { editDevice, removeDevice } from '@/server/owners/devices';
import { voucherRemoval } from '@/server/services/voucher-removal';
import { delegatedBalance, inventoryPage, transition } from '@/server/owners/vouchers';
import { summary, receipts } from '@/server/owners/summary';
import {
  split,
  options,
  batchHistory,
  previewRequest,
  issueRequest,
  issueReference,
  issue,
  review,
  printRequest, verifyFileAccess,
  pdf,
} from '@/server/owners/issuance';

const cookie = '__Host-hr-network';
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
const login = z
  .object({
    username: id.optional(),
    password: z.string().min(1).max(256).optional(),
    tfaToken: id.optional(),
    tfaCode: z.string().min(1).max(100).optional(),
    membership: id.optional(),
  })
  .strict();
const filter = z
  .object({
    networkId: id.optional(),
    routerId: id.optional(),
    alert: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    month: z.string().max(7).optional(),
    page: z.number().int().min(1).max(1000).optional(),
  })
  .strict();
function sessionResponse(token: string, channel: Channel, logout = false) {
  const res = NextResponse.json({ ok: true, ...(!logout && channel === 'app' ? { token } : {}) }, { headers });
  if (channel === 'web')
    res.cookies.set(cookie, token, {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      maxAge: logout ? 0 : 28800,
    });
  return res;
}
async function choices(userId: string, channel: Channel) {
  const now = new Date();
  const members = await prisma.managementMembership.findMany({
    where: { userId, active: true, organization: { active: true } },
    include: { organization: { select: { name: true } } },
  });
  return members.filter((m) => active(m, channel, now)).map((m) => ({ id: m.id, name: m.organization.name }));
}

// The portal uses the staff credential verifier, never issues an administrative
// NextAuth session and never reads the collector cookie.
export async function POST(req: NextRequest) {
  let cred: Credential | undefined;
  let initial: Awaited<ReturnType<typeof authority>> | undefined;
  let action = 'REQUEST';
  try {
    enabled();
    const channel = req.headers.get('x-hr-channel');
    if (
      (channel !== 'web' && channel !== 'app') ||
      !req.headers.get('content-type')?.startsWith('application/json')
    )
      deny();
    if (channel === 'app' && req.headers.has('origin')) deny();
    if (channel === 'web' && req.headers.get('sec-fetch-site') === 'cross-site') deny();
    const body = z
      .object({
        action: z.enum([
          'login',
          'logout',
          'switch',
          'read',
          'plans',
          'options',
          'preview',
          'issue',
          'previewSplit',
          'issueSplit',
          'removal',
          'stock', 'balance',
          'removeDevice', 'editDevice',
          'transition',
          'batches',
          'pdf', 'pdfAccess',
          'export',
        ]),
        data: z.unknown().optional(),
      })
      .strict()
      .parse(await (await import('@/lib/read-bounded-json')).readBoundedJson(req,9*1024*1024));
    action = body.action;
    if (action === 'login') {
      if (await rateLimit(req, RateLimitPresets.auth))
        return NextResponse.json({ error: 'حاول لاحقًا' }, { status: 429, headers });
      const args = login.parse(body.data);
      const user = await authenticateStaff(args, true);
      if (!user) deny();
      const memberships = await choices(user.id, channel);
      if (!memberships.length) deny();
      const membership = args.membership ?? memberships[0].id;
      if (!memberships.some((m) => m.id === membership)) deny();
      const token = await prisma.$transaction((db) => newSession(db, user.id, membership, channel), {
        isolationLevel: 'Serializable',
      });
      return sessionResponse(token, channel);
    }
    const token =
      channel === 'web'
        ? req.cookies.get(cookie)?.value
        : req.headers.get('authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1];
    if (!token) deny();
    cred = { channel, token };
    const credentials = cred;
    const ctx = await authority(prisma, credentials);
    initial=ctx;
    const m = ctx.member;
    if (action === 'logout' || action === 'switch') {
      const next = await prisma.$transaction(
        async (db) => {
          const current = await authority(db, credentials, true);
          await db.managementSession.update({
            where: { id: current.sessionId, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          await audit(db, m.userId, action === 'logout' ? 'LOGOUT' : 'SWITCH', m.organizationId, m, null, {
            channel,
          });
          return action === 'logout' ? '' : newSession(db, m.userId, id.parse(body.data), channel);
        },
        { isolationLevel: 'Serializable' },
      );
      return sessionResponse(next, channel, action === 'logout');
    }
    let result: unknown;
    let file: Response | undefined;
    switch (action) {
      case 'read':
        result = {
          ...(await summary(ctx, filter.parse(body.data ?? {}))),
          memberships: await choices(m.userId, channel),
        };
        break;
      case 'editDevice':
        result = await editDevice(credentials, body.data);
        break;
      case 'removeDevice':
        result = await removeDevice(credentials, body.data);
        break;
      case 'removal':
        result = await voucherRemoval(prisma, {manager:credentials}, body.data);
        break;
      case 'balance':
        result = await delegatedBalance(ctx,body.data);
        break;
      case 'stock':
        result = await inventoryPage(ctx,body.data);
        break;
      case 'transition':
        result = await transition(ctx,credentials,body.data);
        break;
      case 'batches':
        result = await batchHistory(ctx, body.data);
        break;
      case 'plans':
        if((body.data as {op?:unknown}|undefined)?.op==='preview_pdf'){
          file=await (await import('@/server/owners/plan-preview')).previewEdition({credential:credentials},body.data);
          break;
        }
        result=await (await import('@/server/owners/plans')).managePlans({credential:credentials},body.data);
        break;
      case 'options':
        result = await options(ctx);
        break;
      case 'preview': {
        const input = previewRequest.parse(body.data);
        const staged = await review(prisma, ctx, input.intent, input.profileId, input.total,input.pointId);
        result = {...staged, ...issueReference(ctx, false), stockOnlyRequired:input.total>2000,
          label:staged.summary+(input.total>2000?' · مخزون فقط، الطباعة المفوضة حتى 2000 كرت':'')};
        break;
      }
      case 'previewSplit':
      case 'issueSplit':
        result = await split(ctx, credentials, body.data, action === 'issueSplit');
        break;
      case 'issue':
        result = await issue(ctx, credentials, issueRequest.parse(body.data));
        break;
      case 'pdfAccess':
        result = await verifyFileAccess(credentials, body.data);
        break;
      case 'pdf': {
        const deliveryId = randomUUID();
        const bytes = await pdf(ctx, credentials, printRequest.parse(body.data),deliveryId);
        file = new Response(new Uint8Array(bytes), {
          headers: {
            ...headers,
            'Content-Type': 'application/pdf',
            'X-Content-Type-Options': 'nosniff',
            'X-Print-Delivery': deliveryId,
            'Content-Disposition': 'inline; filename="cards.pdf"',
          },
        });
        break;
      }
      case 'export': {
        const f = filter.parse(body.data ?? {});
        const allowed = scoped(ctx, 'reports.csv').allowedRouterIds!;
        const ids = describe(ctx)
          .routers.filter(
            (r) =>
              allowed.includes(r.id) &&
              ctx.rights.get('finance.receipts')?.includes(r.id) &&
              (!f.routerId || r.id === f.routerId) &&
              (!f.networkId || r.networkId === f.networkId),
          )
          .map((r) => r.id);
        const data = await receipts(ctx, ids, f.month);
        const safe = (v: string) =>
          '"' +
          v
            .replace(/[\r\n]/g, ' ')
            .replace(/^\s*[+=@-]/, "'$&")
            .replaceAll('"', '""') +
          '"';
        const csv = [
          'الفترة,الشبكة,الراوتر,المقبوضات,العملة',
          ...data.sites.map((r) =>
            [data.period, safe(r.network), safe(r.name), r.amount, data.currency].join(','),
          ),
        ].join('\r\n');
        await prisma.$transaction(async tx => {
          const current = await authority(tx, credentials, true);
          scoped(current, 'reports.csv', ids);
          scoped(current, 'finance.receipts', ids);
          if (JSON.stringify(describe(current)) !== JSON.stringify(describe(ctx))) deny();
          await audit(tx, m.userId, 'RECEIPTS_CSV', m.organizationId, m, null, { channel, month: data.period });
        }, { isolationLevel: 'Serializable' });
        file = new Response('\ufeff' + csv, {
          headers: {
            ...headers,
            'Content-Type': 'text/csv;charset=utf-8',
            'Content-Disposition': 'attachment; filename="receipts.csv"',
          },
        });
        break;
      }
      default:
        deny();
    }
    const latest = await authority(prisma, credentials);
    if (JSON.stringify(describe(latest)) !== JSON.stringify(describe(ctx))) deny();
    return file ?? NextResponse.json(result, { headers });
  } catch (e) {
    if (cred) {
      const ctx = await authority(prisma, cred).catch(() => null);
      if (ctx)
        await audit(prisma, ctx.member.userId, 'DENIED', ctx.member.organizationId, ctx.member, null, {
          action,
        }).catch(() => null);
      // Retain only server-derived identifiers for an interrupted operation.
      // Never use the previous context to authorize work or return a payload.
      else if (initial && ['pdf','export','removeDevice','editDevice','issue','issueSplit','transition','removal'].includes(action)) {
        const prior=initial.member;
        await audit(prisma, prior.userId, 'OPERATION_INTERRUPTED', prior.organizationId, prior, null, {
          action, channel:initial.channel, session:initial.sessionId,
        }).catch(()=>null);
      }
    }
    const auth = action === 'login';
    const invalid = e instanceof z.ZodError;
    const refused =
      e instanceof Error && (e.message === 'MANAGEMENT_DENIED' || ('code' in e && e.code === 'VALIDATION'));
    const status = auth ? 401 : invalid ? 400 : refused ? 403 : 503;
    return NextResponse.json(
      {
        error: auth
          ? 'تعذّر تسجيل الدخول. راجع البيانات وتفويض القناة.'
          : status === 503
            ? 'الخدمة غير متاحة حاليًا. أعد المحاولة.'
            : 'العملية غير متاحة. راجع العضوية والصلاحيات.',
      },
      { status, headers },
    );
  }
}
