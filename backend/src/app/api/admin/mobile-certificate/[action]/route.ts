import {NextRequest, NextResponse} from 'next/server'
import bcrypt from 'bcryptjs'
import {requirePermission} from '@/server/middleware/api-auth'
import {requireGlobalOperation} from '@/server/middleware/operation-access'
import {certificateRateLimit} from '@/server/middleware/rate-limit'
import {prisma} from '@/server/db/client'
import {verifyTotpOrRecoveryCode} from '@/server/auth/two-factor'
import {twoFactorSnapshot} from '@/server/auth/consume-two-factor'
import {getAppVersion} from '@/server/app-version'
import {MOBILE_ROLES} from '@/lib/mobile-connection'
import {certificateCall, changeRequest, changes, previewRequest, recordCertificateState} from '@/server/network/mobile-certificate'

export const dynamic='force-dynamic'
type Context={params:Promise<{action:string}>}
const headers={'Cache-Control':'private, no-store','CDN-Cache-Control':'no-store'}
const send=(body:unknown,status=200)=>NextResponse.json(body,{headers,status})
const denied=()=>send({error:'تعذّر التحقق من الهوية أو صلاحية إدارة الخادم.'},403)
const invalid=()=>send({error:'تحقق من بيانات العملية ثم أعد الفحص.'},400)

function sameSite(request:NextRequest, sensitive:boolean){
  try {
    const origin=new URL(request.headers.get('origin')||'')
    return origin.host===request.headers.get('host') && (!sensitive||origin.protocol==='https:') &&
      ['same-origin',null].includes(request.headers.get('sec-fetch-site')) &&
      request.headers.get('content-type')?.split(';')[0]==='application/json' &&
      request.headers.get('x-hadramout-operation')==='mobile-certificate'
  }catch{return false}
}

async function handle(request:NextRequest, context:Context, read:boolean){
  const {action}=await context.params
  const write=changes.find(x=>x===action)
  const reveal=action==='fingerprint'
  if(read?action!=='status':!write&&!reveal&&!['verify','preflight'].includes(action))return invalid()
  if(!read&&!sameSite(request,!!write||reveal))return denied()
  try{
    const auth=await requireGlobalOperation(requirePermission(write?'settings.edit':'settings.view','global'))
    if(!auth.authorized)return send({error:'يلزم حساب مشرف عام مخول.'},auth.response.status)
    if(auth.session.user.role!=='SUPER_ADMIN')return denied()
    const userId=auth.userId
    if(await certificateRateLimit(userId,write?'manage':reveal?'reveal':read?'view':'verify'))
      return send({error:'طلبات كثيرة. انتظر قليلًا قبل المحاولة.'},429)
    const user=await prisma.adminUser.findUnique({where:{id:userId},select:{
      id:true,username:true,role:true,isActive:true,areaId:true,collectorRouterIds:true,twoFactorEnabled:true,
      ...(write?{password:true,twoFactorSecret:true,twoFactorBackupCodes:true,twoFactorLastCounter:true,updatedAt:true}:{})
    }})
    if(!user?.isActive||user.role!=='SUPER_ADMIN'||user.areaId)return denied()
    const audit=(status:string,id?:string)=>prisma.activityLog.create({data:{userId,username:user.username,
      userRole:user.role,action:'MOBILE_TLS_'+action.toUpperCase(),status,module:'security',
      description:'إدارة شهادة الربط المحلي',metadata:JSON.stringify({id})}})
    const body=read?{}:await request.json().catch(()=>null)
    if(write){
      const input=changeRequest.safeParse(body)
      if(!input.success||((action==='rollback')!==(input.data.address===undefined)))return invalid()
      const {password,otp,id,address,revision}=input.data
      const refuse=async()=>{await audit('error',id);return denied()}
      if(!await bcrypt.compare(password,user.password))return refuse()
      if(user.twoFactorEnabled){
        if(!user.twoFactorSecret||!otp)return refuse()
        const result=verifyTotpOrRecoveryCode({storedSecret:user.twoFactorSecret,lastCounter:user.twoFactorLastCounter,
          inputCode:otp,allowRecoveryCode:false})
        if(!result.valid||result.newLastCounter===undefined)return refuse()
        const consumed=await prisma.adminUser.updateMany({where:{...twoFactorSnapshot(user),role:'SUPER_ADMIN',areaId:null},
          data:{twoFactorLastCounter:result.newLastCounter}})
        if(consumed.count!==1)return refuse()
      }else if(!await prisma.adminUser.findFirst({where:{id:userId,isActive:true,role:'SUPER_ADMIN',areaId:null,
        updatedAt:user.updatedAt,twoFactorEnabled:false},select:{id:true}}))return refuse()
      // The immutable request record must be durable before dispatch.
      await audit('warning',id)
      const data=await certificateCall(write,{id,revision,address})
      if(data.operation?.id!==id){await audit('error',id);return send({error:'تغيرت الشهادة أو توجد عملية جارية. حدّث الحالة.'},409)}
      return send(data,202)
    }
    const preview=previewRequest.safeParse(body)
    if(!preview.success||(action!=='preflight'&&preview.data.address))return invalid()
    if(reveal){
      const result=await certificateCall('pin')
      await audit(result.fingerprint?'success':'error')
      if(!result.https||!result.fingerprint)return send({error:'تعذر التحقق من الشهادة الحية.'},409)
      return send({fingerprint:result.fingerprint,revision:result.revision})
    }
    const data=await certificateCall(read?'status':action==='verify'?'verify':'preflight',preview.data)
    if(!read)await audit(data.https||data.state==='UNCONFIGURED'?'success':'warning')
    if(action==='verify'||data.operation?.finished)await recordCertificateState(prisma,data)
    return send({...data,twoFactor:user.twoFactorEnabled,version:getAppVersion(),count:MOBILE_ROLES.length})
  }catch{return send({error:'تعذر الاتصال بخدمة الشهادات. تحقق من اكتمال تثبيت التحديث وصلاحيات الخدمة.'},503)}
}

export const GET=(req:NextRequest,ctx:Context)=>handle(req,ctx,true)
export const POST=(req:NextRequest,ctx:Context)=>handle(req,ctx,false)
