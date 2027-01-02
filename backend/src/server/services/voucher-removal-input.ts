import { z } from 'zod';
import { voucherCreationRange, voucherInputError } from './voucher-deletion.ts';

const key = z.string().min(1).max(191).refine(v => v.trim() === v && v !== 'all');
const filters = z.object({
  networkId: key.optional(), routerId: key.optional(), agentId: key.optional(), profileId: key.optional(),
  batchCode: key.optional(), createdOn: key.optional(), search: z.string().trim().min(1).max(255).optional(),
  status: z.enum(['ACTIVE','SOLD','WAITING','EXPIRED','DISABLED','PAUSED']).optional(),
}).strict();
const request = z.object({
  mode: z.enum(['AUTO','RETIRE_ONLY']).default('AUTO'),
  action: z.enum(['preview','confirm','result']), scope: z.enum(['selected','expired','batch','filtered']),
  filters, ids: z.array(key).max(1000).optional(), token: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict();
export function parseRemoval(input: unknown) {
  const parsed = request.safeParse(input);
  if (!parsed.success) throw voucherInputError('تحقق من المرشحات. حد التحديد المباشر 1000 كرت.');
  const r = parsed.data;
  if ((r.action !== 'preview') !== !!r.token ||
      (r.scope === 'selected' ? !r.ids?.length || new Set(r.ids).size !== r.ids.length : !!r.ids) ||
      (r.scope === 'batch' && (!r.filters.batchCode || Object.keys(r.filters).length !== 1)) ||
      (r.scope === 'filtered' && !Object.values(r.filters).some(Boolean)) ||
      (r.scope === 'expired' && r.filters.status && r.filters.status !== 'EXPIRED')) throw voucherInputError('حدّد نطاق الإزالة بدقة.');
  voucherCreationRange(r.filters.createdOn);
  r.ids?.sort();
  if (r.scope === 'expired') r.filters.status = 'EXPIRED';
  return r;
}
