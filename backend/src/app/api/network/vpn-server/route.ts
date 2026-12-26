import { logError } from '@/server/logger';
import { NextResponse } from 'next/server'
import { localIds, vpnProtocolPatch } from '@/server/network/vpn-directory'
import { requirePermission } from '@/server/middleware/api-auth'
import { requireGlobalOperation } from '@/server/middleware/operation-access';
import { prisma } from '@/server/db/client'
import { encryptSecret } from '@/server/crypto/secret-vault'

const SAFE_VPN_SERVER_SELECT = {
  id: true,
  name: true,
  host: true,
  username: true,
  apiPort: true,
  subnet: true,
  poolStart: true,
  poolEnd: true,
  gateway: true,
  l2tpEnabled: true,
  sstpEnabled: true,
  pptpEnabled: true,
  openVpnEnabled: true,
  openVpnPort: true,
  wgEnabled: true,
  wgPublicKey: true,
  wgPort: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} as const

function encryptPassword(text: string): string {
  return encryptSecret(text)
}

// GET - List all VPN servers
export async function GET() {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.view'))
  if (!authCheck.authorized) return authCheck.response

  try {
    const vpnServers = await prisma.vpnServer.findMany({
      where: { id: { notIn: localIds } },
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        host: true,
        username: true,
        apiPort: true,
        subnet: true,
        poolStart: true,
        poolEnd: true,
        gateway: true,
        l2tpEnabled: true,
        sstpEnabled: true,
        pptpEnabled: true,
        openVpnEnabled: true,
        openVpnPort: true,
        wgEnabled: true,
        wgPublicKey: true,
        wgPort: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
      },
    })

    return NextResponse.json({ servers: vpnServers })
  } catch (error) {
    logError('Error fetching VPN servers:', error)
    return NextResponse.json(
      { error: 'تعذّر تحميل خوادم VPN.' },
      { status: 500 }
    )
  }
}

// POST - Create new VPN server
export async function POST(request: Request) {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'))
  if (!authCheck.authorized) return authCheck.response

  try {
    const data = await request.json()

    const vpnServer = await prisma.vpnServer.create({
      data: {
        name: data.name,
        host: data.host,
        username: data.username,
        password: encryptPassword(data.password),
        apiPort: parseInt(data.apiPort) || 8728,
        subnet: data.subnet || '10.20.30.0/24',
        poolStart: data.poolStart !== undefined ? parseInt(data.poolStart) : 10,
        poolEnd: data.poolEnd !== undefined ? parseInt(data.poolEnd) : 254,
        gateway: data.gateway?.trim() || null,
        l2tpEnabled: !!data.l2tpEnabled,
        sstpEnabled: !!data.sstpEnabled,
        pptpEnabled: false,
        openVpnEnabled: false,
        wgEnabled: !!data.wgEnabled,
        wgPublicKey: data.wgPublicKey || null,
        wgPort: data.wgPort ? parseInt(data.wgPort) : 51820,
      },
      select: SAFE_VPN_SERVER_SELECT,
    })

    return NextResponse.json({ server: vpnServer }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    logError('Error creating VPN server:', error)
    return NextResponse.json(
      { error: 'تعذّر إنشاء خادم VPN.' },
      { status: 500 }
    )
  }
}

// PUT - Update VPN server
export async function PUT(request: Request) {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'))
  if (!authCheck.authorized) return authCheck.response

  try {
    const data = await request.json().catch(() => null)
    if (typeof data?.id !== 'string' || !data.id.trim())
      return NextResponse.json({error:'معرّف خادم VPN مطلوب.'},{status:400})
    const protocols = vpnProtocolPatch(data)
    if (!protocols)
      return NextResponse.json({error:'تحقّق من خيارات البروتوكول وأرقام المنافذ.'},{status:400})

    const updateData: any = {
      name: data.name,
      host: data.host,
      username: data.username,
      ...protocols,
      subnet: data.subnet,
      ...(data.poolStart !== undefined ? { poolStart: parseInt(data.poolStart) } : {}),
      ...(data.poolEnd !== undefined ? { poolEnd: parseInt(data.poolEnd) } : {}),
      ...(data.gateway !== undefined ? { gateway: data.gateway?.trim() || null } : {}),
      ...(data.wgPublicKey !== undefined ? { wgPublicKey: data.wgPublicKey || null } : {}),
    }

    // Only update password if provided
    if (data.password && data.password.trim() !== '') {
      updateData.password = encryptPassword(data.password) // encrypted before storage
    }

    updateData.pptpEnabled = false;
    const vpnServer = await prisma.vpnServer.update({
      where: { id: data.id },
      data: updateData,
      select: SAFE_VPN_SERVER_SELECT,
    })

    return NextResponse.json({ server: vpnServer }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    logError('Error updating VPN server:', error)
    return NextResponse.json(
      { error: 'تعذّر تحديث خادم VPN.' },
      { status: 500 }
    )
  }
}

// DELETE - Delete VPN server
export async function DELETE(request: Request) {
  const authCheck = await requireGlobalOperation(requirePermission('vpn.manage'))
  if (!authCheck.authorized) return authCheck.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (!id) {
      return NextResponse.json(
        { error: 'معرّف خادم VPN مطلوب.' },
        { status: 400 }
      )
    }

    await prisma.vpnServer.delete({
      where: { id },
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    logError('Error deleting VPN server:', error)
    return NextResponse.json(
      { error: 'تعذّر حذف خادم VPN.' },
      { status: 500 }
    )
  }
}
