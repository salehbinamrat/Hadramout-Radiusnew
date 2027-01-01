import { routerOsVersion } from '@/lib/routeros-version';
import type { RouterOSAPI } from 'node-routeros';
import { redactSensitiveSecrets } from '@/lib/radius-security-policy';

// Only read settings. Never return raw rows, which can contain NAS secrets.
const sources = [
  ['identity', 'هوية الراوتر', '/system/identity/print'],
  ['radius', 'مدخلات RADIUS', '/radius/print'],
  ['incoming', 'استقبال أوامر CoA', '/radius/incoming/print'],
  ['hotspot', 'ملفات هوتسبوت التي تستخدم RADIUS', '/ip/hotspot/profile/print'],
] as const;

type Field = typeof sources[number][0];
type Outcome = 'success' | 'failed' | 'unsupported';
type Reading = { id: Field; titleAr: string; state: Outcome; detailAr: string };
type Expected = {source:string; server:string; backup:string|null; service:string; auth:number; acct:number};
type Connection = { host: string; port: number; username: string; password: string; expected?:Expected };
type Observation = {id:string;titleAr:string;detailAr:string;status:'pass'|'warn'|'untested'};

export function destinationChecks(rows:Record<string,string>[], expected:Expected):Observation[] {
  const result:Observation[]=[];
  const services=expected.service==='both'?['hotspot','ppp']:[expected.service];
  for(const [index,address] of [expected.server,expected.backup].entries()){
    if(!address)continue;
    for(const service of services){
      const id='destination_'+index+'_'+service;
      const titleAr=(index?'الوجهة الاحتياطية':'الوجهة الأساسية')+' · '+service;
      const selected=rows.filter(r=>r.address===address&&r.service?.split(',').includes(service));
      const row=selected[0];
      const problem=!row?'لم نجد مدخلًا مطابقًا للخدمة. راجع العنوان واسم الخدمة.':
        selected.length!==1?'أكثر من وجهة للخدمة على العنوان نفسه. راجع محددات الخدمة قبل أي تعديل.':
        flag(row.disabled)!==false?'لم يتأكد تفعيل المدخل. راجع حالة الوجهة.':
        row['src-address']!==expected.source?'لم يتطابق المصدر الصريح مع NAS. تحقق من عنوان الحزم الفعلي.':
        Number(row['authentication-port'])!==expected.auth||Number(row['accounting-port'])!==expected.acct?
          'منافذ الوجهة مختلفة. راجع منافذ الاستماع والمصادقة والمحاسبة.':null;
      result.push({id,titleAr,status:problem?'warn':'pass',detailAr:problem??'تطابقت إعدادات المصدر والمنافذ والخدمة. تبقى تجربة الكرت.'});
    }
  }
  return result;
}

// Read-only profile evidence. "received" delegates to the RADIUS reply
// and does not prove what the NAS actually applied to an existing session.
function cadence(service:'ppp'|'hotspot', intervals:unknown[]):Observation {
  const titleAr=service==='ppp'?'دورة محاسبة PPP':'دورة محاسبة الهوتسبوت';
  const id=service+'_cadence';
  const seconds=intervals.map(value=>{
    if(typeof value!=='string')return null;
    const clock=/^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(value);
    if(clock)return Number(clock[1])*3600+Number(clock[2])*60+Number(clock[3]);
    const units=/^(?:(\d{1,2})h)?(?:(\d{1,4})m)?(?:(\d{1,6})s)?$/.exec(value);
    return units&&value?Number(units[1]||0)*3600+Number(units[2]||0)*60+Number(units[3]||0):null;
  });
  const first=seconds[0];
  if(!first || seconds.some(v=>v!==first))return {id,titleAr,status:'warn',
    detailAr:'تعذّر إثبات فاصل موحّد. راجع تفعيل المحاسبة وفاصل كل ملف وقيمة RADIUS المستلمة. الهدف خمس دقائق.'};
  return {id,titleAr,status:first===300?'pass':'warn',
    detailAr:`الفاصل المضبوط ${first} ثانية. الهدف 300 ثانية. يتطلب إثبات وصول التحديثات فحص المحاسبة.`};
}

