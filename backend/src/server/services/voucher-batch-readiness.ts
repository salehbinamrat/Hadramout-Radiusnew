import type { Prisma } from '@prisma/client';
import { pdfGrid } from '../../lib/print-sheet';
import { designImageFromDataUrl, parseCardDesign } from '@/lib/voucher-design-file';
import { normalizeVoucherCreationMode } from '@/lib/voucher-creation-mode';
import { voucherInputError } from './voucher-deletion';
import { selectLiveTemplate } from './voucher-issue-layout';

type Artwork = {visualConfig:unknown;backgroundImage:string|null};
type Batch = {printDesignId:string|null;printCount:number};
type Snapshot = {transferred?:boolean;profileId?:string;designId?:string;mode?:string};

// A private or previously printed batch cannot inherit a new default.
export function batchSource(batch:Batch, profileId:string, snapshot:Snapshot, original=false) {
  if (snapshot.transferred) throw voucherInputError('نُقلت كروت من الدفعة. استخدم الطباعة حسب الباقة الحالية من قائمة المخزون.');
  if (snapshot.profileId && snapshot.profileId!==profileId) throw voucherInputError('لا تطابق الباقة سجل الإصدار.');
  if (/^plan-/i.test(profileId)&&!snapshot.designId) throw voucherInputError('لم يُثبت تصميم لهذا الإصدار.');
  if (snapshot.designId && snapshot.designId!==batch.printDesignId) throw voucherInputError('لا يطابق التصميم سجل الإصدار.','CONFLICT');
  if (!snapshot.designId && !original && !batch.printCount) return null;
  if (!batch.printDesignId) throw voucherInputError('لا يوجد تصميم أصلي مثبت للدفعة.');
  return batch.printDesignId;
}

// Independently validate at rendering time as well as at history lookup.
// No credentials, image resizes, PDF allocation or output claim here.
export function checkPdfLayout(template:Artwork, roll=false) {
  if (!template.visualConfig) throw voucherInputError('احتفظ بقالب HTML الأصلي وأنشئ نسخة مرئية لمعاينتها واعتمادها بصيغة PDF.');
  const config = template.visualConfig as Record<string, unknown>;
  let design;
  try {
    const { size, items, mode, fit } = config;
    design = parseCardDesign({ version: 1, name: 'PDF', size, items, mode, fit,
      background: designImageFromDataUrl(template.backgroundImage) });
  } catch { throw voucherInputError('راجع مواضع العناصر وصورة الخلفية في المصمم ثم احفظ القالب.'); }
  const fields = new Set(design.items.map(i => i.field));
  if (!fields.has('username')) throw voucherInputError('أضف رقم الكرت وكلمة المرور المستقلة عند الحاجة إلى القالب.');
  const {width,height}=design.size;
  const grid=pdfGrid(width,height,(config.a4??{}) as Record<string,number>,roll);
  if (!grid) throw voucherInputError('راجع أبعاد الكرت وهوامش A4.');
  return {design,fields,width,height,grid};
}

const invalid='تعذر إثبات التصميم أو بيانات الدفعة.';
const reason=(error:unknown)=>error instanceof Error && 'code' in error &&
  ['VALIDATION','CONFLICT'].includes(String(error.code)) ? error.message : invalid;

