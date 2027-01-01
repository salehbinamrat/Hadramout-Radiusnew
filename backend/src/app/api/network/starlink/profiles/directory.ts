import { documentAction, DocumentError } from './documents'
import { NextRequest, NextResponse } from 'next/server'
import { createHash, randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { z } from 'zod'
import { prisma as db } from '@/server/db/client'
import { requirePermission } from '@/server/middleware/api-auth'
import { getUserPermissions } from '@/server/auth/permissions'
import { resolveSessionOperatorScope } from '@/server/auth/resolve-operator-scope'
import type { OperatorScope } from '@/server/auth/tenant-scope'
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit'
import { profileNeedsUpdate } from '@/lib/network/starlink-profile-parser'
import {
  BillingError,
  acc,
  currency,
  money,
  fetchStarlinkEnterpriseBilling,
} from '@/server/services/network/starlink-sync'

import { payment, accountAmounts, recordBills, summarize } from '@/server/services/network/starlink-ledger'
import { current as currentDish, requireLinked, LinkError } from '@/server/services/starlink-links'
export { payment }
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
  z.strictObject({
    action: z.literal('import'),
    version,
    number: acc,
    confirmed: z.literal(true),
    records: z
      .array(invoice.extend({ reference: z.string().regex(/^[a-zA-Z0-9._/-]{1,80}$/) }))
      .min(1)
      .max(50),
  }),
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
  z.strictObject({ action: z.enum(['archive', 'restore', 'unlink', 'revoke']), version }),
  z.strictObject({ action: z.literal('sync_enterprise'), version, task: z.uuid().optional() }),
  z.strictObject({ action: z.literal('dish'), version, terminalId: text(64).min(1), updatedAt: version }),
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
const include = {
  account: {
    select: {
      number: true,
      tenant: true,
      balances: true,
      verifiedAt: true,
      attemptedAt: true,
      failure: true,
    },
  },
} as const
type Row = Prisma.starlinkProfileGetPayload<{ include: typeof include }>
const jobSelect = { id: true, profileId: true, version: true, state: true, batch: true } as const
const queue = z.strictObject({
  action: z.literal('queue'),
  targets: z
    .array(
      z.strictObject({
        id: text(64).min(1),
        version,
      }),
    )
    .min(1)
    .max(100),
})
function present(p: Row, session?: { state: string; verifiedAt: Date | null }) {
  const number = p.account?.tenant === p.tenant ? p.account?.number : null
  const masked = number ? 'ACC-••••' + number.slice(-4) : null
  const balances = number ? accountAmounts(p.account?.balances) : []
  const verified = balances.length > 0 && !!p.account?.verifiedAt
  const single = balances.length === 1 ? balances[0] : undefined
  const balanceDue = verified
    ? (single?.dueAmount ?? null)
    : p.source && number && p.balanceDue != null
      ? Number(p.balanceDue)
      : null
  const dueDate = verified
    ? single?.due
      ? new Date(single.due)
      : null
    : p.source && number
      ? p.dueDate
      : null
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
    currency: verified ? (single?.currency ?? '') : p.currency,
    invoices: p.source && (!verified || p.source === 'ENTERPRISE') ? p.invoices : null,
    source: verified ? 'ENTERPRISE' : p.source,
    sessionState,
    syncFailed: p.syncFailed || !!p.account?.failure,
    failure: p.account?.failure,
    lastAttemptAt: p.account?.attemptedAt,
    verifiedAt: p.account?.verifiedAt,
    balances,

    enterprise: p.syncMode === 'ENTERPRISE_API' && !!p.enterpriseClientId,
    lastSyncedAt: verified ? (p.account?.verifiedAt ?? null) : p.lastSyncedAt,
    needsUpdate: p.syncFailed || !!p.account?.failure || profileNeedsUpdate(p.account?.verifiedAt ?? null),
    whatsapp: null /* Claims are prepared per invoice, never per device. */,
  }
}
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
async function boundedBody(req: NextRequest, limit: number) {
  const reader = req.body?.getReader()
  requireThat(reader)
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      requireThat(total <= limit)
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Refusal('راجع حجم الطلب وصيغته')
  } finally {
    await reader.cancel().catch(() => {})
  }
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
    const taskScope = { operatorId: owner, tenant }
    const activeTasks = {
      ...taskScope,
      state: { in: ['PENDING', 'RUNNING'] },
      createdAt: { gt: new Date(Date.now() - 86400000) },
    }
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
      const groups = new Map<string, typeof rows>()
      for (const row of rows)
        if (row.accountId && row.account?.number && row.account.tenant === row.tenant && !row.archivedAt) {
          const group = groups.get(row.accountId) ?? []
          group.push(row)
          groups.set(row.accountId, group)
        }
      const ids = [...groups.keys()]
      const [jobs, history, flagged, contacts] = await Promise.all([
        grants.includes('edit')
          ? db.starlinkTask.findMany({
              where: { ...activeTasks, profileId: { in: rows.map((r) => r.id) } },
              select: jobSelect,
              orderBy: { createdAt: 'asc' },
            })
          : [],
        db.starlinkBill.findMany({
          where: { accountId: { in: ids } },
          include: {
            attachments: { select: { id: true } },
            events: {
              where: { kind: { in: ['PROVIDER_NOTE', 'CUSTOMER_NOTE'] } },
              select: { kind: true, data: true, createdAt: true },
            },
          },
          orderBy: { updatedAt: 'desc' },
          take: 100,
        }),
        db.starlinkBill.findMany({
          where: { accountId: { in: ids }, review: true },
          select: { accountId: true },
          distinct: ['accountId'],
        }),
        db.starlinkProfile.findMany({
          where: { ...where, accountId: { in: ids }, archivedAt: null },
          select: { accountId: true, phone: true, invoices: true, source: true, lastSyncedAt: true },
        }),
      ])
      const byKey = new Map<string, typeof contacts>()
      for (const contact of contacts) {
        if (!contact.accountId) continue
        const peers = byKey.get(contact.accountId) ?? []
        peers.push(contact)
        byKey.set(contact.accountId, peers)
      }
      const reviewKeys = new Set(flagged.map((f) => f.accountId))
      const confirmed = summarize(
        [...groups].map(([key, devices]) => {
          const a = devices[0].account!
          const cohort = byKey.get(key) ?? []
          return {
            group: hash(key),
            ...a,
            review: reviewKeys.has(key),
            invoices: cohort.find(
              (p) => p.source === 'ENTERPRISE' && p.lastSyncedAt?.getTime() === a.verifiedAt?.getTime(),
            )?.invoices,
            payers: cohort.flatMap((p) => (p.phone ? [p.phone.replace(/\D/g, '')] : [])),
          }
        }),
      )
      const assignments = await db.starlinkAssignment.findMany({
        where: {
          OR: [{ employee: owner }, ...(scope.isGlobal ? [{ grantedBy: owner }] : [])],
          expiresAt: { gt: new Date() },
          revokedAt: null,
        },
        select: { id: true, employee: true, expiresAt: true },
        take: 100,
      })
      return reply({
        profiles: items,
        grants,
        jobs,
        confirmed,
        assignAccess: scope.isGlobal,
        assignments: assignments.map(({ id, employee, expiresAt }) => ({
          id,
          incoming: employee === owner,
          expiresAt,
        })),
        dishAccess: permissions.includes('network.view') && permissions.includes('network.edit'),
        history: history.map(({ accountId, ...bill }) => ({
          ...bill,
          current: bill.origin === 'LEGACY' ? {} : bill.current,
          group: hash(accountId),
        })),
        // Older clients also receive only fresh source balances.
        billingTotals: { minorUnits: confirmed.minorUnits, review: confirmed.review },
      })
    }
    const native =
      !req.headers.has('origin') &&
      !req.headers.has('sec-fetch-site') &&
      req.headers.get('x-hadramout-client') === 'admin-app'
    requireThat(native || req.headers.get('sec-fetch-site') === 'same-origin')
    const documentUpload = !id && req.headers.get('x-starlink-document') === 'redacted'
    const limit = documentUpload ? 705000 : 16384
    if (req.method !== 'DELETE')
      requireThat(
        req.headers.get('content-type')?.split(';')[0] === 'application/json' &&
          Number(req.headers.get('content-length')) <= limit,
      )
    if (documentUpload) allow('edit')
    const body = req.method === 'DELETE' ? null : await boundedBody(req, limit)
    if (documentUpload) requireThat(body.action === 'attach')
    if (!id && ['assign', 'withdraw', 'assigned', 'entry', 'attach', 'download'].includes(body?.action)) {
      if (body.action !== 'assigned') allow('edit')
      return reply(
        await db.$transaction((tx) => documentAction(tx, body, owner, tenant, scope.isGlobal, where, log), {
          isolationLevel: 'Serializable',
        }),
      )
    }
    if (!id && body?.action === 'cancel') {
      allow('edit')
      const { batch } = z.strictObject({ action: z.literal('cancel'), batch: z.uuid() }).parse(body)
      await db.$transaction(async (tx) => {
        await tx.starlinkTask.updateMany({ where: { ...activeTasks, batch }, data: { state: 'CANCELLED' } })
        await log(tx, 'cancel', batch)
      })
      return reply({})
    }
    if (!id && body?.action === 'queue') {
      allow('edit')
      const { targets } = queue.parse(body)
      const batch = randomUUID()
      return await db.$transaction(
        async (tx) => {
          const rows = await tx.starlinkProfile.findMany({
            omit: { encryptedSessionToken: true },
            where: {
              ...where,
              id: { in: targets.map((t) => t.id) },
              archivedAt: null,
              syncMode: 'ENTERPRISE_API',
              enterpriseClientId: { not: null },
              encryptedSessionToken: { not: null },
            },
            include,
          })
          requireThat(
            rows.length === targets.length &&
              rows.every(
                (row) =>
                  row.account?.number &&
                  row.tenant === row.account.tenant &&
                  targets.some((t) => t.id === row.id && t.version === row.updatedAt.toISOString()),
              ),
            'تغير نطاق الحسابات، حدّث القائمة',
          )
          const tasks = [...new Map(rows.map((r) => [r.accountId!, r])).values()].map((r) => ({
            ...taskScope,
            batch,
            accountId: r.accountId!,
            profileId: r.id,
            version: r.updatedAt,
            state: 'PENDING',
          }))
          requireThat(!(await tx.starlinkTask.count({ where: activeTasks })), 'استأنف الدفعة السابقة أولًا')
          await tx.starlinkTask.createMany({ data: tasks })
          await log(tx, 'queue', batch)
          return reply({
            jobs: await tx.starlinkTask.findMany({ where: { ...taskScope, batch }, select: jobSelect }),
          })
        },
        { isolationLevel: 'Serializable' },
      )
    }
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
          row.account.tenant === row.tenant &&
          row.enterpriseClientId &&
          row.encryptedSessionToken,
        'التحديث اليدوي مطلوب',
      )
      const accountId = row.accountId
      const task = { ...activeTasks, id: op.task, profileId: id, accountId, version: new Date(op.version) }
      const cohort = { ...where, tenant: row.tenant, accountId, archivedAt: null, syncMode: 'ENTERPRISE_API' }
      // One billing response belongs to this verified ACC. Claim only authorized, opted-in devices.
      const { syncLease, size, started } = await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM starlink_accounts WHERE id=${accountId} FOR UPDATE`
        const now = new Date()
        if (op.task) {
          await tx.$queryRaw`SELECT id FROM starlink_tasks WHERE operatorId=${owner} AND tenant=${tenant} AND state IN ('PENDING','RUNNING') ORDER BY id FOR UPDATE`
          requireThat(await tx.starlinkTask.findFirst({ where: task }), 'انتهت المهمة أو تغير نطاقها')
          requireThat(
            !(await tx.starlinkTask.findFirst({
              where: {
                ...taskScope,
                id: { not: op.task },
                state: 'RUNNING',
                updatedAt: { gt: new Date(+now - 45000) },
              },
            })),
            'توجد مهمة قيد التنفيذ',
          )
        }
        requireThat(!row.account?.verifiedAt || row.account.verifiedAt <= now)
        requireThat(
          row.account?.failure !== 'RATE' ||
            !row.account.attemptedAt ||
            +now - +row.account.attemptedAt >= 60000,
          'انتظر قبل إعادة محاولة الحساب المحدود',
        )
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
          data: { syncLease: lease, updatedAt: now },
        })
        requireThat(claimed.count === rows.length, 'تغيرت بيانات الحساب')
        if (op.task)
          requireThat(
            (await tx.starlinkTask.updateMany({ where: task, data: { state: 'RUNNING', version: now } }))
              .count === 1,
          )
        await tx.starlinkAccount.update({
          where: { id: accountId },
          data: { attemptedAt: now, failure: 'RUNNING' },
        })
        return { syncLease: lease, size: rows.length, started: now }
      })
      try {
        await checkIdentity(db, accountId)
        const r = await fetchStarlinkEnterpriseBilling(
          row.account.number,
          row.enterpriseClientId,
          row.encryptedSessionToken,
        )
        const live = await resolveSessionOperatorScope(auth.session)
        const fresh = await getUserPermissions(owner)
        requireThat(
          live.userId === owner &&
            tenantKey(live) === tenant &&
            fresh.includes('starlink.view') &&
            fresh.includes('starlink.edit'),
        )
        await db.$transaction(async (tx) => {
          await checkIdentity(tx, accountId)
          const verifiedAt = new Date()
          requireThat(verifiedAt < syncLease && verifiedAt >= started)
          await tx.starlinkAccount.update({
            where: { id: accountId, attemptedAt: started, number: row.account!.number, tenant: row.tenant! },
            data: { balances: r.balances, verifiedAt, failure: null },
          })
          if (op.task)
            requireThat(
              (
                await tx.starlinkTask.updateMany({
                  where: { ...task, state: 'RUNNING', version: started },
                  data: { state: 'DONE' },
                })
              ).count === 1,
            )
          await recordBills(tx, accountId, owner, r)
          const saved = await tx.starlinkProfile.updateMany({
            where: { ...cohort, syncLease, updatedAt: started },
            data: {
              invoices: r.invoices,
              balanceDue: r.balanceDue,
              currency: r.currency ?? '',
              dueDate: r.dueDate,
              source: 'ENTERPRISE',
              lastSyncedAt: verifiedAt,
              syncFailed: false,
              syncLease: null,
            },
          })
          requireThat(saved.count === size)
          await log(tx, 'sync', id)
        })
        return reply({})
      } catch (error) {
        const code =
          error instanceof BillingError
            ? error.code
            : error instanceof Refusal && error.message === mismatch
              ? 'IDENTITY'
              : 'REVIEW'
        await db.$transaction(async (tx) => {
          await tx.starlinkProfile.updateMany({
            where: { ...cohort, syncLease },
            data: { syncFailed: true, syncLease: null },
          })
          await tx.starlinkAccount.updateMany({
            where: { id: accountId, attemptedAt: started, failure: 'RUNNING' },
            data: { failure: code },
          })
          if (op.task)
            await tx.starlinkTask.updateMany({
              where: { ...task, state: 'RUNNING', version: started },
              data: { state: code },
            })
          await log(tx, 'sync_failed_' + code, id)
        })
        return reply(
          { code, error: 'تعذر التحقق من الحساب والفاتورة الرسمية. احتفظنا بآخر قراءة سليمة.' },
          409,
        )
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
        requireThat(!row.account || row.account.tenant === row.tenant)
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
          await tx.starlinkTask.updateMany({
            where: { profileId: id, state: { in: ['PENDING', 'RUNNING'] } },
            data: { state: 'CANCELLED' },
          })
          await tx.starlinkProfile.delete({ where: { id } })
          if (row.accountId) {
            const unused = { id: row.accountId, devices: { none: {} } }
            await tx.starlinkBrowser.deleteMany({ where: { account: unused } })
            await tx.starlinkAccount.updateMany({
              where: { ...unused, verifiedAt: { not: null } },
              data: { failure: 'UNLINKED' },
            })
            await tx.starlinkAssignment.updateMany({
              where: { bill: { account: unused }, revokedAt: null },
              data: { revokedAt: new Date() },
            })
            await tx.starlinkAccount.deleteMany({
              where: { ...unused, bills: { none: {} }, verifiedAt: null },
            })
          }
        } else if (op.action === 'archive' || op.action === 'restore') {
          await tx.starlinkTask.updateMany({
            where: { profileId: id, state: { in: ['PENDING', 'RUNNING'] } },
            data: { state: 'CANCELLED' },
          })
          await update({ archivedAt: op.action === 'archive' ? new Date() : null })
        } else if (op.action === 'update') {
          const { name, phone, region, notes, kit, serviceLine, subscription } = op
          await update({ name, phone, region, notes, kit, serviceLine, subscription })
        } else if (op.action === 'dish') {
          requireThat(
            permissions.includes('network.view') &&
              permissions.includes('network.edit') &&
              current &&
              row.accountId,
          )
          const dish = await currentDish(scope, op.terminalId, new Date(op.updatedAt), tx)
          requireLinked(dish)
          requireThat(!row.terminalId || row.terminalId === dish.id)
          requireThat(!row.kit || !dish.kitNumber || row.kit === dish.kitNumber, 'رقم KIT مختلف عن الصحن')
          requireThat(
            !(await tx.starlinkProfile.findFirst({ where: { terminalId: dish.id, id: { not: row.id } } })),
            'الصحن مرتبط بملف آخر',
          )
          await update({ terminalId: dish.id })
        } else if (op.action === 'revoke') {
          requireThat(row.accountId && current)
          const same = { ...where, accountId: row.accountId, tenant: row.tenant, syncMode: 'ENTERPRISE_API' }
          requireThat(
            !(await tx.starlinkProfile.findFirst({ where: { ...same, syncLease: { gt: new Date() } } })),
            'المزامنة جارية',
          )
          await tx.starlinkProfile.updateMany({
            where: same,
            data: {
              enterpriseClientId: null,
              encryptedSessionToken: null,
              syncMode: 'PORTAL_MANUAL',
              syncFailed: true,
              syncLease: null,
            },
          })
          await tx.starlinkAccount.update({ where: { id: row.accountId }, data: { failure: 'REVOKED' } })
          await tx.starlinkTask.updateMany({
            where: { accountId: row.accountId, state: { in: ['RUNNING', 'PENDING'] } },
            data: { state: 'REVOKED' },
          })
        } else if (op.action === 'unlink') {
          requireThat(row.syncMode !== 'ENTERPRISE_API', 'افصل التفويض المؤسسي أولاً')
          await update({
            ...reset,
            accountNumber: null,
            terminalId: null,
            accountId: (await tx.starlinkAccount.create({ data: { tenant: accountTenant } })).id,
          })
          if (row.accountId) {
            const unused = { id: row.accountId, devices: { none: {} } }
            await tx.starlinkBrowser.deleteMany({ where: { account: unused } })
            await tx.starlinkAccount.updateMany({
              where: { ...unused, verifiedAt: { not: null } },
              data: { failure: 'UNLINKED' },
            })
            await tx.starlinkAssignment.updateMany({
              where: { bill: { account: unused }, revokedAt: null },
              data: { revokedAt: new Date() },
            })
            await tx.starlinkAccount.deleteMany({
              where: { ...unused, bills: { none: {} }, verifiedAt: null },
            })
          }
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
            if (found && row.accountId) {
              const unused = { id: row.accountId, devices: { none: {} } }
              await tx.starlinkBrowser.deleteMany({ where: { account: unused } })
              await tx.starlinkAccount.updateMany({
                where: { ...unused, verifiedAt: { not: null } },
                data: { failure: 'UNLINKED' },
              })
              await tx.starlinkAssignment.updateMany({
                where: { bill: { account: unused }, revokedAt: null },
                data: { revokedAt: new Date() },
              })
              await tx.starlinkAccount.deleteMany({
                where: { ...unused, bills: { none: {} }, verifiedAt: null },
              })
            }
          }
        } else if (op.action === 'import') {
          requireThat(
            row.accountId && current && current === op.number && row.account?.tenant === row.tenant,
            mismatch,
          )
          await checkIdentity(tx, row.accountId)
          requireThat(
            new Set(op.records.map((i) => i.reference.toUpperCase())).size === op.records.length,
            'مرجع مكرر في الملف',
          )
          for (const item of op.records) await recordBills(tx, row.accountId, owner, item)
        } else if (op.action === 'billing') {
          requireThat(
            row.accountId && current && current === op.number && row.account?.tenant === row.tenant,
            mismatch,
          )
          await checkIdentity(tx, row.accountId)
          await recordBills(tx, row.accountId, owner, op.invoice)
          if (row.source === 'ENTERPRISE' || row.account?.verifiedAt) return reply({ historical: true })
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
    if (e instanceof LinkError) return reply({ error: 'الصحن خارج النطاق أو تغير ربطه' }, 409)
    if (e instanceof DocumentError) return reply({ error: e.message }, 409)
    if (e instanceof Refusal) return reply({ error: e.message }, 409)
    if (e instanceof z.ZodError) return reply({ error: 'راجع الحقول ورقم ACC والعملة وتاريخ الاستحقاق' }, 400)
    if ((e as { code?: string }).code === 'P2002')
      return reply({ error: 'الجهاز أو الحساب مسجل. أعد تحميل القائمة.' }, 409)
    return reply({ error: 'تعذر إتمام الطلب بأمان' }, 503)
  }
}
