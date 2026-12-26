import { logError } from '@/server/logger';
import { validUploadClaim } from '@/server/services/upload-claim';
import { yemenMobile, yemenPhoneVariants } from '@/lib/yemen-phone';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { parseBody } from '@/lib/parse-body';

const registrationSchema = z.object({
  name: z.string().trim().min(1).max(160),
  phone: z.union([z.string(), z.number()]),
  email: z.string().trim().max(191).optional().nullable(),
  address: z.string().trim().min(1).max(500),
  profileId: z.string().trim().min(1).max(191),
  notes: z.string().max(1000).optional().nullable(),
  referralCode: z.string().trim().max(64).optional().nullable(),
  latitude: z.union([z.number(), z.string()]).optional().nullable(),
  longitude: z.union([z.number(), z.string()]).optional().nullable(),
  idCardNumber: z.string().trim().max(32).optional().nullable(),
  idCardPhoto: z.string().max(500).optional().nullable(),
  areaId: z.string().trim().max(191).optional().nullable(),
});
import { prisma } from '@/server/db/client';
import { sendRegistrationConfirmation, notifyAdminsViaWhatsApp } from '@/server/services/notifications/whatsapp-templates.service';

export async function POST(request: NextRequest) {
  const limited = await rateLimit(request, RateLimitPresets.strict);
  if (limited) {
    return NextResponse.json(
      { error: 'طلبات كثيرة جدًا. يرجى المحاولة بعد قليل.' },
      { status: 429 },
    );
  }
  const parsed = await parseBody(request, registrationSchema);
  if (parsed.error) return parsed.error;
  try {
    const body = parsed.data;
    const { name, phone: submittedPhone, email, address, profileId, notes, referralCode, latitude, longitude, idCardNumber, idCardPhoto, areaId } = body;

    if (idCardPhoto) {
      const ticket = request.cookies.get('registration-upload')?.value;
      if (!ticket || !validUploadClaim(idCardPhoto, 'registration:' + ticket, 'registrations')) {
        return NextResponse.json({ error: 'أعد رفع الهوية من المتصفح الحالي.' }, { status: 400 });
      }
    }
    const digits = yemenMobile(submittedPhone);
    if (!digits) return NextResponse.json({ error: 'أدخل رقم جوال يمنيًا صحيحًا.' }, { status: 400 });
    const phone = '+' + digits;
    if (![name, phone, address, profileId].every(value => typeof value === 'string' && value.trim())) {
      return NextResponse.json(
        { error: 'الحقول المطلوبة غير مكتملة' },
        { status: 400 }
      );
    }

    if (idCardNumber != null && idCardNumber !== '' && (typeof idCardNumber !== 'string' || !/^[0-9]{1,20}$/.test(idCardNumber))) {
      return NextResponse.json({ error: 'رقم الهوية غير صالح' }, { status: 400 });
    }

    const parseCoordinate = (value: unknown, limit: number) => {
      if (value == null || value === '') return null;
      if (typeof value !== 'number' && typeof value !== 'string') return NaN;
      if (typeof value === 'string' && !value.trim()) return NaN;
      const number = Number(value);
      return Number.isFinite(number) && Math.abs(number) <= limit ? number : NaN;
    };
    const parsedLatitude = parseCoordinate(latitude, 90);
    const parsedLongitude = parseCoordinate(longitude, 180);
    if (Number.isNaN(parsedLatitude) || Number.isNaN(parsedLongitude) ||
        (parsedLatitude === null) !== (parsedLongitude === null)) {
      return NextResponse.json({ error: 'إحداثيات الموقع غير صالحة' }, { status: 400 });
    }

    const existingRegistration = await prisma.registrationRequest.findFirst({
      where: { phone: { in: yemenPhoneVariants(submittedPhone) } }, select: { id: true },
    });

    if (existingRegistration) {
      return NextResponse.json(
        { error: 'رقم الهاتف مسجل في طلب سابق' },
        { status: 400 }
      );
    }

    const profile = await prisma.pppoeProfile.findFirst({
      where: { id: profileId, isActive: true, hiddenFromPublic: false },
    });

    if (!profile) {
      return NextResponse.json(
        { error: 'الباقة غير متاحة للتسجيل العام' },
        { status: 400 }
      );
    }

    let validReferralCode: string | null = null;
    if (referralCode) {
      const referrer = await prisma.pppoeUser.findUnique({
        where: { referralCode: referralCode.toUpperCase() },
        select: { id: true },
      });
      if (referrer) {
        validReferralCode = referralCode.toUpperCase();
      }
    }

    const registration = await prisma.$transaction(async tx => {
      if (idCardPhoto && await tx.registrationRequest.findFirst({ where: { idCardPhoto }, select: { id: true } })) return null;
      return tx.registrationRequest.create({
        data: {
          id: crypto.randomUUID(),
          name,
          phone,
          email: email || null,
          address,
          profileId,
          notes: notes || null,
          referralCode: validReferralCode,
          latitude: parsedLatitude,
          longitude: parsedLongitude,
          idCardNumber: idCardNumber || null,
          idCardPhoto: idCardPhoto || null,
          areaId: areaId || null,
          status: 'PENDING',
        },
        include: {
          profile: true,
        },
      });
    }, { isolationLevel: 'Serializable' });
    if (!registration) return NextResponse.json({ error: 'أعد رفع صورة الهوية.' }, { status: 409 });

    // Admin notification feed — was relying solely on a 6-hourly sweep that
    // only ever caught requests still PENDING at tick time, so a request
    // approved/rejected quickly could go completely unnoticed there.
    import('@/server/services/notifications/dispatcher.service')
      .then(({ NotificationService }) => NotificationService.notifyNewRegistration(registration))
      .catch(() => {});

    // Notify all admins via WhatsApp (fire-and-forget)
    (() => {
      const refInfo = validReferralCode ? `\n🎁 رمز الإحالة: *${validReferralCode}*` : '';
      prisma.company.findFirst({ select: { baseUrl: true } }).then(company => {
        const adminUrl = `${company?.baseUrl || ''}/admin/pppoe/registrations`;
        const message =
          `📋 *طلب تسجيل مشترك جديد!*\n\n` +
          `👤 الاسم * ${name}*\n` +
          `📞 الهاتف *${phone}*\n` +
          `📦 الباقة * ${registration.profile.name}*\n` +
          `📍 العنوان: ${address}${refInfo}\n\n` +
          `يرجى فتح لوحة الإدارة للاعتماد:\n${adminUrl}`;
        return notifyAdminsViaWhatsApp(message);
      }).catch(() => {});
    })();

    // Send customer WA confirmation using DB template (fire-and-forget)
    sendRegistrationConfirmation({
      customerName: name,
      customerPhone: phone,
      profileName: registration.profile.name,
      address,
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: 'تم إرسال طلب التسجيل بنجاح',
      registration: {
        id: registration.id,
        name: registration.name,
        phone: registration.phone,
        profile: registration.profile.name,
        status: registration.status,
      },
    });
  } catch (error) {
    if (['P2002', 'P2034'].includes((error as { code?: string }).code ?? '')) {
      return NextResponse.json({ error: 'تغيّر الطلب، راجع حالة التسجيل.' }, { status: 409 });
    }
    logError('Registration submission failed');
    return NextResponse.json(
      { error: 'تعذر إرسال طلب التسجيل' },
      { status: 500 }
    );
  }
}
