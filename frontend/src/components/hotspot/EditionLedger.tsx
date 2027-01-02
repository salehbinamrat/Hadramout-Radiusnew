'use client';

import {useState} from 'react';

type Row = {net:string;units:string;gross:string;commission:string;settled:string;
  returned:string;refunds:string;returnedFees:string;cost:string|null;margin:string|null};
type Result = {matched:false;gaps:string}|({matched:true}&Row);
type Option = {id:string;name:string};

export function EditionLedger({profileId,send,points,agents}:{
  profileId:string;
  send:(data:unknown)=>Promise<unknown>;
  points:Option[];
  agents:Option[];
}){
  const [value,show]=useState<Result>();
  const [loading,lock]=useState(false);
  const [error,fail]=useState(false);
  return <details className="space-y-2 rounded border p-2" onToggle={e=>{if(!e.currentTarget.open)show(undefined);}}>
    <summary className="cursor-pointer">مطابقة مبيعات الإصدار مع الدفتر</summary>
    <form onChange={()=>{show(undefined);fail(false);}} onSubmit={async e=>{
      e.preventDefault();
      if(loading)return;
      const params=Object.fromEntries(Array.from(new FormData(e.currentTarget)).filter(([,v])=>v));
      lock(true);
      show(undefined);
      fail(false);
      try{
        const next=await send({op:'ledger',profileId,...params}) as Result;
        if(typeof next.matched!=='boolean')throw Error();
        show(next);
      }catch{fail(true);}finally{lock(false);}
    }}>
      <fieldset disabled={loading} className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        <label>شهر البيع بتوقيت عدن<input name="month" className="block w-full" type="month" min="2000-01" max="2099-12"/></label>
        <label>الدفعة<input name="batch" dir="ltr" className="block w-full" maxLength={191}/></label>
        <label>قناة البيع<select className="block w-full" name="channel">
          <option value="">جميع القنوات</option>
          <option value="activation">التفعيل المباشر</option>
          <option value="agent">الموزع</option>
          <option value="store">المتجر</option>
        </select></label>
        {!!points.length&&<label>نقطة البيع المثبتة<select className="block w-full" name="point">
          <option value="">جميع النقاط</option>
          {points.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>}
        {!!agents.length&&<label>الموزع<select name="agent" className="block w-full">
          <option value="">جميع الموزعين</option>
          {agents.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
        </select></label>}
        <button type="submit" className="rounded border p-2">{loading?'جارٍ التحقق…':'عرض المطابقة'}</button>
      </fieldset>
    </form>
    <p>يشمل مرتجعات هذه المبيعات حتى الآن ولو وردت في شهر لاحق. لا تدخل الطباعة ضمن المبيعات.</p>
    {error&&<p role="alert">تعذرت المطابقة. تحقق من التفويض والمرشحات.</p>}
    {value&&(value.matched?<div>
      <p>عدد الكروت المباعة {value.units} · المرتجعة {value.returned}</p>
      <p>المبيعات {value.gross} · المردودات {value.refunds} ريال</p>
      <p>العمولة {value.commission} · المسدّد منها {value.settled} · المسترد {value.returnedFees} ريال</p>
      <p>الصافي بعد العمولة والمردودات {value.net} ريال</p>
      <p>التكلفة المثبتة {value.cost??'غير معروفة'} · هامش المبيعات بعد التكلفة {value.margin??'غير محسوم'}</p>
    </div>:<p role="alert">تحتاج {value.gaps} من العمليات إلى مراجعة. حُجبت الأرقام حتى مطابقة القيود.</p>)}
  </details>;
}
