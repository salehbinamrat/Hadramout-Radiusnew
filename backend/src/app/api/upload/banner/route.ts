import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { writeFile } from 'fs/promises';
import path from 'path';
import { nanoid } from 'nanoid';
import sharp from 'sharp';
import { getUploadDir } from '@/lib/upload-dir';
import { detectImageMagic } from '@/lib/image-magic';

const MAX_RAW_SIZE = 20 * 1024 * 1024; // 20MB
const MAX_WIDTH = 1920;
const MAX_INPUT_PIXELS = 40_000_000; // 40MP cap against decompression/pixel-flood bombs
const WEBP_QUALITY = 82;

const allowedMimes: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/avif': 'avif',
  'image/gif': 'gif',
};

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

    const expectedExt = allowedMimes[file.type];
    if (!expectedExt) {
      return NextResponse.json(
        { success: false, error: 'Invalid file type. Only PNG, JPG, WebP, AVIF, and GIF are allowed.' },
        { status: 400 }
      );
    }

    if (file.size > MAX_RAW_SIZE) {
      return NextResponse.json(
        { success: false, error: 'File size too large. Maximum 20MB allowed.' },
        { status: 400 }
      );
    }

    const originalBuffer = Buffer.from(await file.arrayBuffer());

    // OWASP: verify real file magic bytes (critical for GIF pass-through)
    const detected = detectImageMagic(originalBuffer);
    if (!detected || detected === 'svg' || detected !== expectedExt) {
      return NextResponse.json(
        { success: false, error: 'محتوى الملف لا يطابق صيغة الصورة المعلنة.' },
        { status: 400 }
      );
    }

    let outputBuffer: Buffer;
    let extension: string;
    if (detected === 'gif') {
      outputBuffer = originalBuffer;
      extension = 'gif';
    } else {
      outputBuffer = await sharp(originalBuffer, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize({ width: MAX_WIDTH, withoutEnlargement: true })
        .webp({ quality: WEBP_QUALITY })
        .toBuffer();
      extension = 'webp';
    }

    const uploadsDir = getUploadDir('banners');
    const filename = `banner-${nanoid(10)}.${extension}`;
    const filepath = path.join(uploadsDir, filename);
    await writeFile(filepath, outputBuffer);

    const url = `/api/uploads/banners/${filename}`;

    return NextResponse.json({
      success: true,
      url,
      filename,
      originalSize: originalBuffer.length,
      finalSize: outputBuffer.length,
    });
  } catch (error: unknown) {
    logError('Upload banner error:', error);
    return NextResponse.json(
      { success: false, error: getErrorMessage(error) || 'Failed to upload file' },
      { status: 500 }
    );
  }
}
