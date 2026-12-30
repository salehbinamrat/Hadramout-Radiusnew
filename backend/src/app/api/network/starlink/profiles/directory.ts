import { NextRequest, NextResponse } from 'next/server'
import { createHash } from 'node:crypto'
import { Prisma, type starlinkProfile } from '@prisma/client'
import { z } from 'zod'
import { prisma as db } from '@/server/db/client'
import { requirePermission } from '@/server/middleware/api-auth'
import { getUserPermissions } from '@/server/auth/permissions'
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope'
import type { OperatorScope } from '@/server/auth/tenant-scope'
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit'
import { buildStarlinkWhatsAppUrl, profileNeedsUpdate, starlinkBillingTotals } from '@/lib/network/starlink-profile-parser'
import { acc, currency, money, fetchStarlinkEnterpriseBilling } from '@/server/services/network/starlink-sync'

const reply = (data: object, status = 200) =>
  NextResponse.json(
    { success: status < 400, ...data },
    { status, headers: { 'Cache-Control': 'private, no-store' } },
  )
const hash = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
class Refusal extends Error {}
function requireThat(v: unknown, message = 'لا توجد صلاحية أو تغير السجل'): asserts v {
  if (!v) throw new Refusal(message)
}
const text = (n: number) =>
  z
    .string()
    .trim()
    .max(n)
    .regex(/^[^\p{Cc}\p{Cf}]*$/u)
const optional = (n: number) =>
  text(n)
    .nullish()
    .transform((v) => v || null)
