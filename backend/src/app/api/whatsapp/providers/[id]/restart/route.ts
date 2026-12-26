import { getErrorMessage } from '@/lib/error-utils';
import { logInfo, logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import axios from 'axios';
import { requirePermission } from '@/server/middleware/api-auth';

interface RouteParams {
  params: Promise<{ id: string }>;
}

// POST - Restart WAHA session
export async function POST(request: NextRequest, { params }: RouteParams) {
  try {
    const authCheck = await requirePermission('whatsapp.providers');
    if (!authCheck.authorized) return authCheck.response;

    const { id } = await params;

    const provider = await prisma.whatsapp_providers.findUnique({
      where: { id },
    });

    if (!provider) {
      return NextResponse.json(
        { error: 'Provider not found' },
        { status: 404 }
      );
    }

    if (provider.type !== 'waha' && provider.type !== 'gowa' && provider.type !== 'baileys') {
      return NextResponse.json(
        { error: 'Restart only supported for WAHA, GOWA, and Baileys providers' },
        { status: 400 }
      );
    }

    try {
      if (provider.type === 'waha') {
        // WAHA restart logic
        try {
          const logoutUrl = `${provider.apiUrl}/api/sessions/default/logout`;
          await axios.post(logoutUrl, {}, {
            headers: {
              'X-Api-Key': provider.apiKey,
            },
          });
          logInfo('[Restart] WAHA logged out successfully');
        } catch (logoutError) {
          logInfo('[Restart] WAHA logout error (might not be connected):', logoutError);
        }

        await new Promise(resolve => setTimeout(resolve, 1000));

        const restartUrl = `${provider.apiUrl}/api/sessions/default/restart`;
        await axios.post(restartUrl, {}, {
          headers: {
            'X-Api-Key': provider.apiKey,
          },
        });

        await new Promise(resolve => setTimeout(resolve, 3000));
      } else if (provider.type === 'gowa') {
        // GOWA restart logic
        const gowaHeaders: any = {};
        if (provider.apiKey && provider.apiKey.includes(':')) {
          const base64Auth = Buffer.from(provider.apiKey).toString('base64');
          gowaHeaders['Authorization'] = `Basic ${base64Auth}`;
        }

        // Logout first
        try {
          await axios.get(`${provider.apiUrl}/app/logout`, { headers: gowaHeaders });
          logInfo('[Restart] GOWA logged out successfully');
        } catch (logoutError) {
          logInfo('[Restart] GOWA logout error (might not be connected):', logoutError);
        }

        await new Promise(resolve => setTimeout(resolve, 2000));

        // Reconnect
        await axios.get(`${provider.apiUrl}/app/reconnect`, { headers: gowaHeaders });
        
        await new Promise(resolve => setTimeout(resolve, 2000));
      } else if (provider.type === 'baileys') {
        // Baileys native service — call its /restart endpoint
        const port = process.env.WA_SERVICE_PORT || 4000;
        const baileysRes = await fetch(`http://127.0.0.1:${port}/restart`, {
          method: 'POST',
          signal: AbortSignal.timeout(10000),
        });
        if (!baileysRes.ok) {
          const errText = await baileysRes.text();
          throw new Error(`Baileys restart error: ${errText}`);
        }
        await new Promise(resolve => setTimeout(resolve, 2500));
      }

      return NextResponse.json({
        success: true,
        message: 'Session restarted successfully. Please scan QR code.',
      });
    } catch (error: unknown) {
      logError('Failed to restart WAHA session:', error);
      const axErr = error as { response?: { data?: { message?: string } }; message?: string };
      return NextResponse.json(
        {
          error: 'Failed to restart session',
          details: axErr?.response?.data?.message || getErrorMessage(error),
        },
        { status: 500 }
      );
    }
  } catch (error: unknown) {
    logError('Restart endpoint error:', error);
    return NextResponse.json(
      { error: getErrorMessage(error) || 'Failed to restart session' },
      { status: 500 }
    );
  }
}
