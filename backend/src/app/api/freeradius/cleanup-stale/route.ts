import { reviewQueue } from '@/server/services/radius/review-queue';
import { recordInterval } from '@/server/services/radius/intervals';
import { prisma } from '@/server/db/client';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { configuredGrace, inspectStaleSessions } from '@/server/services/radius/stale-sessions';

export async function GET(request: NextRequest) {
  const auth = await requireGlobalOperation(requirePermission('settings.view'));
  if (!auth.authorized) return auth.response;
  if(auth.session.user.role!=='SUPER_ADMIN')return new NextResponse(null,{status:403});
  const after=request.nextUrl.searchParams.get('after')??'0';
  if(!/^\d{1,19}$/.test(after))return new NextResponse(null,{status:400});
  try {
    return NextResponse.json(await reviewQueue(prisma,BigInt(after)),{headers:{'Cache-Control':'private, no-store'}});
  } catch {return NextResponse.json({error:'تعذر تأكيد السجلات.'},{status:503});}
}

export async function POST(request: NextRequest) {
  const auth = await requireGlobalOperation(requirePermission('settings.edit'));
  if (!auth.authorized) return auth.response;
  let preview=false;
  let through: bigint | undefined;
  let routerId:string|undefined;
  let staleMinutes = configuredGrace(process.env.RADIUS_STALE_SESSION_MINUTES);
  try {
    const text = await request.text();
    const body = text.trim() ? JSON.parse(text) : {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
    if(body.interval!==undefined){
      if(auth.session.user.role!=='SUPER_ADMIN')return new NextResponse(null,{status:403});
      return NextResponse.json(await recordInterval(prisma,auth.userId,body.interval));
    }
    // Never silently broaden a filtered request to the entire fleet.
    if(Object.keys(body).some(k=>!['routerId','preview','staleMinutes','through'].includes(k))) throw Error();
    if(body.through!==undefined){
      if(typeof body.through!=='string'||!/^\d{1,20}$/.test(body.through)) throw Error();
      through=BigInt(body.through);
    }
    if(body.routerId!==undefined){
      if(typeof body.routerId!=='string'||!body.routerId.trim()||body.routerId.length>191)throw Error();
      routerId=body.routerId;
    }
    if (body.preview !== undefined && typeof body.preview!=='boolean') throw Error();
    preview=body.preview===true;
    if (body.staleMinutes !== undefined) {
      const value = Number(body.staleMinutes);
      if (!['number','string'].includes(typeof body.staleMinutes) || !Number.isInteger(value) || value < 15 || value > 43200)
        return NextResponse.json({error:'اختر مهلة بين 15 و43200 دقيقة.'}, {status:400});
      staleMinutes = value;
    }
  } catch {
    return NextResponse.json({error:'صيغة الطلب غير صالحة.'}, {status:400});
  }
  try {
    const result = await inspectStaleSessions(staleMinutes,{id:auth.userId,role:auth.session.user.role},routerId,
      {previewOnly:preview,through});
    const headers={'Cache-Control':'private, no-store'};
    const filters={routerId,staleMinutes,through:result.through};
    if(preview) {
      if(!result.succeeded || result.errors.length)
        return NextResponse.json({error:'تعذر التحقق من جميع وجهات المعاينة. أعد تحديد الراوتر.'},{status:503,headers});
      return NextResponse.json({preview:true,...filters,opened:result.total,candidates:result.candidates,
        message:`هناك ${result.candidates} سجلًا قديمًا مؤهلًا للمراجعة من أصل ${result.total} سجلًا مفتوحًا. مهلة المراجعة ${staleMinutes} دقيقة. لا يُغلق سجل إلا بعد غيابه عن قراءتين كاملتين وإعادة التحقق من هويته.`},
        {headers});
    }
    // A NAS may have committed earlier pages even if its final page failed.
    // Do not erase that evidence or report that the operation did nothing.
    if (!result.succeeded && !result.closed)
      return NextResponse.json({error:'تعذّر تأكيد المطابقة. راجع الجلسات المفتوحة قبل إعادة المحاولة.',
        cleanedStale:0,remaining:result.remaining,failed:result.failed,retry:filters},{status:503,headers});
    const partial = result.errors.length > 0 || result.failed > 0;
    const message = `أُغلق ${result.closed} سجل بعد المطابقة. بقي ${result.skipped} دون إغلاق ضمن السجلات المفحوصة.` +
      (partial ? (result.remaining == null ? ' تعذر حصر السجلات المتبقية.' : ` تعذر استكمال مطابقة ${result.remaining} سجل.`) +
        ' أعد المطابقة للسجلات المفتوحة فقط.' : '');
    return NextResponse.json({ success:!partial, partial, message, ...filters, cleanedStale:result.closed,
      cleanedOld:0, total:result.closed, skipped:result.skipped, failed:result.failed, remaining:result.remaining,
      ...(partial?{retry:filters}:{}) }, {status:partial ? 207 : 200,headers});
  } catch {
    return NextResponse.json({error:'تعذّر استكمال المطابقة. راجع الجلسات قبل إعادة المحاولة.'},{status:500});
  }
}
