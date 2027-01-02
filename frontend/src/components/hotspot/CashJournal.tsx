'use client';

import {useRef, useState} from 'react';

type Receipt={
  receipt:string; digest:string; plan:string; edition:number; agent:string; batch:string;
  price:number;fee:number;net:number;cost:number|null;unitMargin:number|null;ledgerNet:number;
  settled:boolean;refunded:boolean;canReturn:boolean;
};

export function CashJournal({organizationId,send}:{organizationId:string;send:<T>(input:unknown)=>Promise<T>}) {
  const [receipt, setReceipt]=useState('');
  const [document, setDocument]=useState('');
  const [reason, setReason]=useState('RETURN');
  const [row, setRow]=useState<Receipt>();
  const [message,say]=useState('');
  const [busy,setBusy]=useState(false);
  const pending=useRef(false);
  async function run(operation:'review'|'settle'|'refund') {
    if(pending.current)return;
    const base={receipt:receipt.trim(),organizationId};
    if(operation!=='review'){
      if(!row||row.receipt!==base.receipt||!/^[a-zA-Z][a-zA-Z0-9-]{5,39}$/.test(document.trim())){
        say('أدخل مرجع المستند من 6 إلى 40 حرفًا ورقمًا يبدأ بحرف إنجليزي. يمكن استخدام الشرطة.');
        return;
      }
      const warning=operation==='settle'
        ? 'أؤكد أن الموزع احتفظ بالعمولة نقدًا. لن يحدث صرف إضافي.'
        : 'أؤكد رد كامل الثمن للمشتري وفق المستند. سيعاد الصافي للمحفظة ويُلغى الكرت نهائيًا وتُعكس العمولة.';
      if(!window.confirm(warning))return;
    }
    pending.current=true;
    setBusy(true);
    say('');
    let saved=false;
    try{
      if(operation!=='review'){
        await send({...base,operation,document:document.trim(),digest:row!.digest,
          confirmed:true,...(operation==='refund'?{reason}:{})});
        saved=true;
        setDocument('');
      }
      const current=await send<Receipt>({...base,operation:'review'});
      setRow(current);
      if(saved)say('تم التحقق من تسجيل العملية.');
    }catch{
      setRow(undefined);
      say(saved?'حُفظت العملية وتعذر تحديث العرض. أعد قراءة الإيصال.':
        'تعذّر تأكيد العملية. راجع الجهة والإيصال والتفويض وأعد قراءة السجل قبل أي إجراء.');
    }finally{
      pending.current=false;
      setBusy(false);
    }
  }
  return <details className="rounded-xl border p-4">
    <summary className="font-bold">تسوية بيع نقدي لموزع واسترداد كرت غير مستخدم</summary>
    <fieldset disabled={busy} className="mt-3 grid min-w-0 gap-3">
      <p>لإيصال باقة خاصة بموزع واحد وخصم مباشر من محفظته. أدخل مرجع الإيصال فقط دون رقم الكرت أو كلمة المرور.</p>
      <label>مرجع الإيصال
        <input dir="ltr" className="block w-full" placeholder="cash-…" value={receipt}
          onChange={e=>{setReceipt(e.target.value);setRow(undefined);setDocument('');say('');}}/>
      </label>
      <button type="button" onClick={()=>run('review')}>مراجعة الإيصال</button>
      {row&&<>
        <p>{row.agent} · {row.plan} · الإصدار {row.edition}</p>
        <bdi className="break-all">{row.batch}</bdi>
        <p>السعر {row.price} · العمولة المحتفظ بها {row.fee} · الخصم الأصلي {row.net} ر.ي</p>
        <p>التكلفة {row.cost??'غير موثقة'} · هامش الوحدة {row.unitMargin??'غير متاح'} · صافي القيود {row.ledgerNet} ر.ي</p>
        <p>{row.refunded?'استرداد موثق، عُكست العمولة وأُعيد الصافي للمحفظة.':row.settled?
          'العمولة مسوّاة. الاسترداد يتطلب إيقاف الكرت دون تجميد والتحقق من عدم الاستخدام.':'بانتظار إثبات حصة الموزع من البيع النقدي.'}</p>
        {!row.refunded&&(!row.settled||row.canReturn)&&<>
          <label>مرجع المستند المؤيد
            <input dir="ltr" maxLength={40} value={document} onChange={e=>setDocument(e.target.value)}/>
          </label>
          {row.settled&&<label>سبب الاسترداد
            <select value={reason} onChange={e=>setReason(e.target.value)}>
              <option value="RETURN">إرجاع المشتري</option>
              <option value="ISSUE_ERROR">خطأ في الإصدار</option>
            </select>
          </label>}
          <button type="button" onClick={()=>run(row.settled?'refund':'settle')}>
            {row.settled?'توثيق الاسترداد وعكس القيدين':'إثبات مقاصة العمولة'}</button>
        </>}
      </>}
      {message&&<p role="status">{message}</p>}
    </fieldset>
  </details>;
}
