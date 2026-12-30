'use client';

import {useState, type FormEvent} from 'react';
import {apiAdmin} from '@/lib/api';

const field='block w-full min-w-0 rounded-lg border bg-background p-3 text-base';
export function RouterApiCredentials(){
  return <>
    <details className="rounded-xl border p-3 text-sm sm:col-span-2">
      <summary className="cursor-pointer py-1 font-semibold">تجهيز API-SSL لأول مرة في WinBox</summary>
      <ol className="list-decimal space-y-2 pe-2 ps-5">
        <li>من System ثم Certificates اختر شهادة خادم صالحة بمفتاحها الخاص. يجب أن يتضمن حقل IP SAN عنوان إدارة الراوتر وأن يثق خادم اللوحة بالجهة المصدرة.</li>
        <li>من IP ثم Services اختر api-ssl على 8729 واربط الشهادة. قيّد Available From بعنوان خادم الإدارة الموثوق وحده ولا تنشر الخدمة على الإنترنت.</li>
        <li>استخدم حسابًا مخصصًا بصلاحيتي API والقراءة للفحص. أضف صلاحية الكتابة فقط عند الحاجة لتطبيق إعدادات معتمدة.</li>
      </ol>
    </details>
    <label>مستخدم الإدارة المحدود<input className={field} name="username" autoComplete="off" maxLength={191} required/></label>
    <label>كلمة مرور الإدارة<input className={field} type="password" name="password" autoComplete="new-password" maxLength={96} required/></label>
  </>;
}

type Props={
  id:string; host:string; managed:boolean; revision:number; expectedUpdatedAt:string;
  refresh:()=>Promise<void>;
};

export function RouterApiAccess({id,host,managed,revision,expectedUpdatedAt,refresh}:Props){
  const [busy,setBusy]=useState(false);
  const [open,setOpen]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const https=typeof window!=='undefined'&&window.location.protocol==='https:';
  async function submit(event:FormEvent<HTMLFormElement>){
    event.preventDefault();
    if(busy||(!managed&&!https))return;
    const form=event.currentTarget;
    const values=new FormData(form);
    const body=JSON.stringify({approved:true,revision,expectedUpdatedAt,...(managed
      ? {action:'disable-api'}
      : {action:'enable-api',username:values.get('username'),password:values.get('password')})});
    form.reset();
    setBusy(true);
    setError('');
    setMessage('');
    try{
      const result=await apiAdmin<{message:string}>('/api/network/routers/'+encodeURIComponent(id)+'/provision',{
        method:'POST',body,cache:'no-store',redirect:'error',mode:'same-origin',
      });
      setMessage(result.message);
      setOpen(false);
      await refresh();
    }catch(err){
      setError(err instanceof Error?err.message:'تعذّر تأكيد النتيجة. حدّث فحص الاتصال قبل إعادة المحاولة.');
    }finally{setBusy(false)}
  }
  return <section className="space-y-3 rounded-xl border p-4">
    <h2 className="font-bold">إدارة الراوتر عبر <bdi>API-SSL</bdi> · {managed?'مربوطة':'اختيارية'}</h2>
    <p className="text-sm">تبقى الكروت والمحاسبة على الراديوس المركزي حتى عند تعطل اتصال الإدارة.</p>
    {message&&<p role="status">{message}</p>}
    {!managed&&!https?<p role="alert">افتح اللوحة عبر HTTPS موثوق لإدخال بيانات الإدارة.</p>:
      <button type="button" aria-expanded={open} disabled={busy} className="rounded-xl border px-4 py-3 hover:bg-muted"
        onClick={()=>{setOpen(!open);setError('');setMessage('')}}>
        {open?'إلغاء':managed?'فصل الإدارة عن اللوحة':'ربط الإدارة عبر API-SSL'}
      </button>}
    {open&&<form key={expectedUpdatedAt+':'+revision} onSubmit={submit} autoComplete="off">
      <fieldset className="grid min-w-0 gap-3 sm:grid-cols-2" disabled={busy}>
        {managed?<p className="sm:col-span-2">سيحذف النظام بيانات إدارة <bdi>{host}</bdi> المحفوظة لديه. ستتوقف الفحوصات والإعدادات التي تحتاجها. لن تتغير خدمة API على الراوتر أو إعدادات الراديوس.</p>:
          <>
            <p className="sm:col-span-2">سنتحقق من شهادة <bdi dir="ltr">{host}:8729</bdi> ونقرأ هوية الراوتر قبل حفظ كلمة المرور مشفّرة. لن نغيّر إعداداته.</p>
            <RouterApiCredentials/>
          </>}
        {error&&<p role="alert" className="text-destructive sm:col-span-2">{error}</p>}
        <button type="submit" className="rounded-xl bg-primary px-4 py-3 font-semibold text-primary-foreground disabled:opacity-60 sm:col-span-2">
          {busy?(managed?'جارٍ الفصل…':'جارٍ اختبار الاتصال…'):managed?'تأكيد حذف بيانات الإدارة فقط':'اختبار الاتصال وتفعيل الإدارة'}
        </button>
      </fieldset>
    </form>}
  </section>;
}
