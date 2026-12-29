import { createHash, randomUUID } from 'node:crypto';
import type { Prisma, remoteSite } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/server/db/client';
import { invokeRemoteSiteHelper } from './remote-site-helper';
import { deriveSubnetPrefix, isPrivateIpv4, isPublicIpv4, isValidWgInterface, isValidWgPublicKey } from './remote-site-planner';

export const unpairPrefix='links.unpair.';
export const isolationPrefix='links.isolation.';
export const prefix = 'gateway.v1.';
export const identifier = z.string().regex(/^gw_[a-f0-9]{24}$/);
export const interfaceName = z.string().trim().refine(isValidWgInterface);
export const endpoint = z.string().trim().refine(isPublicIpv4);
export const label = z.string().trim().min(2).max(36).regex(/^[\p{L}\p{N} ._-]+$/u);
export const publicKey = z.string().trim().refine(k=>isValidWgPublicKey(k) && !/^A+=$/.test(k) &&
  Buffer.from(k,'base64').toString('base64')===k);
export const retiredPrefix=(siteId:string)=>'links.retired.'+siteId+'.';
export function retiredKey(siteId:string,key:string){
  return retiredPrefix(siteId)+createHash('sha256').update(Buffer.from(key,'base64')).digest('base64url');
}
export async function rememberRetirement(tx:Pick<Prisma.TransactionClient,'appFlag'>,siteId:string,key:string){
  const flag=retiredKey(siteId,key);
  await tx.appFlag.upsert({where:{key:flag},create:{key:flag,value:'1'},update:{value:'1'}});
}
const privateIp = z.string().trim().refine(isPrivateIpv4);
const descriptor = z.object({hub:privateIp,dell:privateIp,iface:interfaceName,public:publicKey,
  pin:z.string().regex(/^[0-9a-f]{64}$/),port:z.number().int().min(1024).max(65535)}).strict();
export type Gateway = z.infer<typeof descriptor> & {id:string;name:string;host:string};
type Db = Pick<Prisma.TransactionClient,'appFlag'>;

// Bind the action shown on the phone to the site and NAS snapshots sent in inventory.
// A missing revision is distinct from a site explicitly reported without an assigned NAS.
export function matchesGatewayTarget(input:unknown,
  site:Pick<remoteSite,'onboardingMode'|'updatedAt'> & {router:{updatedAt:Date}|null}) {
  if(!input || typeof input!=='object' || Array.isArray(input))return false;
  const target=input as Record<string,unknown>;
  return target.gatewayId===site.onboardingMode && target.revision===site.updatedAt.toISOString()
    && target.routerRevision===(site.router?.updatedAt.toISOString()??null);
}

export function sameOrigin(req:Request) {
  try {
    return req.headers.get('origin') === new URL(process.env.NEXTAUTH_URL || req.url).origin &&
      ['same-origin',null].includes(req.headers.get('sec-fetch-site')) &&
      !['aws','AWS_ONLY'].includes(process.env.RADIUSPLUS_DEPLOYMENT_MODE||'');
  } catch {return false;}
}

export function decode(value:string,iface:string,name:string,host:string):Gateway {
  const g=descriptor.parse(JSON.parse(Buffer.from(value,'base64url').toString('utf8')));
  if (g.hub===g.dell) throw Error('IDENTITY');
  return {...g,iface:interfaceName.parse(iface),name:label.parse(name),host:endpoint.parse(host),id:'gw_'+g.pin.slice(0,24)};
}

