import { execFile } from 'node:child_process';
import type { remoteSite } from '@prisma/client';
import type { Gateway } from './services/network/gateway-registry';
import { isIPv4 } from 'node:net';

type Target = Pick<remoteSite, 'kind'|'hubTunnelIp'|'hubPublicIp'|'dellTunnelIp'|'wgInterface'|'wgPort'|
  'tunnelIp'|'nasSourceIp'|'apiPort'|'coaPort'|'slot'|'existingPeer'|'routerOsVersion'> & {wgPublicKey?:string|null};
type Bound = Target & Pick<remoteSite,'id'|'onboardingMode'|'radiusEnabled'>;

export function pppMatches(g: Gateway, s: Target) {
  const slot = Number(s.tunnelIp.split('.')[3]);
  return s.kind==='v6_l2tp' && !s.existingPeer && !s.wgPublicKey &&
    /^6\.\d{1,3}\.\d{1,3}$/.test(s.routerOsVersion) && Number.isInteger(s.slot) && s.slot>=3 && s.slot<=999999 &&
    g.hub===s.hubTunnelIp && g.host===s.hubPublicIp && g.dell===s.dellTunnelIp &&
    g.iface===s.wgInterface && g.port===s.wgPort && [8728,8729].includes(s.apiPort) && [1700,3799].includes(s.coaPort) &&
    [g.hub,g.dell,g.host,s.tunnelIp].every(isIPv4) && s.tunnelIp===s.nasSourceIp &&
    ![g.hub,g.dell].includes(s.tunnelIp) && slot>=3 && slot<=254 &&
    s.tunnelIp.split('.').slice(0,3).join('.')===g.hub.split('.').slice(0,3).join('.');
}

// The initial script contains no usable secrets. Supply them in WinBox over a
// trusted channel only after the operator has reviewed and applied the far end.
export function pppBootstrap(g:Gateway, s:Target, board:string) {
  if(!pppMatches(g,s)||!/^[A-Za-z0-9][A-Za-z0-9 +_.-]{1,63}$/.test(board))return '';
  const dev='hr-ppp-'+s.slot;
  return [
    '{',
    ':if ([/system resource get board-name] != "'+board+'") do={ :error "Check board" }',
    ':if ([:pick [/system resource get version] 0 '+s.routerOsVersion.length+'] != "'+s.routerOsVersion+
      '" || [:pick [/system resource get version] '+s.routerOsVersion.length+' '+(s.routerOsVersion.length+1)+'] != " ") do={ :error "Check RouterOS build" }',
    ':if ([:len [/interface find where name="'+dev+'"]] > 0) do={ :error "Interface exists" }',
    ':if ([:len [/ip address find where address~"^'+s.tunnelIp.replaceAll('.','[.]')+'/"]] > 0) do={ :error "Address in use" }',
    ':if ([:len [/ip route find where dst-address="'+g.dell+'/32"]] > 0) do={ :error "Route exists" }',
    '/interface l2tp-client add name='+dev+' user=hr-'+s.slot+' connect-to='+g.host+
      ' use-ipsec=yes allow=mschap2 add-default-route=no use-peer-dns=no disabled=yes comment="'+dev+'"',
    ':do { /ip route add dst-address='+g.dell+'/32 gateway='+dev+' disabled=yes comment="'+dev+'" } on-error={',
    '  /interface l2tp-client remove [find where name="'+dev+'" and comment="'+dev+'" and disabled=yes]',
    '  :error "Site route failed"',
    '}','}',
  ].join('\n');
}

// Manual and one-time registration must both leave the new interface disabled.
export function disabledBootstrap(script:string) {
  const lines=script.split('\n');
  const safe=lines.filter(line=>!/^  \/interface\/wireguard\/enable \[find where name="hr-site-\d+"\]$/.test(line));
  if(script.includes('/interface/wireguard/add') && (safe.length!==lines.length-1 ||
    !script.includes(' disabled=yes ') || safe.some(line=>line.includes('/wireguard/enable'))))throw Error('PLAN_CHANGED');
  return safe.join('\n');
}

function invoke(input:unknown) {
  return new Promise<Record<string,unknown>>((resolve,reject)=>{
    const fail=()=>reject(Error('PPP_PREFLIGHT'));
    const proc=execFile('/usr/bin/sudo',['-n','--','/usr/local/sbin/hadramout-managed-link'],
      {timeout:20000,maxBuffer:4096,encoding:'utf8'},(error,stdout)=>{
        if(error)return fail();
        try {
          const result=JSON.parse(stdout);
          if(result?.ok!==true)return fail();
          resolve(result);
        } catch {fail();}
      });
    proc.stdin?.on('error',fail);
    proc.stdin?.end(JSON.stringify(input));
  });
}

export async function checkVacancy(g:Gateway,ip:string,slot:number) {
  const reply=await invoke({op:'vacancy',gateway:{hub:g.hub,dell:g.dell,iface:g.iface,port:g.port,pin:g.pin,public:g.public},
    site:{ip,slot}});
  if(reply.checked!==true)throw Error('PPP_PREFLIGHT');
}

export async function pppCommand(g:Gateway,op:string,s:Bound) {
  if(!['preview','inspect','apply','rollback','suspend'].includes(op)||!pppMatches(g,s)||
    s.onboardingMode!==g.id||['aws','AWS_ONLY','local'].includes(process.env.RADIUSPLUS_DEPLOYMENT_MODE||''))
    throw Error('PPP_BINDING');
  const reply=await invoke({op,gateway:{hub:g.hub,dell:g.dell,iface:g.iface,port:g.port,pin:g.pin,public:g.public},
    site:{id:s.id,ip:s.tunnelIp,nas:s.nasSourceIp,slot:s.slot,api:s.apiPort,coa:s.coaPort,radius:s.radiusEnabled}});
  if(op==='preview'?reply.checked!==true:op!=='inspect'&&reply.committed!==true)throw Error('PPP_PREFLIGHT');
  const dellAge=typeof reply.dellAge==='number'&&Number.isSafeInteger(reply.dellAge)&&reply.dellAge>=0?reply.dellAge:null;
  const ppp=reply.ppp===true, routes=reply.routes===true, firewall=reply.firewall===true;
  return {ready:ppp && routes && firewall && dellAge!==null && dellAge<=180,
    ppp,routes,firewall,age:null,dellAge,readOnlyPath:false,adopted:false,pending:false,rx:null,tx:null,version:'2.0.0'};
}

export async function inspectPpp(site:remoteSite) {
  const {gateways}=await import('./services/network/gateway-registry');
  const g=(await gateways()).find(row=>row.id===site.onboardingMode);
  if(!g)throw Error('MISSING_GATEWAY');
  return pppCommand(g,'inspect',site);
}
