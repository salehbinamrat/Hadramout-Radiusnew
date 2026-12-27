// Only public topology and placeholders. No key handling, transport, or persistence.
export type Site = {kind:'v7'|'relay'; slot:string; nas:string};
export type Gateway = {hosting?:'gateway'|'aws'; host:string; port:string; subnet:string; existing:string; sites:Site[]};
export type Template = {id:string; name:string; ip:string; text:string; peers:string[][]; port?:number; forwards:boolean; verifyIsolation?:boolean; router:boolean};
export const defaults: Gateway={host:'',port:'51820',subnet:'10.242.31.0/24',existing:'',sites:[]};
const invalid=(msg:string):never=>{throw new Error(msg);};
function number(value:string,min:number,max:number){
  const n=Number(value);
  return Number.isInteger(n) && n>=min && n<=max && String(n)===value;
}
function ip(value:string) {
  const parts=value.split('.');
  if(parts.length!==4||!parts.every(v=>number(v,0,255)))invalid('تحقق من كتابة عناوين IPv4 بالأرقام والنقاط فقط.');
  return parts.reduce((v,p)=>256*v+Number(p),0);
}
function privateIp(value:string){
  ip(value);
  const [a,b]=value.split('.').map(Number);
  return a===10||a===172&&b>=16&&b<=31||a===192&&b===168;
}
function endpoint(value:string) {
  if(!value) invalid('أدخل عنوان IPv4 العام الثابت للبوابة.');
  const [a,b,c]=value.split('.').map(Number);
  if(privateIp(value)||a===0||a===127||a>=224||a===100&&b>=64&&b<=127||
    a===169&&b===254||a===192&&(b===0&&(c===0||c===2)||b===88&&c===99)||
    a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113)
    invalid('يلزم عنوان IPv4 عام للبوابة. لا تستخدم عنوانًا محليًا أو مشتركًا أو مخصصًا للأمثلة.');
}
function network(value:string){
  const [addr,bits,...extra]=value.split('/');
  if(extra.length||!number(bits,0,32))invalid('أدخل الشبكات الحالية بصيغة CIDR وفاصلة بين الشبكات.');
  const size=2**(32-Number(bits));
  const start=ip(addr);
  if(start%size!==0)invalid('استخدم عنوان بداية الشبكة مع طول البادئة.');
  return [start,start+size-1];
}
const hosts=(ips:string[])=>ips.map(v=>v+'/32').join(', ');
export function planGateway(g:Gateway):Template[]{
  endpoint(g.host);
  if(g.hosting!==undefined&&g.hosting!=='gateway'&&g.hosting!=='aws')invalid('حدّد خادم راديوس أولًا.');
  const aws=g.hosting==='aws';
  if(aws&&!g.sites.length)invalid('أضف موقعًا بعيدًا لإنشاء قالب راديوس السحابي.');
  if(aws&&!g.existing.split(/[\s,،]+/).some(Boolean))invalid('أدخل شبكات السحابة والمواقع بصيغة CIDR لفحص التداخل.');
  if(['1700','1812','1813','3799'].includes(g.port))invalid('اختر منفذًا مختلفًا عن منافذ راديوس والفصل.');
  if(!number(g.port,1024,65535))invalid('اختر منفذ UDP من 1024 إلى 65535.');
  if(!g.subnet.endsWith('/24')||!privateIp(g.subnet.split('/')[0]))invalid('استخدم شبكة نفق خاصة بحجم /24.');
  const [low,high]=network(g.subnet);
  for(const range of g.existing.trim().split(/[\s,،]+/).filter(Boolean)){
    const [start,end]=network(range);
    if(start<=high&&end>=low)invalid('تتداخل شبكة النفق مع شبكة موجودة. غيّر شبكة النفق قبل المتابعة.');
  }
  const prefix=g.subnet.slice(0,-4);
  const hub=prefix+'1',mini=prefix+'2',address=g.host+':'+g.port;
  const slots=new Set<string>(),sources=new Set<string>();
  const sites=g.sites.map(s=>{
    if(!number(s.slot,3,254)||slots.has(s.slot))invalid('لكل موقع رقم فريد من 3 إلى 254.');
    slots.add(s.slot);
    if(s.kind!=='v7'&&s.kind!=='relay')invalid('اختر نوع ربط الموقع.');
    const host=prefix+s.slot;
    const src=s.kind==='v7'?host:s.nas;
    if(s.kind==='relay'&&(!src||!privateIp(src)||ip(src)>=low&&ip(src)<=high))
      invalid('يلزم عنوان NAS خاص وفريد خارج شبكة النفق لكل بوابة وسيطة.');
    if(sources.has(src))invalid('يتكرر مصدر NAS. خصّص عنوان مصدر فريدًا لكل راوتر.');
    sources.add(src);
    return {...s,host,src,id:'site'+s.slot};
  });
  const file=(id:string,local:string,peers:{id:string;ips:string[]}[])=>[
    '# Review offline. Replace placeholders on the target device only.',
    '[Interface]', 'Address = '+local+'/32', 'PrivateKey = <LOCAL_PRIVATE_KEY>',
    ...(id==='hub'?['ListenPort = '+g.port]:[]),
    ...peers.flatMap(peer=>['','[Peer]','PublicKey = <'+peer.id.toUpperCase()+'_PUBLIC_KEY>',
      'AllowedIPs = '+hosts(peer.ips),...(id==='hub'?[]:['Endpoint = '+address,'PersistentKeepalive = 25'])]),
  ].join('\n');
  const hubPeers=sites.map(s=>({id:s.id,ips:s.kind==='relay'?[s.host,s.src]:[s.host]}));
  if(!aws)hubPeers.unshift({id:'mini',ips:[mini]});
  const miniPeers=[hub,...sources];
  const output:Template[]=[
    {id:'hub',name:aws?'AWS · راديوس':'بوابة VPS',ip:hub,port:Number(g.port),peers:hubPeers.map(p=>p.ips),forwards:!aws&&sites.length>0,verifyIsolation:aws,
      router:false,text:file('hub',hub,hubPeers)},
  ];
  if(!aws)output.push({id:'mini',name:'Mini PC · راديوس',ip:mini,peers:[miniPeers],forwards:false,
      router:false,text:file('mini',mini,[{id:'hub',ips:miniPeers}])});
  for(const s of sites){
    const router=s.kind==='v7';
    const ips=aws?[hub]:[hub,mini];
    const name='hr-wg'+s.slot;
    const text=router?[
      '# RouterOS v7 only. Create once, after reviewing existing routes and interface names.',
      '/interface/wireguard/add name='+name+' disabled=yes',
      '/ip/address/add address='+s.host+'/32 interface='+name,
      '/interface/wireguard/peers/add interface='+name+' public-key="<HUB_PUBLIC_KEY>" endpoint-address='+g.host+
        ' endpoint-port='+g.port+' allowed-address='+hosts(ips).replaceAll(' ','')+' persistent-keepalive=25s',
      ...ips.map(addr=>'/ip/route/add dst-address='+addr+'/32 gateway='+name),
      '# Exchange public keys, check firewall and routes, then enable the interface manually.',
      '# RADIUS destination '+(aws?hub:mini)+' via source '+s.src,
    ].join('\n'):file(s.id,s.host,[{id:'hub',ips}]);
    output.push({id:s.id,ip:s.host,name:'موقع '+s.slot+(router?' · RouterOS 7':' · وسيط Linux'),
      router,peers:[ips],forwards:!router,text});
  }
  return output;
}

