import 'server-only'
import { getErrorMessage } from '@/lib/error-utils';
import { logInfo, logError } from '@/server/logger';
import * as fs from 'fs/promises';
import * as path from 'path';
import { createReadStream, createWriteStream } from 'fs';
import { createGzip } from 'zlib';
import { pipeline } from 'stream/promises';
import { formatInTimeZone } from 'date-fns-tz';
import { getCurrentTimezone } from '@/lib/timezone';

/** Why a call to Telegram failed, in words that point at the cause. */
function describeTelegramError(error: any): string {
  const code = error?.cause?.code || error?.code;
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    return 'انتهت مهلة الاتصال بتيليجرام. تحقق من اتصال الخادم بـ api.telegram.org.';
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return 'تعذر العثور على api.telegram.org (خطأ DNS). تحقق من إعدادات DNS أو الحجب.';
  }
  if (['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'].includes(code)) {
    return `تعذر اتصال الخادم بتيليجرام (${code}). قد يكون api.telegram.org محجوباً في شبكة الخادم.`;
  }
  return error?.message || 'فشل الاتصال بخدمة تيليجرام';
}

/** Telegram's JSON reply, or a readable stand-in when something in between (an ISP block page) answered instead. */
async function readTelegramJson(response: Response): Promise<any> {
  try {
    return await response.json();
  } catch {
    return { ok: false, description: `أعاد تيليجرام استجابة HTTP ${response.status} غير صالحة (قد يكون محجوباً أو يمر عبر وكيل).` };
  }
}

interface TelegramSendOptions {
  botToken: string;
  chatId: string;
  topicId?: string;
  apiBaseUrl?: string; // Message thread ID for topics
}

/**
 * Send a text message to Telegram (optionally to a specific topic)
 */
export function resolveTelegramBaseUrl(apiBaseUrl?: string): string {
  const raw = (apiBaseUrl || '').trim();
  if (!raw) return 'https://api.telegram.org';
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('رابط Local Bot API غير صالح.');
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('يجب أن يبدأ رابط Telegram API بـ https:// (أو http://localhost للخادم المحلي فقط).');
  }
  if (host === '169.254.169.254' || host.endsWith('.internal')) {
    throw new Error('رابط Telegram API غير مسموح به أمنياً.');
  }
  return raw.replace(/\/+$/, '');
}

export async function sendTelegramMessage(
  options: TelegramSendOptions,
  text: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const { botToken, chatId, topicId, apiBaseUrl } = options;
    const base = resolveTelegramBaseUrl(apiBaseUrl);
    const url = `${base}/bot${botToken}/sendMessage`;
    
    const body: any = {
      chat_id: chatId,
      text: text,
      parse_mode: 'HTML',
    };
    
    if (topicId) {
      body.message_thread_id = parseInt(topicId);
    }
    
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
    
    const data = await readTelegramJson(response);
    
    if (!data.ok) {
      logError('[Telegram] Send message error:', data);
      return {
        success: false,
        error: data.description || 'Failed to send message',
      };
    }
    
    return { success: true };
  } catch (error: unknown) {
    logError('[Telegram] Error:', error);
    return {
      success: false,
      error: describeTelegramError(error),
    };
  }
}

/**
 * Send a file to Telegram (optionally to a specific topic)
 */
export async function sendTelegramFile(
  options: TelegramSendOptions,
  filepath: string,
  caption?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const { botToken, chatId, topicId, apiBaseUrl } = options;
    const base = resolveTelegramBaseUrl(apiBaseUrl);
    const url = `${base}/bot${botToken}/sendDocument`;
    
    // Read file
    const fileBuffer = await fs.readFile(filepath);
    const filename = path.basename(filepath) || 'backup.sql';
    
    // Determine MIME type based on extension (.enc/.part* are binary octet-stream)
    const lower = filename.toLowerCase();
    const mimeType = (lower.endsWith('.enc') || /\.part\d+$/.test(lower))
      ? 'application/octet-stream'
      : lower.endsWith('.gz')
        ? 'application/gzip'
        : 'application/sql';
    
    const formData = new FormData();
    formData.append('chat_id', chatId);
    
    const blob = new Blob([fileBuffer], { type: mimeType });
    formData.append('document', blob, filename);
    
    if (caption) {
      formData.append('caption', caption);
      formData.append('parse_mode', 'HTML');
    }
    
    if (topicId) {
      formData.append('message_thread_id', topicId);
    }
    
    const response = await fetch(url, {
      method: 'POST',
      body: formData,
      signal: AbortSignal.timeout(5 * 60_000),
    });
    
    const data = await readTelegramJson(response);
    
    if (!data.ok) {
      logError('[Telegram] Send file error:', data);
      return {
        success: false,
        error: data.description || 'Failed to send file',
      };
    }
    
    logInfo('[Telegram] File sent successfully:', filename);
    return { success: true };
  } catch (error: unknown) {
    logError('[Telegram] Error:', error);
    return {
      success: false,
      error: describeTelegramError(error),
    };
  }
}

