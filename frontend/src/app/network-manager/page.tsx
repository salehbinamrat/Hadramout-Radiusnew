'use client';
import { requestId } from '@/lib/request-id';
import {issueStockParts} from '@/lib/manager-issue-parts';
import {readVoucherFile} from '@/lib/voucher-print-preview';
import {OwnerPlans} from '@/components/hotspot/OwnerPlans';
import { VoucherRemoval, type RemovalTarget, type RemovalResult } from '@/components/hotspot/VoucherRemoval';
import { useCallback, useEffect, useRef, useState } from 'react';

type Site = { id: string; name: string; networkId: string; network: string };
type Removal = { kind: 'antenna' | 'terminal'; id: string; revision: number; updatedAt?: string };
type Device = {name:string; diagnostic?:null|{at:string;state:'verified'|'unsupported'|'reachOnly'|'unconfirmed'};
  checking?:boolean; check?:{kind:'checkAntenna'|'checkTerminal';updatedAt?:string;id:string;revision:number}; edit?:Removal; removal?:Removal; reading?:null|{
  at:string; software?:string|null; hardware?:string|null; metrics?:Record<string,number>
}};
const quantities:Record<string,string>={signal:'الإشارة dBm',snmpSignal:'الإشارة dBm',noise:'الضوضاء dBm',
  snmpNoise:'الضوضاء dBm',ccq:'CCQ %',quality:'AirMAX %',capacity:'السعة %',txRate:'TX',rxRate:'RX',
  txMbps:'الإرسال Mbps',rxMbps:'الاستقبال Mbps',uptime:'التشغيل بالثواني'};
type Count = { state: string; accounts: number | null; sessions: number | null; ready: number; linked: number };
type Model = {
  info: {
    name: string;
    organization: string;
    membership: string;
    version: number;
    plansEnabled?:boolean;
    orgVersion: number;
    history?: {id:string;name:string}[];
    routers: Site[];
    rights: Record<string, string[]>;
  };
  memberships: { id: string; name: string }[];
  measuredAt: string;
  values: {
    'notifications.receive'?: { key:string; canOpen:boolean; title:string; since:string;
      detail?: {router:string; network:string; lastAccounting:string|null; latestAccept:string|null; windowSeconds:number} }[];
    presence?: {
      state: string;
      registered: number;
      ready: number;
      waiting: number;
      linked: number;
      disabled: number;
      failed: number;
      disconnected: number;
      hotspot: Count;
      pppoe: Count;
      unconfirmed: number;
      issues: { name: string; reason: string; lastSuccess?: string }[];
    };
    routers?: { id: string; state: string; lastSuccess: string | null }[];
    'finance.history'?: {period:string;sites:{id:string;name:string;receipts:string;sales:string|null}[]};
    'finance.receipts'?: {
      period: string;
      amount: string;
      sites: { id: string; network: string; name: string; amount: string }[];
    };
    'subscribers.count'?: { status: string; _count: number }[];
    'subscribers.list'?: {
      more: boolean;
      rows: { name: string; phone?: string; status: string; routerId: string }[];
    };
    'vouchers.count'?: { status: string; _count: number }[];
    'antennas.create'?: {name:string; request:{id:string; revision:number; offeredAt:string; kind:'registerAntenna'}}[];
    'antennas.view'?: (Device & {state:string;lastSeen:string|null})[];
    'starlink.view'?: Device[];
  };
};
const states: Record<string, string> = {
  ARCHIVED: 'مؤرشف',
  EXPIRED: 'منتهي',
  complete: 'الرصد مكتمل',
  partial: 'الرصد جزئي',
  waiting: 'بانتظار الربط',
  unavailable: 'تعذّر التحقق',
  disconnected: 'منقطعة',
  ready: 'مرتبطة',
  disabled: 'معطلة إداريًا',
  active: 'نشط',
  suspended: 'موقوف',
};
const button = 'rounded-xl bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-50';
const panel = 'rounded-2xl bg-card border p-5 space-y-3';
const date = (time?: string | null) =>
  time ? new Date(time).toLocaleString('ar', { timeZone: 'Asia/Aden' }) : 'غير متاح';