// Compact public metadata only. No tokens or local file paths in the application database.
export function pack(g:Gateway) {
  const value=JSON.stringify([g.name,g.host,g.hub,g.dell,g.iface,g.port,g.public,g.pin]);
  if (value.length>255) throw Error('SIZE');
  return value;
}
export async function gateways(db:Db=prisma) {
  const rows=await db.appFlag.findMany({where:{key:{startsWith:prefix}},orderBy:{key:'asc'}});
  return rows.map(row=>{
    const [name,host,hub,dell,iface,port,pub,pin]=JSON.parse(row.value||'');
    const value=Buffer.from(JSON.stringify({hub,dell,iface,port,public:pub,pin})).toString('base64url');
    const g=decode(value,iface,name,host);
    if(row.key!==prefix+g.id) throw Error('IDENTITY');
    return g;
  });
}
export function conflicts(g:Gateway,list:Gateway[]) {
  return list.some(o=>o.public===g.public || o.id===g.id || o.dell===g.dell || o.dell===g.hub || g.dell===o.hub ||
    deriveSubnetPrefix(g.hub)===deriveSubnetPrefix(o.hub) || (g.host===o.host && g.port===o.port));
}
type Binding = Pick<remoteSite,'hubPublicIp'|'hubTunnelIp'|'dellTunnelIp'|'wgInterface'|'wgPort'|'apiPort'|'coaPort'|'kind'|'tunnelIp'>;
export function matches(g:Gateway,s:Binding) {
  return g.hub===s.hubTunnelIp && g.host===s.hubPublicIp && g.dell===s.dellTunnelIp && g.iface===s.wgInterface &&
    g.port===s.wgPort && (s.kind==='v7'||s.kind==='relay') && [s.apiPort,s.coaPort].every(n=>n>=1024&&n!==48961) &&
    deriveSubnetPrefix(g.hub)===deriveSubnetPrefix(s.tunnelIp) && Number(s.tunnelIp.split('.')[3])>=3 &&
    Number(s.tunnelIp.split('.')[3])<255;
}
// This is the older of the two legs at observation time. Include the time since the
// observation before allowing any follow-up operation based on cached API evidence.
export function freshManagement(s:Pick<remoteSite,'lastVerifiedAt'|'lastHandshakeAgeSec'|'lastApiReachable'|'lastReturnRouteOk'|'status'>,now=Date.now()) {
  const age=s.lastHandshakeAgeSec;
  const elapsed=s.lastVerifiedAt ? now-s.lastVerifiedAt.getTime() : -1;
  return s.status==='connected' && s.lastApiReachable && s.lastReturnRouteOk &&
    elapsed>=0 && age!==null && Number.isSafeInteger(age) && age>=0 && age*1000+elapsed<=180000;
}

const version=(v:unknown)=>typeof v==='string'&&/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v)?v:null;
const recoveryProtocol=(v:string|null)=>!!v && /^1\.[1-9]\d*\.\d+$/.test(v);

export async function gatewayPreflight(enrollment:boolean) {
  const reply=await invokeRemoteSiteHelper({action:'gateway',op:'preflight',authorized:true},false);
  // Only the installed local helper can attest its version. Do not expose raw helper responses.
  const local=reply.ok===true && reply.action==='gateway-preflight';
  const dellVersion=local?version(reply.dellVersion):null;
  const tools=local?z.object({wg:z.boolean(),ip:z.boolean(),nft:z.boolean()}).safeParse(reply.tools).data:undefined;
  const vault=(process.env.SECRETS_ENCRYPTION_KEY||'').trim().length>=16;
  const helper=recoveryProtocol(dellVersion);
  const host=local && reply.host===true;
  const complete=helper && host && !!(tools?.wg && tools.ip && tools.nft) && vault && enrollment;
  return {helper,host,dellVersion,tools:tools??null,vault,enrollment,complete};
}

