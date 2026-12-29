import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { appFlag, Prisma, remoteSite } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { gatewayBootstrap, validEnrollmentOrigin } from './remote-site-planner';
import { gateways, identifier, matches, publicKey, rememberRetirement, retiredKey, type Gateway } from './gateway-registry';

export const enrollmentPrefix = 'links.join.';
const ttl = 10 * 60 * 1000;
type EnrollmentSite=remoteSite & {router:{updatedAt:Date}|null};
const common = {id:identifier,routerRevision:z.string().datetime(), siteId:z.string().cuid(), revision:z.string().datetime(), authorized:z.literal(true)};
const generation = z.string().regex(/^[A-Za-z0-9_-]{16}$/);
export const enrollmentCommand = z.discriminatedUnion('action', [
  z.object({...common, action:z.literal('issue'), resend:z.boolean()}).strict(),
  z.object({...common, action:z.literal('cancel'), generation}).strict(),
  z.object({...common, action:z.literal('approve'), generation, code:z.string().regex(/^[A-F0-9]{12}$/)}).strict(),
]);
export const submission = z.object({
  site:z.string().regex(/^c[a-z0-9]{24}$/), request:z.string().regex(/^[a-f0-9]{48}$/), key:publicKey,
}).strict();
const digest = (s:string)=>createHash('sha256').update(s).digest('base64url');
// One bounded row per site, no invitation plaintext, API credentials or matching codes in the registry.
const record = z.tuple([z.string().length(43), z.string().length(43), z.array(publicKey).max(3)]);
type RecordData = z.infer<typeof record>;

export function enrollmentOrigin() {
  const origin=process.env.HR_GATEWAY_ENROLLMENT_ORIGIN || '';
  if (!validEnrollmentOrigin(origin) || ['aws','AWS_ONLY'].includes(process.env.RADIUSPLUS_DEPLOYMENT_MODE||'') ||
      (process.env.NEXTAUTH_SECRET?.length ?? 0)<32) return null;
  try {
    const panel=new URL(process.env.NEXTAUTH_URL || '');
    return panel.protocol==='https:' && panel.hostname!==new URL(origin).hostname ? origin : null;
  } catch { return null; }
}

function binding(g:Gateway,s:EnrollmentSite,origin:string) {
  return digest(JSON.stringify([origin,g.id,g.public,s.id,s.updatedAt,s.routerId,s.router?.updatedAt,s.tunnelIp,s.apiPort,s.slot]));
}

function eligible(g:Gateway,s:remoteSite) {
  const enrolling=(s.status==='pending_bootstrap' && !s.wgPublicKey) || (s.status==='revoked' && !!s.wgPublicKey);
  return s.onboardingMode===g.id && matches(g,s) && enrolling && s.kind==='v7' &&
    s.apiPort===8729 && s.tunnelIp===s.nasSourceIp && !!s.routerId && !s.existingPeer &&
    !s.dellApplied && !s.radiusEnabled;
}

function active(row:appFlag|undefined,g:Gateway,s:EnrollmentSite,origin:string) {
  if (!row || row.key!==enrollmentPrefix+s.id || !eligible(g,s)) return null;
  const expiresAt=+row.createdAt+ttl;
  const now=Date.now();
  if (expiresAt<=now || +row.createdAt>now) return null;
  const [hash,plan,keys]=record.parse(JSON.parse(row.value || ''));
  if (plan!==binding(g,s,origin)) return null;
  return {hash,plan,keys,expiresAt};
}

export function enrollmentStatus(row:appFlag|undefined,g:Gateway,s:EnrollmentSite) {
  const origin=enrollmentOrigin();
  if (!origin || !eligible(g,s)) return null;
  const current=active(row,g,s,origin);
  return {origin, pending:current ? {generation:current.hash.slice(0,16),expiresAt:current.expiresAt,
    candidates:current.keys.length} : null};
}

function receipt(hash:string,key:string) {
  return createHmac('sha256',process.env.NEXTAUTH_SECRET!).update('hr.site.enrollment.v1\0'+hash+'\0'+key)
    .digest('hex').slice(0,12).toUpperCase();
}

async function lock(tx:Prisma.TransactionClient,key:string) {
  const rows=await tx.$queryRaw<appFlag[]>`SELECT * FROM app_flags WHERE \`key\` = ${key} FOR UPDATE`;
  return rows[0];
}

