import type {router,routerConnection} from '@prisma/client';
import {RouterOSAPI} from 'node-routeros';
import {decryptSecret} from '@/server/crypto/secret-vault';
import {updateDestination} from './gateway-radius';

type Device=router & {connection:routerConnection};
export type DeviceSnapshot={identity:string;entry:string|null;revision:number;stamp:string;source:string;server:string;service:string};
export async function provisionDirect(device:Device,mode:'preview'|'apply'|'rollback',
  expected:DeviceSnapshot|null,authorize:()=>Promise<void>){
  const c=device.connection;
  if(!c.managed||!device.username||!device.password||device.port!==8729||c.source!==device.nasname||
    c.backupIp||!c.syncedAt||!device.isActive||device.authMode!=='radius')throw Error('BINDING');
  const service=c.service==='both'?'hotspot,ppp':c.service;
  if(service!=='hotspot'&&service!=='ppp'&&service!=='hotspot,ppp')throw Error('SERVICE');
  const api=new RouterOSAPI({host:device.ipAddress,port:8729,user:device.username,
    password:decryptSecret(device.password),timeout:5,tls:{rejectUnauthorized:true}});
  api.on('error',()=>{});
  try{
    await api.connect();
    const rows=await api.write('/system/identity/print',['=.proplist=name']);
    if(rows?.length!==1||!rows[0]?.name)throw Error('IDENTITY');
    const binding={id:device.id,nasSourceIp:c.source,dellTunnelIp:c.serverIp};
    const ports={auth:device.ports,acct:c.accountingPort};
    const write=(path:string,args:string[])=>api.write(path,args);
    const entry=await updateDestination(write,binding,'',service,false,{...ports,preview:true});
    const before:DeviceSnapshot={identity:rows[0].name,entry,revision:c.revision,stamp:device.updatedAt.toISOString(),
      source:c.source,server:c.serverIp,service};
    if(mode==='preview')return before;
    if(!expected||JSON.stringify(before)!==JSON.stringify(expected)||Boolean(entry)!==(mode==='rollback'))
      throw Error('CHANGED');
    const remove=mode==='rollback';
    await authorize();
    const after=await updateDestination(async(path,args)=>{
      if(path!=='/radius/print')await authorize();
      return write(path,args);
    },binding,remove?'':decryptSecret(device.secret),service,remove,{...ports,expectedId:entry});
    return {...before,entry:after};
  }finally{
    try{await api.close()}catch{/* session expired */}
  }
}
