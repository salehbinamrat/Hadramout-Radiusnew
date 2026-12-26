import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import { encryptSecretIfConfigured } from '@/server/crypto/secret-vault';
import { requirePermission } from '@/server/middleware/api-auth';
import { maskApiKey, validateProviderApiUrl } from '@/server/services/notifications/whatsapp-provider-security';

interface RouteParams {
  params: Promise<{ id: string }>;
}

// PUT - Update provider (preserves existing apiKey when masked/blank; validates SSRF)
export async function PUT(request: NextRequest, { params }: RouteParams) {
  try {
    const authCheck = await requirePermission('whatsapp.providers');
    if (!authCheck.authorized) return authCheck.response;

    const { id } = await params;
    const body = await request.json();
    const { name, type, apiKey, apiUrl, senderNumber, description, isActive, priority } = body;

    const existing = await prisma.whatsapp_providers.findUnique({ where: { id } });
    if (!existing) {
      return NextResponse.json({ error: 'Provider not found' }, { status: 404 });
    }

    const effectiveType = type ?? existing.type;
    const updateData: Record<string, unknown> = {};
    if (name !== undefined) updateData.name = name;
    if (type !== undefined) updateData.type = type;
    if (typeof apiKey === 'string' && apiKey.trim() && !apiKey.includes('••••')) {
      updateData.apiKey = encryptSecretIfConfigured(apiKey.trim()) || apiKey.trim();
    }
    if (apiUrl !== undefined) {
      updateData.apiUrl = validateProviderApiUrl(effectiveType, String(apiUrl));
    }
    if (senderNumber !== undefined) updateData.senderNumber = senderNumber || null;
    if (description !== undefined) updateData.description = description || null;
    if (isActive !== undefined) updateData.isActive = isActive;
    if (priority !== undefined) updateData.priority = priority;

    const provider = await prisma.whatsapp_providers.update({
      where: { id },
      data: updateData,
    });

    return NextResponse.json(
      { ...provider, apiKey: maskApiKey(provider.apiKey), hasApiKey: Boolean(provider.apiKey) },
      { headers: { 'Cache-Control': 'private, no-store' } },
    );
  } catch (error) {
    logError('Failed to update provider:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to update provider' },
      { status: 400 },
    );
  }
}

// DELETE - Delete provider
export async function DELETE(request: NextRequest, { params }: RouteParams) {
  try {
    const authCheck = await requirePermission('whatsapp.providers');
    if (!authCheck.authorized) return authCheck.response;

    const { id } = await params;
    await prisma.whatsapp_providers.delete({ where: { id } });
    return NextResponse.json({ success: true });
  } catch (error) {
    logError('Failed to delete provider:', error);
    return NextResponse.json({ error: 'Failed to delete provider' }, { status: 500 });
  }
}
