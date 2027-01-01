import { prisma } from '@/server/db/client';
import { openAccountingSummary } from '@/server/services/radius/pppoe-session-sync';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { configuredGrace, inspectStaleSessions } from '@/server/services/radius/stale-sessions';

export async function POST(request: NextRequest) {
  const auth = await requireGlobalOperation(requirePermission('settings.edit'));
  if (!auth.authorized) return auth.response;
  let preview=false;
  let staleMinutes = configuredGrace(process.env.RADIUS_STALE_SESSION_MINUTES);
  try {
    const text = await request.text();
    const body = text.trim() ? JSON.parse(text) : {};
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error();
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
    if(preview) {
      const {opened,candidates}=await openAccountingSummary(prisma,staleMinutes);
      return NextResponse.json({preview:true,staleMinutes,opened:Number(opened),candidates:Number(candidates),
        message:`هناك ${candidates} سجلًا قديمًا من أصل ${opened} سجلًا مفتوحًا. مهلة المراجعة ${staleMinutes} دقيقة. لا يُغلق سجل إلا بعد غيابه عن قراءتين كاملتين وإعادة التحقق من هويته.`},
        {headers:{'Cache-Control':'private, no-store'}});
    }
    const result = await inspectStaleSessions(staleMinutes,{id:auth.userId,role:auth.session.user.role});
    if (!result.succeeded) return NextResponse.json({error:'تعذّر التحقق من الراوترات. لم تُغلق أي جلسة.'}, {status:503});
    const partial = result.errors.length > 0;
    const message = `أُغلق ${result.closed} سجل بعد المطابقة. بقي ${result.skipped} للمراجعة.` +
      (partial ? ' تعذّر استكمال التحقق من بعض الراوترات.' : '');
    return NextResponse.json({ success:true, partial, message, staleMinutes, cleanedStale:result.closed,
      cleanedOld:0, total:result.closed, skipped:result.skipped, failed:result.failed }, {status:partial ? 207 : 200});
  } catch {
    return NextResponse.json({error:'تعذّر استكمال المطابقة. راجع الجلسات قبل إعادة المحاولة.'},{status:500});
  }
}
