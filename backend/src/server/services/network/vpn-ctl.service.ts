import 'server-only';
import { spawn } from 'node:child_process';
import { access, constants } from 'node:fs/promises';

const HELPER_PATH = '/usr/local/sbin/hadramout-vpn-ctl';

export interface VpnCtlResult<T = Record<string, unknown>> {
  ok: boolean;
  data?: T;
  error?: string;
}

export async function isVpnCtlAvailable(): Promise<boolean> {
  try {
    await access(HELPER_PATH, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function runVpnCtl<T = Record<string, unknown>>(
  payload: Record<string, unknown>,
  timeoutMs = 30_000,
): Promise<VpnCtlResult<T>> {
  return new Promise((resolve) => {
    const child = spawn('/usr/bin/sudo', ['-n', '--', HELPER_PATH], {
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: timeoutMs,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    const done = (res: VpnCtlResult<T>) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      done({ ok: false, error: err.message || 'تعذر تشغيل أداة إدارة VPN المقيدة.' });
    });
    child.stdin.on('error', () => {
      /* handled by close */
    });

    try {
      child.stdin.end(JSON.stringify(payload));
    } catch {
      done({ ok: false, error: 'تعذر إرسال أوامر التهيئة إلى أداة VPN.' });
      return;
    }

    child.on('close', (code) => {
      const trimmed = stdout.trim();
      if (trimmed) {
        try {
          const parsed = JSON.parse(trimmed) as VpnCtlResult<T>;
          if (typeof parsed.ok === 'boolean') {
            done(parsed);
            return;
          }
        } catch {
          /* fall through */
        }
      }
      if (code === 0) {
        done({ ok: true, data: {} as T });
        return;
      }
      const errMsg = stderr.trim().includes('a password is required')
        ? 'أداة hadramout-vpn-ctl غير مفعّلة في sudoers. شغّل install-vpn-helper.sh مرة واحدة كـ root.'
        : (stderr.trim() || `فشل تنفيذ أداة VPN (code ${code ?? 'unknown'})`);
      done({ ok: false, error: errMsg });
    });
  });
}
