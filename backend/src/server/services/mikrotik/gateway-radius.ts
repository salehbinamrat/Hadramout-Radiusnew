import type {remoteSite,router} from '@prisma/client';
import {RouterOSAPI} from 'node-routeros';
import {decryptSecret} from '@/server/crypto/secret-vault';

type Device = Pick<router,'id'|'ipAddress'|'port'|'username'|'password'|'secret'|'authMode'|'isActive'|'ports'|'nasname'>;
type Binding = Pick<remoteSite,'id'|'kind'|'routerId'|'apiPort'|'nasSourceIp'|'dellTunnelIp'|'wgPublicKey'>;
type Write=(path:string,args:string[])=>Promise<Record<string,string>[]>;

// Only the NAS destination is managed. Never change an existing profile, PPP AAA, incoming CoA,
// routing, NAT or the order of unrelated RADIUS destinations.
type Change = {auth:number;acct:number;preview?:boolean;expectedId?:string|null};
export async function updateDestination(write:Write,s:Pick<Binding,'id'|'dellTunnelIp'|'nasSourceIp'>,secret:string,
    service:'hotspot'|'ppp'|'hotspot,ppp',remove:boolean, change?:Change) {
  const auth=String(change?.auth??1812),acct=String(change?.acct??1813);
  const tag='hr-managed-'+s.id;
  const read=async()=>{
    const rows=await write('/radius/print',['=.proplist=.id,address,src-address,service,comment,authentication-port,accounting-port,disabled']);
    if(!Array.isArray(rows)) throw Error('RADIUS_READ');
    const target=rows.filter(r=>r.comment===tag || (!remove && r.address===s.dellTunnelIp));
    if(target.length>1) throw Error('RADIUS_CONFLICT');
    const row=target[0];
    if(row && (row.comment!==tag || row.address!==s.dellTunnelIp || row['src-address']!==s.nasSourceIp ||
       row.service?.split(',').sort().join(',')!==service || String(row['authentication-port'])!==auth|| String(row['accounting-port'])!==acct ||
       !/^\*[A-Fa-f0-9]+$/.test(row['.id']))) throw Error('RADIUS_OWNER');
    if(!remove && rows.some(r=>r!==row&&(!r.service||r.service.split(',').some(x=>service.split(',').includes(x))))) throw Error('SERVICE_CONFLICT');
    return row;
  };
  const current=await read();
  if(change?.preview)return current?.['.id']??null;
  if(change && (current?.['.id']??null)!==change.expectedId)throw Error('RADIUS_CHANGED');
  if(remove){
    if(current)await write('/radius/remove',['=.id='+current['.id']]);
  }else if(!current){
    if(!(change?/^[A-Za-z0-9_!@%+=.-]{16,96}$/:/^[A-Za-z0-9_-]{32}$/).test(secret))throw Error('NAS_SECRET');
    await write('/radius/add',['=address='+s.dellTunnelIp,'=src-address='+s.nasSourceIp,
      '=service='+service,'=authentication-port='+auth,'=accounting-port='+acct,'=secret='+secret,'=comment='+tag]);
  }
  const found=await read();
  if(remove?!!found:(!found||!['false','no'].includes(String(found.disabled)))) throw Error('RADIUS_UNCONFIRMED');
  return found?.['.id']??null;
}

export async function provisionDestination(s:Binding,device:Device,service:'hotspot'|'ppp',remove:boolean) {
  if(s.kind!=='v7' || !s.wgPublicKey || !device.username || !device.password || device.id!==s.routerId ||
     !device.isActive || (device.authMode!=='radius' && !(remove && device.authMode==='local')) || device.ipAddress!==s.nasSourceIp ||
     device.nasname!==s.nasSourceIp || device.port!==s.apiPort || device.ports!==1812) throw Error('NAS_BINDING');
  let api:RouterOSAPI|undefined;
  try{
    api=new RouterOSAPI({host:device.ipAddress,user:device.username,password:decryptSecret(device.password),
      port:device.port,timeout:5,...(device.port===8729&&{tls:{rejectUnauthorized:true}})});
    await api.connect();
    const client=api;
    const identity=await client.write('/interface/wireguard/print',['=.proplist=public-key,disabled']);
    if(identity.filter(r=>r['public-key']===s.wgPublicKey&&['false','no'].includes(String(r.disabled))).length!==1)
      throw Error('IDENTITY');
    await updateDestination((path,args)=>client.write(path,args),s,remove?'':decryptSecret(device.secret),service,remove);
  }catch{
    // Never return the RouterOS trap or command arguments, even on a timeout.
    throw Error('RADIUS_UNCONFIRMED');
  }finally{
    try{await api?.close();}catch{ /* Already closed. */ }
  }
}
