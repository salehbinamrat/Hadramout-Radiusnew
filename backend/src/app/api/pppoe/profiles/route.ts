import { logError } from '@/server/logger';
import type { Prisma } from '@prisma/client';
import { checkGroup, clearManagedRules, ProfileGroupConflict, syncProfile } from '@/server/services/radius/profile-sync';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { profileTaxRate } from '@/server/finance/package-price';
import { changePPPoERateLimit } from '@/server/services/mikrotik/rate-limit';
import { requirePermission } from '@/server/middleware/api-auth';
import { cacheAside, invalidateKey, CACHE_KEYS, CACHE_TTL } from '@/server/cache/redis';

// GET - List all PPPoE profiles with user count
export async function GET() {
  try {
    const authCheck = await requirePermission('customers.view');
    if (!authCheck.authorized) return authCheck.response;

    const profilesWithCount = await cacheAside(
      CACHE_KEYS.profiles,
      CACHE_TTL.static,
      async () => {
        const profiles = await prisma.pppoeProfile.findMany({
          orderBy: { createdAt: 'desc' },
          include: {
            _count: {
              select: { users: true }
            }
          }
        });

        return profiles.map(profile => ({
          ...profile,
          userCount: profile._count?.users || 0,
          _count: undefined,
        }));
      }
    );

    return NextResponse.json({
      profiles: profilesWithCount,
      count: profilesWithCount.length,
    });
  } catch (error) {
    logError('Get PPPoE profiles error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// POST - Create new PPPoE profile
export async function POST(request: NextRequest) {
  try {
    const authCheck = await requirePermission('customers.edit');
    if (!authCheck.authorized) return authCheck.response;
    const body = await request.json();
    const {
      name,
      description,
      groupName,
      mikrotikProfileName: _mikrotikProfileName,
      ipPoolName,
      radiusPoolName,
      price,
      downloadSpeed: rawDownloadSpeed,
      uploadSpeed: rawUploadSpeed,
      rateLimit,
      validityValue,
      validityUnit,
      sharedUser,
      hpp,
      ppnActive,
      ppnRate,
      hiddenFromPublic,
    } = body;

    const taxRate = profileTaxRate(ppnRate);
    if (taxRate === null) {
      return NextResponse.json({ error: 'أدخل نسبة ضريبة صحيحة من 0 إلى 100.' }, { status: 400 });
    }

    // Parse rateLimit if provided (format: "10M/5M" or full MikroTik format)
    let downloadSpeed = rawDownloadSpeed;
    let uploadSpeed = rawUploadSpeed;

    if (rateLimit && !downloadSpeed && !uploadSpeed) {
      // Extract download/upload from rateLimit (first part before space)
      const speedPart = rateLimit.split(' ')[0]; // e.g., "10M/5M" from "10M/5M 0/0 0/0 8 0/0"
      const [dl, ul] = speedPart.split('/');
      if (dl && ul) {
        // Remove 'M', 'k', etc. suffix and parse
        downloadSpeed = parseInt(dl.replace(/[^0-9]/g, '')) || 0;
        uploadSpeed = parseInt(ul.replace(/[^0-9]/g, '')) || 0;
        // Handle 'k' suffix (kilobits) - convert to Mbps
        if (dl.toLowerCase().includes('k')) downloadSpeed = Math.ceil(downloadSpeed / 1000);
        if (ul.toLowerCase().includes('k')) uploadSpeed = Math.ceil(uploadSpeed / 1000);
      }
    }

    if (!name || !groupName || !price || !downloadSpeed || !uploadSpeed || !validityValue || !validityUnit) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const finalGroupName = String(groupName).trim();
    const finalMikrotikProfileName = finalGroupName;
    const finalIpPoolName = typeof ipPoolName === 'string' ? ipPoolName.trim() || null : null;

    const profile = await prisma.$transaction(async tx => {
      await checkGroup(tx, finalGroupName);
      const created = await tx.pppoeProfile.create({ data: {
        syncedToRadius: true, lastSyncAt: new Date(),
        id: crypto.randomUUID(),
        name,
        description: description || null,
        groupName: finalGroupName,
        mikrotikProfileName: finalMikrotikProfileName,
        ipPoolName: finalIpPoolName,
        radiusPoolName: radiusPoolName || null,
        price: parseInt(price),
        downloadSpeed: parseInt(downloadSpeed),
        uploadSpeed: parseInt(uploadSpeed),
        rateLimit: rateLimit || `${downloadSpeed}M/${uploadSpeed}M`,
        validityValue: parseInt(validityValue),
        validityUnit,
        sharedUser: sharedUser !== undefined ? sharedUser : true,
        isActive: true,
        hpp: hpp !== undefined ? parseInt(hpp) || null : null,
        ppnActive: ppnActive === true,
        hiddenFromPublic: hiddenFromPublic === true,
        ppnRate: taxRate,
      } });
      await syncProfile(tx, created);
      return created;
    }, { isolationLevel: 'Serializable' });

    // Invalidate profiles cache
    await invalidateKey(CACHE_KEYS.profiles);

    return NextResponse.json({
      success: true,
      profile,
    }, { status: 201 });
  } catch (error) {
    if (error instanceof ProfileGroupConflict || (error && typeof error === 'object' && 'code' in error &&
        ['P2002', 'P2025', 'P2034'].includes(String(error.code)))) {
      return NextResponse.json({ error: 'تعارض في الباقة أو مجموعة RADIUS. تحقّق من الاسم والارتباطات وأعد تحميل البيانات.' }, { status: 409 });
    }
    logError('Create PPPoE profile error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PUT - Update PPPoE profile
export async function PUT(request: NextRequest) {
  try {
    const authCheck = await requirePermission('customers.edit');
    if (!authCheck.authorized) return authCheck.response;

    const body = await request.json();
    const {
      id,
      name,
      description,
      groupName,
      mikrotikProfileName: _mikrotikProfileName,
      ipPoolName,
      radiusPoolName,
      price,
      downloadSpeed: rawDownloadSpeed,
      uploadSpeed: rawUploadSpeed,
      rateLimit: bodyRateLimit,
      validityValue,
      validityUnit,
      sharedUser,
      isActive,
      hiddenFromPublic,
      hpp,
      ppnActive,
      ppnRate,
    } = body;

    const taxRate = profileTaxRate(ppnRate);
    if (taxRate === null) {
      return NextResponse.json({ error: 'أدخل نسبة ضريبة صحيحة من 0 إلى 100.' }, { status: 400 });
    }

    if (!id) {
      return NextResponse.json({ error: 'Profile ID is required' }, { status: 400 });
    }

    const currentProfile = await prisma.pppoeProfile.findUnique({ where: { id } });
    if (!currentProfile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
    }

    // Only parse rateLimit if explicit speeds were NOT provided by client
    let downloadSpeed = rawDownloadSpeed;
    let uploadSpeed = rawUploadSpeed;

    // Only extract speeds from rateLimit if downloadSpeed or uploadSpeed not provided
    if (bodyRateLimit && (!rawDownloadSpeed || !rawUploadSpeed)) {
      const speedPart = bodyRateLimit.split(' ')[0];
      const [dl, ul] = speedPart.split('/');
      if (dl && ul) {
        if (!rawDownloadSpeed) {
          downloadSpeed = parseInt(dl.replace(/[^0-9]/g, '')) || 0;
          if (dl.toLowerCase().includes('k')) downloadSpeed = Math.ceil(downloadSpeed / 1000);
        }
        if (!rawUploadSpeed) {
          uploadSpeed = parseInt(ul.replace(/[^0-9]/g, '')) || 0;
          if (ul.toLowerCase().includes('k')) uploadSpeed = Math.ceil(uploadSpeed / 1000);
        }
      }
    }

    const normalizedGroupName = typeof groupName === 'string' ? groupName.trim() : undefined;
    const normalizedIpPoolName = typeof ipPoolName === 'string'
      ? ipPoolName.trim() || null
      : undefined;

    if (normalizedGroupName && normalizedGroupName !== currentProfile.groupName) {
      const existingProfile = await prisma.pppoeProfile.findFirst({
        where: { groupName: normalizedGroupName },
      });

      if (existingProfile) {
        return NextResponse.json(
          { error: `Group name "${normalizedGroupName}" already exists.` },
          { status: 400 }
        );
      }
    }

    // Prepare update data
    const updateData: Prisma.pppoeProfileUpdateInput = {};
    if (name) updateData.name = name;
    if (description !== undefined) updateData.description = description;
    if (normalizedGroupName) updateData.groupName = normalizedGroupName;
    if (normalizedGroupName) updateData.mikrotikProfileName = normalizedGroupName;
    if (normalizedIpPoolName !== undefined) updateData.ipPoolName = normalizedIpPoolName;
    if (radiusPoolName !== undefined) updateData.radiusPoolName = radiusPoolName || null;
    if (price) updateData.price = parseInt(price);
    if (downloadSpeed !== undefined) updateData.downloadSpeed = parseInt(downloadSpeed.toString());
    if (uploadSpeed !== undefined) updateData.uploadSpeed = parseInt(uploadSpeed.toString());
    if (bodyRateLimit !== undefined) updateData.rateLimit = bodyRateLimit;
    if (validityValue) updateData.validityValue = parseInt(validityValue);
    if (validityUnit) updateData.validityUnit = validityUnit;
    if (sharedUser !== undefined) updateData.sharedUser = sharedUser;
    if (isActive !== undefined) updateData.isActive = isActive;
    if (hiddenFromPublic !== undefined) updateData.hiddenFromPublic = hiddenFromPublic === true;
    if (hpp !== undefined) updateData.hpp = hpp !== null ? (parseInt(hpp) || null) : null;
    if (ppnActive !== undefined) updateData.ppnActive = ppnActive === true;
    if (ppnRate !== undefined) updateData.ppnRate = taxRate;

    const speedChanged = downloadSpeed !== undefined || uploadSpeed !== undefined;
    if (speedChanged && !bodyRateLimit) {
      updateData.rateLimit = `${updateData.downloadSpeed ?? currentProfile.downloadSpeed}M/${updateData.uploadSpeed ?? currentProfile.uploadSpeed}M`;
    }
    const changeRate = speedChanged || bodyRateLimit !== undefined;
    const sync = !!normalizedGroupName || changeRate || sharedUser !== undefined;
    const profile = await prisma.$transaction(async tx => {
      if (sync) {
        await checkGroup(tx, currentProfile.groupName, id);
        if (normalizedGroupName && normalizedGroupName !== currentProfile.groupName) await checkGroup(tx, normalizedGroupName);
        updateData.syncedToRadius = true;
        updateData.lastSyncAt = new Date();
      }
      const updated = await tx.pppoeProfile.update({
        where: { id, updatedAt: currentProfile.updatedAt }, data: updateData,
      });
      if (sync) await syncProfile(tx, updated, currentProfile.groupName);
      return updated;
    }, { isolationLevel: 'Serializable' });

    // Network I/O is best effort and starts only after committing SQL policy.
    if (changeRate) {
      const rate = profile.rateLimit || `${profile.downloadSpeed}M/${profile.uploadSpeed}M`;
      void applyLiveRate(id, profile.updatedAt, rate).catch(() => logError('تعذّر تحديث سرعات الجلسات النشطة'));
    }

    // Invalidate profiles cache
    await invalidateKey(CACHE_KEYS.profiles);

    return NextResponse.json({ success: true, profile });
  } catch (error) {
    if (error instanceof ProfileGroupConflict || (error && typeof error === 'object' && 'code' in error &&
        ['P2002', 'P2025', 'P2034'].includes(String(error.code)))) {
      return NextResponse.json({ error: 'تعارض في الباقة أو مجموعة RADIUS. تحقّق من الاسم والارتباطات وأعد تحميل البيانات.' }, { status: 409 });
    }
    logError('Update PPPoE profile error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// DELETE - Remove PPPoE profile
export async function DELETE(request: NextRequest) {
  try {
    const authCheck = await requirePermission('customers.delete');
    if (!authCheck.authorized) return authCheck.response;

    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json({ error: 'Profile ID is required' }, { status: 400 });
    }

    const profile = await prisma.pppoeProfile.findUnique({ where: { id } });
    if (!profile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 404 });
    }

    const userCount = await prisma.pppoeUser.count({
      where: { profileId: id },
    });

    if (userCount > 0) {
      return NextResponse.json(
        { error: `Cannot delete profile. ${userCount} user(s) are using this profile.` },
        { status: 400 }
      );
    }

    // Check if profile is referenced by any registration requests
    const regCount = await prisma.registrationRequest.count({
      where: { profileId: id },
    });

    if (regCount > 0) {
      return NextResponse.json(
        { error: `Cannot delete profile. ${regCount} registration request(s) are linked to this profile. Please process or delete those registrations first.` },
        { status: 400 }
      );
    }

    await prisma.$transaction(async tx => {
      await checkGroup(tx, profile.groupName, id);
      if (await tx.radusergroup.findFirst({ where: { groupname: profile.groupName } })) throw new ProfileGroupConflict();
      await clearManagedRules(tx, profile.groupName);
      await tx.pppoeProfile.delete({ where: { id, updatedAt: profile.updatedAt } });
    }, { isolationLevel: 'Serializable' });

    // Invalidate profiles cache
    await invalidateKey(CACHE_KEYS.profiles);

    return NextResponse.json({
      success: true,
      message: 'Profile deleted successfully',
    });
  } catch (error) {
    if (error instanceof ProfileGroupConflict || (error && typeof error === 'object' && 'code' in error &&
        ['P2002', 'P2025', 'P2034'].includes(String(error.code)))) {
      return NextResponse.json({ error: 'تعارض في الباقة أو مجموعة RADIUS. تحقّق من الاسم والارتباطات وأعد تحميل البيانات.' }, { status: 409 });
    }
    logError('Delete PPPoE profile error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

async function applyLiveRate(profileId: string, updatedAt: Date, rate: string) {
  const users = await prisma.pppoeUser.findMany({
    where: { profileId, status: 'active', profile: { updatedAt } },
    select: { username: true, routerId: true, createdAt: true, updatedAt: true, id: true },
  });
  for (const user of users) {
    try {
      const sessions = await prisma.radacct.findMany({
        where: { username: user.username, acctstoptime: null }, take: 2,
        select: { username: true, acctsessionid: true, nasipaddress: true, framedipaddress: true, acctstarttime: true },
      });
      const session = sessions[0];
      if (sessions.length !== 1 || session.username !== user.username || !session.acctsessionid ||
          /^(hs-sync-|mt-sync-)/.test(session.acctsessionid) || !session.acctstarttime || session.acctstarttime < user.createdAt) continue;
      const ip = session.nasipaddress;
      if (!ip) continue;
      const routers = await prisma.router.findMany({
        where: { OR: [{ nasname: ip }, { ipAddress: ip }] }, take: 2,
        select: { id: true, isActive: true, authMode: true, ipAddress: true, nasname: true, port: true,
          username: true, password: true, secret: true, coaPort: true },
      });
      const router = routers[0];
      if (routers.length !== 1 || !router.isActive || router.authMode !== 'radius' || !router.secret ||
          (user.routerId && user.routerId !== router.id)) continue;
      if (!await prisma.pppoeUser.findFirst({ where: { id: user.id, updatedAt: user.updatedAt,
        profileId, profile: { updatedAt } }, select: { id: true } })) continue;
      await changePPPoERateLimit({ ...router, ipAddress: router.ipAddress || ip }, user.username, rate,
        { acctSessionId: session.acctsessionid, nasIpAddress: ip, framedIpAddress: session.framedipaddress || undefined },
        { allowDisconnect: true });
    } catch {
      logError('تعذّر تطبيق سرعة الباقة على جلسة نشطة');
    }
  }
}
