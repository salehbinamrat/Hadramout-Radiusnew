import 'server-only';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createLogger } from '@/server/logger';

const log = createLogger('remote-site-helper');

export const REMOTE_SITE_HELPER_PATH = '/usr/local/sbin/hadramout-remote-site';
const HELPER_TIMEOUT_MS = 20_000;

let activeMutationLock = false;

export interface HelperResponse {
  ok: boolean;
  action?: string;
  error?: string;
  code?: string;
  [key: string]: unknown;
}

export function isRemoteSiteHelperInstalled(): boolean {
  return existsSync(REMOTE_SITE_HELPER_PATH);
}

/**
 * Invokes the narrowly privileged local Dell helper via `sudo -n -- /usr/local/sbin/hadramout-remote-site`
 * passing a JSON payload strictly on stdin (zero CLI arguments, zero shell interpolation).
 */
export async function invokeRemoteSiteHelper(
  payload: Record<string, unknown>,
  isMutation = false,
): Promise<HelperResponse> {
  if (!isRemoteSiteHelperInstalled()) {
    return {
      ok: false,
      code: 'HELPER_NOT_INSTALLED',
      error: 'أداة خادم Dell المحلية (/usr/local/sbin/hadramout-remote-site) غير مثبّتة بعد. ثبّتها مرة واحدة عبر install-remote-site-helper.sh.',
    };
  }

  if (isMutation) {
    if (activeMutationLock) {
      return {
        ok: false,
        code: 'LOCK_BUSY',
        error: 'توجد عملية تعديل أخرى قيد التنفيذ على خادم Dell. انتظر اكتمالها ثم أعد المحاولة.',
      };
    }
    activeMutationLock = true;
  }

  try {
    return await new Promise<HelperResponse>((resolve) => {
      const proc = spawn('/usr/bin/sudo', ['-n', '--', REMOTE_SITE_HELPER_PATH], {
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: HELPER_TIMEOUT_MS,
      });

      let stdout = '';
      let stderr = '';

      proc.stdout.setEncoding('utf8');
      proc.stderr.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        if (stdout.length < 65536) stdout += chunk;
      });
      proc.stderr.on('data', (chunk: string) => {
        if (stderr.length < 8192) stderr += chunk;
      });

      proc.once('error', (err) => {
        log.error({ action: payload.action, err: err.message }, 'Failed to spawn remote-site helper');
        resolve({
          ok: false,
          code: 'SPAWN_ERROR',
          error: 'تعذّر تشغيل أداة إدارة المواقع المحلية على خادم Dell.',
        });
      });

      proc.once('close', (code, signal) => {
        if (signal === 'SIGTERM' && proc.killed) { resolve({ok:false,code:'HELPER_TIMEOUT'}); return; }
        try {
          const parsed = JSON.parse(stdout.trim()) as HelperResponse;
          resolve(parsed);
        } catch {
          log.warn({ action: payload.action, exitCode: code }, 'Non-JSON response from remote-site helper');
          resolve({
            ok: false,
            code: code === 2 ? 'LOCK_BUSY' : 'HELPER_ERROR',
            error:
              code === 2
                ? 'هناك عملية أخرى قيد التنفيذ على خادم Dell.'
                : 'فشل تنفيذ العملية المحلية على خادم Dell. تحقّق من صلاحيات sudoers وواجهة WireGuard.',
          });
        }
      });

      proc.stdin.once('error', () => {
        /* handled by close */
      });
      proc.stdin.end(JSON.stringify(payload));
    });
  } finally {
    if (isMutation) {
      activeMutationLock = false;
    }
  }
}