/**
 * Test Telegram connection by sending a test message
 */
export async function testTelegramConnection(
  options: TelegramSendOptions
): Promise<{ success: boolean; error?: string }> {
  const now = formatInTimeZone(new Date(), getCurrentTimezone(), 'dd MMM yyyy HH:mm');
  const testMessage = `🤖 <b>حضرموت رايدوس - اختبار الاتصال</b>\n\n✅ تم الاتصال بالبوت بنجاح!\n\n📅 ${now} (توقيت اليمن)`;
  
  return await sendTelegramMessage(options, testMessage);
}

/**
 * Send database health report to Telegram
 */
export async function sendHealthReport(
  options: TelegramSendOptions,
  health: {
    status: string;
    size: string;
    tables: number;
    connections: string;
    uptime: string;
    activeSessions?: number;
    coverage?: string;
    totalUsers?: number;
    activeUsers?: number;
    pendingInvoices?: number;
    issues?: string;
  }
): Promise<{ success: boolean; error?: string }> {
  const now = formatInTimeZone(new Date(), getCurrentTimezone(), 'dd MMM yyyy HH:mm');
  
  const statusEmoji = health.status === 'healthy' ? '🟢' : health.status === 'warning' ? '🟡' : '🔴';
  
  let message = `
${statusEmoji} <b>Database Health Report</b>

📊 <b>Status:</b> ${health.status.toUpperCase()}
💾 <b>Size:</b> ${health.size}
📋 <b>Tables:</b> ${health.tables}
🔌 <b>Connections:</b> ${health.connections}
⏱ <b>Uptime:</b> ${health.uptime}`;

  if (health.coverage) message += `\nرصد الجلسات · ${health.coverage}`;
  if (health.activeSessions !== undefined) {
    message += `\n📡 <b>Active Sessions:</b> ${health.activeSessions}`;
  }
  if (health.totalUsers !== undefined) {
    message += `\n👥 <b>Total Users:</b> ${health.totalUsers} (Active: ${health.activeUsers ?? 0})`;
  }
  if (health.pendingInvoices !== undefined && health.pendingInvoices > 0) {
    message += `\n⚠️ <b>Overdue Invoices:</b> ${health.pendingInvoices}`;
  }
  if (health.issues) {
    message += `\n\n🚨 <b>Issues:</b> ${health.issues}`;
  }

  message += `\n\n📅 ${now} (توقيت اليمن)`;
  
  return await sendTelegramMessage(options, message.trim());
}

/**
 * Send backup file to Telegram with caption
 */