function summarize(readings: Reading[], authenticated: boolean) {
  const completed = readings.filter(read => read.state === 'success').length;
  const ok = completed === readings.length;
  const state = ok ? 'complete' : completed ? 'partial'
    : readings.every(read => read.state === 'unsupported') ? 'unsupported' : 'failed';
  const error = ok ? null : state === 'unsupported' ? 'لا يدعم الجهاز قراءات RouterOS المطلوبة.'
    : completed ? `قراءة جزئية لإعدادات RouterOS. نجحت ${completed} من ${readings.length}.`
    : 'تعذّرت جميع قراءات RouterOS.';
  return { state, ok, completed, readings, authenticated, error };
}

function emptyValues() {
  return {
    observations: [] as Observation[],
    version: null as string | null,
    identity: null as string | null,
    accountingRemoved:false,
    radiusEntriesCount: null as number | null,
    incomingCoaEnabled: null as boolean | null,
    incomingCoaPort: null as number | null,
    hotspotRadiusProfilesCount: null as number | null,
  };
}

export function unavailableInspection(detailAr: string, state: Exclude<Outcome, 'success'> = 'failed') {
  return {
    ...emptyValues(),
    ...summarize(sources.map(([id, titleAr]) => ({ id, titleAr, state, detailAr })), false),
  };
}

function flag(value: unknown) {
  switch (String(value).toLowerCase()) {
    case 'true': case 'yes': return true;
    case 'false': case 'no': return false;
    default: return null;
  }
}

function unsupported(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  return /no such command|unknown command|bad command name|not supported|unsupported command/i.test(message);
}

