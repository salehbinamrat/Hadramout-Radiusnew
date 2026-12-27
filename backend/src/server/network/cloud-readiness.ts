import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

// Only names from the server configuration, never request URLs or remote probes.
export function publicHost(value: string | undefined) {
  try {
    const url = new URL(value ?? '');
    const host = url.hostname;
    if (url.protocol !== 'https:' || url.username || url.password || isIP(host) ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
        /(?:^|\.)(localhost|local|internal|home|lan|invalid|test|example)$/.test(host)) return null;
    return host;
  } catch { return null; }
}

export async function hostReadiness(env = process.env) {
  const mode = env.RADIUSPLUS_DEPLOYMENT_MODE;
  const host = publicHost(env.NEXTAUTH_URL);
  const api = env.NEXT_PUBLIC_API_URL?.trim();
  const sameOrigin = !api || (api.startsWith('/') && !/^\/[\\/]/.test(api));
  const publicApi = sameOrigin ? !!host : !!publicHost(api);
  let certificateDays: number | null = null;
  if (host) {
    try {
      const cert = new X509Certificate(await readFile('/etc/letsencrypt/live/'+host+'/cert.pem'));
      if (cert.checkHost(host) && Date.parse(cert.validFrom) <= Date.now())
        certificateDays = Math.floor((Date.parse(cert.validTo)-Date.now()) / 86400000);
    } catch { /* Proxies and restricted certificates require external verification. */ }
  }
  const interfaces = Object.values(networkInterfaces()).filter(rows => rows?.some(row => !row.internal)).length;
  return { mode: mode==='aws' || mode==='hybrid' || mode==='gateway' ? mode : 'unspecified',
    publicWeb:!!host, publicApi, certificateDays, interfaces };
}
