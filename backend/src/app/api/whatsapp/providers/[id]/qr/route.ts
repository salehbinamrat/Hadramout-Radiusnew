import { getErrorMessage } from '@/lib/error-utils';
import { logError } from '@/server/logger';
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/server/db/client';
import axios from 'axios';
import { requirePermission } from '@/server/middleware/api-auth';

interface RouteParams {
  params: Promise<{ id: string }>;
}

// GET - Fetch QR code from provider
export async function GET(request: NextRequest, { params }: RouteParams) {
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

    if (!provider.isActive) {
      return NextResponse.json(
        { error: 'Provider is not active' },
        { status: 400 }
      );
    }

    try {
      switch (provider.type) {
        case 'mpwa':
          // MPWA returns JSON with base64 QR
          // Add force=1 to auto-create device if not exists
          const mpwaUrl = `${provider.apiUrl}/generate-qr?api_key=${provider.apiKey}&device=${provider.senderNumber}&force=1`;
          const mpwaRes = await axios.get(mpwaUrl);

          const mpwaData = mpwaRes.data;
          
          if (mpwaData.status === false || mpwaData.error) {
            const errorMsg = mpwaData.msg || mpwaData.message || mpwaData.error || 'Unknown MPWA error';
            return NextResponse.json(
              { error: errorMsg, mpwaResponse: mpwaData },
              { status: 400 }
            );
          }

          return NextResponse.json(mpwaData);

        case 'waha':
          // WAHA returns image directly
          const wahaUrl = `${provider.apiUrl}/api/default/auth/qr`;
          
          try {
            const wahaRes = await axios.get(wahaUrl, {
              headers: {
                'X-Api-Key': provider.apiKey,
              },
              responseType: 'arraybuffer',
            });

            return new NextResponse(wahaRes.data, {
              headers: {
                'Content-Type': 'image/png',
              },
            });
          } catch (wahaError: unknown) {
            const wErr = wahaError as { response?: { status?: number; data?: { status?: string; message?: string } } };
            if (wErr.response?.status === 422) {
              const errorData = wErr.response?.data;
              let message = 'الجلسة ليست في وضع مسح رمز QR.';
              
              if (errorData?.status === 'WORKING') {
                message = '✅ الجهاز متصل بالفعل! حالة الجلسة: WORKING';
              } else if (errorData?.status === 'STOPPED') {
                message = '⚠️ Session stopped. استخدم زر إعادة تشغيل الجلسة أولًا.';
              }
              
              return NextResponse.json(
                {
                  error: message,
                  status: errorData?.status,
                  details: errorData,
                },
                { status: 422 }
              );
            }
            throw wahaError;
          }

        case 'gowa':
          // GOWA returns JSON with QR link
          const gowaUrl = `${provider.apiUrl}/app/login`;
          
          const gowaHeaders: any = {};
          if (provider.apiKey && provider.apiKey.includes(':')) {
            const base64Auth = Buffer.from(provider.apiKey).toString('base64');
            gowaHeaders['Authorization'] = `Basic ${base64Auth}`;
          }
          
          const gowaRes = await axios.get(gowaUrl, { headers: gowaHeaders });
          const gowaData = gowaRes.data;
          
          // GOWA response format: { code: "SUCCESS", message: "...", results: { qr_link: "..." } }
          if (gowaData.code === 'SUCCESS' && gowaData.results?.qr_link) {
            const qrImageRes = await axios.get(gowaData.results.qr_link, {
              headers: gowaHeaders,
              responseType: 'arraybuffer'
            });
            
            return new NextResponse(qrImageRes.data, {
              headers: {
                'Content-Type': 'image/png',
              },
            });
          } else if (gowaData.code === 'ALREADY_LOGGED_IN') {
            return NextResponse.json(
              { 
                error: '✅ الجهاز متصل بالفعل! حالة الجلسة: Connected',
                alreadyConnected: true,
                message: gowaData.message 
              },
              { status: 422 }
            );
          } else {
            return NextResponse.json(
              { error: gowaData.message || 'Failed to get QR code' },
              { status: 400 }
            );
          }

        case 'baileys': {
          // Baileys native service — returns { status: 'qrcode', qrcode: 'data:image/png;base64,...' }
          const port = process.env.WA_SERVICE_PORT || 4000;
          const baileysRes = await fetch(`http://127.0.0.1:${port}/qr`, {
            signal: AbortSignal.timeout(10000),
          });

          if (baileysRes.status === 422) {
            // Already connected
            const errData = await baileysRes.json();
            return NextResponse.json(
              { error: '✅ الجهاز متصل بالفعل!', alreadyConnected: true, status: errData.status },
              { status: 422 },
            );
          }

          if (!baileysRes.ok) {
            const errData = await baileysRes.json().catch(() => ({}));
            if (errData.status === 'WAITING') {
              // QR not generated yet — caller should retry
              return NextResponse.json(
                { waiting: true, message: errData.message || 'رمز QR غير جاهز بعد، يرجى المحاولة مجدداً...' },
                { status: 202 },
              );
            }
            return NextResponse.json(
              { error: errData.message || 'Baileys service error' },
              { status: 400 },
            );
          }

          const baileysData = await baileysRes.json();
          return NextResponse.json(baileysData);
        }

        default:
          return NextResponse.json(
            { error: `QR code not supported for ${provider.type}` },
            { status: 400 }
          );
      }
    } catch (error: unknown) {
      logError('Failed to fetch QR from provider:', error);
      const axErr = error as { response?: { data?: { message?: string } }; message?: string };
      return NextResponse.json(
        {
          error: 'Failed to fetch QR code from provider',
          details: axErr?.response?.data?.message || getErrorMessage(error),
        },
        { status: 500 }
      );
    }
  } catch (error: unknown) {
    logError('QR endpoint error:', error);
    return NextResponse.json(
      { error: getErrorMessage(error) || 'Failed to fetch QR code' },
      { status: 500 }
    );
  }
}
