'use client';
import {PlanLibrary,savePlanData} from './PlanLibrary';
import {EditionLedger} from './EditionLedger';
import {AdminEditionIssue} from './AdminEditionIssue';
import { useEffect, useRef, useState } from 'react';
import {quotaBytes,exactQuota,units} from '@/lib/quota-units';
import { readVoucherFile } from '@/lib/voucher-print-preview';

type Site = { id: string; name: string; networkId: string; network: string; linked: boolean };
type Plan = {
  profileId: string;
  revision: number;
  title: string;
  description: string;
  category: string;
  edition: number;
  state: string;
  status: string;
  quota: string | null;
  minutes: number | null;
  days: number;
  price: number;
  fee?: number;
  targets: string[];
  template?: string;
  hasDesign?:boolean; store?:boolean; allowImport?:boolean; agentIds?:string[];
  points?:{routerId:string;name:string;capacity:number}[];
  cost?:number|null;
  unitMargin?:number|null;
  mayReconcile?:boolean;
  mode?:string;
  unit?:string|null;
  speed: string;
  startsAt: string | null;
  endsAt: string | null;
  capacity?: number;
  cards?: number;
  mayPreview?: boolean;
  mayHistory?:boolean;
  actions: string[];
  counts?: { status: string; count: number }[];
};
const defaults = {
  maxMbps: 10,
  maxBytes: '10000000000',
  maxDays: 30,
  minPrice: 1,
  maxPrice: 10000,
  maxFee: 500,
  direct: false,
  allowUnlimited: false,
};
type Results = {
  shared?:{id:string;name:string;updatedAt:string;granted:boolean}[];
  importEnabled?:boolean;
  storeEnabled?:boolean;
  agents?:{id:string;routerId:string;name:string}[];
  sites: Site[];
  plans: Plan[];
  more: boolean; templateMore?:boolean;
  policy?: { revision: number; rules: typeof defaults };
  templates: { id: string; name: string; routerId: string; updatedAt: string }[];
};
const statuses: Record<string, string> = {
  PUBLISHED: 'منشورة',
  SCHEDULED: 'مجدولة',
  DRAFT: 'مسودة',
  PENDING_APPROVAL: 'بانتظار الاعتماد',
  UNPUBLISHED: 'متوقفة',
  ARCHIVED: 'مؤرشفة',
  REJECTED: 'مرفوضة',
};
const verbs: Record<string, string> = {
  edit: 'إصدار جديد',
  clone: 'نسخ باقة',
  publish: 'نشر',
  unpublish: 'إيقاف البيع',
  request_approval: 'إرسال للمراجعة',
  reject: 'رفض',
  archive: 'أرشفة',
  delete: 'حذف المسودة',
};
const bounds = {
  maxMbps: 'أقصى سرعة Mbps',
  maxBytes: 'الحصة بالبايت',
  maxDays: 'أقصى صلاحية بالأيام',
  minPrice: 'أقل سعر',
  maxPrice: 'أعلى سعر',
  maxFee: 'أعلى عمولة',
};

