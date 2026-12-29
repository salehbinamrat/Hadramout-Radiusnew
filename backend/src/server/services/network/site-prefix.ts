import {isIPv4} from 'node:net';

function range(prefix:string){
  const [ip,size,...rest]=prefix.split('/');
  if(rest.length || !isIPv4(ip) || !/^(?:[89]|[12]\d|3[0-2])$/.test(size))return null;
  const start=ip.split('.').reduce((n,i)=>n*256+Number(i),0);
  const width=2**(32-Number(size));
  const minimum=ip.startsWith('10.')?8:ip.startsWith('192.168.')?16:/^172\.(1[6-9]|2\d|3[01])\./.test(ip)?12:33;
  return start%width || Number(size)<minimum?null:{start,end:start+width-1};
}
type Allocation={kind?:string;onboardingMode?:string;lanPrefix?:string|null;nasSourceIp:string;tunnelIp:string;hubTunnelIp:string;dellTunnelIp:string};
// Shared customer LANs are metadata only for isolated direct peers. Never share a service address.
function hostOnly(site:Allocation){
  return site.kind==='v7' && /^gw_[0-9a-f]{24}$/.test(site.onboardingMode??'') && site.tunnelIp===site.nasSourceIp;
}
export function prefixIssue(input:Allocation,others:Allocation[]){
  const mine=input.lanPrefix?range(input.lanPrefix):null;
  if(input.lanPrefix&&!mine)return 'اكتب عنوان شبكة الفرع الخاصة وقناعها بصيغة CIDR.';
  for(const site of [input,...others]){
    const other=site.lanPrefix?range(site.lanPrefix):null;
    if(site!==input && !(hostOnly(site)&&hostOnly(input)) && other && mine && mine.start<=other.end && other.start<=mine.end)
      return 'تتداخل شبكة الفرع مع شبكة موقع مسجّل.';
    for(const [lan,peer] of [[mine,site],[other,input]] as const){
      if(!lan)continue;
      const addresses=[peer.hubTunnelIp,peer.tunnelIp,peer.dellTunnelIp];
      if(site!==input)addresses.push(peer.nasSourceIp);
      for(const address of addresses){
        const target=range(address+'/32');
        if(target&&target.start>=lan.start&&target.start<=lan.end)return 'شبكة الفرع تتداخل مع عنوان نفق أو عميل موقع آخر.';
      }
    }
  }
  return null;
}

export function transferAddress(site:Allocation & {slot:number}, dest:{hub:string;dell:string;id:string},
  others:Allocation[]){
  const prefix=dest.hub.slice(0,dest.hub.lastIndexOf('.')+1);
  const used=new Set(others.flatMap(s=>[s.tunnelIp,s.nasSourceIp,s.hubTunnelIp,s.dellTunnelIp]));
  for(let i=0;i<252;i++){
    const ip=prefix+((site.slot-3+i)%252+3);
    if(used.has(ip)||ip===dest.hub||ip===dest.dell)continue;
    if(!prefixIssue({...site,tunnelIp:ip,nasSourceIp:ip,hubTunnelIp:dest.hub,dellTunnelIp:dest.dell,onboardingMode:dest.id},others))return ip;
  }
  return null;
}
