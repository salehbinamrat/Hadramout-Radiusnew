import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { UPLOAD_DIR } from '@/lib/upload-dir';

async function readSafeRegularFile(baseDir: string, filename: string): Promise<Buffer | null> {
  try {
    const root = await realpath(baseDir);
    const candidate = path.join(root, filename);
    const resolved = await realpath(candidate);
    if (!resolved.startsWith(root + path.sep)) return null;
    const handle = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.size === 0 || st.size > 5 * 1024 * 1024) return null;
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ filename: string }> }
) {
  try {
    const { filename } = await params;
    if (!filename || filename.includes('/') || filename.includes('\\') || filename.includes('..')) {
      return new NextResponse('Invalid filename', { status: 400 });
    }
    if (!/^[a-zA-Z0-9._-]+$/.test(filename)) {
      return new NextResponse('Invalid filename', { status: 400 });
    }

    const ext = path.extname(filename).toLowerCase();
    const contentTypes: Record<string, string> = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.svg': 'image/svg+xml',
      '.webp': 'image/webp',
      '.avif': 'image/avif',
      '.gif': 'image/gif',
    };

    if (!contentTypes[ext]) {
      return new NextResponse('Unsupported file type', { status: 400 });
    }

    const primaryDir = path.join(UPLOAD_DIR, 'logos');
    const legacyDir = path.join(process.cwd(), 'public', 'uploads', 'logos');

    let fileBuffer = existsSync(path.join(primaryDir, filename))
      ? await readSafeRegularFile(primaryDir, filename)
      : null;

    if (!fileBuffer && existsSync(path.join(legacyDir, filename))) {
      fileBuffer = await readSafeRegularFile(legacyDir, filename);
    }

    if (!fileBuffer) {
      return new NextResponse('File not found', { status: 404 });
    }

    const isSvg = ext === '.svg';
    const headers: Record<string, string> = {
      'Content-Type': contentTypes[ext],
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    if (isSvg) {
      headers['Content-Security-Policy'] =
        "default-src 'none'; img-src 'self'; style-src 'none'; script-src 'none'; sandbox";
      headers['Content-Disposition'] = `inline; filename="${filename}"`;
    }

    return new NextResponse(new Uint8Array(fileBuffer), {
      status: 200,
      headers,
    });
  } catch (error) {
    logError('Error serving logo:', error);
    return new NextResponse('Internal Server Error', { status: 500 });
  }
}