const digits = (s: string) => s.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 1632));
const aden = (v?: string | null) => (v ? new Date(Date.parse(v) + 10800000).toISOString().slice(0, 16) : '');
const init = (p?: Plan) => ({
  title: p?.title ?? '',
  description: p?.description ?? '',
  category: p?.category ?? '',
  price: String(p?.price ?? 500),
  fee: String(p?.fee ?? 0),
  days: String(p?.days ?? 7),
  minutes: p?.minutes?.toString() ?? '',
  quota: p ? (p.quota ? exactQuota(p.quota,p.unit).value:'') : '3000',
  unit: p?.quota?exactQuota(p.quota,p.unit).unit:'MB',
  cost:p?.cost?.toString()??'',
  mode:p?.mode??'',
  prepareUnlinked:false,
  up: p?.speed.split('/')[0].replace('M', '') ?? '1',
  down: p?.speed.split('/')[1].replace('M', '') ?? '4',
  kind: 'routers',
  ids: p?.targets ?? ([] as string[]),
  startsAt: aden(p?.startsAt),
  endsAt: aden(p?.endsAt),
  allowImport:!!p?.allowImport,
  store:!!p?.store,
  selectedAgents:p?.agentIds??([] as string[]),
  pointChoices: [] as {routerId:string; templateId:string; templateVersion:string}[],
  templateId: '',
});
const primary = 'rounded-lg bg-teal-700 px-4 py-2 text-white disabled:opacity-50';
const secondary = 'rounded-lg border px-3 py-2 text-sm disabled:opacity-50';
const stages = ['البيانات الأساسية', 'شروط الخدمة', 'وجهات الاستخدام', 'الأسعار والتوزيع', 'القالب والمراجعة'];
export function OwnerPlans({
  send,
  preview,
  rights, rootOrg,
}: {
  rootOrg?:string;
  preview?: (command: unknown) => Promise<Response>;
  send: (command: unknown) => Promise<unknown>;
  rights?: Record<string, string[]>;
}) {
  const [data, set] = useState<Results>(),
    [busy, lock] = useState(false),
    [error, say] = useState(''),
    [query, search] = useState(''),
    [page, go] = useState(1);
  const [step, move] = useState(-1),
    [base, select] = useState<Plan>(),
    [op, action] = useState('create'),
    [draft, update] = useState(init());
  const [router, filter] = useState(''),
    [status, show] = useState('');
  const [tplQuery,findArt]=useState(''),[tplPage,setTplPage]=useState(1);
  const [pickedArt,pickArt]=useState<Results['templates'][number]>();
  async function loadArt(index:number){
    lock(true);
    try{
      const results=await send({op:'list',templatePage:index,templateSearch:tplQuery}) as Results;
      set(old=>old&&({...old,templates:results.templates,shared:results.shared,templateMore:results.templateMore}));
      setTplPage(index);
      // Search replaces the catalogue page only. The chosen id and its
      // reviewed revision stay pinned until the operator selects again.
    }catch{say('تعذّر التحقق من صلاحية القوالب.');set(undefined);move(-1);}
    finally{lock(false)}
  }
  const [file, setFile] = useState<{ url: string; id: string }>();
  useEffect(
    () => () => {
      if (file) URL.revokeObjectURL(file.url);
    },
    [file],
  );
  const scope=useRef(0);
  useEffect(()=>()=>{scope.current++;},[]);
  async function showPdf(p: Plan,pointId?:string) {
    if (!preview || busy) return;
    const generation=scope.current;
    say('');
    lock(true);
    setFile(undefined);
    let tab: Window | null = null;
    try {
      try {
        tab = window.open('', '_blank');
        if (tab) tab.opener = null;
      } catch {
        tab = null;
      }
      const blob = await readVoucherFile(
        await preview({ op: 'preview_pdf', pointId,profileId: p.profileId, revision: p.revision }),
        'pdf',
      );
      if(scope.current!==generation){tab?.close();return;}
      const url = URL.createObjectURL(blob);
      setFile({ url, id: p.profileId });
      if (tab && !tab.closed) tab.location.replace(url);
    } catch {
      tab?.close();
      say('تعذر تجهيز المعاينة. تحقق من القالب والتفويض ثم حدّث القائمة.');
    } finally {
      lock(false);
    }
  }
  const sites = data?.sites ?? [],
    targets = sites.filter(
      (s) =>
        (s.linked || (draft.prepareUnlinked && draft.kind!=='owner')) &&
        (draft.kind === 'owner' || draft.ids.includes(draft.kind === 'routers' ? s.id : s.networkId)),
    );
  const can = (key: string) =>
    !rights || (!!rights[key]?.length && targets.every((s) => rights[key].includes(s.id)));
  const moved = base && (targets.length !== base.targets.length || targets.some(s => !base.targets.includes(s.id)));
  const canTransfer = (key: string) => can(key) && (!rights || !base || base.targets.every(id => rights[key]?.includes(id)));
  const blockedMove = moved && (!canTransfer('plans.view_cost') || !canTransfer('plans.manage_commission'));
  const moveWarning = 'نقل الشروط المالية يحتاج إلى صلاحية عرض التكلفة وإدارة العمولة في الوجهات القديمة والجديدة.';
  const choices =
    draft.kind === 'routers'
      ? sites
      : [
          ...new Map(
            sites.map((s) => [
              s.networkId,
              {
                id: s.networkId,
                name: s.network,
                linked: sites.filter((t) => t.networkId === s.networkId).every((t) => t.linked),
              },
            ]),
          ).values(),
        ];
  const [historyId,history]=useState('');
  async function run(command?: unknown, index = page, family=historyId, exportPage=false) {
    if (busy) return;
    const generation=scope.current;
    setFile(undefined);
    lock(true);
    say('');
    try {
      if (command) {
        await send(command);
        move(-1);
        update(init());
        select(undefined);
      }
      const result = (await send({ op:'list', page:index, search:family?'':query, routerId:family?undefined:router||undefined,status:family?undefined:status||undefined,historyId:family||undefined,exportPage })) as Results;
      if(generation!==scope.current)return;
      if(exportPage){
        savePlanData(result.plans.map(({title,edition,status,price,quota,minutes,days,speed,targets,mode,unit,cost,fee,unitMargin})=>
          ({title,edition,status,price,quota,minutes,days,speed,targets,mode,unit,cost,fee,unitMargin})),'plans-'+index+'.json');
        return;
      }
      history(family);
      set(result);setTplPage(1);findArt('');
      go(index);
    } catch {
      say('تعذّر التحقق. راجع التفويض والوجهات وإصدار الباقة، ثم حدّث القائمة قبل المحاولة.');
      set(undefined);
      move(-1);
      select(undefined);
      update(init());
    } finally {
      lock(false);
    }
  }
  function start(key: string, p?: Plan) {
    pickArt(undefined);
    update({...init(p),allowImport:key==='edit'&&!!p?.allowImport,store:key==='edit'&&!!p?.store,selectedAgents:key==='edit'?p?.agentIds??[]:[]});
    move(0);
    select(p);
    action(key);
    say('');
  }
  function save() {
    if (blockedMove) return say(moveWarning);
    const d = draft,
      t = pickedArt?.id===d.templateId?pickedArt:undefined;
    const current=data?.templates.find(a=>a.id===d.templateId);
    if(t&&(!targets.some(s=>s.id===t.routerId)||current&&current.updatedAt!==t.updatedAt))
      return say('تغيّر القالب أو خرج عن الوجهات المختارة. راجع التصميم وأعد الاختيار.');
    if(d.kind!=='owner'&&!d.prepareUnlinked&&d.ids.some(id=>!choices.some(s=>s.id===id&&s.linked)))
      return say('ألغِ تحديد الوجهات غير المرتبطة أو حضّر مسودة قبل الربط.');
    if (
      !d.title.trim() ||
      ![d.up, d.down, d.days, d.price, d.fee, d.minutes || '1', d.cost||'0'].every((x) =>
        /^\d{1,19}$/.test(x),
      ) ||
      ![d.up, d.down, d.days, d.minutes || 1].every((x) => Number(x) > 0) ||
      (d.quota!==''&&!quotaBytes(d.quota,d.unit)) || Number(d.fee) > Number(d.price)
    )
      return say('تحقق من الاسم والقيم الموجبة والعمولة. لا يمثل الصفر حصة غير محدودة.');
    const time = (v: string) => (v ? new Date(v + '+03:00').toISOString() : null);
    const remove=d.templateId==='@remove';
    if(remove&&!window.confirm('إزالة تصميم الإصدار الجديد؟ لن تتاح طباعة كروته دون قالب معتمد. تبقى التصاميم السابقة محفوظة.'))return;
    if(!remove&&d.templateId&&!t)return say('أعد اختيار القالب من النتائج المتاحة.');
    const {unit,pointChoices,selectedAgents,store,allowImport,...fields}=d;
    if(store&&(remove||(!t&&!base?.hasDesign)||+d.fee!==0||+d.price<=0||d.mode==='different'))
      return say('يتطلب المتجر قالبًا وسعرًا موجبًا وعمولة صفرًا ورقمًا فقط أو كلمة مطابقة.');
    const hadAgents=op==='edit'&&!!base?.agentIds?.length;
    if(hadAgents&&!selectedAgents.length&&!window.confirm('إغلاق قناة الموزعين في الإصدار الجديد؟'))return;
    if(selectedAgents.some(a=>!data?.agents?.some(item=>item.id===a&&targets.some(s=>s.id===item.routerId))))
      return say('ألغِ إسناد الموزع غير المتاح أو أعد اختيار الوجهات.');
    if(selectedAgents.length&&(remove||(!t&&!base?.hasDesign)))
      return say('تحتاج قناة الموزعين إلى قالب مثبت.');
    if(!remove && pointChoices.some(p=>p.templateId==='@remove') &&
      !window.confirm('إزالة التخصيص المحدد والعودة إلى القالب الافتراضي في الإصدار الجديد؟'))return;
    if(base?.targets.some(id=>!targets.some(s=>s.id===id))&&
       !window.confirm('تأكيد استبعاد بعض وجهات الإصدار السابق؟ الوجهات الجديدة فقط: '+targets.map(s=>s.name).join('، ')))return;
    const pointChanges=remove||!pointChoices.length?undefined:pointChoices.map(p=>p.templateId==='@remove'
      ?{routerId:p.routerId,action:'remove',confirm:true}:{...p,action:'replace'});
    void run(
      {
        op,
        ...(base ? { profileId: base.profileId, revision: base.revision } : {}),
        input: {
          ...fields,pointChanges,
          ...(allowImport||(op==='edit'&&base?.allowImport)?{allowImport}:{}),
          ...(store||(op==='edit'&&base?.store)?{store}:{}),
          ...(hadAgents||selectedAgents.length?{agentChannel:!!selectedAgents.length,agentIds:selectedAgents}:{}),
          templateAction:remove?'REMOVE_TEMPLATE':t?'REPLACE_TEMPLATE':'KEEP_EXISTING',
          confirmRemove:remove,
          templateId: t?.id,
          cost:can('plans.view_cost')&&can('plans.manage_pricing')?(d.cost===''?null:Number(d.cost)):undefined,
          mode:d.mode||undefined,
          unit:d.quota?unit:undefined,
          templateVersion: t?.updatedAt,
          quota: d.quota ? quotaBytes(d.quota,unit) : null,
          minutes: d.minutes ? Number(d.minutes) : null,
          days: +d.days,
          up: +d.up,
          down: +d.down,
          price: +d.price,
          fee: can('plans.manage_commission')?+d.fee:undefined,
          startsAt: time(d.startsAt),
          endsAt: time(d.endsAt),
        },
      },
      1,
    );
  }
  const field = (key: Exclude<keyof typeof draft, 'ids'|'prepareUnlinked'|'pointChoices'|'selectedAgents'|'store'|'allowImport'>, label: string, type = 'text') => (
    <label className="grid min-w-0 gap-1">
      {label}
      <input
        className="min-w-0 rounded-lg border bg-transparent p-2"
        type={type}
        value={draft[key]}
        onChange={(e) =>
          update({
            ...draft,
            [key]: ['title', 'description', 'category'].includes(key) ? e.target.value : digits(e.target.value),
          })
        }
      />
    </label>
  );
  const rules = data?.policy?.rules ?? defaults;
  const rows = data?.plans;
  return (
    <section dir="rtl" id="owner-plans" className="my-4 space-y-4 rounded-2xl border p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="grow text-xl font-bold">{rights ? 'باقاتي' : 'إدارة الباقات'}</h2>
        <button type="button" disabled={busy} className={secondary} onClick={() => run(undefined, 1)}>
          {busy ? 'جارٍ التحقق…' : data ? 'تحديث' : 'عرض الباقات'}
        </button>
        {data && can('plans.create') && step < 0 && (
          <button className={primary} disabled={busy} onClick={() => start('create')}>
            إنشاء باقة
          </button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-red-600">
          {error}
        </p>
      )}
      {data && (
        <fieldset className="min-w-0 space-y-4" disabled={busy}>
          {step<0&&<>
            <PlanLibrary shared={data.shared} sites={sites} templates={data.templates} rights={rights} send={send} update={run}/>
            {can('templates.view')&&<div className="flex flex-wrap gap-2">
              <input value={tplQuery} onChange={e=>findArt(e.target.value)} placeholder="بحث في المكتبة"/>
              <button onClick={()=>loadArt(1)}>تصفية المكتبة</button>
              {tplPage>1&&<button onClick={()=>loadArt(tplPage-1)}>السابق في المكتبة</button>}
              {data.templateMore&&<button onClick={()=>loadArt(tplPage+1)}>التالي في المكتبة</button>}
            </div>}
            {historyId&&<button onClick={()=>run(undefined,1,'')}>الخروج من سجل الإصدارات</button>}
            {can('plans.export')&&<button onClick={()=>run(undefined,page,historyId,true)}>تصدير صفحة الباقات المصرح بها</button>}
          </>}
          {!rights && step < 0 && (
            <details key={data.policy?.revision}>
              <summary>حدود النشر المباشر لهذه الجهة</summary>
              <form
                className="grid gap-3 py-3 sm:grid-cols-2 lg:grid-cols-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  const f = new FormData(e.currentTarget);
                  void run({
                    op: 'policy',
                    revision: data.policy?.revision ?? 0,
                    rules: {
                      ...Object.fromEntries(
                        Object.keys(bounds).map((k) => [
                          k,
                          k === 'maxBytes' ? String(f.get(k)) : Number(f.get(k)),
                        ]),
                      ),
                      direct: f.has('direct'),
                      allowUnlimited: f.has('allowUnlimited'),
                    },
                  });
                }}
              >
                {Object.entries(bounds).map(([k, l]) => (
                  <label key={k}>
                    {l}
                    <input
                      className="block w-full rounded border bg-transparent p-2"
                      required
                      pattern="[0-9]+"
                      name={k}
                      defaultValue={rules[k as keyof typeof bounds]}
                    />
                  </label>
                ))}
                <label>
                  <input type="checkbox" name="direct" defaultChecked={rules.direct} /> السماح بالنشر ضمن الحدود
                </label>
                <label>
                  <input type="checkbox" name="allowUnlimited" defaultChecked={rules.allowUnlimited} /> السماح
                  بالبيانات غير المحدودة
                </label>
                <button className={primary}>حفظ السياسة</button>
              </form>
            </details>
          )}
          {step >= 0 ? (
            <div className="space-y-4">
              <h3 className="font-bold text-teal-700 dark:text-teal-300">
                {step + 1} / 5 · {stages[step]}
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                {step === 0 && (
                  <>
                    {field('title', 'اسم الباقة')}
                    {field('category', 'التصنيف')}
                    {field('description', 'الوصف')}
                  </>
                )}
                {step === 1 && (
                  <>
                    {field('quota', 'الحصة · اتركها فارغة لبيانات غير محدودة')}
                    <label>
                      الوحدة{' '}
                      <select value={draft.unit} onChange={(e) => update({ ...draft, unit: e.target.value })}>
                        {Object.keys(units).map((k) => (
                          <option key={k}>{k}</option>
                        ))}
                      </select>
                    </label>
                    {field('up', 'الرفع Mbps')}
                    {field('down', 'التنزيل Mbps')}
                    {field('days', 'أيام الصلاحية بعد التفعيل')}
                    {field('minutes', 'وقت الاستخدام بالدقائق · فارغ لغير المحدود')}
                    <p>{draft.quota? (quotaBytes(draft.quota,draft.unit)??'قيمة غير صالحة')+' بايت':'بيانات غير محدودة'} · جلسة واحدة متزامنة</p>
                    <label>نمط الدخول
                      <select value={draft.mode} onChange={e=>update({...draft,mode:e.target.value})}>
                        <option value="">حسب القالب، أو كلمة مرور مطابقة عند غيابه</option>
                        <option value="username_only">رقم الكرت فقط</option>
                        <option value="same">كلمة مرور مطابقة</option>
                        <option value="different">كلمة مرور مستقلة</option>
                      </select>
                    </label>
                  </>
                )}
                {step === 2 && (
                  <>
                    <label>
                      النطاق{' '}
                      <select
                        value={draft.kind}
                        onChange={(e) => update({ ...draft, kind: e.target.value, ids: [] })}
                      >
                        <option value="routers">راوترات</option>
                        {can('plans.assign_networks') && <option value="networks">شبكات</option>}
                        {can('plans.assign_all_owned') && (
                          <option value="owner">كل وجهات المالك المرتبطة</option>
                        )}
                      </select>
                    </label>
                    {draft.kind!=='owner'&&<label><input type="checkbox" checked={draft.prepareUnlinked}
                      onChange={e=>update({...draft,ids:[],prepareUnlinked:e.target.checked})}/> تحضير مسودة للوجهات المنتظرة للربط. النشر بعد الربط فقط.</label>}
                    {draft.kind !== 'owner' &&
                      choices.map((s) => (
                        <label key={s.id}>
                          <input
                            type="checkbox"
                            disabled={!s.linked&&!draft.prepareUnlinked&&!draft.ids.includes(s.id)}
                            checked={draft.ids.includes(s.id)}
                            onChange={(e) =>
                              update({
                                ...draft,
                                ids: e.target.checked
                                  ? [...draft.ids, s.id]
                                  : draft.ids.filter((i) => i !== s.id),
                              })
                            }
                          />{' '}
                          {s.name}
                          {!s.linked && ' · بانتظار الربط'}
                        </label>
                      ))}
                    {blockedMove && targets.length > 0 && <p role="alert">{moveWarning}</p>}
                    <p>النطاق الفعلي · {targets.map((s) => s.name).join('، ') || 'لم تختر وجهة'}</p>
                  </>
                )}
                {step === 3 && (
                  <>
                    {field('price', 'سعر البيع بالريال')}
                    {can('plans.view_cost')&&can('plans.manage_pricing')&&field('cost','التكلفة الحقيقية بالريال · فارغ إذا لم تثبت')}
                    {can('plans.manage_commission') && field('fee', 'العمولة بالريال')}
                    {can('plans.manage_schedules') && (
                      <>
                        {field('startsAt', 'بداية العرض بتوقيت عدن', 'datetime-local')}
                        {field('endsAt', 'نهاية العرض بتوقيت عدن', 'datetime-local')}
                      </>
                    )}
                    <p>المتجر العام مغلق للباقات الخاصة.</p>
                    {(data.importEnabled||base?.allowImport)&&can('plans.manage_channels')&&
                      <label className="flex gap-2 items-start text-sm">
                        <input type="checkbox" checked={draft.allowImport} disabled={!data.importEnabled&&!draft.allowImport}
                          onChange={e=>update({...draft,allowImport:e.target.checked})}/>
                        السماح للمدير العام باستيراد أرقام جديدة لهذه الباقة ضمن وجهاتها وبنمط القالب المثبت
                      </label>}
                    {(data.storeEnabled||base?.store)&&can('plans.manage_channels')&&
                      <label className="flex gap-2 items-start text-sm">
                        <input type="checkbox" checked={draft.store} disabled={!data.storeEnabled&&!draft.store}
                          onChange={e=>update({...draft,store:e.target.checked})}/>
                        عرض الباقة ووجهاتها علنًا في متجر الجهة. يلزم قالب وسعر موجب وعمولة صفر ونمط رقم فقط أو كلمة مطابقة.
                      </label>}
                    {data.agents&&can('plans.manage_channels')&&can('plans.manage_agents')&&
                      <fieldset className="rounded-lg border p-3">
                        <legend>قناة الموزعين · مغلقة ما لم تحدد حسابًا</legend>
                        <p>يصدر الموزع لراوتره فقط. راجع صافي الخصم والعمولة واعتماد حسابات التوزيع قبل النشر.</p>
                        {data.agents.filter(a=>targets.some(t=>t.id===a.routerId)).map(a=>
                          <label key={a.id} className="block">
                            <input type="checkbox" checked={draft.selectedAgents.includes(a.id)}
                              onChange={e=>update({...draft,selectedAgents:e.target.checked
                                ?[...draft.selectedAgents,a.id]:draft.selectedAgents.filter(id=>id!==a.id)})}/>
                            {a.name} · {sites.find(s=>s.id===a.routerId)?.name}
                          </label>)}
                        {!data.agents.length&&<p>لم يُسنِد المدير العام حسابات موزعين لهذه الجهة.</p>}
                        {!!draft.selectedAgents.length&&<button type="button" className={secondary}
                          onClick={()=>update({...draft,selectedAgents:[]})}>إغلاق قناة الموزعين</button>}
                      </fieldset>}
                  </>
                )}
                {step === 4 && (
                  <>
                    {can('templates.view')&&can('templates.assign')&&<div className="flex flex-wrap gap-2">
                    <input aria-label="البحث عن قالب" value={tplQuery} onChange={e=>findArt(e.target.value)} placeholder="اسم القالب"/>
                    <button type="button" disabled={busy} onClick={()=>loadArt(1)}>بحث القوالب</button>
                    {tplPage>1&&<button disabled={busy} onClick={()=>loadArt(tplPage-1)}>قوالب سابقة</button>}
                    {data.templateMore&&<button disabled={busy} onClick={()=>loadArt(tplPage+1)}>قوالب تالية</button>}</div>}
                    {can('plans.manage_templates') && can('templates.assign') && (
                      <label>
                        قالب الإصدار{' '}
                        <select
                          aria-label="قالب الإصدار"
                          value={draft.templateId}
                          onChange={(e) => {
                            pickArt(data.templates.find(t=>t.id===e.target.value));
                            update({ ...draft, templateId: e.target.value });
                          }}
                        >
                          <option value="">{base?.hasDesign||base?.template?'الاحتفاظ بالتصميم المثبت · '+(base.template??'الحالي'):'بدون قالب مثبت'}</option>
                          {(base?.hasDesign||base?.template)&&<option value="@remove">إزالة القالب من الإصدار الجديد</option>}
                          {pickedArt&&(!targets.some(s=>s.id===pickedArt.routerId)||!data.templates.some(t=>t.id===pickedArt.id))&&
                            <option value={pickedArt.id}>{pickedArt.name} · اختيار سابق</option>}
                          {data.templates
                            .filter((t) => targets.some((s) => s.id === t.routerId))
                            .map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                        </select>
                      </label>
                    )}
                    {can('plans.manage_templates')&&can('templates.assign')&&can('templates.view')&&
                      draft.templateId!=='@remove'&&(draft.templateId||base?.hasDesign)&&
                      <details className="grid gap-2">
                        <summary>تخصيص قالب نقطة البيع ضمن الوجهات المختارة</summary>
                        <p>اختر قالبًا محليًا بنفس نمط الدخول. لا يغيّر الاختيار رصيد الكرت أو نطاق استخدامه.</p>
                        {sites.filter(s=>targets.includes(s)||base?.points?.some(p=>p.routerId===s.id)).map(s=>{
                          const saved=base?.points?.find(p=>p.routerId===s.id);
                          const choice=draft.pointChoices.find(p=>p.routerId===s.id);
                          return <label key={s.id} className="block">{s.name}
                            <select value={choice?.templateId??''} onChange={e=>{
                              const templateId=e.target.value;
                              const rest=draft.pointChoices.filter(p=>p.routerId!==s.id);
                              if(templateId)rest.push({routerId:s.id,templateId,
                                templateVersion:data.templates.find(t=>t.id===templateId)?.updatedAt??''});
                              update({...draft,pointChoices:rest});
                            }}>
                              <option value="">{saved?'الاحتفاظ · '+saved.name:'قالب الإصدار'}</option>
                              {saved&&<option value="@remove">إلغاء التخصيص</option>}
                              {choice&&choice.templateId!=='@remove'&&!data.templates.some(t=>t.id===choice.templateId)&&
                                <option value={choice.templateId}>قالب مختار من صفحة أخرى</option>}
                              {targets.includes(s)&&data.templates.filter(t=>t.routerId===s.id).map(t=>
                                <option key={t.id} value={t.id}>{t.name}</option>)}
                            </select>
                          </label>;
                        })}
                      </details>}
                    <p>
                      {draft.title} · {draft.price} ر.ي ·{' '}
                      {draft.quota ? draft.quota + ' ' + draft.unit : 'بيانات غير محدودة'} · {draft.days} أيام ·{' '}
                      {targets.map((s) => s.name).join('، ')}
                    </p>
                    {base && <p>ستُحفظ مسودة مستقلة. تحتفظ الكروت السابقة بشروطها وقالبها الأصلي.</p>}
                  </>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  className={secondary}
                  onClick={() => {
                    move(-1);
                    update(init());
                  }}
                >
                  إلغاء
                </button>
                {step > 0 && (
                  <button className={secondary} onClick={() => move(step - 1)}>
                    السابق
                  </button>
                )}
                <button
                  className={primary}
                  disabled={step === 2 && !targets.length}
                  onClick={() => (step === 4 ? save() : move(step + 1))}
                >
                  {step === 4 ? 'حفظ مسودة' : 'التالي'}
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <input
                  className="min-w-0 rounded border bg-transparent p-2"
                  placeholder="ابحث باسم الباقة"
                  value={query}
                  onChange={(e) => search(e.target.value)}
                />
                <button className={secondary} onClick={() => run(undefined, 1,'')}>
                  بحث
                </button>
                <select
                  aria-label="تصفية الوجهات قبل الترقيم"
                  value={router}
                  onChange={(e) => filter(e.target.value)}
                >
                  <option value="">كل الوجهات</option>
                  {sites.map((s) => (
                    <option value={s.id} key={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <select aria-label="حالة النشر" value={status} onChange={(e) => show(e.target.value)}>
                  <option value="">كل الحالات</option>
                  {Object.entries(statuses).map(([k, l]) => (
                    <option key={k} value={k}>
                      {l}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid gap-3 lg:grid-cols-2">
                {rows?.map((p) => (
                  <article key={p.profileId} className="min-w-0 space-y-2 break-words rounded-xl border p-4">
                    <h3 className="text-lg font-bold">
                      {p.title} · إصدار {p.edition} · {statuses[p.status]}
                    </h3>
                    <p>
                      {p.price} ر.ي ·{' '}
                      {p.quota ? BigInt(p.quota).toLocaleString('en-US') + ' بايت' : 'بيانات غير محدودة'} ·{' '}
                      {p.days} أيام
                    </p>
                    <p>
                      رفع / تنزيل <bdi dir="ltr">{p.speed}</bdi> ·{' '}
                      {p.minutes ? p.minutes + ' دقيقة' : 'وقت غير محدود'}
                    </p>
                    <p>
                      {sites
                        .filter((s) => p.targets.includes(s.id))
                        .map((s) => s.network + ' / ' + s.name)
                        .join('، ')}
                    </p>
                    {p.cost!==undefined&&<p>التكلفة المثبتة {p.cost??'غير معروفة'} · هامش الوحدة المتوقع {p.unitMargin??'غير متاح'}</p>}
                    <p>{p.template ? p.template + ' · ' + p.capacity + ' كرتًا في الصفحة' : p.hasDesign?'تصميم مثبت':'دون قالب مثبت'}</p>
                    {p.mayReconcile && <EditionLedger key={p.profileId+':'+p.revision} profileId={p.profileId} send={send}
                      agents={(data.agents??[]).filter(a=>p.agentIds?.includes(a.id))}
                      points={sites.filter(s=>p.targets.includes(s.id))}/>}
                    {p.cards != null && (
                      <p>
                        الكروت المسجلة {p.cards} · {p.counts?.map((c) => c.status + ' ' + c.count).join(' · ')}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {!rights && rootOrg && p.status==="PUBLISHED" && <AdminEditionIssue key={p.revision} org={rootOrg} plan={p} sites={sites}/>}
                      {p.mayPreview && preview && (
                        <button className={secondary} onClick={() => showPdf(p)}>
                          معاينة PDF
                        </button>
                      )}
                      {p.mayPreview&&preview&&p.points?.map(point=>
                        <button className={secondary} key={point.routerId} onClick={()=>showPdf(p,point.routerId)}>
                          معاينة {sites.find(s=>s.id===point.routerId)?.name} · {point.name} · {point.capacity} في الورقة
                        </button>)}
                      {file?.id === p.profileId && (
                        <>
                          <a className={secondary} href={file.url} download="plan-preview.pdf">
                            تنزيل المعاينة
                          </a>
                          <a className={secondary} href={file.url} target="_blank" rel="noopener">
                            فتح ملف PDF
                          </a>
                        </>
                      )}
                      {p.mayHistory&&<button onClick={()=>run(undefined,1,p.profileId)}>تاريخ الإصدارات</button>}
                      {p.actions.map((k) => (
                        <button
                          className={secondary}
                          key={k}
                          onClick={() => {
                            if (k === 'edit' || k === 'clone') return start(k, p);
                            const reason = window
                              .prompt(verbs[k] + ' · ' + p.title + ' · أدخل السبب للتأكيد')
                              ?.trim();
                            if (reason)
                              void run({ op: k, reason, profileId: p.profileId, revision: p.revision });
                          }}
                        >
                          {verbs[k]}
                        </button>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
              {!rows?.length && <p>لا توجد باقات مطابقة ضمن الصفحة.</p>}
              <button disabled={page === 1} className={secondary} onClick={() => run(undefined, page - 1)}>
                السابق
              </button>{' '}
              {page}{' '}
              <button className={secondary} disabled={!data.more} onClick={() => run(undefined, page + 1)}>
                التالي
              </button>
            </>
          )}
        </fieldset>
      )}
    </section>
  );
}
