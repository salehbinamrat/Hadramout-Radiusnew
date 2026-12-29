import { radiusServerAddress } from './radius-endpoint.ts';
import { connect } from 'node:tls';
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

type GatewayCertificate = {
  certificateStatus: 'verified' | 'rejected' | 'unavailable' | 'file_only';
  certificateDays: number | null;
};

// Check the certificate Nginx actually serves, including after renewal. Never
// resolve a user-supplied destination or grant the worker access to private keys.
export function localGatewayCertificate(host: string, port = 443): Promise<GatewayCertificate> {
  return new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port, servername: host, rejectUnauthorized: true });
    let settled = false;
    const finish = (certificateStatus: GatewayCertificate['certificateStatus'], certificateDays: number | null = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      socket.destroy();
      resolve({ certificateStatus, certificateDays });
    };
    const deadline = setTimeout(() => finish('unavailable'), 1500);
    socket.once('secureConnect', () => {
      const expiry = Date.parse(socket.getPeerCertificate()?.valid_to);
      const days = Math.floor((expiry - Date.now()) / 86400000);
      if (!socket.authorized || !Number.isFinite(days) || days < 0) return finish('rejected');
      finish('verified', days);
    });
    socket.once('error', (err: NodeJS.ErrnoException) => {
      finish(/CERT|ISSUER|SELF_SIGNED|UNABLE_TO_VERIFY/.test(err.code ?? '') ? 'rejected' : 'unavailable');
    });
    socket.once('close', () => finish('unavailable'));
  });
}

export function awsHostNeedsReview(host: Awaited<ReturnType<typeof hostReadiness>> | undefined) {
  return host?.mode === 'aws' && (!host.publicWeb || !host.publicApi || !host.radiusBound || !host.vaultReady ||
    host.certificateStatus !== 'verified' || host.certificateDays == null || host.certificateDays < 21);
}

export async function hostReadiness(env = process.env, probe = localGatewayCertificate) {
  const mode = env.RADIUSPLUS_DEPLOYMENT_MODE==='AWS_ONLY'?'aws':env.RADIUSPLUS_DEPLOYMENT_MODE;
  const host = publicHost(env.NEXTAUTH_URL);
  const api = env.NEXT_PUBLIC_API_URL?.trim();
  const sameOrigin = !api || (api.startsWith('/') && !/^\/[\\/]/.test(api) && !/[\s\\]/.test(api));
  const publicApi = sameOrigin ? !!host : !!publicHost(api);
  let certificateDays: number | null = null;
  let certificateStatus: GatewayCertificate['certificateStatus'] = 'unavailable';
  if (host && mode === 'aws') {
    ({ certificateDays, certificateStatus } = await probe(host));
  } else if (host) {
    try {
      const cert = new X509Certificate(await readFile('/etc/letsencrypt/live/'+host+'/cert.pem'));
      if (cert.checkHost(host) && Date.parse(cert.validFrom) <= Date.now())
        certificateDays = Math.floor((Date.parse(cert.validTo)-Date.now()) / 86400000);
      if (certificateDays != null) certificateStatus = 'file_only';
    } catch { /* Proxies and restricted certificates require external verification. */ }
  }
  const networks = networkInterfaces();
  const interfaces = Object.values(networks).filter(rows => rows?.some(row => !row.internal)).length;
  const radiusBound = mode === 'aws' ? Boolean(radiusServerAddress(env, networks)) : null;
  const vaultReady = (env.SECRETS_ENCRYPTION_KEY?.trim().length ?? 0) >= 16;
  let localDatabase = false;
  try {
    const database = new URL(env.DATABASE_URL ?? '');
    localDatabase = database.protocol === 'mysql:' && ['127.0.0.1','localhost','[::1]'].includes(database.hostname);
  } catch { /* A split DB topology needs separate review. */ }
  return { radiusBound, vaultReady, localDatabase, mode: mode==='aws' || mode==='hybrid' || mode==='gateway' || mode==='local' ? mode : 'unspecified',
    publicWeb:!!host, publicApi, certificateStatus, certificateDays, interfaces };
}
