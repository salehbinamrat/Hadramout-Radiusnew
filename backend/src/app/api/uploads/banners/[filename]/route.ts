import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { UPLOAD_DIR } from '@/lib/upload-dir';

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
      '.webp': 'image/webp',
      '.avif': 'image/avif',
      '.gif': 'image/gif',
    };

    if (!contentTypes[ext]) {
      return new NextResponse('Unsupported file type', { status: 400 });
    }

    const bannersDir = path.join(UPLOAD_DIR, 'banners');
    if (!existsSync(path.join(bannersDir, filename))) {
      return new NextResponse('File not found', { status: 404 });
    }

    const root = await realpath(bannersDir);
    const resolved = await realpath(path.join(root, filename));
    if (!resolved.startsWith(root + path.sep)) {
      return new NextResponse('File not found', { status: 404 });
    }

    const handle = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW);
    let fileBuffer: Buffer;
    try {
      const st = await handle.stat();
      if (!st.isFile() || st.size === 0 || st.size > 20 * 1024 * 1024) {
        return new NextResponse('File not found', { status: 404 });
      }
      fileBuffer = await handle.readFile();
    } finally {
      await handle.close();
    }

    return new NextResponse(new Uint8Array(fileBuffer), {
      status: 200,
      headers: {
        'Content-Type': contentTypes[ext],
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
  } catch (error) {
    logError('Error serving banner:', error);
    return new NextResponse('Internal Server Error', { status: 500 });
  }
}
