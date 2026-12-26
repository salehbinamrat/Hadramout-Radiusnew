import { getErrorMessage } from '@/lib/error-utils';
import { logInfo, logError, logWarn } from '@/server/logger';
import { secureRandomAlphaNum } from '@/server/crypto/secure-random';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';

/**
 * WhatsApp Webhook — Receive Incoming Messages
 *
 * Set this URL in your provider dashboard:
 *   https://your-domain.com/api/whatsapp/webhook
 *
 * Supported providers:
 *  - Kirimi.id  → Device Settings → Webhook URL
 *  - Wablas     → Device Settings → Webhook URL
 *  - Fonnte     → Device Settings → Webhook URL
 *  - WAHA       → Settings → Webhooks
 */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

function verifyWebhookAuth(request: NextRequest, rawBody: string): boolean {
  const metaSecret = (process.env.META_APP_SECRET || '').trim();
  const sharedSecret = (process.env.WHATSAPP_WEBHOOK_SECRET || '').trim();

  // 1) Meta Official Cloud API HMAC-SHA256 on raw bytes (X-Hub-Signature-256)
  const hubSig = request.headers.get('x-hub-signature-256') || '';
  if (metaSecret && hubSig.startsWith('sha256=')) {
    const expected = 'sha256=' + createHmac('sha256', metaSecret).update(rawBody, 'utf8').digest('hex');
    return safeEqual(hubSig, expected);
  }
  if (metaSecret && !sharedSecret) {
    return false;
  }

  // 2) Shared secret header/query for Evolution API / WAHA / Fonnte / Kirimi
  if (sharedSecret) {
    const provided =
      request.headers.get('x-webhook-secret') ||
      request.headers.get('apikey') ||
      request.nextUrl.searchParams.get('secret') ||
      '';
    return Boolean(provided) && safeEqual(provided, sharedSecret);
  }

  return true;
}

// GET - Meta WhatsApp Cloud API Webhook Verification (hub.mode=subscribe & hub.challenge)
export async function GET(request: NextRequest) {
  const mode = request.nextUrl.searchParams.get('hub.mode');
  const token = request.nextUrl.searchParams.get('hub.verify_token') || '';
  const challenge = request.nextUrl.searchParams.get('hub.challenge') || '';
  const expectedToken = (process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || process.env.WHATSAPP_WEBHOOK_SECRET || '').trim();

  if (mode === 'subscribe' && expectedToken && safeEqual(token, expectedToken)) {
    return new NextResponse(challenge, { status: 200, headers: { 'Content-Type': 'text/plain' } });
  }
  return NextResponse.json({ error: 'Webhook verification failed' }, { status: 403 });
}

export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.text();
    if (!verifyWebhookAuth(request, rawBody)) {
      logWarn('[WA Webhook] Rejected unsigned/invalid webhook request');
      return NextResponse.json({ error: 'Invalid webhook signature' }, { status: 401 });
    }
    const body = JSON.parse(rawBody || '{}');

    // Detect provider from payload shape
    const source = detectSource(body);
    const normalized = normalizePayload(source, body);

    if (!normalized) {
      // Unknown payload — still return 200 so provider doesn't keep retrying
      logWarn('[WA Webhook] Unknown payload format:', JSON.stringify(body).slice(0, 200));
      return NextResponse.json({ received: true });
    }

    // Log to whatsapp_history as "incoming"
    await prisma.whatsapp_history.create({
      data: {
        id: `in_${Date.now()}_${secureRandomAlphaNum(6)}`,
        phone: normalized.from,
        message: normalized.message,
        status: 'incoming',
        providerName: normalized.providerName,
        providerType: normalized.providerType,
        response: JSON.stringify({ raw: body }),
      },
    });

    logInfo(`[WA Webhook] Incoming from ${normalized.from} via ${normalized.providerType}: ${normalized.message.slice(0, 80)}`);

    return NextResponse.json({ received: true });
  } catch (error: unknown) {
    logError('[WA Webhook] Error:', getErrorMessage(error));
    // Always return 200 — prevent provider from disabling webhook due to errors
    return NextResponse.json({ received: true });
  }
}

// Accept GET for webhook verification (some providers ping GET first)
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  // Wablas / Kirimi.id verification
  const challenge = searchParams.get('challenge') || searchParams.get('hub.challenge');
  if (challenge) {
    return new Response(challenge, { status: 200 });
  }
  return NextResponse.json({ status: 'ok', endpoint: '/api/whatsapp/webhook' });
}

type NormalizedMessage = {
  from: string;
  message: string;
  providerType: string;
  providerName: string;
};

function detectSource(body: any): string {
  if (body?.object === 'whatsapp_business_account' && Array.isArray(body?.entry)) return 'meta_cloud';
  if (body?.event === 'messages.upsert' && body?.data?.key?.remoteJid) return 'evolution';
  // Kirimi.id — has user_code or device_id at top level
  if (body?.user_code || body?.device_id) return 'kirimi';
  // Wablas — has deviceId and pushName
  if (body?.deviceId || body?.pushName) return 'wablas';
  // Fonnte — has device and sender
  if (body?.device && body?.sender) return 'fonnte';
  // WAHA — has session and payload
  if (body?.session && body?.payload) return 'waha';
  // Generic fallback
  return 'unknown';
}

function normalizePayload(source: string, body: any): NormalizedMessage | null {
  if (source === 'meta_cloud') {
    const val = body?.entry?.[0]?.changes?.[0]?.value;
    const msg = val?.messages?.[0];
    if (!msg || !msg.from) return null;
    const text = msg.text?.body || msg.button?.text || '';
    if (!text) return null;
    return { phone: String(msg.from), message: String(text), pushName: val?.contacts?.[0]?.profile?.name || '' };
  }
  if (source === 'evolution') {
    const d = body?.data;
    if (!d || d.key?.fromMe) return null;
    const jid = String(d.key?.remoteJid || '');
    if (!jid || jid.endsWith('@g.us')) return null;
    const phone = jid.split('@')[0];
    const text = d.message?.conversation || d.message?.extendedTextMessage?.text || '';
    if (!text) return null;
    return { phone, message: String(text), pushName: d.pushName || '' };
  }

  switch (source) {
    case 'kirimi':
      // Kirimi.id webhook payload: { from, message, device_id, user_code, type, ... }
      if (!body?.from && !body?.sender) return null;
      return {
        from: body.from || body.sender || '',
        message: body.message || body.text || '',
        providerType: 'kirimi',
        providerName: 'Kirimi.id',
      };

    case 'wablas':
      // Wablas webhook payload: { phone, message, pushName, deviceId, ... }
      if (!body?.phone) return null;
      return {
        from: body.phone,
        message: body.message || '',
        providerType: 'wablas',
        providerName: 'Wablas',
      };

    case 'fonnte':
      // Fonnte webhook payload: { sender, message, device, ... }
      if (!body?.sender) return null;
      return {
        from: body.sender,
        message: body.message || '',
        providerType: 'fonnte',
        providerName: 'Fonnte',
      };

    case 'waha':
      // WAHA webhook payload: { session, event, payload: { from, body, ... } }
      if (!body?.payload) return null;
      return {
        from: body.payload.from || body.payload.id?.remote || '',
        message: body.payload.body || '',
        providerType: 'waha',
        providerName: 'WAHA',
      };

    default:
      return null;
  }
}
