import type {remoteSite,router} from '@prisma/client';
import {RouterOSAPI} from 'node-routeros';
import {decryptSecret} from '@/server/crypto/secret-vault';

type Device = Pick<router,'id'|'ipAddress'|'port'|'username'|'password'|'secret'|'authMode'|'isActive'|'ports'|'nasname'>;
type Binding = Pick<remoteSite,'id'|'kind'|'routerId'|'apiPort'|'nasSourceIp'|'dellTunnelIp'|'wgPublicKey'>;
type Write=(path:string,args:string[])=>Promise<Record<string,string>[]>;

// Only the NAS destination is managed. Never change an existing profile, PPP AAA, incoming CoA,
// routing, NAT or the order of unrelated RADIUS destinations.
export async function updateDestination(write:Write,s:Binding,secret:string,service:'hotspot'|'ppp',remove:boolean) {
  const tag='hr-managed-'+s.id;
  const read=async()=>{
    const rows=await write('/radius/print',['=.proplist=.id,address,src-address,service,comment,authentication-port,accounting-port,disabled']);
    if(!Array.isArray(rows)) throw Error('RADIUS_READ');
    const target=rows.filter(r=>r.comment===tag || (!remove && r.address===s.dellTunnelIp));
    if(target.length>1) throw Error('RADIUS_CONFLICT');
    const row=target[0];
    if(row && (row.comment!==tag || row.address!==s.dellTunnelIp || row['src-address']!==s.nasSourceIp ||
       row.service!==service || String(row['authentication-port'])!=='1812'|| String(row['accounting-port'])!=='1813' ||
       !/^\*[A-Fa-f0-9]+$/.test(row['.id']))) throw Error('RADIUS_OWNER');
    if(!remove && rows.some(r=>r!==row&&(!r.service||r.service.split(',').includes(service)))) throw Error('SERVICE_CONFLICT');
    return row;
  };
  const current=await read();
  if(remove){
    if(current)await write('/radius/remove',['=.id='+current['.id']]);
  }else if(!current){
    if(!/^[A-Za-z0-9_-]{32}$/.test(secret))throw Error('NAS_SECRET');
    await write('/radius/add',['=address='+s.dellTunnelIp,'=src-address='+s.nasSourceIp,
      '=service='+service,'=authentication-port=1812','=accounting-port=1813','=secret='+secret,'=comment='+tag]);
  }
  const found=await read();
  if(remove?!!found:(!found||!['false','no'].includes(String(found.disabled)))) throw Error('RADIUS_UNCONFIRMED');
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
