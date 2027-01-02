'use client';
import {CashJournal} from '@/components/hotspot/CashJournal';
import {OwnerPlans} from '@/components/hotspot/OwnerPlans';
import { useCallback, useEffect, useRef, useState } from 'react';
import { usePermissions } from '@/hooks/usePermissions';

type Item = { id: string; name: string };
type Rule = { batches?: string[]; operation: string; routers: string[]; networks: string[]; all: boolean };
type Policy = {
  app: boolean;
  web: boolean;
  active: boolean;
  startsAt: string;
  endsAt: string | null;
  grants: Rule[];
};
type Member = Policy & { id: string; userId: string; organizationId: string; version: number };
type Directory = {
  organizations: (Item & { version: number; active: boolean })[];
  networks: (Item & { organizationId: string | null; ownerId: string })[];
  routers: (Item & { membership: null | { networkId: string }; isActive: boolean; authMode: string })[];
  people: (Item & { username: string; lastLogin?: string })[];
  members: Member[];
  plansEnabled?:boolean;
  cashReview?:boolean;
  operations: string[];
  templates: Record<string, string[]>;
  sessions: { id: string; membershipId: string; channel: string; expiresAt: string }[];
  events: { id: string; action: string; createdAt: string; actorId: string; organizationId: string }[];
  profiles: Item[];agents?:Item[];
  antennas: Item[];
  terminals: (Item & {digest?:string;linkedFiles?:number;routerId?:string})[];
  resources: { offered?: boolean; routerId?: string | null; resourceId: string; organizationId: string; kind: string }[];
  review: { kind: string; _count: number }[];
};
type Preview = {
  history?:Item[];
  batchLimit?: string[];
  rights: Record<string, string[]>;
  denied: string[];
  live: boolean;
  previous: Rule[];
  future: string[];
};
const labels: Record<string, string> = {
  'plans.view': 'باقات · عرض الباقات',
  'plans.create': 'باقات · إنشاء باقة',
  'plans.edit': 'باقات · إصدار جديد',
  'plans.clone': 'باقات · نسخ باقة',
  'plans.publish': 'باقات · النشر',
  'plans.unpublish': 'باقات · إيقاف البيع',
  'plans.archive': 'باقات · أرشفة',
  'plans.delete': 'باقات · حذف مسودة',
  'plans.assign_routers': 'باقات · تعيين الراوترات',
  'plans.assign_networks': 'باقات · تعيين الشبكات',
  'plans.assign_all_owned': 'باقات · كل شبكات المالك',
  'plans.manage_pricing': 'باقات · التسعير',
  'plans.view_cost': 'باقات · عرض التكلفة',
  'plans.view_profit': 'باقات · عرض الربح',
  'plans.manage_commission': 'باقات · العمولات',
  'plans.manage_agents': 'باقات · الموزعون',
  'plans.manage_channels': 'باقات · قنوات التوزيع',
  'plans.manage_limits': 'باقات · شروط الخدمة',
  'plans.manage_templates': 'باقات · قوالب الباقة',
  'plans.manage_schedules': 'باقات · جدولة العرض',
  'plans.view_statistics': 'باقات · إحصاءات الباقة',
  'plans.export': 'باقات · تصدير الباقة',
  'plans.view_history': 'باقات · تاريخ الإصدارات',
  'plans.request_approval': 'باقات · طلب الموافقة',
  'templates.view': 'باقات · عرض القوالب',
  'templates.create': 'باقات · إنشاء قالب',
  'templates.edit': 'باقات · تحرير قالب',
  'templates.clone': 'باقات · نسخ قالب',
  'templates.delete': 'باقات · حذف قالب',
  'templates.assign': 'باقات · تعيين القالب',
  'templates.preview_pdf': 'باقات · معاينة PDF',
  'templates.import': 'باقات · استيراد القالب',
  'templates.export': 'باقات · تصدير القالب',
  'templates.manage_layout': 'باقات · توزيع الورقة',
  presence: 'المتصلون والجلسات',
  routers: 'حالة الراوترات',
  'finance.history': 'مقبوضات ومبيعات الكروت بحسب شبكة الأصل، بما فيها الراوترات المنقولة',
  'finance.receipts': 'المقبوضات الخارجية',
  'subscribers.count': 'أعداد المشتركين',
  'subscribers.list': 'أسماء المشتركين وحالاتهم',
  'subscribers.phone': 'هواتف المشتركين',
  'vouchers.count': 'أعداد المخزون',
  'vouchers.independent': 'دفعات مستقلة لكل وجهة',
  'vouchers.issue': 'إصدار الكروت',
  'vouchers.multi': 'إصدار مشترك',
  'vouchers.owner': 'جميع الوجهات المصرّح بها',
  'vouchers.view': 'قائمة الكروت المقنّعة',
  'vouchers.freeze': 'تجميد الكرت',
  'vouchers.pause': 'إيقاف الكرت',
  'vouchers.resume': 'استئناف الكرت',
  'vouchers.disconnect': 'طلب فصل جلسات الكرت',
  'vouchers.balance.view': 'عرض رصيد الكرت',
  'vouchers.delete.bulk': 'حذف مجموعة مؤهلة',
  'vouchers.retire.bulk': 'إزالة مجموعة مع الحفظ',
  'vouchers.delete.batch': 'حذف المؤهل في دفعة',
  'vouchers.retire.batch': 'سحب دفعة مع الحفظ',
  'vouchers.retire.expired': 'سحب المنتهية مع الحفظ',
  'vouchers.removal.history': 'مراجعة سجل الإزالة',
  'vouchers.retire': 'إزالة كرت مع حفظ السجل',
  'vouchers.delete': 'حذف كرت غير مستخدم وغير مطبوع',
  'vouchers.archive': 'أرشفة كرت منتهي',
  'vouchers.batch_history': 'سجل دفعات الكروت',
  'vouchers.print': 'طباعة PDF',
  'vouchers.reprint': 'إعادة الطباعة',
  'vouchers.codes': 'الأرقام الكاملة في الملف',
  'vouchers.qr': 'رمز QR في الملف',
  'notifications.receive': 'استلام تنبيهات الربط والمحاسبة',
  'notifications.view': 'فتح تفاصيل التنبيه',
  'antennas.view': 'جرد الانتينات',
  'antennas.create': 'إضافة هوائي معتمد إلى جرد الشبكة',
  'antennas.testConnection': 'طلب فحص قراءة للهوائي المعتمد',
  'antennas.monitor': 'قراءات الهوائي الموثقة',
  'antennas.update': 'تسمية الهوائي محليًا',
  'antennas.remove': 'إيقاف مراقبة الانتينا وأرشفتها',
  'starlink.view': 'جرد أطباق ستارلينك',
  'starlink.testConnection': 'فحص الصحن المرتبط للقراءة فقط',
  'starlink.monitor': 'قراءات الصحن الموثقة',
  'starlink.create': 'تسجيل صحن محلي دون اتصال تجاري',
  'starlink.update': 'تسمية الصحن محليًا',
  'starlink.remove': 'فك الربط المحلي لصحن مستقل',
  'reports.csv': 'تصدير المقبوضات',
};
const panel = 'rounded-2xl border bg-card p-5 space-y-4 shadow-sm';
const btn = 'rounded-xl px-4 py-2 bg-teal-700 text-white disabled:opacity-50';
const blank = (operation: string): Rule => ({ operation, routers: [], networks: [], all: false });
function toggle(list: string[], key: string) {
  return list.includes(key) ? list.filter((x) => x !== key) : [...list, key];
}
const asLocal = (date: string | null) =>
  date ? new Date(Date.parse(date) + 10800000).toISOString().slice(0, 16) : '';
