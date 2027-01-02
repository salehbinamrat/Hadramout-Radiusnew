import { logError } from '@/server/logger';
import { NextResponse } from 'next/server'
import { syncProfileToRadius } from '@/server/services/radius/hotspot-sync.service'
import { prisma } from '@/server/db/client'
import { requireGlobalOperation } from '@/server/middleware/operation-access'
import { requirePermission } from '@/server/middleware/api-auth'
import { syncHotspotProfileToAllLocalRouters, syncAllHotspotProfilesToLocalRouters } from '@/server/services/mikrotik/hotspot-profile.service'

export const dynamic = 'force-dynamic'

// POST /api/hotspot/profiles/sync
// Body: { profileId?: string } — if profileId is provided, sync that profile only.
// An empty JSON object selects only public, active profiles.
export async function POST(request: Request) {
  try {
    const authCheck = await requireGlobalOperation(requirePermission('hotspot.manage'))
    if (!authCheck.authorized) return authCheck.response

    // {} is the existing bulk contract. Invalid JSON, a typo or a blank
    // selection must never expand one target to every local router.
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body) ||
        Object.keys(body).some(key => key !== 'profileId') ||
        (Object.hasOwn(body, 'profileId') && (typeof body.profileId !== 'string' ||
          !body.profileId.trim() || body.profileId.length > 191))) {
      return NextResponse.json({ error: 'حدّد باقة صحيحة أو اختر مزامنة الباقات العامة.' }, { status: 400 })
    }
    const { profileId } = body
    const assigned = await prisma.managementResource.findMany({
      where: { kind: 'profile' }, select: { resourceId: true },
    })
    const profiles = await prisma.hotspotProfile.findMany({
      where: {
        isActive: true, edition: null,
        id: { notIn: assigned.map(row => row.resourceId), ...(profileId && { equals: profileId }) },
      },
      select: { id: true, name: true },
    })
    // A profile sync is not an instruction to rewrite historical card groups.
    const voucherGroupsUpdated = 0
    if (profileId) {
      if (!profiles.length) return NextResponse.json({ error: 'الباقة العامة غير متاحة.' }, { status: 404 })
      const radius = await syncProfileToRadius(profiles[0].id)
      const result = await syncHotspotProfileToAllLocalRouters(profiles[0].id)
      return NextResponse.json({
        success: result.failed === 0 && !radius.sharedGroup,
        message: `مزامنة ${result.success} من ${result.total} راوتر؛ فشل ${result.failed}؛ لم تتغير مجموعات الكروت السابقة.${radius.sharedGroup ? ' مجموعة RADIUS مشتركة؛ تحقق من قيودها.' : ''}`,
        voucherGroupsUpdated,
        total: result.total,
        successCount: result.success,
        failedCount: result.failed,
        results: result.results,
      })
    }

    let sharedGroups = 0
    for (const profile of profiles) {
      if ((await syncProfileToRadius(profile.id)).sharedGroup) sharedGroups++
    }
    const result = await syncAllHotspotProfilesToLocalRouters(profiles)
    const failedCount = result.results.reduce((sum, row) => sum + row.syncResult.failed, 0)
    return NextResponse.json({
      success: failedCount === 0 && sharedGroups === 0,
      message: `مزامنة ${result.totalProfiles} باقة على ${result.totalRouters} راوتر؛ فشل ${failedCount}؛ لم تتغير مجموعات الكروت السابقة.${sharedGroups ? ' توجد مجموعات RADIUS مشتركة تحتاج مراجعة.' : ''}`,
      failedCount,
      voucherGroupsUpdated,
      totalProfiles: result.totalProfiles,
      totalRouters: result.totalRouters,
      results: result.results,
    })
  } catch (error) {
    logError('Sync hotspot profiles error:', error)
    return NextResponse.json(
      { error: 'تعذرت مزامنة الباقات. راجع حالة الخدمة.' },
      { status: 500 },
    )
  }
}
