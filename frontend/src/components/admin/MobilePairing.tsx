'use client'

import Image from 'next/image'
import { useEffect, useRef, useState } from 'react'
import { Copy, Download, Eye, EyeOff } from 'lucide-react'
import { apiAdmin, ApiError } from '@/lib/api/client'
import { copyLink, PORTALS, type PortalKey } from '@/lib/mobile-portal'

export const actionStyle='inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-semibold text-foreground hover:bg-muted disabled:opacity-50'
export const primaryStyle='inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50'
export function certificateRequest<T>(action:string,body?:object,signal?:AbortSignal){
  return apiAdmin<T>('/api/admin/mobile-certificate/'+action,{
    method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,
    headers:{'X-Hadramout-Operation':'mobile-certificate'},signal,cache:'no-store',redirect:'error',mode:'same-origin'
  })
}
export function clearPairings(){
  window.dispatchEvent(new Event('mobile-certificate-change'))
  if(typeof BroadcastChannel!=='undefined'){
    const channel=new BroadcastChannel('mobile-certificate')
    channel.postMessage('clear')
    channel.close()
  }
}
type Result={payload:string;qr:string;revision?:string}
type Props={portal:PortalKey;url:string;local:boolean;revision?:string}
export function MobilePairing({portal,url,local,revision}:Props){
  const [result,setResult]=useState<Result>()
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [pin,setPin]=useState('')
  const [trusted,setTrusted]=useState(false)
  const [busy,setBusy]=useState(false)
  const [attempt,setAttempt]=useState(0)
  const active=useRef<AbortController|null>(null)
  useEffect(()=>{
    const controller=new AbortController()
    active.current=controller
    const signal=controller.signal
    setResult(undefined);setNotice('');setError('');setTrusted(false);setPin('');setBusy(false)
    function invalidate(){
      controller.abort();window.clearInterval(timer)
      setResult(undefined);setPin('');setNotice('');setTrusted(false)
      setError('أعد طلب رمز الربط للتحقق من أحدث بيانات الخادم.')
    }
    function visibility(){if(document.hidden)invalidate()}
    const channel=typeof BroadcastChannel==='undefined'?null:new BroadcastChannel('mobile-certificate')
    if(channel)channel.onmessage=invalidate
    window.addEventListener('mobile-certificate-change',invalidate)
    window.addEventListener('pagehide',invalidate)
    document.addEventListener('visibilitychange',visibility)
    let timer:number|undefined
    apiAdmin<Result>('/api/admin/mobile-connection',{method:'POST',signal,cache:'no-store',
      body:JSON.stringify({origin:url,role:portal,local})}).then(data=>{
      if(signal.aborted)return
      if(revision && data.revision!==revision)return invalidate()
      setResult(data)
      if(local&&data.revision)timer=window.setInterval(async()=>{
        try{
          const check=await certificateRequest<{revision?:string;https:boolean}>('status',undefined,signal)
          if(!signal.aborted&&(!check.https||check.revision!==data.revision))invalidate()
        }catch{if(!signal.aborted)invalidate()}
      },12000)
    }).catch(reason=>{
      if(!signal.aborted)setError(reason instanceof ApiError&&reason.status===409?
        'لم تُجهّز الشهادة المحلية لهذا العنوان أو تعذّر التحقق منها. افحص الربط في إعدادات التطبيقات.':'تعذر إنشاء الرمز. تحقق من عنوان الخادم وصلاحياتك.')
    })
    return ()=>{
      controller.abort();channel?.close();window.clearInterval(timer)
      window.removeEventListener('mobile-certificate-change',invalidate)
      window.removeEventListener('pagehide',invalidate)
      document.removeEventListener('visibilitychange',visibility)
    }
  },[portal,url,local,revision,attempt])
  useEffect(()=>{
    if(!pin)return
    const timer=window.setTimeout(()=>{setPin('');setNotice('');setTrusted(false)},30000)
    return ()=>clearTimeout(timer)
  },[pin])
  async function reveal(copy:boolean){
    const signal=active.current?.signal
    if(!trusted||!signal||signal.aborted||!result||busy)return
    setBusy(true);setNotice('')
    try{
      const data=await certificateRequest<{fingerprint:string;revision:string}>('fingerprint',{},signal)
      if(signal.aborted||document.hidden)return
      if(data.revision!==result.revision||!(/^[A-F0-9]{16}$/.test(data.fingerprint)))return clearPairings()
      if(copy)setNotice(await copyLink(data.fingerprint)?'تم نسخ بصمة الربط المحلي.':'تعذّر النسخ. أظهر البصمة وانسخها يدويًا.')
      else setPin(data.fingerprint)
    }catch{
      if(!signal.aborted){setPin('');setTrusted(false);setNotice('تعذر عرض البصمة. تحقق من الجلسة وصلاحية المشرف العام.')}
    }finally{if(!signal.aborted)setBusy(false)}
  }
  const label=portal==='collector'?'مسؤول الشبكة':PORTALS[portal].label
  return <section aria-label={'ربط تطبيق '+label} className="my-3 min-w-0 space-y-3 rounded-xl border border-border bg-muted/40 p-3 text-sm text-foreground">
    <h3 className="font-bold">ربط تطبيق {label}</h3>
    {error?<><p role="alert">{error}</p><button type="button" className={actionStyle} onClick={()=>setAttempt(n=>n+1)}>طلب رمز جديد</button></>:!result?<p role="status">جارٍ تجهيز الرمز…</p>:<>
      <p dir="ltr" className="break-all text-center font-mono">{JSON.parse(result.payload).origin}</p>
      <div className="flex flex-wrap items-center justify-center gap-4">
        <Image unoptimized loading="eager" src={result.qr} alt={'رمز ربط '+label} width={local?420:300} height={local?420:300} className="h-auto w-full max-w-[24rem] rounded-lg bg-white"/>
        <div className="min-w-0 flex-1 basis-60 space-y-3">
          <p>امسح الرمز من إعدادات الخادم في التطبيق أو الصق بيانات الربط. ستحتاج إلى تسجيل الدخول بحسابك.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={actionStyle} onClick={async()=>setNotice(await copyLink(result.payload)?'تم نسخ بيانات الربط.':'انسخ النص يدويًا من الحقل أدناه.')}><Copy size={16}/>نسخ بيانات الربط</button>
            <a className={actionStyle} download={'hadramout-'+portal+'.png'} href={result.qr}><Download size={16}/>تنزيل صورة QR</a>
          </div>
          {local&&<div className="space-y-3 border-t border-border pt-3">
            <h4 className="font-semibold">بصمة الربط المحلي</h4>
            <output className="block rounded-lg bg-card p-3 text-center font-mono text-lg tracking-wider" dir="ltr">{pin||'****************'}</output>
            <p>للربط الأول طابق البصمة من شاشة الخادم المحلية بالضغط على <bdi>Alt + F8</bdi> عند توفّرها، أو من قناة إدارة مستقلة موثوقة. لا تعتمد على الرمز والبصمة من صفحة لم تتحقق منها أو بعد تجاوز تحذير الشهادة.</p>
            <label className="flex items-start gap-2"><input type="checkbox" className="mt-1" checked={trusted} disabled={busy} onChange={e=>{setTrusted(e.target.checked);setPin('')}}/>سبق أن تحقّقت من هوية الخادم عبر قناة موثوقة</label>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={!trusted||busy} className={actionStyle} onClick={()=>pin?setPin(''):reveal(false)}>{pin?<><EyeOff size={16}/>إخفاء البصمة</>:<><Eye size={16}/>إظهار البصمة</>}</button>
              <button type="button" disabled={!trusted||busy} className={actionStyle} onClick={()=>reveal(true)}>نسخ البصمة</button>
            </div>
          </div>}
          <p role="status">{notice}</p>
          {notice.includes('الحقل أدناه')&&<textarea dir="ltr" readOnly aria-label="بيانات الربط" value={result.payload} onFocus={e=>e.target.select()} className="w-full bg-card"/>}
        </div>
      </div>
    </>}
  </section>
}
