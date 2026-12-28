import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, lstat, readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { REQUEST_COMMAND } from './update-readiness.ts'
import { updateStorage } from './update-storage.ts'

// Listing a single sudo rule does not run the helper or start a transaction.
export async function requestPermission() {
  try {
    const file = await lstat(REQUEST_COMMAND)
    if (!file.isFile() || file.uid !== 0 || (file.mode & 0o022) !== 0) return false
    await access(REQUEST_COMMAND, constants.X_OK)
    if (process.getuid?.() !== 0) {
      await promisify(execFile)('/usr/bin/sudo', ['-n', '-l', '--', REQUEST_COMMAND], {
        timeout: 3000, maxBuffer: 8192, env: { NODE_ENV: process.env.NODE_ENV, PATH: '/usr/bin:/bin', LC_ALL: 'C' },
      })
    }
    return true
  } catch { return false }
}

type HostChecks = {
  source: boolean; build: boolean; supervisor: boolean; publisher: boolean; recovery: boolean; space: boolean
}

export function panelPrerequisites(host: HostChecks, storage: ReturnType<typeof updateStorage>,
  request: boolean, accounting: boolean, sameOrigin: boolean) {
  const checks = {
    ...host, request, accounting, sameOrigin,
    measurement: storage?.requiredMiB != null,
    space: storage?.enough === true,
  }
  return { storage, checks, ready: Object.values(checks).every(value => value === true) }
}

// Only expose fixed checks. Fail closed on truncation, a different checkout,
// repeated fields, non-zero exit or an old supervisor without this subcommand.
export function hostEvidence(output: string, commit: string, succeeded: boolean) {
  const entries = new Map<string, string>()
  for (const line of output.trim().split('\n')) {
    const match = /^([a-zA-Z0-9_]+)=([a-zA-Z0-9_.]+)$/.exec(line)
    if (!match || entries.has(match[1])) { entries.clear(); break }
    entries.set(match[1], match[2])
  }
  const pass = (...names: string[]) => names.every(name => entries.get(name) === 'PASS')
  return {
    services: pass('PM2_UNIT','SERVICE_mariadb','SERVICE_nginx','SERVICE_freeradius','SERVICE_redis','RADIUS_CONFIG','NGINX_CONFIG'),
    liveBuild: /^[0-9a-f]{40}$/.test(commit) && entries.get('INSTALLED_COMMIT') === commit &&
      pass('APPROVED_ORIGIN','CLEAN_SOURCE','HTTP_PROXY','HTTP_FRONTEND'),
    backupHost: pass('INSTALL_LAYOUT','DATABASE_SOCKET','DATABASE_LAYOUT','DISK_SPACE','RECOVERY_PENDING','UPDATE_IDLE','LEGACY_UPDATE_IDLE'),
    preflight: succeeded && entries.get('RESULT') === 'PRECHECK_ONLY' && entries.get('REPORT_VERSION') === '2' &&
      !Array.from(entries.values()).includes('HOLD'),
  }
}

export async function inspectUpdateHost(commit: string, enabled: boolean) {
  const denied = { ...hostEvidence('',commit,false), publisherPin: null }
  if (!enabled) return denied
  const options = { timeout: 20000, maxBuffer: 16384, env: { NODE_ENV: process.env.NODE_ENV, PATH: '/usr/bin:/bin', LC_ALL: 'C' } }
  try {
    const key = await readFile('/etc/hadramout-update/publisher.pem')
    const publisherPin = createHash('sha256').update(key).digest('hex')
    return await new Promise<{publisherPin:string} & ReturnType<typeof hostEvidence>>(resolve => {
      execFile('/usr/bin/sudo', ['-n','--',REQUEST_COMMAND,'--preflight'],options,(err,out) =>
        resolve({publisherPin,...hostEvidence(out,commit,!err)}))
    })
  } catch { return denied }
}
