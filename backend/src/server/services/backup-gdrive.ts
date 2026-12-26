import 'server-only';
import { createCipheriv, createDecipheriv, createHash, createSign, randomBytes } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { logError, logInfo } from '@/server/logger';

export interface GdriveServiceAccount {
  client_email: string;
  private_key: string;
  token_uri?: string;
}

const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB (multiple of 256 KiB per Google Drive Resumable Upload spec)
const MAX_CHUNK_RETRIES = 3;
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';

function deriveSecretKey(): Buffer {
  const raw =
    process.env.BACKUP_ENCRYPTION_KEY ||
    process.env.NEXTAUTH_SECRET ||
    process.env.DATABASE_URL ||
    'hadramout-radius-gdrive-fallback-key';
  return createHash('sha256').update(raw).digest();
}

export function encryptGdriveSecret(plainJson: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', deriveSecretKey(), iv);
  const enc = Buffer.concat([cipher.update(plainJson, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decryptGdriveSecret(encoded: string): string {
  const parts = encoded.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') {
    throw new Error('تنسيق مفتاح Google Drive المشفر غير صالح.');
  }
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const data = Buffer.from(parts[3], 'base64');
  const decipher = createDecipheriv('aes-256-gcm', deriveSecretKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

export function parseServiceAccount(rawJson: string): GdriveServiceAccount {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('ملف Service Account JSON غير صالح.');
  }
  const client_email = typeof parsed.client_email === 'string' ? parsed.client_email.trim() : '';
  const private_key = typeof parsed.private_key === 'string' ? parsed.private_key.replace(/\\n/g, '\n').trim() : '';
  const token_uri = typeof parsed.token_uri === 'string' && parsed.token_uri.startsWith('https://')
    ? parsed.token_uri
    : DEFAULT_TOKEN_URI;

  if (!client_email || !private_key.includes('BEGIN')) {
    throw new Error('ملف Service Account ينقصه client_email أو private_key.');
  }
  return { client_email, private_key, token_uri };
}

function base64url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function getAccessToken(sa: GdriveServiceAccount): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || DEFAULT_TOKEN_URI;
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = base64url(JSON.stringify({
    iss: sa.client_email,
    scope: DRIVE_SCOPE,
    aud: tokenUri,
    exp: now + 3600,
    iat: now,
  }));
  const signingInput = `${header}.${claim}`;
  const signer = createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = base64url(signer.sign(sa.private_key));
  const assertion = `${signingInput}.${signature}`;

  const res = await fetch(tokenUri, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
    signal: AbortSignal.timeout(20_000),
  });

  const data = await res.json().catch(() => ({})) as { access_token?: string; error_description?: string; error?: string };
  if (!res.ok || !data.access_token) {
    throw new Error(`فشل مصادقة Google Drive: ${data.error_description || data.error || res.status}`);
  }
  return data.access_token;
}

export async function testGdriveConnection(
  rawServiceAccountJson: string,
  folderId: string,
): Promise<{ success: boolean; folderName?: string; serviceEmail?: string; error?: string }> {
  try {
    const sa = parseServiceAccount(rawServiceAccountJson);
    const cleanFolder = folderId.trim();
    if (!cleanFolder) {
      return { success: false, error: 'معرف مجلد Google Drive (Folder ID) مطلوب.' };
    }
    const token = await getAccessToken(sa);
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(cleanFolder)}?fields=id,name,mimeType,trashed&supportsAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(15_000),
      },
    );
    const meta = await res.json().catch(() => ({})) as { id?: string; name?: string; mimeType?: string; trashed?: boolean; error?: { message?: string } };
    if (!res.ok || !meta.id) {
      return {
        success: false,
        error: `تعذر الوصول إلى مجلد Google Drive: ${meta.error?.message || res.status}. تأكد من مشاركة المجلد مع ${sa.client_email}.`,
      };
    }
    if (meta.trashed) {
      return { success: false, error: 'مجلد Google Drive المحدد موجود في سلة المهملات.' };
    }
    return { success: true, folderName: meta.name || cleanFolder, serviceEmail: sa.client_email };
  } catch (err: unknown) {
    return { success: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function uploadBackupToGdrive(
  rawServiceAccountJson: string,
  folderId: string,
  filepath: string,
  filename: string,
): Promise<{ success: boolean; fileId?: string; webViewLink?: string; error?: string }> {
  try {
    const sa = parseServiceAccount(rawServiceAccountJson);
    const cleanFolder = folderId.trim();
    const token = await getAccessToken(sa);
    const fileStat = await stat(filepath);
    const totalSize = fileStat.size;
    if (totalSize <= 0) throw new Error('ملف النسخة الاحتياطية فارغ ولا يمكن رفعه.');
    const mimeType = filename.endsWith('.enc')
      ? 'application/octet-stream'
      : filename.endsWith('.gz')
        ? 'application/gzip'
        : 'application/sql';

    // Step 1: Initiate Resumable Upload Session
    const initRes = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true&fields=id,name,webViewLink',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': mimeType,
          'X-Upload-Content-Length': String(totalSize),
        },
        body: JSON.stringify({
          name: filename,
          parents: [cleanFolder],
          description: 'Hadramout-RadiusPlus Automated Backup',
        }),
        signal: AbortSignal.timeout(30_000),
      },
    );

    const sessionUri = initRes.headers.get('location');
    if (!initRes.ok || !sessionUri) {
      const errBody = await initRes.text().catch(() => '');
      throw new Error(`تعذر بدء جلسة الرفع إلى Google Drive (${initRes.status}): ${errBody.slice(0, 200)}`);
    }

    // Step 2: Upload in 4 MiB resumable chunks with automatic 5xx retry
    const handle = await open(filepath, 'r');
    try {
      let offset = 0;
      let uploadedMeta: { id?: string; webViewLink?: string } | null = null;

      while (offset < totalSize) {
        const remaining = totalSize - offset;
        const size = Math.min(CHUNK_SIZE, remaining);
        const buf = Buffer.allocUnsafe(size);
        const { bytesRead } = await handle.read(buf, 0, size, offset);
        const slice = bytesRead === size ? buf : buf.subarray(0, bytesRead);
        const end = offset + slice.length - 1;

        let chunkOk = false;
        let lastErr = '';
        for (let attempt = 1; attempt <= MAX_CHUNK_RETRIES; attempt++) {
          try {
            const putRes = await fetch(sessionUri, {
              method: 'PUT',
              headers: {
                'Content-Length': String(slice.length),
                'Content-Type': mimeType,
                'Content-Range': `bytes ${offset}-${end}/${totalSize}`,
              },
              body: slice,
              signal: AbortSignal.timeout(120_000),
            });

            if (putRes.status === 308) {
              // Resume Incomplete — advance offset
              const range = putRes.headers.get('range');
              if (range) {
                const m = /bytes=0-(\d+)/.exec(range);
                offset = m ? Number(m[1]) + 1 : offset + slice.length;
              } else {
                offset += slice.length;
              }
              chunkOk = true;
              break;
            }
            if (putRes.status === 200 || putRes.status === 201) {
              uploadedMeta = await putRes.json().catch(() => ({})) as { id?: string; webViewLink?: string };
              offset = totalSize;
              chunkOk = true;
              break;
            }
            lastErr = `HTTP ${putRes.status}`;
            if (putRes.status >= 400 && putRes.status < 500 && putRes.status !== 403 && putRes.status !== 429) {
              break;
            }
          } catch (e: unknown) {
            lastErr = e instanceof Error ? e.message : String(e);
          }
          await new Promise(r => setTimeout(r, attempt * 1500));
        }

        if (!chunkOk) {
          throw new Error(`فشل رفع جزء من النسخة إلى Google Drive عند البايت ${offset}: ${lastErr}`);
        }
      }

      logInfo(`[Google Drive] Uploaded ${filename} (${totalSize} bytes) -> ${uploadedMeta?.id}`);
      return { success: true, fileId: uploadedMeta?.id, webViewLink: uploadedMeta?.webViewLink };
    } finally {
      await handle.close();
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    logError('[Google Drive] Upload error:', msg);
    return { success: false, error: msg };
  }
}

