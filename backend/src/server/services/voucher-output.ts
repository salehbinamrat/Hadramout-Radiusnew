import { Prisma } from '@prisma/client';
import { prisma } from '@/server/db/client';
import { formatQuotaBytes } from '@/lib/radius-quota';
import { voucherInputError } from './voucher-deletion';

export const recognizedBatch = /^(?:BATCH-[a-f0-9]{24}|APP-\d{10,20}-\d{1,10}(?:-\d{1,5})?)$/;
const labels: Record<string,string>={MINUTES:'دقيقة',HOURS:'ساعة',DAYS:'يوم',MONTHS:'شهر'};
const interval=(n:number|null,unit:string)=>n===null?'غير محدود':
  Number.isSafeInteger(n)&&n>=0&&Object.hasOwn(labels,unit)?n+' '+labels[unit]:'غير موثق';
const scales:Record<string,bigint>={B:1n,KB:1000n,MB:1000000n,GB:1000000000n,TB:1000000000000n,
  KiB:1024n,MiB:1048576n,GiB:1073741824n,TiB:1099511627776n};
export function printedQuota(bytes:bigint|null,unit?:string|null){
  if(bytes!==null&&unit&&Object.hasOwn(scales,unit)){
    const scale=scales[unit];
    const fraction=String(bytes%scale * 10n**40n / scale).padStart(40,'0').replace(/0+$/,'');
    return String(bytes/scale)+(fraction?'.'+fraction:'')+' '+unit;
  }
  return formatQuotaBytes(bytes);
}

type OutputRow={id:string;profileId:string;batchCode:string|null;voucherType:string};
type Snapshot={name:string;pointId?:string;ownerId?:string;profileId?:string;transferred?:boolean;unit?:string;mode?:string;
  usage:[string|null,number|null,string]; validity:[number,string]};
// JSON null is the explicit unlimited sentinel in the stored usage tuple.
// Missing, malformed or lossy historical numbers cannot establish that right.
function historicalQuota(value:unknown,unit?:string){
  if(value===null)return printedQuota(null,unit);
  if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)value=String(value);
  if(typeof value!=='string'||!/^\d{1,20}$/.test(value))return 'غير موثق';
  const bytes=BigInt(value);
  return bytes===0n?'0 B':printedQuota(bytes,unit);
}
export function printFields(snapshot:Snapshot){
  return {profile:snapshot.name,validity:interval(...snapshot.validity),
    quota:historicalQuota(snapshot.usage[0],snapshot.unit),
    // Legacy zero is unlimited for connected time only (storedUsageDurationToSeconds).
    duration:interval(snapshot.usage[1]===0?null:snapshot.usage[1],snapshot.usage[2])};
}
// Caller supplies already authorized rows. New parts persist original row IDs,
// never codes. A historical position can be recovered only from a complete
// unchanged batch in the original full-PDF (createdAt,id) order.
export async function outputEvidence(rows:readonly OutputRow[]){
  const codes=[...new Set(rows.flatMap(r=>r.batchCode?[r.batchCode]:[]))];
  const pointNames=new Map<string,string>();
  const byBatch=new Map<string,Snapshot>(),position=new Map<string,number>();
  const ids=new Map(rows.map(r=>[r.id,r.batchCode]));
  for(let i=0;i<codes.length;i+=32){
    const batches=await prisma.voucherIssueBatch.findMany({where:{batchCode:{in:codes.slice(i,i+32)}},
      select:{batchCode:true,parts:true,total:true,issued:true,profileSnapshot:true}});
    const legacy:string[]=[];
    for(const b of batches){
      const snapshot=JSON.parse(b.profileSnapshot) as Snapshot;
      if(snapshot.transferred)continue;
      if(snapshot.name&&snapshot.usage&&snapshot.validity)byBatch.set(b.batchCode,snapshot);
      const parts=b.parts as {rowIds?:string[];count:number}[];
      if(!parts.every(p=>p.rowIds?.length===p.count)||!parts.length){
        if(b.issued===b.total)legacy.push(b.batchCode);
        continue;
      }
      let ordinal=0;
      for(const part of parts)for(const id of part.rowIds!){
        ordinal++;
        if(ids.get(id)===b.batchCode)position.set(id,ordinal);
      }
      if(ordinal!==b.issued)throw voucherInputError('ترتيب الدفعة غير مكتمل.');
    }
    // Only load a scope snapshot once per batch, not for every card. A
    // secondary sale point must never be printed as the primary access NAS.
    const points=batches.filter(b=>byBatch.get(b.batchCode)?.pointId).map(b=>b.batchCode);
    if(points.length){
      const scopes=await prisma.voucherUsageScope.findMany({
        where:{batchCode:{in:points}},select:{batchCode:true,ownerId:true,snapshot:true},
      });
      for(const scope of scopes){
        const s=byBatch.get(scope.batchCode);
        if(!s?.ownerId||s.ownerId!==scope.ownerId||!Array.isArray(scope.snapshot))continue;
        for(const point of scope.snapshot){
          if(point&&typeof point==='object'&&!Array.isArray(point)&&point.id===s.pointId&&typeof point.name==='string')
            pointNames.set(scope.batchCode,point.name);
        }
      }
    }
    const wanted=rows.filter(r=>r.batchCode&&legacy.includes(r.batchCode)).map(r=>r.id);
    if(wanted.length){
      const ranked=await prisma.$queryRaw<{id:string;pos:bigint}[]> `
        SELECT id,pos FROM (
          SELECT v.id,b.total,COUNT(*) OVER (PARTITION BY v.batchCode) AS n,
            ROW_NUMBER() OVER(PARTITION BY v.batchCode ORDER BY v.createdAt,v.id) AS pos
          FROM hotspot_vouchers v JOIN voucher_issue_batches b ON b.batch_code=v.batchCode
          WHERE v.batchCode IN (${Prisma.join(legacy)})
        ) ranks WHERE n=total AND id IN (${Prisma.join(wanted)})`;
      for(const r of ranked)position.set(r.id,Number(r.pos));
    }
  }
  return (row:OutputRow)=>{
    const s=byBatch.get(row.batchCode??'');
    if((s?.profileId&&s.profileId!==row.profileId)||(s?.mode&&s.mode!==row.voucherType))
      throw voucherInputError('تعارض بيانات الإصدار المثبتة.');
    const n=position.get(row.id);
    const pointName=s?.pointId?pointNames.get(row.batchCode!)??'غير موثق':undefined;
    return {pointName,serial:n?row.batchCode+'-'+String(n).padStart(4,'0'):'غير موثق',position:n,fields:s?printFields(s):null};
  };
}
