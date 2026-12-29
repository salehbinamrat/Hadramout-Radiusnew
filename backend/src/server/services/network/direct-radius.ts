import { execFile } from 'node:child_process';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { promisify } from 'node:util';
import { z } from 'zod';

export const privateHost = (v: string) => isIPv4(v) && /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(v);
export const safeNasKey = (v: string) => /^[A-Za-z0-9_!@%+=.-]{16,96}$/.test(v);
const port = z.number().int().min(1).max(65535);
const note = z.string().trim().max(100).optional();
export const directConnection = z.object({
  method: z.enum(['LAN_DIRECT','PRIVATE_ROUTED','ADVANCED']),
  serverIp: z.string().trim().refine(privateHost),
  backupIp: z.string().trim().refine(privateHost).optional(),
  sharedBackupConfirmed: z.boolean().optional(),
  authPort: port.default(1812), accountingPort: port.default(1813),
  service: z.enum(['hotspot','ppp','both']),
  managed: z.boolean().default(false), branch: note, model: note, version: note,
}).strict();

function usableHost(ip:string,mask:string){
  if(!privateHost(ip)||!isIPv4(mask))return false;
  const space=~bits(mask), offset=bits(ip)&space;
  return space>=0 && !(space&(space+1)) && (space<=1||(offset!==0&&offset!==space));
}
export function localServers(interfaces = networkInterfaces()) {
  return Object.entries(interfaces).filter(([name])=>!/^(docker|br-|veth|virbr|lo$)/.test(name))
    .flatMap(([dev, rows])=>(rows ?? []).filter(row=>!row.internal && usableHost(row.address,row.netmask))
      .map(row=>({dev, address:row.address, mask:row.netmask,tunnel:/^(?:wg|tun|tap|tailscale|zerotier|ppp|ipsec|zt\w{6})/i.test(dev)})));
}

type Path = { dev?:string; gateway?:string; type?:string; dst?:string };
async function lookup(source:string, server:string): Promise<Path> {
  const {stdout} = await promisify(execFile)('/usr/sbin/ip',['-j','-4','route','get',source,'from',server],{timeout:2000,maxBuffer:8192});
  const match=await promisify(execFile)('/usr/sbin/ip',['-j','-4','route','get','fibmatch',source,'from',server],{timeout:2000,maxBuffer:8192});
  const prefix=JSON.parse(match.stdout)[0]?.dst;
  if(!prefix || prefix==='default' || !privateHost(prefix.split('/')[0])) throw Error('PRIVATE_ROUTE');
  return JSON.parse(stdout)[0];
}
function bits(ip:string) {
  return ip.split('.').reduce((n,b)=>(n<<8)|Number(b),0);
}

// This proves only a kernel return route. Authentication still needs a real request.
export async function pathIssue(c:z.infer<typeof directConnection>, management:string, source:string, coa:number,
    hosts:{address:string;dev:string;mask:string;tunnel?:boolean}[]=localServers(), route=lookup) {
  const host=hosts.find(h=>h.address===c.serverIp);
  if (!host) return 'اختر عنوانًا خاصًا موجودًا على واجهة الخادم.';
  if (c.method==='LAN_DIRECT' && host.tunnel) return 'اختر واجهة الشبكة المحلية أو انتقل إلى شبكة خاصة موجهة.';
  if (![management,source].every(ip=>privateHost(ip)&&!hosts.some(h=>h.address===ip)))
    return 'راجع عنوان الإدارة ومصدر NAS. استخدم عنوانين خاصين بالراوتر دون عناوين الخادم.';
  if (new Set([c.authPort,c.accountingPort,coa]).size!==3) return 'افصل منافذ المصادقة والمحاسبة والفصل.';
  if(c.backupIp && (!c.sharedBackupConfirmed || [management,source,c.serverIp].includes(c.backupIp)))
    return 'أكد مشاركة الاحتياطي لنفس قاعدة الحسابات والسجل المركزي واختر وجهة مختلفة.';
  for (const target of new Set([source,management,...(c.backupIp?[c.backupIp]:[])])) {
    try {
      const result = await route(target,c.serverIp);
      if (!result.dev || result.dev==='lo' || (result.type && result.type!=='unicast') || result.dst !== target ||
          (result.gateway && !privateHost(result.gateway))) throw new Error();
      if(!result.gateway && result.dev===host.dev && !usableHost(target,host.mask))
        return 'العنوان محجوز للشبكة أو للبث. راجع القناع وعنوان الجهاز.';
      if (c.method==='LAN_DIRECT' && target!==c.backupIp) {
        const mask=bits(host.mask), addr=bits(target);
        if(result.gateway || result.dev!==host.dev || ((addr^bits(host.address))&mask)!==0 ||
          (~mask>1 && ((addr&~mask)===0 || (addr&~mask)===~mask)))
          return 'العنوان خارج الشبكة المباشرة أو محجوز. راجع القناع أو اختر شبكة خاصة موجهة.';
      }
    } catch {
      return 'تعذر إثبات مسار العودة من عنوان الخادم. راجع التوجيه الخاص وأداة ip على الخادم.';
    }
  }
  return null;
}
