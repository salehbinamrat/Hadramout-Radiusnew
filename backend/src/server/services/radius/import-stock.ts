import {privateProfile} from '../../owners/plan-access';
import {importEditions} from '../../owners/import-editions';
import { previewScope } from '../voucher-scope';
import { categoryHealth, voucherCategoryFilter } from '../../finance/voucher-categories';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { prisma } from '@/server/db/client';
import { hotspotVoucherGroup } from '@/lib/hotspot-speed';
import { canAccessRouter, type OperatorScope } from '@/server/auth/tenant-scope';
import { snapshotVoucherPrices } from '@/server/finance/historical-pricing';
import { insertVoucherStock, voucherProfileSnapshot } from '../hotspot.service';
import { claimCodes, excludeOccupiedCodes, retryVoucherIssue } from '../voucher-issue';
import { ImportFormatError } from './voucher-import';
import type { readVoucherFile } from './voucher-file';

type Source = Awaited<ReturnType<typeof readVoucherFile>>;
type RequestOptions = {
  batchCode: string; profileId: string; routerId: string;
  action: 'preview' | 'commit'; snapshot: string;
};

function sign(parts: unknown[]) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret) throw new Error('Missing signing configuration');
  return createHmac('sha256', secret).update('hotspot-import-v1').update(JSON.stringify(parts)).digest('hex');
}

