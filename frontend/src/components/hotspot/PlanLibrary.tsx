'use client';
import {useState} from 'react';
import {MAX_DESIGN_BYTES,parseCardDesign} from '@/lib/voucher-design-file';

export function savePlanData(value:unknown,name:string){
  const url=URL.createObjectURL(new Blob([JSON.stringify(value,null,2)],{type:'application/json'}));
  const link=document.createElement('a');
  link.download=name;
  link.href=url;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}

type Entry={id:string;name:string;routerId:string;updatedAt:string};
type Site={id:string;network:string;name:string};
type Props={
  shared?:{id:string;name:string;updatedAt:string;granted:boolean}[];
  sites:Site[];templates:Entry[];rights?:Record<string,string[]>;
  send:(payload:unknown)=>Promise<unknown>;
  update:(payload?:unknown)=>Promise<void>;
};
export function PlanLibrary({shared=[],sites,templates,rights,send,update}:Props){
  const [original,selectOriginal]=useState('');
  const sourceArt=shared.find(t=>t.id===original);
  const [router,site]=useState(''),[selected,choose]=useState(''),[name,rename]=useState('');
  const [message,say]=useState(''),[pending,lock]=useState(false);
  const [columns,setColumns]=useState('4'),[rows,setRows]=useState('15'),[margin,setMargin]=useState('5'),[gap,setGap]=useState('0');
  const can=(task:string,id=router)=>!!id&&(!rights||rights['templates.'+task]?.includes(id));
  const visible=sites.filter(s=>can('view',s.id));
  if(!visible.length)return null;
  const current=templates.find(t=>t.id===selected&&t.routerId===router);
  async function run(task:string,file?:File){
    if(pending||!router)return;
    say('');
    const source=!['create','import'].includes(task);
    if(source&&!current)return;
    if(task==='delete'&&!window.confirm('إزالة القالب من المكتبة مع إبقاء التصاميم التاريخية للدفعات؟'))return;
    if(task==='manage_layout'&&!window.confirm('استبدال تخطيط الورقة بتوزيع يدوي وهوامش وفواصل موحّدة؟'))return;
    lock(true);
    try{
      const input:Record<string,unknown>={op:'template',task,routerId:router};
      if(source)Object.assign(input,{templateId:current!.id,version:current!.updatedAt});
      if(['clone','create','edit'].includes(task))input.name=name;
      if(task==='manage_layout'){
        if([columns,rows,margin,gap].some(v=>!/^\d+(\.\d{1,2})?$/.test(v)))throw new Error();
        input.layout={columns:+columns,rows:+rows,marginMm:+margin,gapMm:+gap,distribution:'manual'};
      }
      if(task==='import'){
        if(!file||file.size>MAX_DESIGN_BYTES)throw new Error();
        input.design=parseCardDesign(JSON.parse(await file.text()));
      }
      if(task==='export'){
        const {design}=await send(input) as {design:unknown};
        savePlanData(parseCardDesign(design),'voucher-design.json');
      }else{
        await update(input);choose('');rename('');
      }
    }catch{say('تعذّر التحقق من القالب والصلاحيات. راجع البيانات وحدّث القائمة.')}
    finally{lock(false)}
  }
  async function applyPublicTemplate(task:'share'|'clone'){
    if(pending||!sourceArt||!router)return;
    const source={templateId:sourceArt.id,version:sourceArt.updatedAt};
    if(task==='share'&&!window.confirm(sourceArt.granted
      ?'إيقاف نسخ هذا القالب للجهة؟ تبقى النسخ السابقة محفوظة.'
      :'السماح للجهة المختارة بنسخ هذا الإصدار من القالب العام؟'))return;
    lock(true);
    try{
      await update(task==='share'?{op:'share_template',...source,allow:!sourceArt.granted}
        :{op:'template',task,routerId:router,name,...source});
      selectOriginal('');rename('');
    }finally{lock(false)}
  }
  return <details className="rounded-lg border p-3">
    <summary>مكتبة قوالب الراوترات</summary>
    <fieldset disabled={pending} className="flex flex-wrap items-center gap-3 py-2">
      <select aria-label="راوتر القالب" className="max-w-full" value={router} onChange={e=>{site(e.target.value);choose('')}}>
        <option value="">اختر الراوتر</option>
        {visible.map(s=><option value={s.id} key={s.id}>{s.network} · {s.name}</option>)}
      </select>
      {router&&<>
        <select aria-label="قالب المكتبة" className="max-w-full" value={selected} onChange={e=>choose(e.target.value)}>
          <option value="">اختر قالبًا</option>
          {templates.filter(t=>t.routerId===router).map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <input aria-label="اسم التصميم" placeholder="اسم التصميم" value={name} maxLength={80} onChange={e=>rename(e.target.value)}/>
        {!!shared.length&&can('clone')&&can('create')&&<div className="w-full flex flex-wrap items-center gap-3">
          <select aria-label="القالب العام" className="max-w-full" value={original} onChange={e=>selectOriginal(e.target.value)}>
            <option value="">اختر قالبًا عامًا</option>
            {shared.map(t=><option value={t.id} key={t.id}>{t.name}{t.granted?' · مسموح بالنسخ':''}</option>)}
          </select>
          {sourceArt&&!rights&&<button type="button" onClick={()=>applyPublicTemplate('share')}>
            {sourceArt.granted?'إيقاف النسخ لهذه الجهة':'السماح لهذه الجهة بالنسخ'}
          </button>}
          {sourceArt?.granted&&<button type="button" disabled={!name.trim()} onClick={()=>applyPublicTemplate('clone')}>نسخ القالب العام باسم التصميم</button>}
        </div>}
        {can('create')&&<button disabled={!name.trim()} onClick={()=>run('create')}>إنشاء قالب رقم فقط · 60 كرتًا</button>}
        {can('create')&&can('import')&&can('manage_layout')&&<label>استيراد JSON
          <input type="file" className="max-w-full" accept=".json" onChange={e=>{const file=e.target.files?.[0];if(file)void run('import',file);e.target.value=''}}/></label>}
        {current&&<>
          {can('edit')&&<button disabled={!name.trim()} onClick={()=>run('edit')}>تعديل الاسم</button>}
          {can('create')&&can('clone')&&<button disabled={!name.trim()} onClick={()=>run('clone')}>نسخ القالب</button>}
          {can('delete')&&<button onClick={()=>run('delete')}>إزالة القالب</button>}
          {can('export')&&<button onClick={()=>run('export')}>تصدير التصميم</button>}
          {can('edit')&&can('manage_layout')&&<details>
            <summary>استبدال تخطيط الورقة</summary>
            {([['الأعمدة',columns,setColumns],['الصفوف',rows,setRows],['الهامش مم',margin,setMargin],['الفاصل مم',gap,setGap]] as const)
              .map(([label,v,set])=><label key={label}>{label} <input className="w-16" inputMode="decimal" value={v} onChange={e=>set(e.target.value)}/></label>)}
            <button onClick={()=>run('manage_layout')}>تطبيق التخطيط</button>
          </details>}
        </>}
      </>}
    </fieldset>
    {message&&<p role="alert">{message}</p>}
  </details>;
}
