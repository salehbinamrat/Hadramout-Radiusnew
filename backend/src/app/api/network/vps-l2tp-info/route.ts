import { NextResponse } from 'next/server'
import { requirePermission } from '@/server/middleware/api-auth'
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { readFile } from 'fs/promises'

const L2TP_INFO_FILE = '/etc/salfanet/l2tp/l2tp-server-info.json'
const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' }

export async function GET(request: Request) {
  const summary = new URL(request.url).searchParams.get('view') === 'summary'
  const authCheck = await requireGlobalOperation(requirePermission(summary ? 'vpn.view' : 'network.view'))
  if (!authCheck.authorized) return authCheck.response

  try {
    const raw = await readFile(L2TP_INFO_FILE, 'utf8')
    const info = JSON.parse(raw)
    if (summary) {
      const { publicIp, subnet, localIp, poolStart, poolEnd, gateway } = info
      return NextResponse.json({ installed: true, publicIp, subnet, localIp, poolStart, poolEnd, gateway }, { headers: NO_STORE_HEADERS })
    }
    const manageCheck = await requireGlobalOperation(requirePermission('vpn.manage'))
    const canRevealPsk = manageCheck.authorized
    const safeInfo = {
      ...info,
      hasIpsecPsk: Boolean(info.ipsecPsk),
      ipsecPsk: canRevealPsk ? info.ipsecPsk : (info.ipsecPsk ? '••••••••' : ''),
    }
    return NextResponse.json({ installed: true, ...safeInfo }, { headers: NO_STORE_HEADERS })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      return NextResponse.json({ error: 'تعذّرت قراءة إعدادات L2TP.' }, { status: 503, headers: NO_STORE_HEADERS })
    return NextResponse.json({
      installed: false,
      message: 'خادم L2TP/IPsec غير مثبت بعد على هذا الخادم. يمكنك تهيئته مباشرة من مركز التحكم السحابي.',
    }, { headers: NO_STORE_HEADERS })
  }
}
