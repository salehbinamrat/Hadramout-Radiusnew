// Also used by the unprivileged cron process. Never accept a socket path or a command line.
import {createConnection} from 'node:net'
import {z} from 'zod'
import type {PrismaClient} from '@prisma/client'

export const changes = ['install','renew','rotate','rollback'] as const
const actions = [...changes,'status','preflight','verify','pin'] as const
const ipv4 = z.ipv4().regex(/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/).max(15)
const code=z.string().regex(/^[A-Z_]{2,32}$/)
const operation = z.object({id:z.string().uuid(),action:z.enum(changes),state:code,
  started:z.number(),finished:z.number().optional(),code:code.nullish()})
const roles=z.object({admin:z.boolean(),customer:z.boolean(),technician:z.boolean(),agent:z.boolean(),collector:z.boolean()})
const result=z.object({
  state:code,addresses:z.array(ipv4).optional(),ip:ipv4.nullish(),previousIp:ipv4.nullish(),
  revision:z.string().regex(/^[a-f0-9]{64}$/).optional(),starts:z.number().optional(),expires:z.number().optional(),
  days:z.number().int().nonnegative().optional(),checks:z.array(code).optional(),
  https:z.boolean().optional(),console:z.boolean().optional(),rollback:z.boolean().optional(),
  lastCheck:z.number().optional(),roles:roles.optional(),operation:operation.nullish(),
  fingerprint:z.string().regex(/^[0-9A-F]{16}$/).optional(),
})
export type CertificateState=z.infer<typeof result>
export const changeRequest=z.object({
  id:z.string().uuid(),revision:z.string().regex(/^[0-9a-f]{64}$/),address:ipv4.optional(),
  password:z.string().min(1).max(256),otp:z.string().trim().max(32).optional()
}).strict()
export const previewRequest=z.object({address:ipv4.optional()}).strict()
export function certificateCall(action:typeof actions[number], args:{address?:string;revision?:string;id?:string}={}){
  return new Promise<CertificateState>((resolve,reject)=>{
    if (!actions.includes(action)) throw Error('INPUT')
    const socket=createConnection('/run/hadramout-mobile.sock')
    let buffer=''
    const fail=()=>{socket.destroy();reject(new Error('SERVICE'))}
    socket.setTimeout(18000,fail)
    socket.once('error',fail).once('end',()=>{if(!buffer.includes('\n'))fail()})
    socket.once('connect',()=>socket.write(JSON.stringify({action,id:args.id,address:args.address,revision:args.revision})+'\n'))
    socket.setEncoding('utf8').on('data',chunk=>{
      buffer+=chunk
      if(buffer.length>16384)return fail()
      if(!buffer.includes('\n'))return
      socket.destroy()
      try {
        const data=result.parse(JSON.parse(buffer))
        if(action!=='pin') delete data.fingerprint
        resolve(data)
      }catch{fail()}
    })
  })
}

export function certificateNotice(data:CertificateState){
  if(data.state==='BUSY')return
  if(data.state==='UNCONFIGURED')return ''
  if(data.state==='EXPIRED')return 'انتهت صلاحية شهادة الربط المحلي.'
  if(data.state==='IP_CHANGED')return 'تغير عنوان الخادم المحلي وتحتاج شهادة الربط إلى تحديث.'
  if(data.state==='MISMATCH')return 'شهادة الاتصال المقدمة لا تطابق شهادة الربط المحفوظة.'
  if(!data.https || !['VALID','EXPIRING'].includes(data.state))return 'تعذّر فحص شهادة الربط المحلي. راجع جاهزية الخدمة.'
  const next=[1,3,7,14,30].find(n=>data.days!==undefined && data.days<=n)
  return next ? 'تنتهي شهادة الربط المحلي خلال '+next+' يوم.' : ''
}

// The existing panel bell only. Do not send FCM, WhatsApp or other external messages.
export async function recordCertificateState(db:PrismaClient,data:CertificateState){
  const message=certificateNotice(data)
  if(message===undefined)return
  const op=data.operation
  await db.$transaction(async tx=>{
    async function changed(key:string,value:string){
      await tx.appFlag.upsert({where:{key},create:{key,value:null},update:{}})
      return (await tx.appFlag.updateMany({where:{key,OR:[{value:null},{value:{not:value}}]},data:{value}})).count===1
    }
    const notify=(text:string)=>tx.notification.create({data:{type:'system_alert',title:'شهادة الربط المحلي',
      message:text,link:'/admin/settings/mobile-apps'}})
    if(await changed('mobile.tls.notice',(data.revision||'')+'|'+message) && message)await notify(message)
    if(op && op.finished && await changed('mobile.tls.operation',op.id+'|'+op.state)){
      const restored=op.state==='RESTORED'||op.action==='rollback'&&op.state==='SUCCESS'
      const ok=op.state==='SUCCESS'
      await tx.activityLog.create({data:{username:'system',module:'security',action:'MOBILE_TLS_RESULT',
        description:'نتيجة إدارة شهادة الربط المحلي',status:ok?'success':'error',metadata:JSON.stringify(op)}})
      if(!ok)await notify(op.action==='renew'?'فشل تجديد شهادة الربط المحلي.':'لم يكتمل تطبيق شهادة الربط المحلي.')
      if(restored)await notify('تمت استعادة الشهادة السابقة والتحقق من الاتصال.')
    }
  })
}
