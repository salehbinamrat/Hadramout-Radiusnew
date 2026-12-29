import {isIPv4} from 'node:net';

function range(prefix:string){
  const [ip,size,...rest]=prefix.split('/');
  if(rest.length || !isIPv4(ip) || !/^(?:[89]|[12]\d|3[0-2])$/.test(size))return null;
  const start=ip.split('.').reduce((n,i)=>n*256+Number(i),0);
  const width=2**(32-Number(size));
  const minimum=ip.startsWith('10.')?8:ip.startsWith('192.168.')?16:/^172\.(1[6-9]|2\d|3[01])\./.test(ip)?12:33;
  return start%width || Number(size)<minimum?null:{start,end:start+width-1};
}
type Allocation={lanPrefix?:string|null;nasSourceIp:string;tunnelIp:string;hubTunnelIp:string;dellTunnelIp:string};
export function prefixIssue(input:Allocation,others:Allocation[]){
  const mine=input.lanPrefix?range(input.lanPrefix):null;
  if(input.lanPrefix&&!mine)return 'اكتب عنوان شبكة الفرع الخاصة وقناعها بصيغة CIDR.';
  for(const site of [input,...others]){
    const other=site.lanPrefix?range(site.lanPrefix):null;
    if(site!==input && other && mine && mine.start<=other.end && other.start<=mine.end)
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