export async function cleanupOldGdriveBackups(
  rawServiceAccountJson: string,
  folderId: string,
  keepLastN: number = 14,
): Promise<{ deleted: number }> {
  if (keepLastN <= 0) return { deleted: 0 };
  try {
    const sa = parseServiceAccount(rawServiceAccountJson);
    const token = await getAccessToken(sa);
    const q = encodeURIComponent(`'${folderId.trim()}' in parents and trashed = false`);
    const listRes = await fetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=createdTime desc&pageSize=100&fields=files(id,name,createdTime)&supportsAllDrives=true&includeItemsFromAllDrives=true`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20_000),
      },
    );
    if (!listRes.ok) return { deleted: 0 };
    const payload = await listRes.json().catch(() => ({ files: [] })) as { files?: Array<{ id: string; name: string }> };
    const files = (payload.files || []).filter(f => /\.(sql|gz|enc)$/i.test(f.name));
    const toDelete = files.slice(keepLastN);
    let deleted = 0;
    for (const file of toDelete) {
      const delRes = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?supportsAllDrives=true`,
        {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15_000),
        },
      ).catch(() => null);
      if (delRes?.ok) deleted++;
    }
    return { deleted };
  } catch (err) {
    logError('[Google Drive] Cleanup error:', err);
    return { deleted: 0 };
  }
}