// Only accepts the page of receipts already authorized by batchHistory.
// Fetch group metadata, then the chosen artwork once per distinct design.
// Never load customer codes/passwords or try to render the page of batches.
export async function batchPdfReasons(db:Prisma.TransactionClient, codes:string[]) {
  const reasons=new Map<string,string>();
  if(!codes.length)return reasons;
  if(process.env.VOUCHER_PDF_ENABLED==='false'){
    for(const code of codes)reasons.set(code,'تجهيز PDF متوقف مؤقتًا.');
    return reasons;
  }
  const where={batchCode:{in:codes}};
  const [batches,groups,scopes]=await Promise.all([
    db.voucherIssueBatch.findMany({where,select:{batchCode:true,profileSnapshot:true,printCount:true,printDesignId:true}}),
    db.hotspotVoucher.groupBy({by:['batchCode','routerId','profileId','voucherType'],where:{...where,retiredAt:null}}),
    db.voucherUsageScope.findMany({where,select:{batchCode:true,primaryRouter:true,ownerId:true}}),
  ]);
  const ids=[...new Set(groups.map(g=>g.profileId))];
  const routers=[...new Set(scopes.flatMap(s=>s.primaryRouter?[s.primaryRouter]:[]))];
  const [profiles,bindings]=await Promise.all([
    db.hotspotProfile.findMany({where:{id:{in:ids}},select:{id:true,createdAt:true,voucherTemplateId:true}}),
    db.managementResource.findMany({where:{kind:'profile',resourceId:{in:ids}},
      select:{resourceId:true,organizationId:true,proof:true}}),
  ]);
  const pending=new Map<string,{profileId:string;router:string;mode:string;pinned:string|null}>();
  for(const code of codes){
    const scope=scopes.find(s=>s.batchCode===code);
    const matching=groups.filter(g=>g.batchCode===code);
    const g=matching[0];
    const batch=batches.find(b=>b.batchCode===code);
    const profile=profiles.find(p=>p.id===g?.profileId);
    const binding=bindings.find(r=>r.resourceId===profile?.id);
    const mode=normalizeVoucherCreationMode(g?.voucherType);
    if(!batch||!mode||matching.length!==1||!scope?.primaryRouter||scope.primaryRouter!==g.routerId||!profile||
      !binding||binding.organizationId!==scope.ownerId||binding.proof!==profile.createdAt.toISOString()){
      reasons.set(code,invalid);continue;
    }
    try{
      const s=JSON.parse(batch.profileSnapshot);
      if(!s?.usage||!s.validity||s.mode&&s.mode!==mode)throw voucherInputError(invalid);
      pending.set(code,{profileId:profile.id,router:scope.primaryRouter,mode,pinned:batchSource(batch,profile.id,s)});
    }catch(error){reasons.set(code,reason(error))}
  }
  const receipts=[...pending.values()];
  const fixed=receipts.flatMap(r=>r.pinned?[r.pinned]:[]);
  const select={id:true,visualConfig:true,backgroundImage:true};
  const saved=fixed.length?await db.voucherPrintDesign.findMany({where:{id:{in:fixed}},select}):[];
  type Live={id:string;isActive:boolean;routerId:string|null}&Artwork;
  const current=new Map<string,Live>();
  if(receipts.some(r=>!r.pinned)){
    const [custom,defaults]=await Promise.all([
      db.routerProfileTemplate.findMany({where:{routerId:{in:routers},profileId:{in:ids}},
        select:{routerId:true,profileId:true,templateId:true}}),
      db.voucherTemplate.findMany({where:{isActive:true,isDefault:true,OR:[{routerId:null},{routerId:{in:routers}}]},
        select:{id:true,routerId:true},orderBy:{id:'asc'}}),
    ]);
    const selected=new Map<string,string>();
    for(const [code,r] of pending){
      if(r.pinned)continue;
      const id=custom.find(c=>c.routerId===r.router&&c.profileId===r.profileId)?.templateId;
      const linked=profiles.find(p=>p.id===r.profileId)?.voucherTemplateId;
      const template=await selectLiveTemplate(id,r.router,linked,
        async key=>key,async router=>defaults.find(t=>t.routerId===router)?.id??null);
      if(template)selected.set(code,template);
    }
    const templates=await db.voucherTemplate.findMany({where:{id:{in:[...selected.values()]},isActive:true},
      select:{...select,isActive:true,routerId:true}});
    for(const [code,id] of selected){
      const t=templates.find(t=>t.id===id);
      if(t&&(!t.routerId||t.routerId===pending.get(code)?.router))current.set(code,t);
    }
  }
  const cache=new Map<Artwork,ReturnType<typeof checkPdfLayout>>();
  for(const [code,r] of pending){
    const template=r.pinned?saved.find(t=>t.id===r.pinned):current.get(code);
    if(!template?.backgroundImage){reasons.set(code,'لا يوجد قالب صورة صالح ومصرّح به لهذه الدفعة.');continue}
    try{
      const layout=cache.get(template)??checkPdfLayout(template);
      cache.set(template,layout);
      if(r.mode==='different'&&!layout.fields.has('password'))reasons.set(code,'أضف كلمة المرور المستقلة إلى القالب.');
    }catch(error){reasons.set(code,reason(error))}
  }
  return reasons;
}