export async function inspectRouterOs(router: Connection, secrets: string[]) {
  let api: RouterOSAPI | undefined;
  try {
    const { RouterOSAPI } = await import('node-routeros');
    api = new RouterOSAPI({
      host: router.host, port: router.port, user: router.username, password: router.password, timeout: 5,
      ...(router.port===8729 && {tls:{rejectUnauthorized:true}}),
    });
    api.on('error', () => {});
    await api.connect();
    const values = emptyValues();
    const readings = await Promise.all(sources.map(async ([id, titleAr, command]): Promise<Reading> => {
      const failed = (detailAr: string): Reading => ({ id, titleAr, state: 'failed', detailAr });
      try {
        const fields={identity:'name',radius:router.expected?'.id,address,src-address,service,authentication-port,accounting-port,disabled':'.id',incoming:'accept,port',hotspot:router.expected?'use-radius,radius-accounting,radius-interim-update':'use-radius'};
        const rows = await api!.write(command,['=.proplist='+fields[id]]);
        if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
          return failed('استجابة RouterOS غير صالحة.');
        }
        let detailAr: string;
        switch (id) {
          case 'identity': {
            const name = rows[0]?.name;
            if (typeof name !== 'string' || !name.trim()) return failed('لم تُرجع القراءة اسم الجهاز.');
            detailAr = values.identity = redactSensitiveSecrets(name.trim(), secrets);
            break;
          }
          case 'radius': {
            if(router.expected)values.observations.push(...destinationChecks(rows,router.expected));
            // Only a complete list can prove the configured destinations are gone.
            // Unknown/alternate addresses may provide a fallback path.
            // Loopback can itself be a proxy. An enabled alternative is
            // inconclusive, even when the directly managed entry is absent.
            values.accountingRemoved=!!router.expected && rows.every(r=>flag(r.disabled)===true);
            values.radiusEntriesCount = rows.length;
            detailAr = `عدد المدخلات المسجّلة ${rows.length}.`;
            break;
          }
          case 'incoming': {
            const enabled = flag(rows[0]?.accept);
            if (enabled == null) return failed('تعذّر تحديد حالة استقبال الأوامر.');
            const port = Number(rows[0]?.port);
            values.incomingCoaEnabled = enabled;
            values.incomingCoaPort = Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
            detailAr = enabled ? 'الاستقبال مفعّل.' : 'الاستقبال معطّل.';
            break;
          }
          case 'hotspot': {
            const states = rows.map(row => flag(row['use-radius']));
            if (states.includes(null)) return failed('لم يُحدّد استخدام RADIUS في كل ملفات هوتسبوت.');
            values.hotspotRadiusProfilesCount = states.filter(Boolean).length;
            if(router.expected && router.expected.service!=='ppp'){
              const profiles=rows.filter(r=>flag(r['use-radius']));
              values.observations.push(cadence('hotspot',profiles.map(r=>
                flag(r['radius-accounting'])===true?r['radius-interim-update']:null)));
              const count=rows.filter(row=>flag(row['use-radius'])&&flag(row['radius-accounting'])).length;
              values.observations.push({id:'hotspot_accounting',titleAr:'محاسبة Hotspot',status:count?'untested':'warn',
                detailAr:'عدد الملفات التي تجمع المصادقة والمحاسبة '+count+'. تحقق من اختيار الملف الفعلي.'});
            }
            detailAr = `عدد الملفات المفعّلة ${values.hotspotRadiusProfilesCount}.`;
            break;
          }
        }
        return { id, titleAr, state: 'success', detailAr };
      } catch (error) {
        return unsupported(error)
          ? { id, titleAr, state: 'unsupported', detailAr: 'لا يدعم الجهاز أمر القراءة هذا.' }
          : failed('تعذّر تنفيذ القراءة. تحقّق من الاتصال وصلاحيات الحساب.');
      }
    }));
    // Inventory is optional. A missing resource menu must not invalidate
    // the four independently observed settings on older or restricted devices.
    try {
      const resource = await api.write('/system/resource/print', ['=.proplist=version']);
      const raw = resource?.[0]?.version;
      if (typeof raw === 'string') values.version = routerOsVersion(redactSensitiveSecrets(raw, secrets));
    } catch { /* Keep the version unknown on unsupported/denied reads. */ }
    if(router.expected){
      // Additional capability reads do not decide authentication or the API login result.
      const optional = async (command:string,fields:string) => {
        try{
          const data=await api!.write(command,['=.proplist='+fields]);
          if(Array.isArray(data)&&data.length===1)return data[0];
        }catch{/* optional menu unavailable */}
        return null;
      };
      const ntp=await optional('/system/ntp/client/print','enabled,status');
      const synced=flag(ntp?.enabled)===true&&ntp?.status==='synchronized';
      values.observations.push({id:'time_sync',titleAr:'مزامنة الساعة',
        status:synced?'pass':ntp?'warn':'untested',detailAr:synced?'أبلغ عميل NTP عن مزامنة الساعة.':
          'لم تتأكد المزامنة. راجع حالة NTP وساعة الجهاز وصلاحية القراءة.'});
      if(router.expected.service!=='hotspot'){
        const aaa=await optional('/ppp/aaa/print','use-radius,accounting,interim-update');
        const enabled=flag(aaa?.['use-radius'])===true&&flag(aaa?.accounting)===true;
        values.observations.push(cadence('ppp',enabled?[aaa?.['interim-update']]:[]));
        values.observations.push({id:'ppp_accounting',titleAr:'مصادقة PPP ومحاسبتها',
          status:enabled?'pass':aaa?'warn':'untested',detailAr:enabled?'استخدام الراديوس والمحاسبة مفعّلان في إعداد PPP.':
            'لم يتأكد تفعيل الخيارين. راجع إعداد PPP دون تعطيل الجلسات.'});
      }
    }
    return { ...values, ...summarize(readings, true) };
  } catch {
    return unavailableInspection('تعذّر فتح جلسة RouterOS موثّقة.');
  } finally {
    try { await api?.close(); } catch { /* The session may already be closed. */ }
  }
}
