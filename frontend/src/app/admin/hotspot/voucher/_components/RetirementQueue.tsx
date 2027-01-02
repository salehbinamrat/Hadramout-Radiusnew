'use client'

import {useRef, useState} from 'react'
import {apiAdmin} from '@/lib/api'
import {Button} from '@/components/ui/button'

const labels:Record<string,string> = {
  DC_PENDING:'بانتظار المعالجة', DC_CLAIMED:'قيد التحقق', DC_WAIT_STOP:'بانتظار المحاسبة',
  DC_REVIEW:'تحتاج مراجعة', DC_RETRY:'محاولة مجدولة', DC_CONFIRMED:'انتهاء مؤكد',
}
const reasons:Record<string,string> = {
  TARGET_CHANGED:'تغيرت هوية الجلسة أو الراوتر، يلزم التحقق',
  NO_VERIFIED_STOP:'لم يثبت انتهاء الجلسة', WAIT_STOP:'وصل الإقرار ولم تصل المحاسبة النهائية',
  SESSION_LIMIT:'تجاوز حد الجلسات للمطابقة الآلية', DISPATCH_ERROR:'تعذر إرسال الطلب', UNCONFIRMED:'الفصل غير مؤكد',
}
type Snapshot = {
  oldestOpenAgeSeconds:number;recurringRouters:{router:string;count:number}[]
  counts:{state:string;count:number;oldest:string}[]
  tasks:{id:string;state:string;attempts:number;routers:string[];reason:string|null;last:string|null;next:string|null}[]
}
const stamp = (s:string|null)=>s?new Date(s).toLocaleString('ar-YE',{timeZone:'Asia/Aden'}):'—'

export function RetirementQueue(){
  const [data,setData]=useState<Snapshot>()
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const lock=useRef(false)
  async function read(task?:string){
    if(lock.current) return
    lock.current=true
    setBusy(true)
    setData(undefined)
    setError('')
    try {
      const snapshot=await apiAdmin<Snapshot>('/api/hotspot/voucher/removal',{
        method:'POST',cache:'no-store',body:JSON.stringify(task?{action:'retryDisconnect',task}:{action:'queue'}),
      })
      setData(snapshot)
    } catch {setError('تعذّر تأكيد حالة المهام. حدّث القائمة قبل إعادة المحاولة.')}
    finally {lock.current=false;setBusy(false)}
  }
  const total=data?.counts.reduce((sum,r)=>sum+r.count,0)??0
  const confirmed=data?.counts.find(x=>x.state==='DC_CONFIRMED')?.count??0
  const age=data?.oldestOpenAgeSeconds??0
  return <details className="my-2 rounded-lg border px-3 py-2 text-sm" dir="rtl"
    onToggle={e=>{if(e.currentTarget.open) void read()}}>
    <summary className="cursor-pointer py-2 font-medium">متابعة فصل الكروت المسحوبة</summary>
    <Button disabled={busy} size="sm" variant="outline" onClick={()=>void read()}>تحديث</Button>
    <span role="status" className="mx-2">{busy?'جارٍ التحقق…':error}</span>
    {data && <div className="space-y-2">
      <p>إجمالي الطلبات {total} · نسبة الانتهاء المؤكد {total?Math.round(100*confirmed/total)+'%':'—'} · عمر أقدم طلب مفتوح بالدقائق {total>confirmed?Math.floor(age/60):'—'}</p>
      <div className="flex flex-wrap gap-3">{data.counts.map(x=><span key={x.state}>{labels[x.state]} {x.count}</span>)}</div>
      <p>أقدم {data.tasks.length} طلب مفتوح · إقرار الراوتر وحده لا يثبت انتهاء المحاسبة.</p>
      {data.recurringRouters.length>0 && <div className="rounded-lg border p-2">
        <strong>طلبات متعثرة بمحاولتين أو أكثر ضمن القائمة المعروضة</strong>
        {data.recurringRouters.map(x=><p key={x.router}>راوتر <bdi>{x.router}</bdi> · {x.count} طلب</p>)}
      </div>}
      <ul className="max-h-72 overflow-y-auto divide-y">{data.tasks.map(t=><li key={t.id} className="flex flex-wrap items-center gap-3 py-2">
        <strong>{labels[t.state]}</strong>
        <span>طلب <bdi>{t.id.slice(0,8)}</bdi> · الراوتر <bdi>{t.routers.join('، ')||'غير مؤكد'}</bdi></span>
        <span>{t.reason && reasons[t.reason]}</span>
        <span>المحاولات {t.attempts} · آخر محاولة {stamp(t.last)} · التالية {stamp(t.next)}</span>
        {t.state==='DC_REVIEW' && t.reason!=='SESSION_LIMIT' && t.reason!=='TARGET_CHANGED' && <Button disabled={busy} variant="outline" size="sm"
          onClick={()=>void read(t.id)}>إعادة جدولة الفصل</Button>}
      </li>)}</ul>
    </div>}
  </details>
}
