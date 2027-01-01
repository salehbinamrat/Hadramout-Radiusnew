import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { z } from 'zod'
import { encryptSecret, decryptSecret, isEncryptedSecret } from '@/server/crypto/secret-vault'
import { profileNeedsUpdate } from '@/lib/network/starlink-profile-parser'
import { money, currency } from '@/server/services/network/starlink-sync'

const billId = z.string().regex(/^[a-zA-Z0-9-]{1,64}$/)
const version = z.iso.datetime()
const record = z.strictObject({ billId, version })
const op = z.discriminatedUnion('action', [
  record.extend({
    action: z.literal('assign'),
    employee: z.string().trim().min(1).max(100),
    hours: z.number().int().min(1).max(24),
  }),
  z.strictObject({ action: z.literal('withdraw'), assignment: z.uuid() }),
  z.strictObject({ action: z.literal('assigned'), assignment: z.uuid() }),
  record.extend({
    action: z.literal('attach'),
    redacted: z.literal(true),
    pdf: z.string().min(24).max(699052),
  }),
  record.extend({ action: z.literal('download'), attachment: z.uuid() }),
  record.extend({
    action: z.literal('entry'),
    kind: z.enum(['PROVIDER_NOTE', 'CUSTOMER_NOTE']),
    currency,
    amount: money.positive(),
    receipt: z
      .string()
      .trim()
      .regex(/^[a-zA-Z0-9._/-]{1,60}$/),
  }),
])
export class DocumentError extends Error {}
function check(v: unknown): asserts v {
  if (!v) throw new DocumentError('تعذّر التحقق من السجل أو الصلاحية أو المستند')
}
type Tx = Prisma.TransactionClient

// Only a global administrator may explicitly delegate a single installation-owned invoice.
// Delegated access is read-only, never includes the attachment or the owner's profile.
export async function documentAction(
  tx: Tx,
  body: unknown,
  owner: string,
  tenant: string,
  globalAdmin: boolean,
  where: Prisma.starlinkProfileWhereInput,
  log: (tx: Tx, action: string, key: string) => Promise<unknown>,
) {
  const cmd = op.parse(body)
  const now = new Date()
  if (cmd.action === 'assigned') {
    const grant = await tx.starlinkAssignment.findFirst({
      where: { id: cmd.assignment, employee: owner, expiresAt: { gt: now }, revokedAt: null },
      include: { bill: { include: { account: true } } },
    })
    check(
      grant &&
        grant.bill.origin === 'ENTERPRISE' &&
        !grant.bill.review &&
        !grant.bill.account.failure &&
        !profileNeedsUpdate(grant.bill.account.verifiedAt, now) &&
        +grant.revision === +grant.bill.updatedAt,
    )
    check(
      await tx.adminUser.findFirst({
        where: { id: grant.grantedBy, role: 'SUPER_ADMIN', isActive: true },
        select: { id: true },
      }),
    )
    check(
      await tx.starlinkProfile.count({
        where: { accountId: grant.bill.accountId, tenant: grant.bill.account.tenant, archivedAt: null },
      }),
    )
    await log(tx, 'assignment_read', cmd.assignment)
    return { invoice: grant.bill.current, expiresAt: grant.expiresAt }
  }
  if (cmd.action === 'withdraw') {
    check(globalAdmin)
    check(
      (
        await tx.starlinkAssignment.updateMany({
          where: { id: cmd.assignment, grantedBy: owner, revokedAt: null },
          data: { revokedAt: now },
        })
      ).count === 1,
    )
    await log(tx, 'withdraw', cmd.assignment)
    return {}
  }
  const bill = await tx.starlinkBill.findFirst({
    where: {
      id: cmd.billId,
      updatedAt: new Date(cmd.version),
      account: { devices: { some: { ...where, archivedAt: null } } },
    },
    include: { account: true },
  })
  check(bill && bill.origin !== 'LEGACY')
  await log(tx, cmd.action, bill.id)
  if (cmd.action === 'assign') {
    check(
      globalAdmin &&
        tenant === bill.account.tenant &&
        !bill.review &&
        bill.origin === 'ENTERPRISE' &&
        !bill.account.failure &&
        !profileNeedsUpdate(bill.account.verifiedAt, now),
    )
    const user = await tx.adminUser.findFirst({
      where: { username: cmd.employee, isActive: true },
      select: { id: true, role: true },
    })
    check(user && user.id !== owner && user.role !== 'SUPER_ADMIN')
    const expiresAt = new Date(+now + cmd.hours * 3600000)
    check(
      !(await tx.starlinkAssignment.count({
        where: { billId: bill.id, employee: user.id, revokedAt: null, expiresAt: { gt: now } },
      })),
    )
    const grant = await tx.starlinkAssignment.create({
      data: { billId: bill.id, revision: bill.updatedAt, grantedBy: owner, employee: user.id, expiresAt },
    })
    await log(tx, 'assignment_created', grant.id)
    return { assignment: grant.id, expiresAt }
  }
  if (cmd.action === 'entry') {
    const value = bill.current as { currency?: string }
    check(!bill.review && value.currency === cmd.currency)
    const receipt = cmd.receipt.toUpperCase()
    const existing = await tx.starlinkBillEvent.findMany({
      where: { billId: bill.id, kind: cmd.kind },
      select: { data: true },
    })
    check(!existing.some((e) => (e.data as { receipt: string }).receipt === receipt))
    await tx.starlinkBillEvent.create({
      data: {
        billId: bill.id,
        kind: cmd.kind,
        actor: owner,
        data: { receipt, amount: cmd.amount, currency: cmd.currency },
      },
    })
    // These are private internal notes. Never change official balances or payment states.
    return {}
  }
  if (cmd.action === 'download') {
    const item = await tx.starlinkAttachment.findFirst({ where: { id: cmd.attachment, billId: bill.id } })
    check(item && isEncryptedSecret(item.document))
    const pdf = decryptSecret(item.document)
    check(createHash('sha256').update(Buffer.from(pdf, 'base64')).digest('hex') === item.fingerprint)
    return { pdf }
  }
  const file = Buffer.from(cmd.pdf, 'base64')
  check(
    file.length <= 524288 &&
      file.toString('base64') === cmd.pdf &&
      file.subarray(0, 5).toString() === '%PDF-' &&
      file.subarray(-64).toString('latin1').trim().endsWith('%%EOF'),
  )
  const fingerprint = createHash('sha256').update(file).digest('hex')
  check(
    !(await tx.starlinkAttachment.findFirst({
      where: { fingerprint, bill: { accountId: bill.accountId } },
      select: { id: true },
    })),
  )
  const document = encryptSecret(cmd.pdf)
  check(isEncryptedSecret(document))
  await tx.starlinkAttachment.create({ data: { billId: bill.id, fingerprint, document } })
  return {}
}