// The public receiver can only post a candidate. No permission to call the helper, select a NAS or change a site.
export async function receiveCandidate(input:z.infer<typeof submission>,origin:string) {
  const key=enrollmentPrefix+input.site;
  return prisma.$transaction(async tx=>{
    const row=await lock(tx,key);
    if (!row || record.parse(JSON.parse(row.value || ''))[0]!==digest(input.request)) return null;
    const site=await tx.remoteSite.findUnique({where:{id:input.site},include:{router:{select:{updatedAt:true}}}});
    if (!site) return null;
    const g=(await gateways(tx)).find(v=>v.id===site.onboardingMode);
    if (!g || input.key===g.public || input.key===site.wgPublicKey ||
        await tx.appFlag.findUnique({where:{key:retiredKey(site.id,input.key)}})) return null;
    const task=active(row,g,site,origin);
    if (!task) return null;
    if (!task.keys.includes(input.key)) {
      if (task.keys.length>=3) return null;
      const next:RecordData=[task.hash,task.plan,[...task.keys,input.key]];
      await tx.appFlag.update({where:{key},data:{value:JSON.stringify(next)}});
    }
    return receipt(task.hash,input.key);
  },{isolationLevel:'ReadCommitted'});
}

export async function manageEnrollment(g:Gateway,body:z.infer<typeof enrollmentCommand>) {
  const origin=enrollmentOrigin();
  if (!origin) return null;
  const key=enrollmentPrefix+body.siteId;
  return prisma.$transaction(async tx=>{
    const row=await lock(tx,key);
    const site=await tx.remoteSite.findUnique({where:{id:body.siteId},include:{router:{select:{updatedAt:true}}}});
    if (!site || !eligible(g,site) || site.updatedAt.toISOString()!==body.revision ||
        site.router?.updatedAt.toISOString()!==body.routerRevision) return null;
    const task=active(row,g,site,origin);
    if (body.action==='issue') {
      if (task) return null;
      const request=randomBytes(24).toString('hex');
      const script=gatewayBootstrap({...site,kind:'v7'},g.public,{origin,request,site:site.id,resend:body.resend});
      const createdAt=new Date();
      const hash=digest(request);
      const initial:RecordData=[hash,binding(g,site,origin),[]];
      const data={value:JSON.stringify(initial),createdAt};
      await tx.appFlag.upsert({where:{key},create:{key,...data},update:data});
      return {script,generation:hash.slice(0,16),expiresAt:+createdAt+ttl,message:'صدرت مهمة التسجيل لعشر دقائق. لم يُفتح مسار للموقع.'};
    }
    if (!task || task.hash.slice(0,16)!==body.generation) return null;
    if (body.action==='cancel') {
      await tx.appFlag.delete({where:{key}});
      return {message:'أُلغيت المهمة وكل طلباتها. لم تتغير إعدادات الراوتر.'};
    }
    const selected=task.keys.filter(k=>timingSafeEqual(Buffer.from(receipt(task.hash,k)),Buffer.from(body.code)));
    if (selected.length!==1) return null;
    const wgPublicKey=selected[0];
    if (await tx.appFlag.findUnique({where:{key:retiredKey(site.id,wgPublicKey)}}) ||
        (await gateways(tx)).some(v=>v.public===wgPublicKey) ||
        await tx.remoteSite.findFirst({where:{wgPublicKey}})) return null;
    const router=await tx.router.findUnique({where:{id:site.routerId!}});
    if (!router?.isActive || router.authMode!=='local' || router.nasname!==site.nasSourceIp ||
        router.ipAddress!==site.nasSourceIp || router.port!==site.apiPort || task.expiresAt<=Date.now()) return null;
    if(site.status==='revoked' && site.wgPublicKey)await rememberRetirement(tx,site.id,site.wgPublicKey);
    await tx.remoteSite.update({where:{id:site.id,updatedAt:site.updatedAt,onboardingMode:g.id},
      data:{wgPublicKey,status:'saved',lastVerifiedAt:null,lastHandshakeAgeSec:null,lastReturnRouteOk:false,
        lastApiReachable:false,lastRadiusValidated:false}});
    await tx.appFlag.deleteMany({where:{key:{in:[key,'links.preview.'+site.id]}}});
    return {message:'اعتُمد المفتاح المطابق فقط. راجع معاينة الطرفين قبل تطبيق الربط.'};
  },{isolationLevel:'Serializable'});
}
