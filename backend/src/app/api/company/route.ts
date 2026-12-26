import { logError } from '@/server/logger';
import { yemenMobile } from '@/lib/yemen-phone';
import { NextRequest, NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { prisma } from '@/server/db/client';
import { setCurrentTimezone } from '@/lib/timezone';
import { logActivity } from '@/server/services/activity-log.service';
import { isSafeHttpOrRelativeUrl } from '@/lib/image-magic';

const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' };

function sanitizeOptionalUrl(value: unknown, allowRelative = false): { valid: boolean; value: string | null | undefined } {
  if (value === undefined) return { valid: true, value: undefined };
  if (value === null) return { valid: true, value: null };
  if (typeof value !== 'string') return { valid: false, value: undefined };
  const trimmed = value.trim();
  if (!trimmed) return { valid: true, value: null };
  if (allowRelative) {
    return isSafeHttpOrRelativeUrl(trimmed)
      ? { valid: true, value: trimmed }
      : { valid: false, value: undefined };
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { valid: false, value: undefined };
    }
    return { valid: true, value: trimmed };
  } catch {
    return { valid: false, value: undefined };
  }
}

export async function GET() {
  try {
    const authCheck = await requirePermission('settings.view');
    if (!authCheck.authorized) return authCheck.response;

    const company = await prisma.company.findFirst();

    if (!company) {
      return NextResponse.json(
        {
          name: 'حضرموت راديوس',
          email: 'admin@hadramoutradius.com',
          phone: '',
          address: 'حضرموت، اليمن',
          baseUrl: 'http://localhost:3000',
          adminPhone: '',
          timezone: 'Asia/Aden',
          logo: null,
          poweredBy: 'حضرموت راديوس',
          footerAdmin: 'مدعوم بواسطة حضرموت رايدوس',
          footerCustomer: 'مدعوم بواسطة حضرموت رايدوس',
          footerTechnician: 'مدعوم بواسطة حضرموت رايدوس',
          footerAgent: 'مدعوم بواسطة حضرموت رايدوس',
          footerCollector: 'مدعوم بواسطة حضرموت رايدوس',
          qrisStaticCode: null,
          qrisMerchantName: null,
          qrisEnabled: false,
          qrisDeviceKeySet: false,
        },
        { headers: NO_STORE_HEADERS },
      );
    }

    // QRIS listener credentials are served and updated ONLY by
    // /api/payment-gateway/qris-mandiri (settings.payment).
    const { qrisDeviceKey: _key, qrisDeviceSecret: _secret, ...safe } = company;
    return NextResponse.json({ ...safe, qrisDeviceKeySet: !!_key }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    logError('Error fetching company:', error);
    return NextResponse.json(
      { error: 'Failed to fetch company settings' },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const authCheck = await requirePermission('settings.edit');
    if (!authCheck.authorized) return authCheck.response;
    const session = authCheck.session;

    const data = await request.json();
    data.timezone = 'Asia/Aden';
    for (const field of ['phone', 'adminPhone']) {
      if (data[field] == null) continue;
      if (typeof data[field] === 'string' && !data[field].trim()) {
        data[field] = '';
        continue;
      }
      const mobile = yemenMobile(data[field]);
      if (!mobile) {
        return NextResponse.json(
          { error: 'أدخل رقم جوال يمنيًا صحيحًا أو اترك الحقل فارغًا.' },
          { status: 400 },
        );
      }
      data[field] = '+' + mobile;
    }

    const baseUrlCheck = sanitizeOptionalUrl(data.baseUrl, false);
    if (!baseUrlCheck.valid) {
      return NextResponse.json(
        { error: 'عنوان النظام (Base URL) غير صالح؛ يجب أن يبدأ بـ http:// أو https://.' },
        { status: 400 },
      );
    }

    const logoCheck = sanitizeOptionalUrl(data.logo, true);
    if (!logoCheck.valid) {
      return NextResponse.json(
        { error: 'رابط الشعار غير صالح.' },
        { status: 400 },
      );
    }

    let invoiceGenerateDays: number | undefined;
    if (data.invoiceGenerateDays !== undefined && data.invoiceGenerateDays !== null && data.invoiceGenerateDays !== '') {
      const parsedDays = Number(data.invoiceGenerateDays);
      if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > 30) {
        return NextResponse.json(
          { error: 'أيام إصدار الفاتورة يجب أن تكون عدداً صحيحاً بين 1 و 30.' },
          { status: 400 },
        );
      }
      invoiceGenerateDays = parsedDays;
    }

    const existingCompany = await prisma.company.findFirst();

    let bankAccounts = data.bankAccounts;
    if (bankAccounts && typeof bankAccounts === 'string') {
      try {
        bankAccounts = JSON.parse(bankAccounts);
      } catch (e) {
        logError('Error parsing bank accounts:', e);
        bankAccounts = [];
      }
    }

    // Speedtest server for the customer portal: only http(s) URLs; empty clears it.
    const speedtestUrl: string | null | undefined =
      typeof data.speedtestUrl === 'string'
        ? /^https?:\/\/\S+$/i.test(data.speedtestUrl.trim())
          ? data.speedtestUrl.trim()
          : null
        : undefined;

    // NOTE: qrisDeviceKey and qrisDeviceSecret are intentionally NOT accepted here;
    // they require settings.payment via /api/payment-gateway/qris-mandiri.
    let company;
    if (existingCompany) {
      company = await prisma.company.update({
        where: { id: existingCompany.id },
        data: {
          name: data.name,
          email: data.email,
          phone: data.phone,
          address: data.address,
          baseUrl: baseUrlCheck.value === undefined ? existingCompany.baseUrl : (baseUrlCheck.value ?? ''),
          adminPhone: data.adminPhone,
          logo: logoCheck.value === undefined ? existingCompany.logo : logoCheck.value,
          timezone: data.timezone,
          poweredBy: data.poweredBy,
          customerIdPrefix: data.customerIdPrefix ?? null,
          speedtestUrl,
          footerAdmin: data.footerAdmin,
          footerCustomer: data.footerCustomer,
          footerTechnician: data.footerTechnician,
          footerAgent: data.footerAgent,
          ...(data.footerCollector !== undefined ? { footerCollector: data.footerCollector } : {}),
          bankAccounts: bankAccounts,
          invoiceGenerateDays,
          qrisStaticCode: data.qrisStaticCode ?? undefined,
          qrisMerchantName: data.qrisMerchantName ?? undefined,
          qrisEnabled: data.qrisEnabled ?? undefined,
        },
      });
    } else {
      company = await prisma.company.create({
        data: {
          id: crypto.randomUUID(),
          name: data.name,
          email: data.email,
          phone: data.phone,
          address: data.address,
          baseUrl: baseUrlCheck.value ?? 'http://localhost:3000',
          adminPhone: data.adminPhone,
          logo: logoCheck.value ?? null,
          timezone: data.timezone,
          poweredBy: data.poweredBy,
          customerIdPrefix: data.customerIdPrefix ?? null,
          speedtestUrl: speedtestUrl ?? null,
          footerAdmin: data.footerAdmin || 'مدعوم بواسطة حضرموت رايدوس',
          footerCustomer: data.footerCustomer || 'مدعوم بواسطة حضرموت رايدوس',
          footerTechnician: data.footerTechnician || 'مدعوم بواسطة حضرموت رايدوس',
          footerAgent: data.footerAgent || 'مدعوم بواسطة حضرموت رايدوس',
          footerCollector: data.footerCollector || 'مدعوم بواسطة حضرموت رايدوس',
          bankAccounts: bankAccounts,
          invoiceGenerateDays: invoiceGenerateDays ?? 7,
          qrisStaticCode: data.qrisStaticCode ?? null,
          qrisMerchantName: data.qrisMerchantName ?? null,
          qrisEnabled: data.qrisEnabled ?? false,
        },
      });
    }

    setCurrentTimezone('Asia/Aden');

    await logActivity({
      userId: authCheck.userId,
      username: (session?.user as { username?: string })?.username || 'Admin',
      userRole: (session?.user as { role?: string })?.role,
      action: 'UPDATE_COMPANY_SETTINGS',
      description: `تحديث إعدادات الشركة: ${company.name}`,
      module: 'settings',
      status: 'success',
      request,
    }).catch(() => {});

    const { qrisDeviceKey: _key, qrisDeviceSecret: _secret, ...safe } = company;
    return NextResponse.json({ ...safe, qrisDeviceKeySet: !!_key }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    logError('تعذر حفظ إعدادات الشبكة', error);
    return NextResponse.json(
      { error: 'Failed to save company settings' },
      { status: 500 },
    );
  }
}

// PATCH - Partial update for safe sub-settings (e.g., Login Footer settings without clobbering company fields)
export async function PATCH(request: NextRequest) {
  try {
    const authCheck = await requirePermission('settings.edit');
    if (!authCheck.authorized) return authCheck.response;
    const session = authCheck.session;

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'بيانات غير صالحة.' }, { status: 400 });
    }

    const existingCompany = await prisma.company.findFirst();
    if (!existingCompany) {
      return NextResponse.json({ error: 'إعدادات الشركة غير موجودة.' }, { status: 404 });
    }

    const allowedFooterKeys = [
      'footerAdmin',
      'footerCustomer',
      'footerTechnician',
      'footerAgent',
      'footerCollector',
    ] as const;

    const updateData: Record<string, string | null> = {};
    for (const key of allowedFooterKeys) {
      if (key in body) {
        const val = body[key];
        if (val !== null && typeof val !== 'string') {
          return NextResponse.json({ error: `قيمة الحقل ${key} غير صالحة.` }, { status: 400 });
        }
        if (typeof val === 'string' && val.length > 300) {
          return NextResponse.json({ error: 'نص التذييل يجب ألا يتجاوز 300 حرف.' }, { status: 400 });
        }
        updateData[key] = typeof val === 'string' ? val.trim() : null;
      }
    }

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json({ error: 'لا توجد حقول صالحة للتحديث.' }, { status: 400 });
    }

    const company = await prisma.company.update({
      where: { id: existingCompany.id },
      data: updateData,
    });

    await logActivity({
      userId: authCheck.userId,
      username: (session?.user as { username?: string })?.username || 'Admin',
      userRole: (session?.user as { role?: string })?.role,
      action: 'UPDATE_FOOTER_SETTINGS',
      description: 'تحديث نصوص تذييل صفحات تسجيل الدخول',
      module: 'settings',
      status: 'success',
      request,
    }).catch(() => {});

    const { qrisDeviceKey: _key, qrisDeviceSecret: _secret, ...safe } = company;
    return NextResponse.json({ ...safe, qrisDeviceKeySet: !!_key }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    logError('Error patching company settings:', error);
    return NextResponse.json(
      { error: 'Failed to update settings' },
      { status: 500 },
    );
  }
}