const basic = z.strictObject({
  name: text(150).min(1),
  phone: z
    .string()
    .trim()
    .max(40)
    .regex(/^[+0-9 ()-]*$/)
    .nullish()
    .transform((v) => v || null),
  region: optional(100),
  notes: optional(1000),
})
const version = z.iso.datetime()
const installation = z.string().regex(/^[a-f0-9]{64}$/)
const invoice = z.strictObject({
  amount: money,
  currency,
  due: z.iso.date().nullable(),
  reference: text(80).optional(),
})
const command = z.discriminatedUnion('action', [
  basic.extend({
    action: z.literal('update'),
    version,
    kit: optional(64),
    serviceLine: optional(100),
    subscription: optional(100),
  }),
  z.strictObject({ action: z.literal('billing'), version, number: acc, confirmed: z.literal(true), invoice }),
  z.strictObject({
    action: z.literal('link'),
    version,
    number: acc,
    confirmed: z.literal(true),
    join: z.boolean().optional(),
  }),
  z.strictObject({ action: z.enum(['archive', 'restore', 'unlink', 'sync_enterprise']), version }),
  z.strictObject({ action: z.literal('open'), installation, version, clearing: z.boolean().optional() }),
  z.strictObject({
    action: z.enum(['clear', 'expired', 'confirm']),
    installation,
    profile: z.uuid(),
    number: acc.optional(),
  }),
])
export function tenantKey(s: OperatorScope) {
  requireThat(!s.isDenied)
  return hash(
    s.isGlobal
      ? ['installation']
      : ['operator', s.userId, s.allowedAreaId, [...(s.allowedRouterIds ?? [])].sort()],
  )
}
const day = 86400000
export function payment(due: Date | null, amount: number | null, now = Date.now()) {
  const days = due == null ? null : Math.floor(+due / day) - Math.floor((now + 10800000) / day)
  const status =
    amount == null
      ? 'UNKNOWN'
      : amount === 0
        ? 'PAID'
        : days == null
          ? 'UNKNOWN'
          : days < 0
            ? 'OVERDUE'
            : days === 0
              ? 'TODAY'
              : days <= 7
                ? 'SOON'
                : 'DUE'
  return { days, status }
}
type Row = starlinkProfile & { account: { number: string | null } | null }
function present(p: Row, session?: { state: string; verifiedAt: Date | null }) {
  const number = p.account?.number
  const masked = number ? 'ACC-••••' + number.slice(-4) : null
  const balanceDue = p.source && number && p.balanceDue != null ? Number(p.balanceDue) : null
  const dueDate = p.source && number ? p.dueDate : null
  const { status, days } = payment(dueDate, balanceDue)
  const sessionState =
    !p.accountId || !number
      ? 'UNBOUND'
      : session?.verifiedAt && profileNeedsUpdate(session.verifiedAt)
        ? 'VERIFY'
        : (session?.state ?? 'SIGNED_OUT')
  return {
    id: p.id,
    name: p.name,
    phone: p.phone,
    region: p.region,
    notes: p.notes,
    kit: p.kit,
    terminalId: p.terminalId,
    serviceLine: p.serviceLine,
    subscription: p.subscription,
    servicePlan: p.servicePlan,
    accountNumber: masked,
    group: number ? hash(p.accountId) : null,
    archived: !!p.archivedAt,
    version: p.updatedAt,
    billingStatus: status,
    days,
    balanceDue,
    dueDate,
    currency: p.currency,
    invoices: p.source ? p.invoices : null,
    source: p.source,
    sessionState,
    syncFailed: p.syncFailed,
    enterprise: p.syncMode === 'ENTERPRISE_API' && !!p.enterpriseClientId,
    lastSyncedAt: p.lastSyncedAt,
    needsUpdate: p.syncFailed || !p.source || profileNeedsUpdate(p.lastSyncedAt),
    whatsapp: buildStarlinkWhatsAppUrl({
      name: p.name,
      phone: p.phone,
      accountNumber: masked,
      balanceDue,
      dueDate,
      currency: p.currency,
    }),
  }
}
const include = { account: { select: { number: true } } } as const
const mismatch = 'رقم ACC مختلف عن الحساب المرتبط. أُوقف التحديث.'
const reset = {
  source: null,
  invoices: Prisma.DbNull,
  lastSyncedAt: null,
  balanceDue: null,
  dueDate: null,
  billingStatus: 'UNKNOWN',
  syncFailed: false,
}
export async function directory(req: NextRequest, id?: string) {
  try {
    const auth = await requirePermission('starlink.view')
    if (!auth.authorized) return auth.response
    const scope = await resolveSessionOperatorScope(auth.session)
    const tenant = tenantKey(scope)
    const owner = auth.userId
    requireThat(scope.userId === owner)
    const permissions = await getUserPermissions(owner)
    const grants = ['view', 'create', 'open', 'edit', 'delete'].filter((k) =>
      permissions.includes('starlink.' + k),
    )
    const allow = (key: string) => requireThat(grants.includes(key))
    allow('view')
    if (await rateLimit(req, RateLimitPresets.moderate))
      return reply({ error: 'طلبات كثيرة، أعد المحاولة لاحقًا' }, 429)
    const where: Prisma.starlinkProfileWhereInput = scope.isGlobal ? {} : { tenant, createdBy: owner }
    const log = (tx: Prisma.TransactionClient, action: string, key: string) =>
      tx.activityLog.create({
        data: {
          userId: owner,
          username: scope.username,
          userRole: scope.role,
          action: 'STARLINK_' + action.toUpperCase(),
          module: 'starlink',
          description: 'إدارة جهاز ستارلينك',
          metadata: JSON.stringify({ id: key }),
        },
      })
    if (req.method === 'GET') {
      const q = text(100).parse(req.nextUrl.searchParams.get('q') ?? '')
      const rows = await db.starlinkProfile.findMany({
        where: {
          ...where,
          id,
          ...(q
            ? {
                OR: [
                  { name: { contains: q } },
                  { phone: { contains: q } },
                  { region: { contains: q } },
                  { kit: { contains: q } },
                  { serviceLine: { contains: q } },
                  { subscription: { contains: q } },
                  { account: { number: { contains: q } } },
                ],
              }
            : {}),
        },
        include,
        orderBy: { createdAt: 'desc' },
        omit: { encryptedSessionToken: true },
      })
      const client = req.headers.get('x-starlink-installation')
      const profiles = client
        ? await db.starlinkBrowser.findMany({
            where: {
              operatorId: owner,
              installation: hash(installation.parse(client)),
              accountId: { in: rows.flatMap((r) => (r.accountId ? [r.accountId] : [])) },
            },
            select: { accountId: true, state: true, verifiedAt: true },
          })
        : []
      const byAccount = new Map(profiles.map((p) => [p.accountId, p]))
      const items = rows.map((r) =>
        present({ ...r, encryptedSessionToken: null }, byAccount.get(r.accountId ?? '')),
      )
      if (id) return items.length ? reply({ profile: items[0] }) : reply({ error: 'الجهاز غير متاح' }, 404)
      return reply({ profiles: items, grants, billingTotals: starlinkBillingTotals(items) })
    }
    const native =
      !req.headers.has('origin') &&
      !req.headers.has('sec-fetch-site') &&
      req.headers.get('x-hadramout-client') === 'admin-app'
    requireThat(native || req.headers.get('sec-fetch-site') === 'same-origin')
    if (req.method !== 'DELETE')
      requireThat(
        req.headers.get('content-type')?.split(';')[0] === 'application/json' &&
          Number(req.headers.get('content-length')) <= 16384,
      )
    const body = req.method === 'DELETE' ? null : await req.json().catch(() => null)
    if (!id) {
      allow('create')
      const data = basic.parse(body)
      return await db.$transaction(async (tx) => {
        const row = await tx.starlinkProfile.create({
          data: { ...data, tenant, createdBy: owner, account: { create: { tenant } } },
          include,
        })
        await log(tx, 'create', row.id)
        return reply({ profile: present(row) }, 201)
      })
    }
    const op =
      req.method === 'DELETE'
        ? { action: 'delete' as const, version: version.parse(req.headers.get('if-match')) }
        : command.parse(body)
    const portal = ['open', 'confirm', 'clear', 'expired'].includes(op.action)
    allow(op.action === 'delete' ? 'delete' : portal ? 'open' : 'edit')
    if (portal) requireThat(native, 'العزل متاح في تطبيق الإدارة المدعوم فقط')
    const selected = { ...where, id }
    const checkIdentity = async (tx: Prisma.TransactionClient, accountId: string) => {
      const blocked = await tx.starlinkBrowser.findFirst({
        where: { accountId, operatorId: owner, state: 'MISMATCH' },
        select: { id: true },
      })
      requireThat(!blocked, mismatch)
    }
    if (op.action === 'sync_enterprise') {
      const row = await db.starlinkProfile.findFirst({ where: selected, include })
      requireThat(
        row &&
          !row.archivedAt &&
          row.syncMode === 'ENTERPRISE_API' &&
          row.accountId &&
          row.account?.number &&
          row.enterpriseClientId &&
          row.encryptedSessionToken,
        'التحديث اليدوي مطلوب',
      )
      const accountId = row.accountId
      const cohort = { ...where, accountId, archivedAt: null, syncMode: 'ENTERPRISE_API' }
      // One billing response belongs to this verified ACC. Claim only authorized, opted-in devices.
      const syncLease = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM starlink_accounts WHERE id=${accountId} FOR UPDATE`
        await checkIdentity(tx, accountId)
        const now = new Date()
        const rows = await tx.starlinkProfile.findMany({
          where: cohort,
          select: { id: true, updatedAt: true, syncLease: true },
        })
        requireThat(
          rows.some((r) => r.id === id && r.updatedAt.toISOString() === op.version) &&
            rows.every((r) => !r.syncLease || r.syncLease < now),
          'يوجد تحديث آخر أو تغير السجل',
        )
        const lease = new Date(+now + 45000)
        const claimed = await tx.starlinkProfile.updateMany({
          where: { ...cohort, OR: rows.map(({ id, updatedAt }) => ({ id, updatedAt })) },
          data: { syncLease: lease },
        })
        requireThat(claimed.count === rows.length, 'تغيرت بيانات الحساب')
        return lease
      })
      try {
        const r = await fetchStarlinkEnterpriseBilling(
          row.account.number,
          row.enterpriseClientId,
          row.encryptedSessionToken,
        )
        const live = await resolveSessionOperatorScope(auth.session)
        requireThat(tenantKey(live) === tenant && (await getUserPermissions(owner)).includes('starlink.edit'))
        await db.$transaction(async (tx) => {
          await checkIdentity(tx, accountId)
          const saved = await tx.starlinkProfile.updateMany({
            where: { ...cohort, syncLease },
            data: {
              ...r,
              source: 'ENTERPRISE',
              lastSyncedAt: new Date(),
              syncFailed: false,
              syncLease: null,
            },
          })
          requireThat(saved.count)
          await log(tx, 'sync', id)
        })
        return reply({})
      } catch {
        await db.$transaction(async (tx) => {
          await tx.starlinkProfile.updateMany({
            where: { ...cohort, syncLease },
            data: { syncFailed: true, syncLease: null },
          })
          await log(tx, 'sync_failed', id)
        })
        return reply({ error: 'تعذر التحقق من الحساب والفاتورة الرسمية. راجع ACC أو حدّث يدويًا.' }, 409)
      }
    }
    return await db.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM starlink_profiles WHERE id=${id} FOR UPDATE`
        const row = await tx.starlinkProfile.findFirst({ where: selected, include })
        requireThat(row && (!row.archivedAt || op.action === 'restore' || op.action === 'delete'))
        if ('version' in op)
          requireThat(row.updatedAt.toISOString() === op.version, 'تغير السجل. حدّث القائمة.')
        requireThat(!row.syncLease || row.syncLease < new Date(), 'المزامنة جارية')
        const current = row.account?.number
        const accountTenant = row.tenant ?? tenant
        const update = async (data: Prisma.starlinkProfileUncheckedUpdateInput) =>
          tx.starlinkProfile.update({ where: { id }, data })
        await log(tx, op.action, id)
        if ('installation' in op) {
          let accountId = row.accountId
          let version = row.updatedAt
          if (!accountId) {
            requireThat(op.action === 'open')
            accountId = (await tx.starlinkAccount.create({ data: { tenant: accountTenant } })).id
            version = (await update({ accountId, tenant: accountTenant })).updatedAt
          }
          const key = { accountId, operatorId: owner, installation: hash(op.installation) }
          const unique = { accountId_operatorId_installation: key }
          if (op.action === 'open') {
            const session = await tx.starlinkBrowser.upsert({ where: unique, create: key, update: {} })
            requireThat(op.clearing || session.state !== 'MISMATCH', mismatch)
            return reply({ profile: session.id, version, masked: present(row).accountNumber })
          }
          const s = await tx.starlinkBrowser.findUnique({ where: unique })
          requireThat(s && s.id === op.profile)
          if (op.action === 'clear') {
            await tx.starlinkBrowser.delete({ where: unique })
            return reply({})
          }
          requireThat(s.state !== 'MISMATCH', mismatch)
          const matches = op.action === 'confirm' && !!current && current === op.number
          const expired = op.action === 'expired'
          await tx.starlinkBrowser.update({
            where: unique,
            data: {
              verifiedAt: matches ? new Date() : null,
              state: matches ? 'CONFIRMED' : expired ? 'EXPIRED' : 'MISMATCH',
            },
          })
          return !matches && !expired ? reply({ error: mismatch }, 409) : reply({})
        }
        if (op.action === 'delete') {
          await tx.starlinkProfile.delete({ where: { id } })
          if (row.accountId)
            await tx.starlinkAccount.deleteMany({ where: { id: row.accountId, devices: { none: {} } } })
        } else if (op.action === 'archive' || op.action === 'restore')
          await update({ archivedAt: op.action === 'archive' ? new Date() : null })
        else if (op.action === 'update') {
          const { name, phone, region, notes, kit, serviceLine, subscription } = op
          await update({ name, phone, region, notes, kit, serviceLine, subscription })
        } else if (op.action === 'unlink') {
          requireThat(row.syncMode !== 'ENTERPRISE_API', 'افصل التفويض المؤسسي أولاً')
          await update({
            ...reset,
            accountNumber: null,
            accountId: (await tx.starlinkAccount.create({ data: { tenant: accountTenant } })).id,
          })
          if (row.accountId)
            await tx.starlinkAccount.deleteMany({ where: { id: row.accountId, devices: { none: {} } } })
        } else if (op.action === 'link') {
          requireThat(!current || current === op.number, mismatch)
          if (!current) {
            const found = await tx.starlinkAccount.findUnique({
              where: { tenant_number: { tenant: accountTenant, number: op.number } },
            })
            if (found && !op.join) return reply({ join: true })
            const accountId =
              found?.id ??
              (row.accountId
                ? (
                    await tx.starlinkAccount.update({
                      where: { id: row.accountId, number: null },
                      data: { number: op.number },
                    })
                  ).id
                : (await tx.starlinkAccount.create({ data: { tenant: accountTenant, number: op.number } }))
                    .id)
            await update({ accountId, tenant: accountTenant, accountNumber: op.number })
            if (found && row.accountId)
              await tx.starlinkAccount.deleteMany({ where: { id: row.accountId, devices: { none: {} } } })
          }
        } else if (op.action === 'billing') {
          requireThat(row.accountId && current && current === op.number, mismatch)
          await checkIdentity(tx, row.accountId)
          const { amount, currency, due } = op.invoice
          await update({
            invoices: [op.invoice],
            balanceDue: amount,
            currency,
            dueDate: due ? new Date(due) : null,
            source: 'MANUAL',
            billingStatus: payment(due ? new Date(due) : null, amount).status,
            syncFailed: false,
            lastSyncedAt: new Date(),
          })
        }
        return reply({})
      },
      { isolationLevel: 'Serializable' },
    )
  } catch (e) {
    if (e instanceof Refusal) return reply({ error: e.message }, 409)
    if (e instanceof z.ZodError) return reply({ error: 'راجع الحقول ورقم ACC والعملة وتاريخ الاستحقاق' }, 400)
    if ((e as { code?: string }).code === 'P2002')
      return reply({ error: 'الجهاز أو الحساب مسجل. أعد تحميل القائمة.' }, 409)
    return reply({ error: 'تعذر إتمام الطلب بأمان' }, 503)
  }
}
