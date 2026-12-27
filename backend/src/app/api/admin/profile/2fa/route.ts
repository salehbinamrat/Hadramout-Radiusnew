import { twoFactorSnapshot } from '@/server/auth/consume-two-factor';
import { NextRequest, NextResponse } from 'next/server';
import { checkAuth } from '@/server/middleware/api-auth';
import { rateLimit, RateLimitPresets } from '@/server/middleware/rate-limit';
import { TOTP } from 'otpauth';
import QRCode from 'qrcode';
import { prisma } from '@/server/db/client';
import bcrypt from 'bcryptjs';
import { logActivity } from '@/server/services/activity-log.service';
import {
  createTwoFactorSetupChallenge,
  verifyTwoFactorSetupToken,
  encryptTwoFactorSecret,
  generateRecoveryCodes,
  countRemainingRecoveryCodes,
  verifyTotpOrRecoveryCode,
} from '@/server/auth/two-factor';

const NO_STORE_HEADERS = { 'Cache-Control': 'private, no-store' };

// GET - Get 2FA status + remaining recovery codes, or generate signed setup challenge
export async function GET(request: NextRequest) {
  const authCheck = await checkAuth();
  if (!authCheck.authorized) return authCheck.response;
  const session = authCheck.session;

  const userId = (session.user as { id: string }).id;
  const user = await prisma.adminUser.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      twoFactorEnabled: true,
      twoFactorBackupCodes: true,
    },
  });
  if (!user) {
    return NextResponse.json({ error: 'المستخدم غير موجود.' }, { status: 404, headers: NO_STORE_HEADERS });
  }

  const remainingBackupCodes = countRemainingRecoveryCodes(user.twoFactorBackupCodes);
  const { searchParams } = new URL(request.url);

  if (searchParams.get('action') === 'setup') {
    const { secret, base32, setupToken } = createTwoFactorSetupChallenge(userId);
    const totp = new TOTP({
      issuer: 'حضرموت رايدوس',
      label: user.username,
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret,
    });
    const otpauthUrl = totp.toString();
    const qrDataUrl = await QRCode.toDataURL(otpauthUrl, { width: 256, margin: 2 });

    return NextResponse.json(
      {
        enabled: user.twoFactorEnabled,
        remainingBackupCodes,
        secret: base32,
        setupToken,
        qrCode: qrDataUrl,
        otpauthUrl,
      },
      { headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    {
      enabled: user.twoFactorEnabled,
      remainingBackupCodes,
    },
    { headers: NO_STORE_HEADERS },
  );
}

// POST - Enable 2FA (requires password re-auth + server-signed setupToken + valid 6-digit TOTP)
export async function POST(request: NextRequest) {
  const limited = await rateLimit(request, RateLimitPresets.auth);
  if (limited) {
    return NextResponse.json(
      { error: 'محاولات كثيرة جداً. يرجى الانتظار قليلاً ثم المحاولة.' },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  const authCheck = await checkAuth();
  if (!authCheck.authorized) return authCheck.response;
  const session = authCheck.session;

  const userId = (session.user as { id: string }).id;
  const body = await request.json().catch(() => null);
  const password = typeof body?.password === 'string' ? body.password : '';
  const setupToken = typeof body?.setupToken === 'string' ? body.setupToken : '';
  const code = typeof body?.code === 'string' ? body.code.replace(/\s+/g, '') : '';

  if (!password || !setupToken || !/^\d{6}$/.test(code)) {
    return NextResponse.json(
      { error: 'كلمة المرور الحالية ورمز التحقق المكون من 6 أرقام مطلوبان.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  // Verify signed server-issued setup token (prevents client-forged secret injection)
  const verifiedSecret = verifyTwoFactorSetupToken(userId, setupToken);
  if (!verifiedSecret) {
    return NextResponse.json(
      { error: 'انتهت صلاحية جلسة إعداد المصادقة الثنائية. أعد مسح رمز QR من جديد.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const user = await prisma.adminUser.findUnique({ where: { id: userId } });
  if (!user) {
    return NextResponse.json({ error: 'المستخدم غير موجود.' }, { status: 404, headers: NO_STORE_HEADERS });
  }

  const validPassword = await bcrypt.compare(password, user.password);
  if (!validPassword) {
    return NextResponse.json({ error: 'كلمة المرور الحالية غير صحيحة.' }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const totp = new TOTP({ secret: verifiedSecret, algorithm: 'SHA1', digits: 6, period: 30 });
  const nowMs = Date.now();
  const delta = totp.validate({ token: code, timestamp: nowMs, window: 1 });
  if (delta === null) {
    return NextResponse.json(
      { error: 'رمز التحقق غير صحيح. يرجى التأكد من الرمز والمحاولة مجدداً.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  if (user.twoFactorEnabled) {
    return NextResponse.json({ error: 'المصادقة الثنائية مفعلة بالفعل.' }, { status: 409, headers: NO_STORE_HEADERS });
  }
  const encryptedSecret = encryptTwoFactorSecret(verifiedSecret);
  const { plainCodes, hashedJson } = generateRecoveryCodes(10);
  const initialCounter = BigInt(Math.floor(nowMs / 1000 / 30) + delta);

  const changed = await prisma.adminUser.updateMany({
    where: twoFactorSnapshot(user),
    data: {
      twoFactorSecret: encryptedSecret,
      twoFactorEnabled: true,
      twoFactorBackupCodes: hashedJson,
      twoFactorLastCounter: initialCounter,
    },
  });
  if (changed.count !== 1) {
    return NextResponse.json({ error: 'تغيرت حالة الحساب. أعد التحقق.' }, { status: 409, headers: NO_STORE_HEADERS });
  }

  await logActivity({
    userId: user.id,
    username: user.username,
    userRole: user.role,
    action: 'ENABLE_2FA',
    description: `تم تفعيل المصادقة الثنائية وإنشاء 10 رموز استرداد للحساب: ${user.username}`,
    module: 'security',
    status: 'success',
    request,
  }).catch(() => {});

  return NextResponse.json(
    {
      success: true,
      message: 'تم تفعيل المصادقة الثنائية بنجاح. احفظ رموز الاسترداد في مكان آمن الآن.',
      backupCodes: plainCodes,
      remainingBackupCodes: plainCodes.length,
    },
    { headers: NO_STORE_HEADERS },
  );
}

// PUT - Regenerate one-time recovery codes (requires current password + TOTP code)
export async function PUT(request: NextRequest) {
  const limited = await rateLimit(request, RateLimitPresets.auth);
  if (limited) {
    return NextResponse.json(
      { error: 'محاولات كثيرة جداً. يرجى الانتظار قليلاً ثم المحاولة.' },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  const authCheck = await checkAuth();
  if (!authCheck.authorized) return authCheck.response;
  const session = authCheck.session;

  const userId = (session.user as { id: string }).id;
  const body = await request.json().catch(() => null);
  const password = typeof body?.password === 'string' ? body.password : '';
  const code = typeof body?.code === 'string' ? body.code : '';

  if (!password || !code) {
    return NextResponse.json(
      { error: 'كلمة المرور ورمز تطبيق المصادقة مطلوبان لإعادة توليد رموز الاسترداد.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const user = await prisma.adminUser.findUnique({ where: { id: userId } });
  if (!user || !user.twoFactorEnabled || !user.twoFactorSecret) {
    return NextResponse.json(
      { error: 'المصادقة الثنائية غير مفعّلة لهذا الحساب.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const validPassword = await bcrypt.compare(password, user.password);
  if (!validPassword) {
    return NextResponse.json({ error: 'كلمة المرور غير صحيحة.' }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const verification = verifyTotpOrRecoveryCode({
    storedSecret: user.twoFactorSecret,
    lastCounter: user.twoFactorLastCounter,
    inputCode: code,
    allowRecoveryCode: false,
  });
  if (!verification.valid) {
    return NextResponse.json(
      {
        error:
          verification.reason === 'replayed'
            ? 'تم استخدام هذا الرمز مسبقاً. انتظر الرمز التالي.'
            : 'رمز تطبيق المصادقة غير صحيح.',
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const { plainCodes, hashedJson } = generateRecoveryCodes(10);
  const changed = await prisma.adminUser.updateMany({
    where: twoFactorSnapshot(user),
    data: {
      twoFactorBackupCodes: hashedJson,
      twoFactorLastCounter: verification.newLastCounter ?? user.twoFactorLastCounter,
    },
  });
  if (changed.count !== 1) {
    return NextResponse.json({ error: 'تغيرت حالة الحساب. أعد التحقق.' }, { status: 409, headers: NO_STORE_HEADERS });
  }

  await logActivity({
    userId: user.id,
    username: user.username,
    userRole: user.role,
    action: 'REGENERATE_2FA_CODES',
    description: `تمت إعادة توليد رموز استرداد المصادقة الثنائية للحساب: ${user.username}`,
    module: 'security',
    status: 'success',
    request,
  }).catch(() => {});

  return NextResponse.json(
    {
      success: true,
      message: 'تم إنشاء 10 رموز استرداد جديدة وإلغاء الرموز السابقة.',
      backupCodes: plainCodes,
      remainingBackupCodes: plainCodes.length,
    },
    { headers: NO_STORE_HEADERS },
  );
}

// DELETE - Disable 2FA (requires current password + TOTP code or recovery code)
export async function DELETE(request: NextRequest) {
  const limited = await rateLimit(request, RateLimitPresets.auth);
  if (limited) {
    return NextResponse.json(
      { error: 'محاولات كثيرة جداً. يرجى الانتظار قليلاً ثم المحاولة.' },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  const authCheck = await checkAuth();
  if (!authCheck.authorized) return authCheck.response;
  const session = authCheck.session;

  const userId = (session.user as { id: string }).id;
  const body = await request.json().catch(() => null);
  const password = typeof body?.password === 'string' ? body.password : '';
  const code = typeof body?.code === 'string' ? body.code : '';

  if (!password || !code) {
    return NextResponse.json(
      { error: 'كلمة المرور ورمز المصادقة مطلوبان لتعطيل المصادقة الثنائية.' },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const user = await prisma.adminUser.findUnique({ where: { id: userId } });
  if (!user) {
    return NextResponse.json({ error: 'المستخدم غير موجود.' }, { status: 404, headers: NO_STORE_HEADERS });
  }

  const validPassword = await bcrypt.compare(password, user.password);
  if (!validPassword) {
    return NextResponse.json({ error: 'كلمة المرور غير صحيحة.' }, { status: 400, headers: NO_STORE_HEADERS });
  }

  if (!user.twoFactorSecret) {
    return NextResponse.json({ error: 'المصادقة الثنائية غير مفعّلة.' }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const verification = verifyTotpOrRecoveryCode({
    storedSecret: user.twoFactorSecret,
    storedBackupCodesJson: user.twoFactorBackupCodes,
    lastCounter: user.twoFactorLastCounter,
    inputCode: code,
    allowRecoveryCode: true,
  });
  if (!verification.valid) {
    return NextResponse.json(
      {
        error:
          verification.reason === 'replayed'
            ? 'تم استخدام هذا الرمز مسبقاً. انتظر الرمز التالي.'
            : 'رمز المصادقة أو رمز الاسترداد غير صحيح.',
      },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const changed = await prisma.adminUser.updateMany({
    where: twoFactorSnapshot(user),
    data: {
      twoFactorEnabled: false,
      twoFactorSecret: null,
      twoFactorBackupCodes: null,
      twoFactorLastCounter: null,
    },
  });
  if (changed.count !== 1) {
    return NextResponse.json({ error: 'تغيرت حالة الحساب. أعد التحقق.' }, { status: 409, headers: NO_STORE_HEADERS });
  }

  await logActivity({
    userId: user.id,
    username: user.username,
    userRole: user.role,
    action: 'DISABLE_2FA',
    description: `تم تعطيل المصادقة الثنائية للحساب: ${user.username}`,
    module: 'security',
    status: 'success',
    request,
  }).catch(() => {});

  return NextResponse.json(
    { success: true, message: 'تم تعطيل المصادقة الثنائية لحسابك.' },
    { headers: NO_STORE_HEADERS },
  );
}
