import { getErrorCode } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { prisma } from '@/server/db/client';
import { isSafeHttpOrRelativeUrl } from '@/lib/image-magic';
import { logActivity } from '@/server/services/activity-log.service';
import { UPLOAD_DIR } from '@/lib/upload-dir';
import { realpath, unlink } from 'node:fs/promises';
import path from 'node:path';

async function cleanupOrphanedBannerFile(imageUrl: string | null | undefined) {
  if (!imageUrl || !imageUrl.startsWith('/api/uploads/banners/')) return;
  const filename = imageUrl.slice('/api/uploads/banners/'.length);
  if (!/^[a-zA-Z0-9._-]+$/.test(filename) || filename.includes('..')) return;
  try {
    const bannersRoot = await realpath(path.join(UPLOAD_DIR, 'banners'));
    const candidate = path.join(bannersRoot, filename);
    const resolved = await realpath(candidate);
    if (resolved.startsWith(bannersRoot + path.sep)) {
      await unlink(resolved);
    }
  } catch {
    // Best-effort cleanup; ignore missing file
  }
}

// GET - List all banners (admin)
export async function GET() {
  try {
    const authCheck = await requirePermission('settings.view');
    if (!authCheck.authorized) return authCheck.response;

    const banners = await prisma.promoBanner.findMany({
      orderBy: [{ order: 'asc' }, { createdAt: 'desc' }],
    });

    return NextResponse.json({ success: true, banners });
  } catch (error: unknown) {
    logError('Error fetching promo banners:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to fetch promo banners' },
      { status: 500 }
    );
  }
}

// POST - Create banner
export async function POST(req: NextRequest) {
  try {
    const authCheck = await requirePermission('settings.edit');
    if (!authCheck.authorized) return authCheck.response;

    const body = await req.json();
    const { imageUrl, linkUrl, title, order, isActive } = body;

    if (!imageUrl || typeof imageUrl !== 'string' || !isSafeHttpOrRelativeUrl(imageUrl)) {
      return NextResponse.json(
        { success: false, error: 'رابط الصورة غير صالح.' },
        { status: 400 }
      );
    }

    const cleanLinkUrl = typeof linkUrl === 'string' && linkUrl.trim() ? linkUrl.trim() : null;
    if (cleanLinkUrl && !isSafeHttpOrRelativeUrl(cleanLinkUrl)) {
      return NextResponse.json(
        { success: false, error: 'رابط العرض يجب أن يبدأ بـ https:// أو http:// أو مسار داخلي آمن.' },
        { status: 400 }
      );
    }

    const banner = await prisma.promoBanner.create({
      data: {
        imageUrl: imageUrl.trim(),
        linkUrl: cleanLinkUrl,
        title: typeof title === 'string' && title.trim() ? title.trim().slice(0, 200) : null,
        order: typeof order === 'number' && Number.isFinite(order) ? Math.trunc(order) : 0,
        isActive: isActive !== undefined ? Boolean(isActive) : true,
      },
    });

    await logActivity({
      userId: authCheck.userId,
      username: (authCheck.session?.user as { username?: string })?.username || 'Admin',
      userRole: (authCheck.session?.user as { role?: string })?.role,
      action: 'CREATE_PROMO_BANNER',
      description: `إضافة لافتة عرض جديدة: ${banner.title || banner.id}`,
      module: 'settings',
      status: 'success',
      request: req,
    }).catch(() => {});

    return NextResponse.json({ success: true, banner });
  } catch (error: unknown) {
    logError('Error creating promo banner:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to create promo banner' },
      { status: 500 }
    );
  }
}

// PUT - Update banner
export async function PUT(req: NextRequest) {
  try {
    const authCheck = await requirePermission('settings.edit');
    if (!authCheck.authorized) return authCheck.response;

    const body = await req.json();
    const { id, imageUrl, linkUrl, title, order, isActive } = body;

    if (!id || typeof id !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Banner ID is required' },
        { status: 400 }
      );
    }

    const updateData: Record<string, unknown> = {};
    if (imageUrl !== undefined) {
      if (typeof imageUrl !== 'string' || !isSafeHttpOrRelativeUrl(imageUrl)) {
        return NextResponse.json({ success: false, error: 'رابط الصورة غير صالح.' }, { status: 400 });
      }
      updateData.imageUrl = imageUrl.trim();
    }
    if (linkUrl !== undefined) {
      const cleanLinkUrl = typeof linkUrl === 'string' && linkUrl.trim() ? linkUrl.trim() : null;
      if (cleanLinkUrl && !isSafeHttpOrRelativeUrl(cleanLinkUrl)) {
        return NextResponse.json(
          { success: false, error: 'رابط العرض يجب أن يبدأ بـ https:// أو http:// أو مسار داخلي آمن.' },
          { status: 400 }
        );
      }
      updateData.linkUrl = cleanLinkUrl;
    }
    if (title !== undefined) {
      updateData.title = typeof title === 'string' && title.trim() ? title.trim().slice(0, 200) : null;
    }
    if (order !== undefined && typeof order === 'number' && Number.isFinite(order)) {
      updateData.order = Math.trunc(order);
    }
    if (isActive !== undefined) updateData.isActive = Boolean(isActive);

    const banner = await prisma.promoBanner.update({
      where: { id },
      data: updateData,
    });

    await logActivity({
      userId: authCheck.userId,
      username: (authCheck.session?.user as { username?: string })?.username || 'Admin',
      userRole: (authCheck.session?.user as { role?: string })?.role,
      action: 'UPDATE_PROMO_BANNER',
      description: `تحديث لافتة العرض: ${banner.title || banner.id}`,
      module: 'settings',
      status: 'success',
      request: req,
    }).catch(() => {});

    return NextResponse.json({ success: true, banner });
  } catch (error: unknown) {
    logError('Error updating promo banner:', error);
    if (getErrorCode(error) === 'P2025') {
      return NextResponse.json(
        { success: false, error: 'Banner not found' },
        { status: 404 }
      );
    }
    return NextResponse.json(
      { success: false, error: 'Failed to update promo banner' },
      { status: 500 }
    );
  }
}

// DELETE - Delete banner and remove orphaned uploaded image file
export async function DELETE(req: NextRequest) {
  try {
    const authCheck = await requirePermission('settings.edit');
    if (!authCheck.authorized) return authCheck.response;

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { success: false, error: 'Banner ID is required' },
        { status: 400 }
      );
    }

    const deleted = await prisma.promoBanner.delete({ where: { id } });
    await cleanupOrphanedBannerFile(deleted.imageUrl);

    await logActivity({
      userId: authCheck.userId,
      username: (authCheck.session?.user as { username?: string })?.username || 'Admin',
      userRole: (authCheck.session?.user as { role?: string })?.role,
      action: 'DELETE_PROMO_BANNER',
      description: `حذف لافتة العرض: ${deleted.title || deleted.id}`,
      module: 'settings',
      status: 'success',
      request: req,
    }).catch(() => {});

    return NextResponse.json({ success: true, message: 'Banner deleted successfully' });
  } catch (error: unknown) {
    logError('Error deleting promo banner:', error);
    if (getErrorCode(error) === 'P2025') {
      return NextResponse.json(
        { success: false, error: 'Banner not found' },
        { status: 404 }
      );
    }
    return NextResponse.json(
      { success: false, error: 'Failed to delete promo banner' },
      { status: 500 }
    );
  }
}