const fromLocal = (date: string) => new Date(date + ':00+03:00').toISOString();
function titled(values: Item[]) {
  return values.map((x) => (
    <option key={x.id} value={x.id}>
      {x.name} · {x.id.slice(0, 6)}
    </option>
  ));
}
export default function Owners() {
  const { isSuperAdmin, cacheScope, loading } = usePermissions();
  if (loading) return <p>جارٍ التحقق…</p>;
  if (!isSuperAdmin || !cacheScope) return <p role="alert">إدارة الملاك للمدير العام فقط.</p>;
  return <Workspace key={cacheScope} />;
}
async function api<T>(body?: unknown): Promise<T> {
  const res = await fetch('/api/admin/owners', {
    method: body ? 'POST' : 'GET',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw Error();
  return res.json();
}
type Unassigned = {
  kind: 'receipt' | 'invoice';
  page: number;
  total: string;
  records: number;
  more: boolean;
  rows: { id: string; amount: number }[];
};
function HistoricalLedger({org}:{org:string}) {
  type Result={period:string;sites:{name:string;id:string;receipts:string;sales:string|null}[]};
  const [data,set]=useState<Result>();
  const [month,choose]=useState('');
  const [busy,wait]=useState(false);
  const [error,fail]=useState(false);
  async function read() {
    wait(true);
    fail(false);
    set(undefined);
    try {
      const result=await api<Result>({action:'history',organizationId:org,month:month||undefined});
      choose(result.period);
      set(result);
    } catch {
      fail(true);
    } finally {wait(false);}
  }
  return <section className={panel} aria-label="مراجعة الإسناد المالي">
    <h2 className="font-bold">السجل المالي بحسب شبكة الأصل</h2>
    <p>مقبوضات الفواتير الخارجية وقيمة مبيعات دفعات الكروت ذات الملكية المثبتة في شهر عدن المحدد.</p>
    <div className="flex flex-wrap items-center gap-2">
      <input aria-label="شهر السجل المالي" type="month" value={month} disabled={busy}
        onChange={e=>{set(undefined);fail(false);choose(e.target.value);}}/>
      <button type="button" disabled={busy} onClick={read}>عرض السجل المالي</button>
    </div>
    {error && <p role="alert">تعذرت قراءة السجل. تحقق من وجود شبكات للجهة والفترة المختارة.</p>}
    {data && <>
      <p>المقبوضات الخارجية المسندة · {data.sites.reduce((s,r)=>s+BigInt(r.receipts),BigInt(0)).toString()} ر.ي</p>
      {data.sites.map(n=><p key={n.id}>{n.name} · المقبوضات {n.receipts} ر.ي · الكروت {n.sales===null?'قيد المراجعة':n.sales+' ر.ي'}</p>)}
    </>}
  </section>;
}
function UnassignedLedger() {
  const [data, set] = useState<Unassigned>();
  const [busy, wait] = useState(false);
  const [failed, fail] = useState(false);
  async function read(kind: Unassigned['kind'], page = 1) {
    wait(true);
    fail(false);
    set(undefined);
    try {
      set(await api<Unassigned>({ action: 'unassigned', kind, page }));
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <fieldset disabled={busy} className={panel}>
      <legend>مراجعة الحركات غير المسندة في النظام</legend>
      <p>الفواتير بقيمتها الاسمية، والمقبوضات الخارجية بسجل السداد. لا تُجمع القائمتان كإيراد واحد.</p>
      <button className="underline" onClick={() => read('receipt')}>
        المقبوضات
      </button>
      {' · '}
      <button className="underline" onClick={() => read('invoice')}>
        الفواتير
      </button>
      {busy && <p>جارٍ التحقق…</p>}
      {failed && <p role="alert">تعذّر التحقق من السجل.</p>}
      {data && (
        <>
          <p>
            {data.kind === 'receipt' ? 'مقبوضات' : 'فواتير'} غير مسندة · {data.records} · {data.total} ريال يمني
          </p>
          {data.rows.map((r) => (
            <p key={r.id}>
              <bdi>{r.id}</bdi> · {r.amount} ريال
            </p>
          ))}
          {data.page > 1 && <button onClick={() => read(data.kind, data.page - 1)}>السابق</button>}
          {data.more && <button onClick={() => read(data.kind, data.page + 1)}>التالي</button>}
        </>
      )}
    </fieldset>
  );
}
function Workspace() {
  const [data, set] = useState<Directory>();
  const [org, choose] = useState(''),
    [error, alert] = useState(''),
    [busy, working] = useState(false);
  const [epoch, refresh] = useState(0);
  const load = useCallback(async () => {
    try {
      set(await api<Directory>());
    } catch {
      set(undefined);
      alert('تعذر تحميل البيانات. تحقق من تفعيل الخدمة وصلاحية الإدارة.');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  async function save(body: unknown) {
    working(true);
    alert('');
    try {
      await api(body);
      await load();
      refresh((v) => v + 1);
      alert('حُفظ التغيير وسُجّل في سجل العمليات.');
    } catch {
      alert('لم يُحفظ التغيير. حدّث البيانات وراجع الملكية والتفويض والحقول المطلوبة.');
    } finally {
      working(false);
    }
  }
  const selected = data?.organizations.find((o) => o.id === org);
  return (
    <main
      dir="rtl"
      className="mx-auto max-w-6xl space-y-5 p-3 [&_select]:rounded-lg [&_input]:rounded-lg [&_select]:border [&_input]:border [&_input]:p-2 [&_select]:p-2 [&_select]:bg-background [&_input]:bg-background [&_select]:max-w-full"
    >
      <div className="flex flex-wrap justify-between gap-3">
        <h1 className="text-2xl font-bold">ملاك الشبكات والمسؤولون</h1>
        <button onClick={load}>تحديث</button>
      </div>
      {error && (
        <p role="status" className="border-s-4 border-teal-500 p-3">
          {error}
        </p>
      )}
      {data && (
        <fieldset disabled={busy} className="space-y-4 min-w-0">
          <section className={panel}>
            <form
              className="flex gap-2 flex-wrap"
              onSubmit={(e) => {
                e.preventDefault();
                void save({ action: 'createOrg', name: new FormData(e.currentTarget).get('name') });
              }}
            >
              <input name="name" placeholder="اسم الجهة المالكة" required maxLength={191} />
              <button className={btn}>إضافة جهة</button>
            </form>
            <label>
              الجهة النشطة{' '}
              <select value={org} onChange={(e) => choose(e.target.value)}>
                <option value="">اختر جهة</option>
                {titled(data.organizations)}
              </select>
            </label>
            {selected && (
              <form
                key={selected.id + selected.version}
                className="flex gap-2 flex-wrap"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (confirm('تأكيد تغيير الاسم وإنهاء الجلسات الحالية للجهة؟'))
                    void save({
                      action: 'updateOrg',
                      organizationId: selected.id,
                      version: selected.version,
                      active: selected.active,
                      name: new FormData(e.currentTarget).get('name'),
                    });
                }}
              >
                <input
                  name="name"
                  required
                  defaultValue={selected.name}
                  aria-label="الاسم المعتمد"
                  maxLength={191}
                />
                <button className={btn}>تعديل اسم الجهة</button>
              </form>
            )}
            {selected && (
              <button
                className="mx-3 underline"
                onClick={() =>
                  confirm('سيُطلب تسجيل دخول جديد لجميع مسؤولي هذه الجهة. متابعة؟') &&
                  save({
                    action: 'updateOrg',
                    organizationId: org,
                    name: selected.name,
                    version: selected.version,
                    active: !selected.active,
                  })
                }
              >
                {selected.active ? 'تعطيل الجهة' : 'إعادة التفعيل'}
              </button>
            )}
            <p>
              شبكات قيد المراجعة {data.networks.filter((n) => !n.organizationId).length} · راوترات غير مسندة{' '}
              {data.routers.filter((r) => !r.membership).length} · قيود حديثة غير مسندة{' '}
              {data.review.reduce((n, r) => n + r._count, 0)}
            </p>
          </section>
          <UnassignedLedger />
          {selected?.active&&data.cashReview&&<CashJournal key={org+':cash:'+epoch} organizationId={org}
            send={data=>api({action:'cashJournal',data})}/>}
          {selected?.active&&data.plansEnabled&&<OwnerPlans rootOrg={org} key={org+':plans:'+epoch} send={command=>api({action:'plans',organizationId:org,data:command})}
          preview={command=>fetch('/api/admin/owners',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'plans',organizationId:org,data:command})})}/>}
          {selected && <HistoricalLedger key={org+':history:'+epoch} org={org} />}
          {selected && data.terminals.filter(t=>t.digest && t.routerId && data.resources.some(
            b=>b.organizationId===org && b.kind==='terminal' && b.resourceId===t.id
          )).map(t=><details className={panel} key={t.digest}>
            <summary>مراجعة فك الربط المحلي · {t.name} · {t.id.slice(0,8)}</summary>
            <p>سيُفصل الصحن عن الراوتر وعن {t.linkedFiles} من ملفات الخدمة، وتُلغى مهام هذه الملفات المعلّقة والجارية محليًا. تبقى ملفات الخدمة وحساب المزود والفواتير كما هي.</p>
            <form onSubmit={e=>{
              e.preventDefault();
              const reason=String(new FormData(e.currentTarget).get('reason')??'').trim();
              if(reason.length<5 || !confirm('اعتماد فك الربط المحلي لهذا الصحن وإيقاف مهامه؟')) return;
              void save({action:'detachTerminal',terminalId:t.id,digest:t.digest,organizationId:org,reason,confirm:true});
            }}>
              <label>سبب فك الربط <input name="reason" required minLength={5} maxLength={191}/></label>
              <button className={btn} type="submit">فك الربط المحلي بعد المراجعة</button>
            </form>
          </details>)}
          {selected?.active && <Transfer key={org+epoch} data={data} org={org} save={save} />}
          {selected?.active && <Editor key={org + epoch} data={data} org={org} save={save} />}
          <details className={panel}>
            <summary>أحدث عمليات الإدارة</summary>
            {data.events
              .filter((e) => !org || e.organizationId === org)
              .map((e) => (
                <p key={e.id}>
                  {new Date(e.createdAt).toLocaleString('ar', { timeZone: 'Asia/Aden' })} · {e.action} ·{' '}
                  {data.people.find((u) => u.id === e.actorId)?.name ?? 'الإدارة العامة'}
                </p>
              ))}
          </details>
        </fieldset>
      )}
    </main>
  );
}
function Editor({ data, org, save }: { data: Directory; org: string; save: (v: unknown) => Promise<void> }) {
  const [user, setUser] = useState(''),
    [query, search] = useState(''),
    [grantList, setGrants] = useState<Rule[]>([]);
  const [preview, setPreview] = useState<Preview>(),
    [err, setErr] = useState('');
  const [kind, setKind] = useState('profile'),
    [resource, pick] = useState('');
  const generation = useRef(0);
  const networks = data.networks.filter((n) => n.organizationId === org);
  const routers = data.routers.filter((r) => networks.some((n) => r.membership?.networkId === n.id));
  const current = data.members.find((m) => m.organizationId === org && m.userId === user);
  const [start] = useState(() => new Date().toISOString());
  const available = (
    kind === 'agent' ? data.agents??[] : kind === 'profile' ? data.profiles : kind === 'antenna' ? data.antennas : data.terminals
  ).filter((r) => !data.resources.some((b) => b.resourceId === r.id && b.kind === kind));
  function invalidate() {
    generation.current++;
    setPreview(undefined);
    setErr('');
  }
  function update(rule: Rule) {
    invalidate();
    setGrants((list) => [...list.filter((g) => g.operation !== rule.operation), rule]);
  }
  async function authorize(form: HTMLFormElement, commit: boolean) {
    const fields = new FormData(form),
      get = (key: string) => String(fields.get(key) || '');
    const turn = ++generation.current;
    setErr('');
    try {
      const policy: Policy = {
        web: fields.has('web'),
        app: fields.has('app'),
        active: fields.has('active'),
        startsAt: fromLocal(get('start')),
        endsAt: get('end') ? fromLocal(get('end')) : null,
        grants: grantList.map(g => g.batches ? {
          ...g, batches: g.batches.map(b => b.trim()).filter(Boolean),
        } : g),
      };
      const command = {
        organizationId: org,
        userId: user || undefined,
        version: current?.version,
        policy,
        futureConfirmed: fields.has('future'),
        ...(fields.has('clearBatchLimit') ? { clearBatchLimit: true } : {}),
      };
      if (!commit) {
        const result = await api<Preview>({ ...command, action: 'preview' });
        if (turn === generation.current) setPreview(result);
      } else if (preview)
        await save({
          ...command,
          action: 'save',
          person: user
            ? undefined
            : {
                username: get('username'),
                name: get('name'),
                password: get('password'),
                phone: get('phone'),
                email: get('email'),
              },
        });
    } catch {
      if (turn === generation.current)
        setErr(
          'تعذّرت المعاينة. تحقّق من المدة وحدّد نطاقًا لكل عملية وأكّد شمول الإضافات المستقبلية إن اخترتها.',
        );
    }
  }
  return (
    <>
      <details className={panel}>
        <summary>
          الشبكات والراوترات والموارد · {networks.length} شبكات و{routers.length} راوترات
        </summary>
        {networks.map((n) => (
          <p key={n.id}>
            {n.name} ·{' '}
            {routers
              .filter((r) => r.membership?.networkId === n.id)
              .map((r) => r.name)
              .join('، ')}
          </p>
        ))}
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget),
              networkId = f.get('network');
            void save({
              organizationId: org,
              confirm: true,
              routerIds: f.getAll('routers'),
              ...(networkId ? { action: 'assign', networkId } : { action: 'network', name: f.get('name') }),
            });
          }}
        >
          <select name="network">
            <option value="">شبكة جديدة</option>
            {titled(networks)}
          </select>{' '}
          <input name="name" placeholder="اسم الشبكة الجديدة" />
          <div>
            {data.routers
              .filter((r) => !r.membership)
              .map((r) => (
                <label className="me-4" key={r.id}>
                  <input type="checkbox" name="routers" value={r.id} /> {r.name}
                </label>
              ))}
          </div>
          <label>
            <input type="checkbox" required /> تحققت من الملكية ومن أثر الإسناد على الصلاحيات المتجددة
          </label>{' '}
          <button className={btn}>ربط الراوترات</button>
        </form>
        {data.networks
          .filter((n) => !n.organizationId)
          .map((n) => (
            <form
              key={n.id}
              onSubmit={(e) => {
                e.preventDefault();
                const reason = new FormData(e.currentTarget).get('reason');
                if (confirm('تأكيد إسناد الشبكة بعد مراجعة ملكيتها؟'))
                  void save({
                    action: 'adopt',
                    organizationId: org,
                    networkId: n.id,
                    legacyOwnerId: n.ownerId,
                    reason,
                    confirm: true,
                  });
              }}
            >
              {n.name} · {n.id} <input required name="reason" placeholder="مرجع إثبات الملكية" />{' '}
              <button className={btn}>اعتماد الإسناد</button>
            </form>
          ))}
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const routerId = new FormData(e.currentTarget).get('router');
            if (confirm('تأكيد ملكية الجهة لهذا المورد؟'))
              void save({
                action: 'bind',
                ...(kind==='antenna' && new FormData(e.currentTarget).has('offer') ? {enrollment:'offer'} : {}),
                resourceId: resource,
                organizationId: org,
                kind,
                routerId: routerId || undefined,
                confirm: true,
              });
          }}
        >
          <select
            value={kind}
            onChange={(e) => {
              setKind(e.target.value);
              pick('');
            }}
          >
            <option value="profile">باقة كروت</option>
            {!!data.agents?.length&&<option value="agent">موزع باقات خاصة</option>}
            <option value="antenna">انتينا</option>
            <option value="terminal">صحن ستارلينك</option>
          </select>
          <select required value={resource} onChange={(e) => pick(e.target.value)}>
            <option value="">موارد غير مسندة</option>
            {titled(available)}
          </select>
          {kind !== 'profile' && (
            <select name="router" required>
              <option value="">نطاق الإدارة</option>
              {titled(routers)}
            </select>
          )}
          {kind==='antenna' && <label><input name="offer" type="checkbox" /> انتظار إضافة الهوائي من مسؤول مخوّل على الراوتر نفسه</label>}
          <button className={btn}>إسناد المورد</button>
        </form>
        {data.resources.filter(b=>b.organizationId===org && b.offered).map(b=>
          <p key={b.resourceId}>
            بانتظار الإضافة · {data.antennas.find(a=>a.id===b.resourceId)?.name ?? b.resourceId}{' '}
            <button type="button" className={btn} onClick={()=>{
              if(confirm('إلغاء دعوة الإضافة مع إبقاء الجهاز وسجله؟')) void save({action:'bind',
                organizationId:org,kind:'antenna',routerId:b.routerId,resourceId:b.resourceId,
                enrollment:'cancel',confirm:true});
            }}>إلغاء الدعوة</button>
          </p>)}
      </details>
      <section className={panel}>
        <h2 className="font-bold text-lg">تفويض مسؤول الشبكة</h2>
        <select
          aria-label="المسؤول"
          value={user}
          onChange={(e) => {
            invalidate();
            setUser(e.target.value);
            setGrants(
              data.members.find((m) => m.userId === e.target.value && m.organizationId === org)?.grants ?? [],
            );
          }}
        >
          <option value="">حساب جديد</option>
          {data.people.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name} · {u.username}{' '}
              {data.members.some((m) => m.userId === u.id && m.organizationId === org) ? '· عضو' : ''}
            </option>
          ))}
        </select>
        <form
          key={user}
          onChange={invalidate}
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            void authorize(e.currentTarget, Boolean(preview));
          }}
        >
          {!user && (
            <div className="grid gap-2 md:grid-cols-2">
              {[
                ['name', 'الاسم الكامل'],
                ['username', 'اسم المستخدم'],
                ['phone', 'الهاتف'],
                ['email', 'البريد الإلكتروني الاختياري'],
                ['password', 'كلمة المرور · 12 حرفًا فأكثر'],
              ].map(([key, title]) => (
                <input
                  key={key}
                  aria-label={title}
                  placeholder={title}
                  name={key}
                  required={key !== 'email'}
                  type={key === 'password' ? 'password' : key === 'email' ? 'email' : 'text'}
                  autoComplete={key === 'password' ? 'new-password' : 'off'}
                  minLength={key === 'password' ? 12 : 1}
                />
              ))}
            </div>
          )}
          <div className="flex gap-4 flex-wrap">
            {(['active', 'app', 'web'] as const).map((k) => (
              <label key={k}>
                <input name={k} type="checkbox" defaultChecked={current?.[k] ?? k === 'active'} />{' '}
                {{ active: 'عضوية نشطة', app: 'تطبيق مسؤول الشبكة', web: 'المتصفح' }[k]}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-3">
            <label>
              البداية بتوقيت عدن{' '}
              <input
                type="datetime-local"
                required
                name="start"
                defaultValue={asLocal(current?.startsAt ?? start)}
              />
            </label>
            <label>
              النهاية الاختيارية{' '}
              <input type="datetime-local" name="end" defaultValue={asLocal(current?.endsAt ?? null)} />
            </label>
          </div>
          <select
            aria-label="قالب الصلاحيات"
            defaultValue=""
            onChange={(e) => {
              setGrants((data.templates[e.target.value] ?? []).map(blank));
            }}
          >
            <option value="" disabled>
              اختيار قالب واستبدال البنود
            </option>
            {Object.keys(data.templates).map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
          <p className="text-sm">
            كل بند له نطاق مستقل. حدّد الراوترات الحالية فقط أو وافق على شمول إضافات المستقبل. لا تمنح صلاحية عند
            ترك القائمة فارغة.
          </p>
          <input placeholder="بحث عن شبكة أو راوتر" value={query} onChange={(e) => search(e.target.value)} />
          <h3 className="font-semibold">صلاحيات إدارة الباقات والقوالب والطباعة وبقية الخدمات</h3>
          {data.operations.map((operation) => {
            const g = grantList.find((t) => t.operation === operation);
            return (
              <div className="rounded-xl border p-3" key={operation}>
                <label className="font-semibold">
                  <input
                    type="checkbox"
                    checked={!!g}
                    onChange={() => (g ? setGrants(grantList.filter((t) => t !== g)) : update(blank(operation)))}
                  />{' '}
                  {labels[operation]}
                </label>
                {g && (
                  <div className="grid gap-2 mt-3">
                    <label>
                      <input
                        type="checkbox"
                        checked={g.all}
                        onChange={() => update({ ...blank(operation), batches:g.batches, all: !g.all })}
                      />{' '}
                      جميع شبكات الجهة الحالية والمستقبلية
                    </label>
                    {operation === 'vouchers.batch_history' && (
                      <>
                        <label>
                          <input type="checkbox" checked={!!g.batches}
                            onChange={() => update({ ...g, batches: g.batches ? undefined : [] })} />{' '}
                          قصر السجل والمخزون والطباعة على دفعات محددة
                        </label>
                        {g.batches && <label>
                          معرّفات الدفعات من سجل الإصدار، حتى 100 دفعة، كل معرّف في سطر
                          <textarea className="w-full" dir="ltr" value={g.batches.join('\n')}
                            onChange={e => update({ ...g, batches: e.target.value.split(/[\n،,]/) })} />
                        </label>}
                      </>
                    )}
                    {!g.all &&
                      networks.map((n) => {
                        const list = routers.filter((r) => r.membership?.networkId === n.id);
                        const live = g.networks.includes(n.id);
                        const filtered = list.filter((r) => n.name.includes(query) || r.name.includes(query));
                        if(operation==='finance.history') return <label key={n.id}>
                          <input type="checkbox" checked={live} onChange={()=>update({...g,routers:[],networks:toggle(g.networks,n.id)})}/> {n.name}
                        </label>;
                        if (!filtered.length) return null;
                        return (
                          <div key={n.id} className="border-s-2 ps-4">
                            <strong>
                              {n.name} · {live ? list.length : list.filter((r) => g.routers.includes(r.id)).length}{' '}
                              من {list.length}
                            </strong>
                            <label className="mx-3">
                              <input
                                type="checkbox"
                                checked={live}
                                onChange={() =>
                                  update({
                                    ...g,
                                    networks: toggle(g.networks, n.id),
                                    routers: g.routers.filter((id) => !list.some((r) => r.id === id)),
                                  })
                                }
                              />{' '}
                              شمول الراوترات المستقبلية
                            </label>
                            <div>
                              {filtered.map((r) => (
                                <label className="me-4" key={r.id}>
                                  <input
                                    type="checkbox"
                                    disabled={live}
                                    checked={live || g.routers.includes(r.id)}
                                    onChange={() => update({ ...g, routers: toggle(g.routers, r.id) })}
                                  />{' '}
                                  {r.name} · {r.isActive ? r.authMode : 'معطّل'}
                                </label>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>
            );
          })}
          {grantList.some((g) => g.all || g.networks.length > 0) && (
            <label>
              <input name="future" type="checkbox" required /> أوافق على امتداد التفويض للموارد المستقبلية في
              النطاقات المحددة
            </label>
          )}
          {current?.grants.some(g => g.batches) && !grantList.some(g => g.batches) &&
            grantList.some(g => ['vouchers.batch_history','vouchers.print'].includes(g.operation)) && (
            <label><input name="clearBatchLimit" type="checkbox" required /> أؤكد إزالة قيد الدفعات وتوسيع الوصول ضمن الراوترات المحددة</label>
          )}
          {err && <p role="alert">{err}</p>}
          {preview && (
            <div className="rounded-xl border-s-4 border-teal-500 p-4">
              <h3>{preview.live ? 'العمليات المتاحة حاليًا' : 'التفويض غير سارٍ حاليًا'}</h3>
              {preview.history?.length ? <p>السجل المالي بحسب شبكة الأصل · {preview.history.map(n=>n.name).join('، ')}</p> : null}
              {Object.entries(preview.rights).map(([k, ids]) => (
                <p key={k}>
                  {labels[k]} ·{' '}
                  {routers
                    .filter((r) => ids.includes(r.id))
                    .map((r) => r.name)
                    .join('، ')}
                </p>
              ))}
              {preview.batchLimit && <p>الدفعات المسموحة فقط · <bdi>{preview.batchLimit.join('، ')}</bdi></p>}
              {preview.previous.length > 0 && (
                <details>
                  <summary>الصلاحيات السابقة</summary>
                  {preview.previous.map((rule) => (
                    <p key={rule.operation}>
                      {labels[rule.operation]} ·{' '}
                      {rule.all
                        ? 'كل الجهة'
                        : [
                            ...networks
                              .filter((n) => rule.networks.includes(n.id))
                              .map((n) => n.name + ' بما فيها الإضافات'),
                            ...routers.filter((r) => rule.routers.includes(r.id)).map((r) => r.name),
                          ].join('، ')}
                    </p>
                  ))}
                </details>
              )}
              {preview.future.length > 0 && (
                <p>يشمل إضافات مستقبلية · {preview.future.map((k) => labels[k]).join('، ')}</p>
              )}
              <p>محجوب · {preview.denied.map((k) => labels[k]).join('، ')}</p>
              <p>سيؤدي الحفظ إلى إنهاء جلسات العضوية الحالية.</p>
            </div>
          )}
          <button className={btn}>{preview ? 'تأكيد حفظ التفويض' : 'معاينة ما سيراه المسؤول'}</button>
        </form>
        {user && (
          <details key={user}>
            <summary>أمان حساب المسؤول</summary>
            <p>
              آخر دخول{' '}
              {data.people.find((u) => u.id === user)?.lastLogin
                ? new Date(data.people.find((u) => u.id === user)!.lastLogin!).toLocaleString('ar', {
                    timeZone: 'Asia/Aden',
                  })
                : 'غير مسجل'}
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const field = e.currentTarget;
                if (!confirm('تأكيد تغيير كلمة المرور وإنهاء جميع جلسات الحساب في كل الجهات؟')) return;
                const password = new FormData(field).get('reset');
                field.reset();
                void save({ action: 'reset', userId: user, password });
              }}
            >
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={12}
                name="reset"
                aria-label="كلمة المرور الجديدة"
              />{' '}
              <button className={btn}>تغيير كلمة المرور</button>
            </form>
          </details>
        )}
        {current &&
          data.sessions
            .filter((s) => s.membershipId === current.id)
            .map((s) => (
              <div key={s.id}>
                {s.channel} · {new Date(s.expiresAt).toLocaleString('ar', { timeZone: 'Asia/Aden' })}{' '}
                <button onClick={() => save({ action: 'revoke', sessionId: s.id })}>إنهاء الجلسة</button>
              </div>
            ))}
      </section>
    </>
  );
}

function Transfer({data,org,save}:{data:Directory;org:string;save:(body:unknown)=>Promise<void>}) {
  type Preview = {previewId:string;sourceName:string;targetName:string;recipient:string;subscribers:number;rights:number;accounts:number};
  const [source,pick]=useState('');
  const [selected,select]=useState<string[]>([]);
  const [to,choose]=useState('');
  const [reason,explain]=useState('');
  const [result,show]=useState<Preview>();
  const [pending,wait]=useState(false);
  const [error,fail]=useState('');
  const sites=data.networks.filter(n=>n.organizationId===org);
  const destination=data.networks.filter(n=>n.organizationId && n.organizationId!==org &&
    data.organizations.some(o=>o.id===n.organizationId && o.active));
  const body={action:'transfer',organizationId:org,sourceNetworkId:source,
    targetNetworkId:to,routerIds:selected,reason};
  const candidates=data.routers.filter(r=>r.membership?.networkId===source);
  async function review(){
    wait(true);fail('');show(undefined);
    try { show(await api<Preview>(body)); }
    catch { fail('تعذرت المعاينة. راجع الملكية والراوترات والدفعات غير المنجزة وارتباط الموزعين والأجهزة.'); }
    finally { wait(false); }
  }
  return <details className={panel}>
    <summary>نقل راوترات بين مالكين</summary>
    <p>يُنقل إسناد الخدمة للمشتركين المرتبطين بالراوترات المحددة. تبقى الحركات السابقة للجهة الأصلية وتستمر حقوق استخدام الكروت دون نقل مخزونها. يمنع ارتباط أجهزة أو موزعين مستقلين النقل حتى مراجعتهم.</p>
    <fieldset disabled={pending} className="space-y-3 min-w-0" onChange={()=>{show(undefined);fail('');}}>
      <label>شبكة المصدر <select value={source} onChange={e=>{pick(e.target.value);select([]);}}>
        <option value="">اختر الشبكة</option>{titled(sites)}
      </select></label>
      <div>{candidates.map(r=><label key={r.id} className="me-4">
        <input type="checkbox" checked={selected.includes(r.id)}
          onChange={()=>select(toggle(selected,r.id))}/> {r.name} · {r.id.slice(0,6)}
      </label>)}</div>
      <label>جهة الاستلام والشبكة <select value={to} onChange={e=>choose(e.target.value)}>
        <option value="">اختر الوجهة</option>
        {destination.map(n=><option key={n.id} value={n.id}>{data.organizations.find(o=>o.id===n.organizationId)?.name} · {n.name} · {n.id.slice(0,6)}</option>)}
      </select></label>
      <div><label>سبب النقل <input maxLength={191} value={reason} onChange={e=>explain(e.target.value)}/></label></div>
      <button type="button" className={btn} disabled={!to || !selected.length || reason.trim().length<5} onClick={review}>معاينة أثر النقل</button>
      {error && <p role="alert">{error}</p>}
      {result && <section className="border-s-4 border-amber-500 p-3 space-y-2">
        <p>{result.sourceName} ← {result.recipient} · {result.targetName}</p>
        <p>الراوترات {selected.length} · المشتركون {result.subscribers} · حقوق الاستخدام المحفوظة {result.rights} · عضويات الجهتين {result.accounts}</p>
        <p>ستنتهي جلسات مسؤولي الجهتين وستُزال المنح الثابتة للراوترات المنقولة. تُطبّق المنح المتجددة بحسب الوجهة. تنتهي المعاينة خلال خمس دقائق.</p>
        <button type="button" className={btn} onClick={()=>{
          if (!confirm('تأكيد النقل وإسناد المشتركين وفق المعاينة؟')) return;
          show(undefined);
          void save({...body,approval:{previewId:result.previewId,confirm:true}});
        }}>اعتماد النقل الموثّق</button>
      </section>}
    </fieldset>
  </details>;
}
