import 'server-only';

export function maskApiKey(key: string | null | undefined): string {
  if (!key) return '';
  if (key === 'internal') return 'internal';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}••••••${key.slice(-4)}`;
}

export function validateProviderApiUrl(type: string, rawUrl: string): string {
  const url = rawUrl.trim();
  if (type === 'baileys' && (url === 'internal' || !url)) return 'internal';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('رابط API غير صالح.');
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) {
    throw new Error('يجب أن يبدأ رابط المزوّد بـ https:// (أو http://localhost للخدمات المحلية فقط).');
  }
  if (host === '169.254.169.254' || host.endsWith('.internal')) {
    throw new Error('عنوان المزوّد غير مسموح به أمنياً (SSRF).');
  }
  return url;
}