const label = (s: string) => states[s] ?? s;
async function request(action: string, data: unknown = {}, signal?: AbortSignal) {
  const result = await fetch('/api/network-manager', {
    method: 'POST',
    headers: { 'X-HR-Channel': 'web', 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify({ action, data }),
    signal,
  });
  if (!result.ok) throw new Error(String(result.status));
  return result;
}
async function json<T>(action: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  return (await request(action, data, signal)).json();
}
async function download(action: string, data: unknown, name: string, signal?: AbortSignal) {
  const bytes = await (await request(action, data, signal)).blob();
  if (signal?.aborted) return;
  const url = URL.createObjectURL(bytes);
  const link = document.createElement('a');
  link.download = name;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}
// An interrupted logout can leave a valid HttpOnly cookie. This flag only
// blocks automatic reads. It is never an authentication credential.
const changeKey = 'hr-network-manager-session-changed';
const reauthKey = 'hr-network-manager-relogin';
function mustAuthenticate() {
  try {
    return localStorage.getItem(reauthKey) !== null;
  } catch {
    return true;
  }
}
function requireLogin(blocked: boolean) {
  try {
    if (blocked) localStorage.setItem(reauthKey, '1');
    else localStorage.removeItem(reauthKey);
  } catch {
    // Storage unavailable: require explicit login on every page load.
  }
}
type Filter = { alert?: string; networkId?: string; routerId?: string; month?: string; page?: number };
export default function NetworkManager() {
  const [data, set] = useState<Model>();
  const [state, mode] = useState<'busy' | 'login' | 'read' | 'error'>('busy');
  const [message, say] = useState(''),
    [filter, choose] = useState<Filter>({});
  const [pending, challenge] = useState('');
  const latest = useRef<AbortController | null>(null);
  const blocked = useRef(true);
  const lock = useCallback(() => {
    blocked.current = true;
    latest.current?.abort();
    set(undefined);
    choose({});
    challenge('');
    mode('login');
    say('');
  }, []);
  const refresh = useCallback(async (f: Filter, action = 'read', payload?: unknown) => {
    if (action === 'logout') {
      blocked.current = true;
      requireLogin(true);
    } else if (action !== 'login' && blocked.current) {
      lock();
      return;
    }
    latest.current?.abort();
    const ctl = (latest.current = new AbortController());
    const signal = ctl.signal;
    if (action !== 'read') {
      set(undefined);
      mode('busy');
    }
    say('');
    try {
      const receipt = action !== 'read' ? await json<{diagnostic?:string}>(action, payload, signal) : undefined;
      if (signal.aborted) return;
      if (action==='login' || action==='switch') {
        // No identity or credential is shared. Other tabs must discard old files.
        try { localStorage.setItem(changeKey, requestId()); } catch { /* storage unavailable */ }
      }
      if (action === 'logout') {
        mode('login');
        return;
      }
      if (action === 'login') {
        blocked.current = false;
        requireLogin(false);
      }
      const next = await json<Model>('read', f, signal);
      if (!signal.aborted) {
        set(next);
        if(receipt?.diagnostic) say(receipt.diagnostic==='verified'?'تم التحقق من هوية الصحن وتسجيل القراءة.':
          receipt.diagnostic==='busy'?'يوجد فحص جارٍ.':'تعذّر تأكيد قراءة الصحن. لم يتم تحديث القياس.');
        mode('read');
      }
    } catch (e) {
      if (signal.aborted) return;
      set(undefined);
      if (
        action === 'login' ||
        action === 'logout' ||
        (e instanceof Error && ['401', '403'].includes(e.message))
      ) {
        lock();
        say(
          action === 'logout'
            ? 'تم الخروج محليًا. تعذّر تأكيد إبطال الجلسة على الخادم.'
            : action === 'login'
              ? 'تعذّر الدخول. راجع البيانات وصلاحية المتصفح.'
              : 'يلزم تسجيل دخول صالح وتفويض سارٍ.',
        );
      } else {
        mode('error');
        say('تعذر الاتصال. أعد المحاولة.');
      }
    }
  }, [lock]);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === changeKey || event.key === reauthKey || event.key === null) lock();
    };
    const reload = () => {
      if (!document.hidden && !blocked.current) void refresh(filter);
      else if (blocked.current) lock();
    };
    const clear = () => {
      if (document.hidden) {
        if (blocked.current) return lock();
        latest.current?.abort();
        set(undefined);
        mode('busy');
      } else reload();
    };
    const offline = () => {
      if (blocked.current) return lock();
      latest.current?.abort();
      set(undefined);
      mode('error');
      say('تعذّر الاتصال');
    };
    const timer = setInterval(() => {
      if (state === 'read') reload();
    }, 30000);
    window.addEventListener('storage', onStorage);
    window.addEventListener('offline', offline);
    window.addEventListener('online', reload);
    document.addEventListener('visibilitychange', clear);
    return () => {
      clearInterval(timer);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', reload);
      document.removeEventListener('visibilitychange', clear);
    };
  }, [filter, state, refresh, lock]);
  useEffect(() => {
    blocked.current = mustAuthenticate();
    if (blocked.current) lock();
    else if (!document.hidden) void refresh({});
    return () => latest.current?.abort();
  }, [refresh, lock]);
  const change = (next: Filter) => {
    choose(next);
    set(undefined);
    mode('busy');
    void refresh(next);
  };
  async function login(form: HTMLFormElement) {
    const f = new FormData(form),
      username = f.get('username'),
      password = f.get('password');
    const token = pending;
    latest.current?.abort();
    const ctl = (latest.current = new AbortController());
    blocked.current = true;
    requireLogin(true);
    challenge('');
    mode('busy');
    try {
      if (!token) {
        const r = await fetch('/api/admin/auth/pre-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctl.signal,
          body: JSON.stringify({ username, password }),
        });
        if (!r.ok) throw Error();
        const auth = await r.json();
        if (ctl.signal.aborted || document.hidden) return;
        if (auth.requires2FA) {
          challenge(auth.token);
          mode('login');
          return;
        }
      }
      choose({});
      await refresh({}, 'login', token ? { tfaToken: token, tfaCode: f.get('code') } : { username, password });
    } catch {
      if (ctl.signal.aborted) return;
      mode('login');
      say('تعذّر تسجيل الدخول. راجع البيانات وحاول مجددًا.');
    }
  }
  const info = data?.info,
    v = data?.values,
    p = v?.presence,
    history = v?.['finance.history'],
    cash = v?.['finance.receipts'],
    customers = v?.['subscribers.list'];
  function deviceDetails(item: Device) {
    const r=item.reading;
    return <>
      {r===null && <span> · لا توجد قراءة موثقة لهذا الربط</span>}
      {r && <span className="block text-sm">آخر قياس {date(r.at)} {r.hardware} {r.software}
        {Object.entries(r.metrics??{}).map(([k,n])=><span className="mx-2 inline-block" key={k}>{quantities[k]} <bdi>{n}</bdi></span>)}</span>}
      {item.diagnostic && <span> · {date(item.diagnostic.at)} · {{
        verified:'قراءة إدارة موثقة', unsupported:'جهاز غير مدعوم',
        reachOnly:'استجاب المسار ولم تتأكد قراءة الجهاز', unconfirmed:'تعذر تأكيد القراءة',
      }[item.diagnostic.state]}</span>}
      {item.checking && <span> · في انتظار نتيجة العامل</span>}
      {item.check && <button className={button} onClick={()=>{
        if(window.confirm('طلب فحص الجهاز للقراءة فقط؟')) void refresh(filter,'editDevice',{...item.check,confirm:true});
      }}>طلب فحص الاتصال</button>}
      {item.edit && <button className={button} onClick={()=>{
        const name=window.prompt('اسم الجهاز في الجرد المحلي',item.name)?.trim();
        if(name && name!==item.name) void refresh(filter,'editDevice',{...item.edit,name,confirm:true});
      }}>تعديل الاسم</button>} {removalButton(item)}
    </>;
  }
  function removalButton(item: {name: string; removal?: Removal}) {
    const request = item.removal;
    if (!request) return null;
    const text = request.kind === 'antenna' ? 'إيقاف المراقبة وأرشفة الانتينا' : 'فك الربط المحلي فقط';
    return <button className={button} onClick={() => {
      if (window.confirm(`${text} · ${item.name}؟ سيبقى السجل التاريخي محفوظًا.`))
        void refresh(filter, 'removeDevice', { ...request, confirm: true });
    }}>{text}</button>;
  }
  const networks = new Map(info?.routers.map((r) => [r.networkId, r.network]));
  for(const n of info?.history ?? []) if (!networks.has(n.id)) networks.set(n.id,n.name+' · سجل مالي');
  const names = new Map(info?.routers.map((r) => [r.id, r.name]));
  return (
    <main
      dir="rtl"
      className="min-h-screen bg-background text-foreground [&_select]:bg-background [&_input]:bg-background [&_input]:border [&_select]:border [&_input]:p-2 [&_select]:p-2 [&_input]:rounded-xl [&_select]:rounded-xl [&_select]:max-w-full"
    >
      <div className="max-w-5xl mx-auto p-4 space-y-5">
        <header className="rounded-3xl bg-slate-900 text-white p-6 flex items-center justify-between flex-wrap gap-3">
          <div>
            <p className="text-teal-200">حضرموت راديوس · مسؤول الشبكة</p>
            <h1 className="text-2xl font-bold">{info?.organization ?? 'متابعة شبكاتي'}</h1>
            {info?.name}
          </div>
          {(info || state === 'error') && (
            <button
              onClick={() => {
                choose({});
                void refresh({}, 'logout');
              }}
            >
              تسجيل الخروج
            </button>
          )}
        </header>
        {state === 'busy' && <p role="status">جارٍ التحميل…</p>}
        {message && <p role="alert">{message}</p>}
        {state === 'error' && (
          <button className={button} onClick={() => change({})}>
            إعادة المحاولة
          </button>
        )}
        {state === 'login' && (
          <form
            className={panel + ' max-w-md mx-auto grid'}
            onSubmit={(e) => {
              e.preventDefault();
              void login(e.currentTarget);
            }}
          >
            <h2 className="text-lg font-bold">تسجيل دخول مسؤول الشبكة</h2>
            {pending ? (
              <input required name="code" placeholder="رمز التحقق" autoComplete="one-time-code" />
            ) : (
              <>
                <input name="username" autoComplete="username" placeholder="اسم المستخدم" required />
                <input
                  required
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  placeholder="كلمة المرور"
                />
              </>
            )}
            <button className={button}>تسجيل الدخول</button>
          </form>
        )}
        {data && info && v && (
          <>
            <section className={panel}>
              <div className="flex gap-2 flex-wrap">
                {data.memberships.length > 1 && (
                  <select
                    aria-label="الجهة"
                    value={info.membership}
                    onChange={(e) => {
                      choose({});
                      void refresh({}, 'switch', e.target.value);
                    }}
                  >
                    {data.memberships.map((m) => (
                      <option value={m.id} key={m.id}>
                        {m.name} · {m.id.slice(0, 5)}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  aria-label="الشبكة"
                  value={filter.networkId ?? ''}
                  onChange={(e) => change({ networkId: e.target.value || undefined, month: filter.month })}
                >
                  <option value="">جميع شبكاتي</option>
                  {[...networks].map(([key, name]) => (
                    <option key={key} value={key}>
                      {name}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="الراوتر"
                  value={filter.routerId ?? ''}
                  onChange={(e) => change({ ...filter, routerId: e.target.value || undefined, page: 1 })}
                >
                  <option value="">جميع الراوترات المخوّلة</option>
                  {info.routers
                    .filter((r) => !filter.networkId || r.networkId === filter.networkId)
                    .map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.network} · {r.name}
                      </option>
                    ))}
                </select>
                <button className={button} onClick={() => change(filter)}>
                  تحديث
                </button>
              </div>
              <p className="text-sm">آخر قراءة بتوقيت عدن · {date(data.measuredAt)}</p>
            </section>
            {!history && !Object.keys(info.rights).length && <p>لا يوجد نطاق مصرح به حاليًا.</p>}
            {p && (
              <section className={panel}>
                <h2 className="font-bold">
                  {p.state === 'waiting' && !filter.routerId && !filter.networkId
                    ? 'لا توجد شبكات مرتبطة'
                    : label(p.state)}{' '}
                  · التغطية {p.ready} من {p.linked}
                </h2>
                <p>
                  المسجلة {p.registered} · بانتظار الربط {p.waiting} · المتعذّرة {p.failed} · المنقطعة{' '}
                  {p.disconnected} · المعطّلة {p.disabled}
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  {(
                    [
                      ['Hotspot', p.hotspot],
                      ['PPPoE', p.pppoe],
                    ] as const
                  ).map(([kind, c]) => (
                    <div className="p-4 rounded-xl bg-teal-600/10" key={kind}>
                      <b>
                        {kind} · {label(c.state)}
                      </b>
                      <p className="text-2xl font-bold">{c.accounts ?? '—'} حسابًا</p>
                      <p>
                        {c.sessions ?? '—'} جلسة مؤكدة · {c.ready} من {c.linked}
                      </p>
                    </div>
                  ))}
                </div>
                <p>جلسات غير مؤكدة {p.unconfirmed}</p>
                {p.issues.map((x, i) => (
                  <p key={i}>
                    {x.name} · {x.reason} · {date(x.lastSuccess)}
                  </p>
                ))}
              </section>
            )}
            {v.routers && (
              <section className={panel}>
                <h2>راوتراتي</h2>
                {v.routers.map((r) => (
                  <p key={r.id}>
                    {names.get(r.id)} · {label(r.state)} · {date(r.lastSuccess)}
                  </p>
                ))}
              </section>
            )}
            {history && (
              <section className={panel}>
                <h2 className="font-bold">السجل المالي بحسب شبكة الأصل</h2>
                <p>يشمل الراوترات المنقولة. المقبوضات وقيمة الكروت المبيعة بندان مستقلان ولا يُجمعان.</p>
                <input type="month" aria-label="شهر السجل المالي" value={history.period}
                  onChange={e=>change({...filter, month:e.target.value || undefined})} />
                {history.sites.map(n=><p key={n.id}>{n.name} · المقبوضات {n.receipts} ر.ي · الكروت {n.sales===null?'قيد المراجعة':n.sales+' ر.ي'}</p>)}
              </section>
            )}
            {cash && (
              <section className={panel}>
                <h2 className="font-bold">المقبوضات الخارجية المسندة · {cash.amount} ر.ي</h2>
                <input
                  type="month"
                  value={cash.period}
                  onChange={(e) => change({ ...filter, month: e.target.value || undefined })}
                />
                {cash.sites.map((site) => (
                  <p key={site.id}>
                    {site.network} · {site.name} · {site.amount} ر.ي
                  </p>
                ))}
                {cash.sites.every((r) => info.rights['reports.csv']?.includes(r.id)) && (
                  <button
                    className={button}
                    onClick={() =>
                      download('export', filter, 'receipts.csv', latest.current?.signal).catch(() =>
                        say('تعذّر تجهيز الكشف'),
                      )
                    }
                  >
                    تنزيل كشف المقبوضات
                  </button>
                )}
              </section>
            )}
            {(['subscribers.count', 'vouchers.count'] as const).map(
              (k) =>
                v[k] && (
                  <section key={k} className={panel}>
                    <h2 className="font-bold">
                      {k === 'subscribers.count' ? 'المشتركون' : 'مخزون الكروت المثبت'}
                    </h2>
                    {v[k]?.map((r) => (
                      <span className="me-4" key={r.status}>
                        {label(r.status)} · {r._count}
                      </span>
                    ))}
                  </section>
                ),
            )}
            {customers && (
              <section className={panel}>
                <h2>قائمة المشتركين</h2>
                {customers.rows.map((r, i) => (
                  <p key={i}>
                    {r.name} · {names.get(r.routerId)} · {label(r.status)} {r.phone}
                  </p>
                ))}
                {(filter.page ?? 1) > 1 && (
                  <button onClick={() => change({ ...filter, page: (filter.page ?? 1) - 1 })}>السابق</button>
                )}
                {customers.more && (
                  <button onClick={() => change({ ...filter, page: (filter.page ?? 1) + 1 })}>التالي</button>
                )}
              </section>
            )}
            {v['notifications.receive'] && (
              <section className={panel} aria-live="polite">
                <h2>تنبيهات الربط والمحاسبة</h2>
                {!v['notifications.receive'].length && <p>لا توجد تنبيهات حالية ضمن النطاق.</p>}
                {v['notifications.receive'].map(n => (
                  <div key={n.key}>
                    <p>{n.title} · {date(n.since)}</p>
                    {n.detail ? <p>{n.detail.network} · {n.detail.router} · آخر محاسبة {date(n.detail.lastAccounting)}
                      {n.detail.latestAccept && <> · آخر قبول {date(n.detail.latestAccept)} · مهلة الرصد {n.detail.windowSeconds} ثانية</>}</p>
                      : n.canOpen && <button onClick={() => void refresh({...filter,alert:n.key})}>فتح التنبيه</button>}
                  </div>
                ))}
              </section>
            )}
            {v['antennas.view'] && (
              <section className={panel}>
                <h2>الانتينات المسندة</h2>
                {v['antennas.create']?.map(({name,request})=>
                  <button className={button} key={request.id} onClick={()=>{
                    if(window.confirm('إضافة '+name+' إلى جرد الشبكة فقط؟ لا يغيّر هذا إعدادات الجهاز.'))
                      void refresh(filter,'editDevice',{...request,confirm:true});
                  }}>إضافة هوائي معتمد · {name}</button>)}
                {v['antennas.view'].map((r, i) => (
                  <p key={i}>
                    {r.name} · {r.state} · {date(r.lastSeen)} {deviceDetails(r)}
                  </p>
                ))}
              </section>
            )}
            {v['starlink.view'] && (
              <section className={panel}>
                <h2>جرد ستارلينك المحلي</h2>
                {info.rights['starlink.create']?.some(id=>info.rights['starlink.view']?.includes(id)) &&
                  <details className="my-2"><summary>إضافة صحن للجرد المحلي</summary>
                    <p>يلزم ربط مسار مراقبة معتمد قبل استلام القراءات. لن يتغير اشتراك المزود.</p>
                    <form className="flex flex-wrap items-center gap-2" onSubmit={e=>{
                      e.preventDefault();
                      void refresh(filter,'editDevice',{...Object.fromEntries(new FormData(e.currentTarget)),
                        kind:'registerTerminal',confirm:true});
                    }}>
                      <select name="routerId" required aria-label="راوتر الصحن">
                        <option value="">اختر الراوتر</option>
                        {info.routers.filter(r=>info.rights['starlink.create'].includes(r.id)&&info.rights['starlink.view'].includes(r.id)
                          &&(!filter.networkId||filter.networkId===r.networkId)&&(!filter.routerId||filter.routerId===r.id))
                          .map(r=><option value={r.id} key={r.id}>{r.network} · {r.name}</option>)}
                      </select>
                      <input required name="name" maxLength={100} placeholder="اسم الصحن"/>
                      <input required name="site" maxLength={100} placeholder="الموقع"/>
                      <input required name="wanPort" maxLength={64} dir="ltr" placeholder="WAN"/>
                      <button className={button}>تسجيل محلي</button>
                    </form>
                  </details>}
                {v['starlink.view'].map((r, i) => (
                  <p key={i}>{r.name} {deviceDetails(r)}</p>
                ))}
              </section>
            )}
            {info.rights['vouchers.batch_history'] && (
              <BatchHistory
                showStock={!!info.rights['vouchers.view']}
                key={[info.membership, info.version, info.orgVersion].join('/')}
              />
            )}
            {info.plansEnabled&&info.rights['plans.view']&&<OwnerPlans key={[info.membership,info.version,info.orgVersion].join(':')} rights={info.rights} send={command=>json('plans',command)} preview={command=>request('plans',command)}/>}
            {info.rights['vouchers.issue'] && (
              <Issuance key={[info.membership, info.version, info.orgVersion].join('/')} rights={info.rights} />
            )}
          </>
        )}
      </div>
    </main>
  );
}
type Intent = { kind: 'routers' | 'networks' | 'owner'; ids: string[] };
type Batch = { unavailable?:string; print?:{pages:number}|null; label: string; total: number; batchCode: string };
type HistoryRow = Batch & { remaining:number;removed:number;printed:number;reason?:string;createdAt: string; issued: number; reprint: boolean; printable: boolean };
function BatchHistory({ showStock }: { showStock: boolean }) {
  const [data, set] = useState<{ page: number; more: boolean; batches: HistoryRow[] }>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  async function run(page: number, row?: HistoryRow) {
    current.current?.abort();
    const ctl = new AbortController();
    current.current = ctl;
    wait(true);
    fail(false);
    try {
      if (row)
        await download(
          'pdf',
          { batchCode: row.batchCode, reprint: row.reprint },
          row.batchCode + '.pdf',
          ctl.signal,
        );
      const next = await json<NonNullable<typeof data>>('batches', { page }, ctl.signal);
      if (!ctl.signal.aborted) set(next);
    } catch {
      if (!ctl.signal.aborted) {
        set(undefined);
        fail(true);
      }
    } finally {
      if (!ctl.signal.aborted) wait(false);
    }
  }
  return (
    <fieldset className={panel} disabled={busy}>
      <legend className="font-bold">سجل الدفعات المصرح بها</legend>
      <button className={button} onClick={() => run(1)}>
        {busy ? 'جارٍ التحميل…' : 'تحديث السجل'}
      </button>
      {error && <p role="alert">تعذر جلب الدفعات أو تسليم الملف. راجع الاتصال والصلاحيات.</p>}
      {data?.batches.length === 0 && <p>لا توجد دفعات في هذه الصفحة</p>}
      {data?.batches.map((row) => (
        <div className="border-t py-2" key={row.batchCode}>
          <p>
            {row.label} · {row.issued} من {row.total} · {date(row.createdAt)}
            <p>المتبقي {row.remaining} · المسحوب {row.removed} · أُعدّ للإخراج {row.printed} {row.reason}</p>
          </p>
          {showStock && <Stock key={row.batchCode} batchCode={row.batchCode} />}
          <bdi>{row.batchCode}</bdi>{' '}
          {row.printable && (
            <button className={button} onClick={() => run(data.page, row)}>
              {row.reprint ? 'إعادة الطباعة' : 'طباعة PDF'}
            </button>
          )}
        </div>
      ))}
      {data && data.page > 1 && (
        <button className={button} onClick={() => run(data.page - 1)}>
          السابق
        </button>
      )}
      {data?.more && (
        <button className={button} onClick={() => run(data.page + 1)}>
          التالي
        </button>
      )}
    </fieldset>
  );
}
const commandText = {
  pause: 'تجميد',
  stop: 'إيقاف',
  resume: 'استئناف',
  retry: 'إعادة طلب الفصل',
  delete: 'معاينة الإزالة', retire:'إزالة مع حفظ السجل',
  archive: 'أرشفة',
};
type Command = keyof typeof commandText;
type StockCard = {
  id: string;
  number: number;
  state: string;
  disconnect?: string;
  actions: Command[];
  balance?:boolean; bulkRetire?:boolean; bulkDelete?:boolean; bulkAuto?:boolean;
  revision: number;
};
function Stock({ batchCode }: { batchCode: string }) {
  const [target,setTarget] = useState<RemovalTarget>();
  const [selected,select] = useState<string[]>([]);
  const [page, setPage] = useState<{ removeBatch:boolean;deleteBatch:boolean;removeExpired:boolean;
    history?:{createdAt:string;evidence:{hard:number;retired:number}}[];cards: StockCard[]; more: boolean; page: number }>();
  const [busy, setBusy] = useState(false);
  const [message, say] = useState('');
  const ref = useRef<AbortController | null>(null);
  useEffect(() => () => ref.current?.abort(), []);
  async function load(index: number, card?: StockCard, action?: Command) {
    if (
      busy ||
      (card &&
        action &&
        !window.confirm(commandText[action] + ' الكرت رقم ' + card.number + ' من الدفعة ' + batchCode + '؟'))
    )
      return;
    ref.current?.abort();
    const ctl = new AbortController();
    ref.current = ctl;
    setBusy(true);
    say('');
    select([]);
    try {
      if (card && action) {
        const result = await json<{ disconnectState?: string }>(
          'transition',
          { batchCode, action, card: card.id, revision: card.revision, confirm: true },
          ctl.signal,
        );
        if (ctl.signal.aborted) return;
        say(
          ['pending', 'awaiting_stop'].includes(result.disconnectState ?? '')
            ? 'حُفظ التغيير، وبانتظار إثبات انتهاء الجلسة'
            : 'حُفظ الإجراء',
        );
      }
      const rows = await json<NonNullable<typeof page>>('stock', { batchCode, page: index }, ctl.signal);
      if (!ctl.signal.aborted) setPage(rows);
    } catch {
      if (!ctl.signal.aborted) {
        setPage(undefined);
        say('تعذّر تأكيد النتيجة. حدّث السجل وتحقق من الصلاحيات.');
      }
    } finally {
      if (!ctl.signal.aborted) setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="my-2 space-y-2">
      <button className={button} onClick={() => load(1)}>
        كروت الدفعة
      </button>
      {target && <VoucherRemoval target={target} close={()=>setTarget(undefined)}
        request={(data,signal)=>json<RemovalResult>('removal',data,signal)}
        refresh={()=>void load(page?.page ?? 1)} />}
      <p role="status">{message}</p>
      {page?.history?.map((entry,i)=><p key={i}>إزالة {date(entry.createdAt)} · حذف {entry.evidence.hard} · حفظ {entry.evidence.retired}</p>)}
      {page?.removeExpired && <button className={button} onClick={()=>setTarget({scope:'expired',mode:'RETIRE_ONLY',filters:{batchCode}})}>سحب المنتهية في الدفعة</button>}
      {page?.removeBatch && <button className={button} onClick={()=>setTarget({scope:'batch',mode:'RETIRE_ONLY',filters:{batchCode}})}>سحب الدفعة مع الحفظ</button>}
      {page?.deleteBatch && <button className={button} onClick={()=>setTarget({scope:'batch',mode:'AUTO',filters:{batchCode}})}>معاينة حذف الدفعة</button>}
      {selected.length>1 && page?.cards.filter(c=>selected.includes(c.id)).every(c=>c.bulkRetire) &&
        <button className={button} onClick={()=>setTarget({scope:'selected',mode:'RETIRE_ONLY',filters:{batchCode},ids:selected})}>سحب المحدد مع الحفظ</button>}
      {selected.length>1 && page?.cards.some(c=>selected.includes(c.id)&&c.bulkDelete) &&
        page.cards.filter(c=>selected.includes(c.id)).every(c=>c.bulkAuto) &&
        <button className={button} onClick={()=>setTarget({scope:'selected',mode:'AUTO',filters:{batchCode},ids:selected})}>حذف المحدد</button>}
      {page?.cards.map((card) => (
        <div key={card.id}>
          {(card.bulkDelete||card.bulkRetire) && <input type="checkbox" aria-label={'تحديد '+card.number} checked={selected.includes(card.id)}
            onChange={e=>select(e.target.checked?[...selected,card.id]:selected.filter(x=>x!==card.id))}/>}
          {card.balance && <button className={button} onClick={async()=>{
            ref.current?.abort();const ctl=new AbortController();ref.current=ctl;say('');
            try {
              const b=await json<{remainingBytes:string|null;limitBytes:string|null;remainingSeconds:number|null;limitSeconds:number|null}>('balance',{card:card.id,batchCode},ctl.signal);
              if(!ctl.signal.aborted)say('الكرت '+card.number+' · البايتات المتبقية '+(b.remainingBytes ?? (b.limitBytes===null?'غير محدود':'غير متاح'))+' · الثواني المتبقية '+(b.remainingSeconds ?? (b.limitSeconds===null?'غير محدود':'غير متاح')));
            } catch { if(!ctl.signal.aborted)say('تعذر التحقق من الرصيد') }
          }}>الرصيد</button>}
          كرت {card.number} · {label(card.state)}{' '}
          {card.actions.map((op) => (
            <button key={op} className={button} onClick={() => op==='delete'||op==='retire'
              ? setTarget({scope:'selected',mode:op==='retire'?'RETIRE_ONLY':'AUTO',filters:{batchCode},ids:[card.id]}) : load(page.page,card,op)}>
              {commandText[op]}
            </button>
          ))}
        </div>
      ))}
      {page && !page.cards.length && <p>لا توجد كروت متاحة</p>}
      {page && page.page > 1 && <button onClick={() => load(page.page - 1)}>السابق</button>}
      {page?.more && <button onClick={() => load(page.page + 1)}>التالي</button>}
    </fieldset>
  );
}
type Draft = {
  pending?: string[];
  payload: object;
  lines: Pick<Batch, 'label' | 'total' | 'print' | 'unavailable'>[];
  batchCode: string;
  total: number;
  split: boolean;
};
function Issuance({ rights }: { rights: Model['info']['rights'] }) {
  const [options, set] = useState<{
    unfinished?: {payload:{batchCode:string;total:number};issued:number;label:string}[];
    sites: (Site & { linked: boolean })[];
    profiles: { id: string; name: string; targets?:string[];points?:string[] }[];
  }>();
  const [ids, select] = useState<string[]>([]),
    [kind, choose] = useState<Intent['kind']>('routers');
  const [plan, profile] = useState(''),
    [quantity, amount] = useState(1),
    [query, search] = useState('');
  const [split, independent] = useState(false),
    [amounts, adjust] = useState<Record<string, number>>({});
  const [batches, save] = useState<Batch[]>([]),
    [printed, mark] = useState<string[]>([]);
  const [draft, preview] = useState<Draft>(),
    [error, say] = useState(''),
    [done, issued] = useState(false),
    [busy, lock] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const targets =
    kind === 'networks'
      ? [...new Map(options?.sites.map((s) => [s.networkId, { id: s.networkId, name: s.network }])).values()]
      : (options?.sites ?? []).map((s) => ({
          id: s.id,
          name: s.network + ' · ' + s.name + (!s.linked ? ' · بانتظار الربط' : ''),
        }));
  const destinationIds=options?.sites.filter(s=>s.linked&&(kind==='owner'||ids.includes(kind==='routers'?s.id:s.networkId))).map(s=>s.id)??[];
  const matching=options?.profiles.filter(p=>!p.targets||destinationIds.every(t=>p.targets?.includes(t)))??[];
  const separate = split && kind !== 'owner';
  const [selectedPlans,pick]=useState<Record<string,string>>({});
  const [stockOnly,stock]=useState(false);
  const [acknowledged,progress]=useState(0);
  const [ready,files]=useState<Record<string,{url:string;deliveryId:string}>>({});
  const links=useRef(new Set<string>());
  useEffect(()=>{const all=links.current;return ()=>{for(const link of all)URL.revokeObjectURL(link);all.clear();};},[]);
  const eligible=(id:string)=>options?.profiles.filter(p=>!p.targets||options.sites.filter(s=>s.linked&&id===(kind==='routers'?s.id:s.networkId)).every(t=>p.targets!.includes(t.id)))??[];
  const [choices,pickPoint]=useState<Record<string,string>>({});
  const points=(profileId:string,line?:string)=>options?.sites.filter(site=>destinationIds.includes(site.id)&&
    (!line||line===(kind==='routers'?site.id:site.networkId))&&
    options.profiles.find(p=>p.id===profileId)?.points?.includes(site.id))??[];
  const pointId=(profileId:string,line?:string)=>points(profileId,line).find(site=>site.id===choices[line??''])?.id;
  const choice=(profileId:string,line?:string)=>points(profileId,line).length>0&&
    <select aria-label="تصميم نقطة البيع" value={pointId(profileId,line)??''}
      onChange={e=>pickPoint({...choices,[line??'']:e.target.value})}>
      <option value="">قالب الإصدار</option>
      {points(profileId,line).map(s=><option key={s.id} value={s.id}>تصميم {s.name}</option>)}
    </select>;
  const lines=ids.map(id=>({id,total:amounts[id]??quantity,profileId:selectedPlans[id]||plan,
    pointId:pointId(selectedPlans[id]||plan,id)}));
  const valid=separate?lines.every(line=>eligible(line.id).some(p=>p.id===line.profileId)):matching.some(p=>p.id===plan);
  async function openFile(batchCode:string,signal:AbortSignal,tab:Window|null){
    const res=await request('pdf',{batchCode,reprint:printed.includes(batchCode)},signal);
    const blob=await readVoucherFile(res,'pdf');
    if(signal.aborted)return;
    const url=URL.createObjectURL(blob);links.current.add(url);
    const deliveryId=res.headers.get('X-Print-Delivery');
    if(!deliveryId){URL.revokeObjectURL(url);links.current.delete(url);throw Error('تعذر مطابقة إيصال الملف');}
    files(prev=>({...prev,[batchCode]:{url,deliveryId}}));
    mark(prev=>[...prev,batchCode]);
    try { if(tab&&!tab.closed)tab.location.replace(url); }
    catch { tab?.close(); }
  }
  const total = separate ? lines.reduce((sum, line) => sum + line.total, 0) : quantity;
  async function deliverReadyFile(batchCode:string,purpose:'open'|'download'){
    const file=ready[batchCode];
    if(!file||processing.current)return;
    processing.current=true;
    lock(true);
    say('');
    let tab:Window|null=null;
    if(purpose==='open'){
      try{tab=window.open('','_blank');if(tab)tab.opener=null;}catch{tab=null;}
    }
    const ctl=(controller.current=new AbortController());
    try{
      const proof=await json<{allowed:boolean}>('pdfAccess',{batchCode,purpose,deliveryId:file.deliveryId},ctl.signal);
      if(ctl.signal.aborted||!proof.allowed||!links.current.has(file.url))throw Error();
      if(purpose==='download'){
        const a=document.createElement('a');
        a.href=file.url;
        a.download=batchCode+'.pdf';
        a.click();
      }else if(tab&&!tab.closed){tab.location.replace(file.url);}
      else say('تعذّر فتح العارض. استخدم تنزيل الملف.');
    }catch{
      tab?.close();
      files({});
      for(const url of links.current)URL.revokeObjectURL(url);
      links.current.clear();
      say('تعذّر التحقق من التفويض. راجع سجل الدفعات لاستعادة الملف دون إصدار جديد.');
    }finally{processing.current=false;lock(false);}
  }
  const processing=useRef(false);
  async function run(action: string, batch?: Batch) {
    if(processing.current)return;
    processing.current=true;
    lock(true);
    say('');
    const ctl = (controller.current = new AbortController());
    const auto=action==='issue'&&!stockOnly&&draft?.lines.some(l=>l.print);
    let tab:Window|null=null;
    if(auto||action==='pdf'){try{tab=window.open('','_blank');if(tab)tab.opener=null;}catch{tab=null;}}
    try {
      if (action === 'options') set(await json('options', {}, ctl.signal));
      if (action === 'preview') {
        if(!valid)throw Error('اختر باقة تغطي الوجهات الحالية');
        const input = separate
          ? { kind, profileId: lines[0].profileId, lines }
          : { intent: { ids, kind }, profileId: plan, pointId:pointId(plan),total };
        const q = await json<{ stockOnlyRequired?:boolean;issueKey:string;batchCode:string;unavailable?:string;print?:Batch['print'];lines?: Batch[]; pending?: string[]; label: string; digest: string }>(
          separate ? 'previewSplit' : 'preview',
          input,
          ctl.signal,
        );
        const { batchCode, issueKey } = q;
        if(!/^BATCH-[0-9a-f]{24}$/.test(batchCode)||!/^[0-9a-f]{32}$/.test(issueKey))throw Error('مرجع الدفعة');
        if(total>2000&&(separate||!q.stockOnlyRequired||q.print))throw Error('راجع حد الدفعة');
        progress(0);
        stock(total>2000);
        preview({
          payload: { ...input, digest: q.digest, batchCode, issueKey, ...(separate ? {} : { part: 1 }) },
          pending: q.pending,
          split: separate,
          total,
          batchCode,
          lines: q.lines ?? [{ label: q.label, total, print:q.print,unavailable:q.unavailable }],
        });
      }
      if (action === 'issue' && draft) {
        let result:{batches?:Batch[]}={};
        if(!draft.split&&draft.total>2000){
          if(!stockOnly)throw Error('مخزون فقط');
          await issueStockParts(draft,acknowledged,body=>json('issue',body,ctl.signal),progress);
        }else{
          result=await json(draft.split?'issueSplit':'issue',draft.payload,ctl.signal);
        }
        const created=result.batches?.map((b,i)=>({...b,print:draft.lines[i]?.print,unavailable:draft.lines[i]?.unavailable}))??[{...draft.lines[0],batchCode:draft.batchCode}];
        save(created);issued(true);
        set(prev=>prev && ({...prev,unfinished:prev.unfinished?.filter(x=>x.payload.batchCode!==draft.batchCode)}));
        if(auto){
          for(const item of created.filter(b=>b.print)){
            if(ctl.signal.aborted)break;
            try{
              await openFile(item.batchCode,ctl.signal,tab);
              tab=null;
            }catch{
              say('حُفظت الكروت. تعذّر تجهيز بعض الملفات، أعد تجهيز الدفعة المعنية فقط.');
            }
          }
          tab?.close();
        }
      }
      if(action==='pdf'&&batch)await openFile(batch.batchCode,ctl.signal,tab);
    } catch {
      tab?.close();
      say(action==='issue' && draft && draft.total>2000
        ? 'تعذر تأكيد اكتمال الدفعة. راجع التفويض ثم أعد المحاولة من هنا بنفس المرجع.'
        : 'تعذّر إتمام العملية. راجع صلاحية الوجهات وربطها ثم أعد المحاولة.');
    } finally {
      processing.current=false;
      lock(false);
    }
  }
  return (
    <fieldset className={panel} disabled={busy}>
      <legend className="font-bold">إصدار كروت مركزية</legend>
      {!options ? (
        <button className={button} onClick={() => run('options')}>
          تحميل الباقات والوجهات
        </button>
      ) : draft ? (
        <>
          {!!draft.pending?.length && <p>استُبعدت وجهات بانتظار الربط · {draft.pending.join('، ')}</p>}
          <p>الإجمالي {draft.total} كرتًا</p>
          {done ? (
            <>
              {batches.map((batch) => (
                <div key={batch.batchCode} className="space-y-2 border-t pt-3">
                  <p>{batch.label}</p>
                  <p className="text-sm">الكمية {batch.total}</p>
                  <bdi dir="ltr" className="block font-mono text-xs break-all">{batch.batchCode}</bdi>
                  <div className="flex flex-wrap items-center gap-3">
                  {ready[batch.batchCode]&&<button type="button" className="underline whitespace-nowrap" onClick={()=>deliverReadyFile(batch.batchCode,'open')}>فتح PDF</button>}
                  {ready[batch.batchCode]&&<button type="button" className="underline whitespace-nowrap" onClick={()=>deliverReadyFile(batch.batchCode,'download')}>تنزيل الملف</button>}
                  {!batch.print&&<span className="text-sm">مخزون فقط · {batch.unavailable}</span>}
                  {batch.print && rights['vouchers.print'] &&
                    rights['vouchers.qr'] &&
                    rights['vouchers.codes'] &&
                    (!printed.includes(batch.batchCode) || rights['vouchers.reprint']) && (
                      <button className={button} onClick={() => run('pdf', batch)}>
                        {printed.includes(batch.batchCode) ? 'إعادة الطباعة' : 'تنزيل PDF'}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </>
          ) : (
            <>
              {draft.lines.map((line, i) => (
                <p key={i}>
                  {line.label} · {line.total} {!line.print&&(' · مخزون فقط · '+(line.unavailable??'تعذّرت معاينة تصميم مثبت ضمن صلاحيات الطباعة'))}
                </p>
              ))}
              {draft.total>2000&&<p role="status" className="break-all">دفعة مخزون فقط · {Math.ceil(draft.total/2000)} أجزاء إصدار.
                تم تأكيد {acknowledged} من {draft.total} · <bdi>{draft.batchCode}</bdi></p>}
              {draft.lines.some(l=>!l.print)&&<p role="alert">لن يُجهز ملف للبنود المعلّمة بمخزون فقط. راجع القوالب والصلاحيات قبل المتابعة.</p>}
              {draft.lines.some(l=>l.print)&&<label><input type="checkbox" checked={stockOnly} onChange={e=>stock(e.target.checked)}/> إصدار الكروت دون تجهيز PDF</label>}
              <button className={button} onClick={() => run('issue')}>
                {acknowledged>0?'استكمال الدفعة نفسها':stockOnly||!draft.lines.some(l=>l.print)?'تأكيد إصدار المخزون فقط':draft.lines.some(l=>!l.print)?'تأكيد إصدار الجميع وفتح الملفات المؤهلة فقط':'تأكيد الإصدار وفتح PDF'}
              </button>
            </>
          )}
          <button
            className="mx-3"
            onClick={() => {
              preview(undefined);
              issued(false);
              save([]);
              mark([]);
              files({});
              for(const link of links.current)URL.revokeObjectURL(link);
              links.current.clear();
            }}
          >
            {done ? 'دفعة جديدة' : 'تعديل'}
          </button>
        </>
      ) : (
        <>
          {options.unfinished?.map(({payload,issued:confirmed,label}) =>
            <article className="space-y-2 rounded-lg border p-3" key={payload.batchCode}>
              <p>{label}</p><bdi className="break-all">{payload.batchCode}</bdi>
              <p>مخزون غير مكتمل · ثُبّت {confirmed} من {payload.total} كرتًا</p>
              <button type="button" className={button} onClick={()=>{
                stock(true); progress(confirmed); issued(false); say('');
                preview({payload,total:payload.total,batchCode:payload.batchCode,split:false,
                  lines:[{total:payload.total,label,unavailable:'استئناف المخزون الأصلي فقط'}]});
              }}>مراجعة استكمال {payload.total-confirmed} كرتًا بنفس المرجع</button>
            </article>)}
          {!separate&&<select aria-label="الباقة" value={matching.some(p=>p.id===plan)?plan:''} onChange={(e) => profile(e.target.value)}>
            <option value="">اختر باقة</option>
            {matching.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>}
          <label>
            {' '}
            الكمية{' '}
            <input
              type="number"
              min={1}
              max={separate?2000:25000}
              value={quantity}
              onChange={(e) => amount(Number(e.target.value))}
            />
          </label>
          <h3>أين يعمل الكرت؟</h3>
          {kind !== 'owner' && rights['vouchers.independent'] && (
            <select
              aria-label="نوع الإصدار"
              value={split ? 'split' : 'shared'}
              onChange={(e) => independent(e.target.value === 'split')}
            >
              <option value="shared">كرت مشترك</option>
              <option value="split">دفعات مستقلة لكل وجهة</option>
            </select>
          )}
          <select
            value={kind}
            onChange={(e) => {
              select([]);
              adjust({});
              choose(e.target.value as Intent['kind']);
            }}
          >
            <option value="routers">راوتر واحد أو راوترات محددة</option>
            <option value="networks">شبكة واحدة أو شبكات محددة</option>
            {rights['vouchers.owner'] && <option value="owner">جميع الشبكات المصرّح لي بها</option>}
          </select>
          {kind !== 'owner' && (
            <>
              <input placeholder="بحث في الوجهات" onChange={(e) => search(e.target.value)} />
              <div>
                {targets
                  .filter((r) => r.name.includes(query))
                  .map((r) => (
                    <label key={r.id} className="me-4">
                      <input
                        type="checkbox"
                        checked={ids.includes(r.id)}
                        onChange={() =>
                          select(ids.includes(r.id) ? ids.filter((id) => id !== r.id) : [...ids, r.id])
                        }
                      />{' '}
                      {r.name}
                    </label>
                  ))}
              </div>
            </>
          )}
          {!separate&&choice(plan)}
          {separate && (
            <div>
              {lines.map((line) => (
                <label className="block" key={line.id}>
                  {targets.find((r) => r.id === line.id)?.name}
                  <select aria-label="باقة الوجهة" value={eligible(line.id).some(p=>p.id===line.profileId)?line.profileId:''}
                    onChange={e=>pick({...selectedPlans,[line.id]:e.target.value})}>
                    <option value="">اختر باقة</option>{eligible(line.id).map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                  {choice(line.profileId,line.id)}
                  <input
                    type="number"
                    min={1}
                    max={2000}
                    value={line.total}
                    onChange={(e) => adjust({ ...amounts, [line.id]: Number(e.target.value) })}
                  />
                </label>
              ))}
              الإجمالي {total} / 2000
            </div>
          )}
          <button
            className={button}
            disabled={
              !valid ||
              total < 1 ||
              !Number.isInteger(total) || total > (separate?2000:25000) ||
              (separate && (ids.length < 2 || ids.length > 64 || lines.some((l) => l.total < 1))) ||
              (!ids.length && kind !== 'owner')
            }
            onClick={() => run('preview')}
          >
            معاينة النطاق
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
