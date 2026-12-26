import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { writeFile } from 'fs/promises';
import path from 'path';
import { nanoid } from 'nanoid';
import { getUploadDir } from '@/lib/upload-dir';
import { detectImageMagic, hasDangerousSvgContent } from '@/lib/image-magic';

export async function POST(request: NextRequest) {
  try {
    const authCheck = await requirePermission('settings.edit');
    if (!authCheck.authorized) return authCheck.response;
    const formData = await request.formData();
    const file = formData.get('file') as File;

    if (!file) {
      return NextResponse.json(
        { success: false, error: 'No file provided' },
        { status: 400 }
      );
    }

    const mimeToExtension: Record<string, string> = {
      'image/png': 'png',
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/svg+xml': 'svg',
      'image/webp': 'webp',
      'image/avif': 'avif',
      'image/gif': 'gif',
    };
    const allowedTypes = Object.keys(mimeToExtension);
    if (!allowedTypes.includes(file.type)) {
      return NextResponse.json(
        { success: false, error: 'Invalid file type. Only PNG, JPG, SVG, WebP, AVIF, and GIF are allowed.' },
        { status: 400 }
      );
    }

    // Validate file size (max 2MB)
    const maxSize = 2 * 1024 * 1024; // 2MB
    if (file.size > maxSize) {
      return NextResponse.json(
        { success: false, error: 'File size too large. Maximum 2MB allowed.' },
        { status: 400 }
      );
    }

    const bytes = await file.arrayBuffer();
    const buffer = Buffer.from(bytes);

    // OWASP: verify real file magic bytes rather than trusting Content-Type alone
    const detected = detectImageMagic(buffer);
    const expectedExt = mimeToExtension[file.type];
    if (!detected || detected !== expectedExt) {
      return NextResponse.json(
        { success: false, error: 'محتوى الملف لا يطابق صيغة الصورة المعلنة.' },
        { status: 400 }
      );
    }

    // Fail-closed SVG active content rejection (defense-in-depth with CSP sandbox on serve)
    if (detected === 'svg') {
      const svgText = buffer.toString('utf8');
      if (hasDangerousSvgContent(svgText)) {
        return NextResponse.json(
          { success: false, error: 'ملف SVG يحتوي على عناصر أو نصوص برمجية غير مسموح بها.' },
          { status: 400 }
        );
      }
    }

    const uploadsDir = getUploadDir('logos');
    const filename = `logo-${nanoid(10)}.${detected}`;
    const filepath = path.join(uploadsDir, filename);

    await writeFile(filepath, buffer);

    const logoUrl = `/api/uploads/logos/${filename}`;

    return NextResponse.json({
      success: true,
      url: logoUrl,
      filename,
    });
  } catch (error: unknown) {
    logError('Upload logo error:', error);
    return NextResponse.json(
      { success: false, error: getErrorMessage(error) || 'Failed to upload file' },
      { status: 500 }
    );
  }
}