// Same policy for previously used and unused external codes. Local stock is immutable on import.
export async function importStock(scope: OperatorScope, options: RequestOptions, source: Source) {
  const { profileId, routerId, batchCode, action, snapshot } = options;
  if (scope.isDenied || !routerId || !canAccessRouter(scope, routerId))
    throw new ImportFormatError('اختر شبكة مصرحًا بها.');
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(batchCode) || /^(?:all$|BATCH-)/i.test(batchCode))
    throw new ImportFormatError('استخدم رمز دفعة من أحرف إنجليزية وأرقام ونقاط وشرطات أو اتركه فارغًا.');
  if (!profileId || !source.cards.length || source.cards.length > 2000)
    throw new ImportFormatError('تحقق من الدفعة والباقة والعدد.');
  const fingerprint = sign([scope.userId, batchCode, profileId, routerId, source]);
  const commit = action === 'commit';
  return retryVoucherIssue(() => prisma.$transaction(async tx => {
    const router = await tx.router.findUnique({ where: { id: routerId },
      select: { name: true, isActive: true, authMode: true, updatedAt: true } });
    if (!router?.isActive || router.authMode !== 'radius')
      throw new ImportFormatError('اختر راوترًا نشطًا يعمل بنظام RADIUS.');
    const profile = await tx.hotspotProfile.findUnique({ where: { id: profileId } });
    const scoped=privateProfile(profileId);
    const edition=scoped?(await importEditions(tx,scope,routerId,profileId))[0]:undefined;
    if(scoped&&(!edition||!/^IMPORT-[0-9a-f-]{36}$/.test(batchCode)||source.cards.some(c=>c.voucherType!==edition.mode)))
      throw new ImportFormatError('راجع تفويض الاستيراد ونمط دخول الإصدار، واترك رمز الدفعة فارغًا.');
    if (!profile||(!profile.isActive&&!edition)) throw new ImportFormatError('اختر باقة نشطة.');
    const prior = await tx.voucherIssueBatch.findUnique({ where: { batchCode } });
    if (commit && prior?.fingerprint === fingerprint && prior.issued === prior.total) {
      return { saved: true, replayed: true, batchCode, count: prior.issued };
    }
    // Activation books retail income in the same transaction as first use.
    // Check after the replay branch so a committed retry still returns its receipt.
    const categories = categoryHealth(await tx.transactionCategory.findMany({ where: voucherCategoryFilter }));
    if (!categories.some(c => c.id === 'cat-income-hotspot' && c.state === 'ready')) {
      throw new ImportFormatError('فئة إيراد الهوتسبوت مفقودة أو معطلة. راجع فئات محاسبة الكروت في أدوات التحديث قبل الاستيراد.');
    }
    if (prior || await tx.hotspotVoucher.count({ where: { batchCode } }))
      throw new ImportFormatError('هذه الدفعة محجوزة. ابدأ معاينة جديدة.');
    const prefix = hotspotVoucherGroup(profile.name, '');
    const choices = new Map<string, string>();
    for (const { code, line } of source.cards) {
      if (prefix.length + code.length > 64)
        throw new ImportFormatError('الصف ' + line + ' — طول رقم الكرت واسم مجموعة الباقة يتجاوز 64 حرفًا.');
      choices.set(code.toLowerCase(), code);
    }
    await excludeOccupiedCodes(tx, choices, [...choices.values()], prefix);
    const available = source.cards.filter(c => choices.has(c.code.toLowerCase()));
    const count = available.length;
    const base=voucherProfileSnapshot(profile);
    const profileSnapshot = edition?JSON.stringify({...JSON.parse(base),profileId,ownerId:edition.ownerId,
      edition:edition.edition,name:edition.name,mode:edition.mode,unit:edition.unit,channel:'import',
      designId:edition.designId,pointId:routerId}):base;
    // Existing unmanaged imports stay router-restricted. For an assigned
    // network freeze the proven commercial origin, not just a movable NAS.
    const member = await tx.radiusMember.findUnique({where:{routerId},select:{networkId:true,assignedAt:true}});
    const pinned = member ? await previewScope(tx,scope,{kind:'routers',ids:[routerId]})
      .catch((error: unknown) => {
        // Preserve DB error identity for the bounded whole-transaction retry.
        // A genuine scope denial must never be reinterpreted as contention.
        if ((error as {code?: string} | null)?.code !== 'VALIDATION') throw error;
        throw new ImportFormatError('تعذر إثبات ملكية الراوتر وربطه. راجع النطاق قبل الاستيراد.');
      }) : null;
    if(edition&&(!pinned||pinned.ownerId!==edition.ownerId))throw new ImportFormatError('تغيّر مالك الوجهة.');
    const review = sign([fingerprint, router.updatedAt, profile.updatedAt, profileSnapshot, [...choices.keys()],
      member,pinned?.digest,...(edition?[edition.revision]:[])]);
    if (!commit) {
      const passwords = available.filter(c => c.voucherType === 'different').length;
      const usernameOnly = available.filter(c => c.voucherType === 'username_only').length;
      return {
        saved: false, batchCode, count, snapshot: review, profile: edition?edition.name+" · "+edition.owner+" · الإصدار "+edition.edition:profile.name, router: router.name,
        total: source.cards.length + source.repeated.length, repeated: source.repeated.length,
        occupied: source.cards.length - count, ignored: source.ignored, passwords, usernameOnly,
        skippedLines: [...source.repeated, ...source.cards.filter(c => !choices.has(c.code.toLowerCase())).map(c => c.line)].sort((a,b) => a-b),
        sample: available.slice(0, 5).map(({ line, code }) => ({
          line, suffix: code.length > 4 ? code.slice(-3) : '', length: code.length,
        })),
      };
    }
    if (!count || !/^[0-9a-f]{64}$/.test(snapshot) || !timingSafeEqual(Buffer.from(snapshot), Buffer.from(review)))
      throw new ImportFormatError('تغيّرت البيانات أو الباقة أو الكروت المتاحة. أعد المعاينة قبل الحفظ.');
    const rowIds=available.map(()=>crypto.randomUUID());
    await tx.voucherIssueBatch.create({ data: {
      ...(edition&&{printDesignId:edition.designId}),
      batchCode, fingerprint, total: count, issued: count, profileSnapshot,
      parts: [{ number: 1, count, rowIds, issuedAt: new Date().toISOString() }],
    } });
    await claimCodes(tx, [...choices.values()]);
    const prices = snapshotVoucherPrices(profile);
    const imported = available.map(({ code, password, voucherType },index) => ({
      id: rowIds[index], batchCode, profileId, routerId, code, password, voucherType,
      status: 'WAITING' as const, ...prices,
    }));
    await insertVoucherStock(tx, profile, imported);
    if (pinned) {
      const {kind,ownerId,issuedBy,primaryRouter,label,snapshot,digest}=pinned;
      await tx.voucherUsageScope.create({data:{batchCode,kind,ownerId,issuedBy,primaryRouter,label,snapshot,digest}});
      const saved=await tx.voucherUsageBinding.createMany({data:imported.map(v=>({voucherId:v.id,batchCode}))});
      if(saved.count!==count) throw new ImportFormatError('تعذر تثبيت نطاق الدفعة.');
    }
    await tx.activityLog.create({ data: {
      userId: scope.userId, username: scope.username, userRole: scope.role,
      action: 'IMPORT_VOUCHERS', module: 'hotspot', description: 'استيراد كروت برصيد الباقة الكامل',
      metadata: JSON.stringify({ batchCode, routerId, profileId, count,
        occupied: source.cards.length - count, repeated: source.repeated.length }),
    } });
    return { saved: true, replayed: false, batchCode, count };
  }, { isolationLevel: 'Serializable', timeout: 60000 }));
}
