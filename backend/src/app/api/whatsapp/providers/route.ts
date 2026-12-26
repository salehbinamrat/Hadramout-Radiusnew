import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { encryptSecretIfConfigured } from '@/server/crypto/secret-vault';
import { nanoid } from 'nanoid';
import { requirePermission } from '@/server/middleware/api-auth';
import { maskApiKey, validateProviderApiUrl } from '@/server/services/notifications/whatsapp-provider-security';

// GET - List all providers (apiKey masked + no-store)
export async function GET() {
  const authCheck = await requirePermission('whatsapp.providers');
  if (!authCheck.authorized) return authCheck.response;
  try {
    const providers = await prisma.whatsapp_providers.findMany({
      orderBy: { priority: 'asc' },
    });

    const sanitized = providers.map((p) => ({
      ...p,
      apiKey: maskApiKey(p.apiKey),
      hasApiKey: Boolean(p.apiKey),
    }));

    return NextResponse.json(sanitized, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (error) {
    logError('Failed to fetch providers:', error);
    return NextResponse.json({ error: 'Failed to fetch providers' }, { status: 500 });
  }
}

// POST - Create new provider
export async function POST(request: NextRequest) {
  try {
    const authCheck = await requirePermission('whatsapp.providers');
    if (!authCheck.authorized) return authCheck.response;

    const body = await request.json();
    const { name, type, apiKey, apiUrl, senderNumber, description, isActive, priority } = body;

    if (!name || !type || !apiKey || !apiUrl) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const safeUrl = validateProviderApiUrl(type, String(apiUrl));

    const provider = await prisma.whatsapp_providers.create({
      data: {
        id: nanoid(),
        name,
        type,
        apiKey: encryptSecretIfConfigured(apiKey) || apiKey,
        apiUrl: safeUrl,
        senderNumber: senderNumber || null,
        description: description || null,
        isActive: isActive ?? true,
        priority: priority ?? 0,
      },
    });

    return NextResponse.json(
      { ...provider, apiKey: maskApiKey(provider.apiKey), hasApiKey: true },
      { status: 201, headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    logError('Failed to create provider:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to create provider' },
      { status: 400 },
    );
  }
}