export async function sendBackupToTelegram(
  options: TelegramSendOptions,
  filepath: string,
  filesize: number | bigint
): Promise<{ success: boolean; parts?: number; error?: string }> {
  const fileSizeNum = Number(filesize);
  const originalSizeMB = (fileSizeNum / 1024 / 1024).toFixed(2);
  const now = formatInTimeZone(new Date(), getCurrentTimezone(), 'dd MMM yyyy HH:mm');
  const originalFilename = path.basename(filepath) || 'backup.sql';
  const lower = originalFilename.toLowerCase();
  const isLocalApi = Boolean(options.apiBaseUrl && !options.apiBaseUrl.includes('api.telegram.org'));
  const MAX_TELEGRAM_FILE_SIZE = isLocalApi ? 1950 * 1024 * 1024 : 49 * 1024 * 1024;
  const SPLIT_CHUNK_SIZE = 45 * 1024 * 1024; // 45 MiB safe margin under 50 MB Telegram Bot API cap

  // Only gzip plain .sql files; never re-compress already compressed (.gz) or encrypted (.enc) archives
  let sendFilepath = filepath;
  let sendFilename = originalFilename;
  let compressed = false;

  if (fileSizeNum > MAX_TELEGRAM_FILE_SIZE && !lower.endsWith('.gz') && !lower.endsWith('.enc')) {
    logInfo(`[Telegram] Plain SQL ${originalSizeMB} MB exceeds limit, compressing with gzip...`);
    const gzPath = filepath + '.gz';
    try {
      await pipeline(createReadStream(filepath), createGzip({ level: 9 }), createWriteStream(gzPath));
      sendFilepath = gzPath;
      sendFilename = originalFilename + '.gz';
      compressed = true;
    } catch (compressError: unknown) {
      logError('[Telegram] Gzip compression failed:', compressError);
      await fs.unlink(gzPath).catch(() => {});
      return { success: false, error: `فشل ضغط النسخة الاحتياطية: ${getErrorMessage(compressError)}` };
    }
  }

  try {
    const finalStats = await fs.stat(/*turbopackIgnore: true*/ sendFilepath);
    const finalSize = finalStats.size;
    const sendSizeMB = (finalSize / 1024 / 1024).toFixed(2);

    // Compute SHA-256 of the file being delivered
    const { createHash } = await import('node:crypto');
    const hash = createHash('sha256');
    await new Promise<void>((resolve, reject) => {
      const rs = createReadStream(/*turbopackIgnore: true*/ sendFilepath);
      rs.on('data', chunk => hash.update(chunk));
      rs.on('end', () => resolve());
      rs.on('error', reject);
    });
    const shaShort = hash.digest('hex').slice(0, 16);

    // Case A: Fits in a single Telegram document
    if (finalSize <= MAX_TELEGRAM_FILE_SIZE) {
      const caption = [
        '💾 <b>نسخة احتياطية — حضرموت راديوس</b>',
        '',
        `📁 ${sendFilename}`,
        `📦 الحجم: ${sendSizeMB} MB${compressed ? ` (الأصل: ${originalSizeMB} MB)` : ''}`,
        `🔐 SHA-256: <code>${shaShort}...</code>`,
        `📅 ${now} (توقيت اليمن)`,
        '',
        '✅ اكتمل النسخ الاحتياطي بنجاح',
      ].join('\n');
      const result = await sendTelegramFile(options, sendFilepath, caption);
      return { ...result, parts: result.success ? 1 : 0 };
    }

    // Case B: Exceeds 50 MB on standard Telegram Bot API -> Auto-Split into 45 MB parts
    const totalParts = Math.ceil(finalSize / SPLIT_CHUNK_SIZE);
    logInfo(`[Telegram] Backup ${sendSizeMB} MB exceeds 49MB; auto-splitting into ${totalParts} parts...`);
    const handle = await fs.open(/*turbopackIgnore: true*/ sendFilepath, 'r');
    const partFiles: string[] = [];
    try {
      for (let i = 0; i < totalParts; i++) {
        const partNum = String(i + 1).padStart(2, '0');
        const offset = i * SPLIT_CHUNK_SIZE;
        const size = Math.min(SPLIT_CHUNK_SIZE, finalSize - offset);
        const buf = Buffer.allocUnsafe(size);
        const { bytesRead } = await handle.read(buf, 0, size, offset);
        const partPath = `${sendFilepath}.part${partNum}`;
        await fs.writeFile(partPath, bytesRead === size ? buf : buf.subarray(0, bytesRead));
        partFiles.push(partPath);

        const partCaption = [
          `💾 <b>نسخة احتياطية مقسّمة (${i + 1}/${totalParts})</b>`,
          `📁 ${sendFilename}.part${partNum}`,
          `📦 الإجمالي: ${sendSizeMB} MB | SHA-256: <code>${shaShort}...</code>`,
          `📅 ${now} (توقيت اليمن)`,
          i === totalParts - 1 ? `🛠️ للدمج: <code>cat ${sendFilename}.part* &gt; ${sendFilename}</code>` : '',
        ].filter(Boolean).join('\n');

        const res = await sendTelegramFile(options, partPath, partCaption);
        await fs.unlink(partPath).catch(() => {});
        if (!res.success) {
          return { success: false, parts: i, error: `فشل إرسال الجزء ${i + 1}/${totalParts}: ${res.error}` };
        }
      }
      return { success: true, parts: totalParts };
    } finally {
      await handle.close();
      for (const pf of partFiles) {
        await fs.unlink(pf).catch(() => {});
      }
    }
  } finally {
    if (compressed) {
      await fs.unlink(sendFilepath).catch(() => {});
    }
  }
}
