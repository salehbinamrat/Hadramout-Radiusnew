import 'server-only';
import crypto from 'node:crypto';
import { TOTP, Secret } from 'otpauth';
import {
  encryptSecretIfConfigured,
  decryptSecret,
} from '@/server/crypto/secret-vault';

const TOTP_PERIOD_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW = 1;
const SETUP_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RECOVERY_CODE_COUNT = 10;

interface StoredBackupCode {
  s: string; // random salt (hex)
  h: string; // sha256(salt + ':' + normalizedCode) hex
}

function getSetupSigningKey(): Buffer {
  const raw =
    (process.env.SECRETS_ENCRYPTION_KEY || '').trim() ||
    (process.env.NEXTAUTH_SECRET || '').trim() ||
    'hadramout-2fa-dev-setup-key';
  return crypto.createHash('sha256').update(`2fa-setup:${raw}`).digest();
}

/**
 * Encrypts a TOTP base32 secret at rest using the project AES-256-GCM secret vault.
 * Backward-compatible: legacy plaintext base32 secrets still decrypt transparently.
 */
export function encryptTwoFactorSecret(base32Secret: string): string {
  return encryptSecretIfConfigured(base32Secret) ?? base32Secret;
}

export function decryptTwoFactorSecret(stored: string): string {
  return decryptSecret(stored);
}

/**
 * Generates a new random TOTP secret and a signed, short-lived setup token
 * bound to `userId` so `POST /api/admin/profile/2fa` cannot be tricked into
 * accepting an attacker-chosen secret.
 */
export function createTwoFactorSetupChallenge(userId: string): {
  secret: Secret;
  base32: string;
  setupToken: string;
} {
  const secret = new Secret({ size: 20 });
  const base32 = secret.base32;
  const payload = JSON.stringify({
    u: userId,
    s: base32,
    exp: Date.now() + SETUP_TOKEN_TTL_MS,
  });
  const payloadB64 = Buffer.from(payload, 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSetupSigningKey())
    .update(payloadB64)
    .digest('base64url');
  return {
    secret,
    base32,
    setupToken: `${payloadB64}.${sig}`,
  };
}

/**
 * Verifies a signed setupToken for `userId` and extracts the server-issued base32 secret.
 */
export function verifyTwoFactorSetupToken(
  userId: string,
  setupToken: string,
): string | null {
  if (typeof setupToken !== 'string' || !setupToken.includes('.')) return null;
  const [payloadB64, sig] = setupToken.split('.');
  if (!payloadB64 || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getSetupSigningKey())
    .update(payloadB64)
    .digest('base64url');

  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8'),
    ) as { u?: string; s?: string; exp?: number };
    if (
      parsed.u !== userId ||
      typeof parsed.s !== 'string' ||
      !parsed.s ||
      typeof parsed.exp !== 'number' ||
      parsed.exp < Date.now()
    ) {
      return null;
    }
    return parsed.s;
  } catch {
    return null;
  }
}

function normalizeRecoveryCode(code: string): string {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashRecoveryCode(normalized: string, saltHex: string): string {
  return crypto
    .createHash('sha256')
    .update(`${saltHex}:${normalized}`)
    .digest('hex');
}

/**
 * Generates `RECOVERY_CODE_COUNT` one-time recovery codes (formatted `XXXX-XXXX`)
 * and their salted SHA-256 JSON representation for database storage.
 */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): {
  plainCodes: string[];
  hashedJson: string;
} {
  // Crockford-like unambiguous alphabet (no 0/O/1/I/L)
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const plainCodes: string[] = [];
  const hashed: StoredBackupCode[] = [];

  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(8);
    let raw = '';
    for (let j = 0; j < 8; j++) {
      raw += alphabet[bytes[j] % alphabet.length];
    }
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}`;
    plainCodes.push(formatted);

    const salt = crypto.randomBytes(16).toString('hex');
    hashed.push({
      s: salt,
      h: hashRecoveryCode(raw, salt),
    });
  }

  return {
    plainCodes,
    hashedJson: JSON.stringify(hashed),
  };
}

export function countRemainingRecoveryCodes(
  storedJson: string | null | undefined,
): number {
  if (!storedJson) return 0;
  try {
    const parsed = JSON.parse(storedJson);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

export interface Verify2faResult {
  valid: boolean;
  method?: 'totp' | 'backup_code';
  reason?: 'invalid' | 'replayed';
  newLastCounter?: bigint;
  updatedBackupCodesJson?: string;
  remainingBackupCodes?: number;
}

/**
 * Verifies a 6-digit TOTP code (with replay protection via `lastCounter`)
 * OR consumes a single-use recovery code (`XXXX-XXXX`).
 */
export function verifyTotpOrRecoveryCode(params: {
  storedSecret: string;
  storedBackupCodesJson?: string | null;
  lastCounter?: bigint | null;
  inputCode: string;
  allowRecoveryCode?: boolean;
}): Verify2faResult {
  const {
    storedSecret,
    storedBackupCodesJson,
    lastCounter,
    inputCode,
    allowRecoveryCode = true,
  } = params;

  const trimmed = inputCode.trim();
  const digitsOnly = trimmed.replace(/\s+/g, '');

  // 1. Try 6-digit TOTP first
  if (/^\d{6}$/.test(digitsOnly)) {
    const plainSecret = decryptTwoFactorSecret(storedSecret);
    const totp = new TOTP({
      secret: plainSecret,
      algorithm: 'SHA1',
      digits: TOTP_DIGITS,
      period: TOTP_PERIOD_SECONDS,
    });
    const nowMs = Date.now();
    const delta = totp.validate({
      token: digitsOnly,
      timestamp: nowMs,
      window: TOTP_WINDOW,
    });
    if (delta !== null) {
      const currentStep = Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
      const matchedStep = BigInt(currentStep + delta);
      if (lastCounter !== null && lastCounter !== undefined && matchedStep <= lastCounter) {
        return { valid: false, reason: 'replayed' };
      }
      return {
        valid: true,
        method: 'totp',
        newLastCounter: matchedStep,
      };
    }
  }

  // 2. Try one-time recovery code (8 alphanumeric chars, optional hyphen/spaces)
  if (allowRecoveryCode && storedBackupCodesJson) {
    const normalized = normalizeRecoveryCode(trimmed);
    if (normalized.length === 8) {
      try {
        const list = JSON.parse(storedBackupCodesJson) as StoredBackupCode[];
        if (Array.isArray(list) && list.length > 0) {
          let matchedIdx = -1;
          for (let i = 0; i < list.length; i++) {
            const entry = list[i];
            if (!entry?.s || !entry?.h) continue;
            const candidate = hashRecoveryCode(normalized, entry.s);
            const a = Buffer.from(candidate, 'hex');
            const b = Buffer.from(entry.h, 'hex');
            if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
              matchedIdx = i;
              break;
            }
          }
          if (matchedIdx !== -1) {
            const remaining = list.filter((_, idx) => idx !== matchedIdx);
            return {
              valid: true,
              method: 'backup_code',
              updatedBackupCodesJson: JSON.stringify(remaining),
              remainingBackupCodes: remaining.length,
            };
          }
        }
      } catch {
        // Malformed JSON — fail closed
      }
    }
  }

  return { valid: false, reason: 'invalid' };
}