export async function command(g:Gateway,op:'pair'|'health'|'unpair'|'preview'|'inspect'|'apply'|'rollback'|'suspend'|'revoke'|'isolate',s?:remoteSite) {
  if(['aws','AWS_ONLY'].includes(process.env.RADIUSPLUS_DEPLOYMENT_MODE||'') || (s && (!matches(g,s) || s.onboardingMode!==g.id || !s.wgPublicKey)))
    throw Error('BINDING');
  const gateway={hub:g.hub,dell:g.dell,iface:g.iface,port:g.port,pin:g.pin,public:g.public};
  const site=s && {id:s.id,ip:s.tunnelIp,nas:s.nasSourceIp,key:s.wgPublicKey,api:s.apiPort,coa:s.coaPort,
    existing:s.existingPeer,radius:s.radiusEnabled};
  const res=await invokeRemoteSiteHelper({action:'gateway',op:op==='unpair'?'unpair_confirm':op,authorized:true,gateway,site}, !['inspect','preview','health'].includes(op));
  if(!res.ok) throw Error(/^[A-Z_]{2,40}$/.test(res.code||'')?res.code:'UNAVAILABLE');
  if(op==='unpair' && (res.revoked!==true || res.confirmed!==true)) throw Error('RECEIPT_REQUIRED');
  const count=(n:unknown)=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0?n:null;
  const agentVersion=version(res.version),dellVersion=version(res.dellVersion);
  // Both hosts need the 1.1 recovery protocol. Never infer a helper version from a remote reply.
  const age=count(res.age),dellAge=count(res.dellAge);
  const legsFresh=age!==null && dellAge!==null && age<=180 && dellAge<=180;
  const adopted=s?.existingPeer===true && res.adopted===true;
  const path=legsFresh && res.routes===true && res.pending===false;
  // Existing peers are inspected without claiming ownership of their external firewall.
  const ready=path && s?.existingPeer===false && res.adopted===false && res.ready===true && res.firewall===true;
  return {ready,adopted,
    ...(op==='isolate'?{dellClosed:res.dellClosed===true,gatewayClosed:res.gatewayClosed===true}:{}),
    readOnlyPath:adopted&&path&&op==='inspect',routes:res.routes===true,firewall:res.firewall===true,age,dellAge,
    ...(op==='health'||op==='pair'?{
      uptime:count(res.uptime),ramUsed:count(res.ramUsed),ramTotal:count(res.ramTotal),
      busyTicks:count(res.busyTicks),totalTicks:count(res.totalTicks),
      recovery:count(res.recovery),dellRecovery:count(res.dellRecovery),dellVersion,
      recoverySupported:recoveryProtocol(agentVersion)&&recoveryProtocol(dellVersion),
    }:{}),
    rx:count(res.rx),tx:count(res.tx),pending:res.pending===true,sites:count(res.sites),version:agentVersion};
}
// Surface only a reviewed category. Never forward host errors or command output.
export function gatewayFault(error:unknown){
  switch(error instanceof Error ? error.message : ''){
    case 'FIREWALL_DRIFT': return 'FIREWALL_DRIFT';
    case 'ROUTE_CONFLICT': case 'ROUTE_OVERLAP': case 'ANCHOR_ROUTE': return 'ROUTE_CONFLICT';
    case 'FORWARD_DISABLED': return 'FORWARD_DISABLED';
    case 'RECOVERY_REQUIRED': return 'RECOVERY_REQUIRED';
    case 'PERSISTENCE_UNKNOWN': case 'PERSISTENT_CONFLICT': case 'PERSISTENT_KEY':
    case 'SAVE_CONFIG': case 'PEER_CONFIG': return 'PERSISTENCE';
    case 'PEER_CONFLICT': case 'SITE_CONFLICT': case 'ADOPTION_MISMATCH':
    case 'KEY_COLLISION': case 'OWNER_CHANGED': return 'PEER_CONFLICT';
    case 'PIN_MISMATCH': case 'GATEWAY_IDENTITY': case 'DELL_IDENTITY': case 'LOCAL_IDENTITY':
    case 'ANCHOR_KEY': case 'NOT_PAIRED': case 'REVOKED': case 'IDENTITY': return 'IDENTITY';
    case 'LOCK_BUSY': return 'BUSY';
    case 'HELPER_NOT_INSTALLED': return 'HELPER_NOT_INSTALLED';
    default: return 'UNAVAILABLE';
  }
}

export async function inspectSite(s:remoteSite) {
  const g=(await gateways()).find(g=>g.id===s.onboardingMode);
  if(!g) throw Error('MISSING_GATEWAY');
  return command(g,'inspect',s);
}

// Serialize the brief synchronous RPC across application workers. A crashed process cannot hold it indefinitely.
export async function exclusive<T>(id:string,work:()=>Promise<T>):Promise<T> {
  const key='links.lock.'+identifier.parse(id);
  const value=randomUUID();
  await prisma.appFlag.deleteMany({where:{key,createdAt:{lt:new Date(Date.now()-300000)}}});
  await prisma.appFlag.create({data:{key,value}});
  try {return await work();}
  finally {await prisma.appFlag.deleteMany({where:{key,value}});}
}