function fields(raw:unknown,names:string[]){
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).sort().join(',')!==[...names].sort().join(','))
    invalid('صيغة التقرير غير مطابقة. استخدم ملف الفحص المخصّص فقط.');
}
export function inspectReport(json:string,devices:Template[],now=Math.floor(Date.now()/1000)){
  if(json.length>65536)invalid('تجاوز التقرير الحجم المسموح.');
  let d;
  try {d=JSON.parse(json);} catch {return invalid('تعذّر قراءة تقرير JSON.');}
  const withRoutes=d?.version===3;
  const review=d?.version===2||withRoutes;
  fields(d,['version','local','port','at','forward','peers',...(review?['change']:[])]);
  if((d.version!==1&&!review)||typeof d.forward!=='boolean'||!Number.isSafeInteger(d.at)||!Array.isArray(d.peers)||
      !Number.isInteger(d.port)||d.port<1||d.port>65535)invalid('بيانات الفحص غير صالحة.');
  if(now-d.at>300||d.at>now+30)invalid('التقرير قديم أو ساعة الجهاز غير متزامنة. أعد الفحص خلال خمس دقائق.');
  const found=devices.find(device=>!device.router&&device.ip===d.local);
  if(!found||found.port&&found.port!==d.port)return invalid('عنوان الواجهة أو منفذ البوابة لا يطابق الخطة.');
  const expected=new Set(found.peers.map(list=>[...list].sort().join(',')));
  let change: {mode:'rotate'|'revoke';allowed:string[];before:number;routeStatus?:'present'|'unknown'|'clear'}|undefined;
  let changedGroup='';
  if(review){
    fields(d.change,['mode','allowed','before',...(withRoutes?['routeStatus']:[])]);
    if(withRoutes&&(d.change.mode!=='revoke'||!['clear','present','unknown'].includes(d.change.routeStatus)))
      invalid('بيانات مسارات الموقع المسحوب غير صالحة.');
    const {mode,allowed,before}=d.change;
    if((mode!=='rotate'&&mode!=='revoke')||!Number.isSafeInteger(before)||before>=d.at||d.at-before>3600||
        !Array.isArray(allowed)||!allowed.length||!allowed.every((v:unknown)=>typeof v==='string'&&privateIp(v))||
        new Set(allowed).size!==allowed.length||allowed.includes(found.ip)||
        !allowed.some((v:string)=>Math.floor(ip(v)/256)===Math.floor(ip(found.ip)/256)))
      invalid('بيانات تغيير النظير غير صالحة.');
    if(mode==='revoke'){
      // A removed site is absent from the current plan. Only a hub can report its
      // tunnel host (slots 3–254) and, for a relay, one NAS outside the tunnel.
      const tunnel=allowed.filter((v:string)=>Math.floor(ip(v)/256)===Math.floor(ip(found.ip)/256));
      if(found.id!=='hub'||allowed.length>2||tunnel.length!==1||!number(tunnel[0].split('.')[3],3,254))
        invalid('تحقق من عنوان الموقع المسحوب وعنوان جهاز NAS في تقرير البوابة.');
    }
    changedGroup=[...allowed].sort().join(',');
    if(mode==='rotate'?!expected.has(changedGroup):found.peers.flat().some(addr=>allowed.includes(addr)))
      invalid('التغيير لا يطابق عناوين الخطة. راجع عناوين النظير والمواقع الأخرى.');
    change=mode==='revoke'
      ? {mode,allowed,before,routeStatus:withRoutes?d.change.routeStatus:'unknown'}
      : {mode,allowed,before};
  }
  let recent=0,active=0,extra=0;
  let rotated=false;
  for(const row of d.peers){
    fields(row,['allowed','age','rx','tx']);
    if(!Array.isArray(row.allowed)||!row.allowed.every((v:unknown)=>typeof v==='string'&&privateIp(v))||
       typeof row.rx!=='boolean'||typeof row.tx!=='boolean'||row.age!==null&&(!Number.isSafeInteger(row.age)||row.age<0))
       invalid('صف النظير غير صالح.');
    const group=[...row.allowed].sort().join(',');
    if(change?.mode==='revoke'&&change.allowed.some(addr=>row.allowed.includes(addr)))
      invalid('لا يزال أحد عناوين النظير المسحوب ظاهرًا في التقرير.');
    if(change?.mode==='rotate'&&group===changedGroup){
      if(rotated||row.age===null||row.age>180||d.at-row.age<=change.before||!row.rx||!row.tx)
        invalid('لا توجد مصافحة حديثة وبيانات في الاتجاهين بعد التبديل.');
      rotated=true;
    }
    if(!expected.delete(group)){extra++;continue;}
    if(row.age!==null&&row.age+Math.max(0,now-d.at)<=180){
      recent++;
      if(row.rx&&row.tx)active++;
    }
  }
  if(change&&(extra||expected.size||change.mode==='rotate'&&!rotated))
    invalid('تغيّر نطاق مواقع أخرى أو غاب النظير. راجع الخطة قبل اعتماد التغيير.');
  const forwardingMissing=found.forwards&&!d.forward;
  // Host forwarding alone does not establish whether the firewall isolates
  // sites. For an AWS endpoint, require an operator review before showing green.
  const forwardingUnexpected=found.verifyIsolation===true&&d.forward;
  return {name:found.name,change,at:d.at,total:found.peers.length,recent,active,extra,missing:expected.size,forwardingMissing,forwardingUnexpected,
    healthy:!extra&&!forwardingMissing&&!forwardingUnexpected&&active===found.peers.length&&
      (change?.mode!=='revoke'||change.routeStatus==='clear')};
}
