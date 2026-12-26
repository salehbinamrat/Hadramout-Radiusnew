import { randomBytes, randomInt, randomUUID } from 'node:crypto';

const DEFAULT_ALPHANUM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const DEFAULT_LOWER_ALPHANUM = 'abcdefghijklmnopqrstuvwxyz0123456789';

/**
 * Cryptographically secure random string from a custom alphabet (NIST SP 800-90A / CWE-338).
 */
export function secureRandomString(length: number, alphabet: string = DEFAULT_ALPHANUM): string {
  if (!Number.isInteger(length) || length <= 0) {
    throw new RangeError('length must be a positive integer');
  }
  if (!alphabet || alphabet.length < 2) {
    throw new RangeError('alphabet must contain at least 2 characters');
  }
  let out = '';
  for (let i = 0; i < length; i++) {
    out += alphabet[randomInt(0, alphabet.length)];
  }
  return out;
}

/**
 * Cryptographically secure lowercase alphanumeric suffix (base36-like).
 */
export function secureRandomAlphaNum(length: number = 8): string {
  return secureRandomString(length, DEFAULT_LOWER_ALPHANUM);
}

/**
 * Cryptographically secure random password.
 */
export function secureRandomPassword(length: number = 16, alphabet: string = DEFAULT_ALPHANUM): string {
  return secureRandomString(length, alphabet);
}

/**
 * Cryptographically secure random numeric string of exact length (zero-padded).
 */
export function secureRandomDigits(length: number): string {
  if (!Number.isInteger(length) || length <= 0) {
    throw new RangeError('length must be a positive integer');
  }
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String(randomInt(0, 10));
  }
  return out;
}

/**
 * Cryptographically secure integer in [min, maxExclusive).
 */
export function secureRandomInt(min: number, maxExclusive: number): number {
  return randomInt(min, maxExclusive);
}

/**
 * Cryptographically secure record/entity identifier.
 */
export function secureRandomId(prefix?: string): string {
  const token = randomBytes(9).toString('hex');
  return prefix ? `${prefix}_${Date.now()}_${token}` : randomUUID().replace(/-/g, '').slice(0, 16);
}

/**
 * Cryptographically secure hex token.
 */
export function secureRandomHex(bytes: number = 8): string {
  return randomBytes(bytes).toString('hex');
}
