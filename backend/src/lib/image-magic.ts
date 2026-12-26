/**
 * Magic-byte image signature verification & safe URL validation helpers
 * following OWASP File Upload & XSS Prevention Cheat Sheets.
 */

export type DetectedImageFormat = 'png' | 'jpg' | 'gif' | 'webp' | 'avif' | 'svg' | null;

/**
 * Inspects actual file header bytes instead of trusting client-provided Content-Type.
 */
export function detectImageMagic(buf: Buffer): DetectedImageFormat {
  if (!buf || buf.length < 4) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }

  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpg';
  }

  // GIF: GIF87a or GIF89a
  if (buf.length >= 6) {
    const header6 = buf.subarray(0, 6).toString('ascii');
    if (header6 === 'GIF87a' || header6 === 'GIF89a') {
      return 'gif';
    }
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }

  // AVIF / HEIF ISOBMFF: ....ftypavif or ....ftypavis or ....ftypmif1
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1' || brand === 'msf1') {
      return 'avif';
    }
  }

  // SVG: XML/SVG text starting with <svg or <?xml ... <svg
  const head = buf.subarray(0, Math.min(buf.length, 512)).toString('utf8').trimStart();
  if (/^(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+svg[^>]*>\s*)?<svg[\s>]/i.test(head)) {
    return 'svg';
  }

  return null;
}

/**
 * Checks whether an SVG contains active/dangerous elements or event handlers.
 * Defense-in-depth alongside CSP sandbox headers on serving routes.
 */
export function hasDangerousSvgContent(svgText: string): boolean {
  const dangerousPatterns = [
    /<\s*script\b/i,
    /<\s*foreignObject\b/i,
    /<\s*iframe\b/i,
    /<\s*embed\b/i,
    /<\s*object\b/i,
    /<\s*animate\b/i,
    /<\s*set\b/i,
    /\son[a-z]+\s*=/i,
    /(?:xlink:)?href\s*=\s*["']?\s*(?:javascript|vbscript|data\s*:\s*text\/html)/i,
  ];
  return dangerousPatterns.some((re) => re.test(svgText));
}

/**
 * Validates a safe http(s) or relative same-origin URL (blocks javascript:, data:, //evil.com).
 */
export function isSafeHttpOrRelativeUrl(input: string): boolean {
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return false;

  if (trimmed.startsWith('/')) {
    // Reject protocol-relative //evil.com and backslash tricks
    return !trimmed.startsWith('//') && !trimmed.includes('\\');
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * Strict IPv4 validation (each octet 0..255, no leading-zero tricks).
 */
export function isValidIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    if (p.length > 1 && p.startsWith('0')) return false;
    const n = Number(p);
    return n >= 0 && n <= 255;
  });
}

/**
 * Strict IPv4 CIDR validation (IPv4 + prefix 0..32).
 */
export function isValidIpv4Cidr(cidr: string): boolean {
  const parts = cidr.split('/');
  if (parts.length !== 2) return false;
  const [ip, prefixStr] = parts;
  if (!isValidIpv4(ip)) return false;
  if (!/^\d{1,2}$/.test(prefixStr)) return false;
  if (prefixStr.length > 1 && prefixStr.startsWith('0')) return false;
  const prefix = Number(prefixStr);
  return prefix >= 0 && prefix <= 32;
}
