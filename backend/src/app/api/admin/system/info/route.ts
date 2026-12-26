import { NextResponse } from 'next/server';
import { requirePermission } from '@/server/middleware/api-auth';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { discoveryGitEnv } from '@/server/update-readiness';
import { getAppDir, getAppVersion, getReleaseMetadata } from '@/server/app-version';
import { panelOffer } from '@/server/panel-offer';
import { readServerUpdateStatus } from '@/server/server-update';
import { isSuperAdmin } from '@/server/auth/permissions';

export const dynamic = 'force-dynamic';

const exec = promisify(execFile);
async function git(args: string[], appDir: string) {
  try {
    return (await exec('git',args,{cwd:appDir,timeout:5000,env:discoveryGitEnv(process.env)})).stdout.trim();
  } catch {
    return 'unknown';
  }
}

let gitMetaCache: { dir: string; expiresAt: number; value: { log: string; gitBranch: string; totalCommits: string } } | null = null;
async function getCachedGitMeta(appDir: string) {
  const now = Date.now();
  if (gitMetaCache && gitMetaCache.dir === appDir && gitMetaCache.expiresAt > now) {
    return gitMetaCache.value;
  }
  const [log, gitBranch, totalCommits] = await Promise.all([
    git(['log','-1','--format=%H%x00%ci%x00%s'],appDir),
    git(['rev-parse','--abbrev-ref','HEAD'],appDir),
    git(['rev-list','--count','HEAD'],appDir),
  ]);
  const value = { log, gitBranch, totalCommits };
  gitMetaCache = { dir: appDir, expiresAt: now + 30_000, value };
  return value;
}

export async function GET(req: Request) {
  const authCheck = await requirePermission('settings.view');
  if (!authCheck.authorized) return authCheck.response;
  const session = authCheck.session;
  if (session.user.role !== 'SUPER_ADMIN' || !(await isSuperAdmin(authCheck.userId))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const appDir = getAppDir();

  const appVersion = getAppVersion(appDir);
  const releaseMeta = getReleaseMetadata(appDir);

  const [gitMeta, update] = await Promise.all([
    getCachedGitMeta(appDir),
    panelOffer(req),
  ]);
  const { log, gitBranch, totalCommits } = gitMeta;
  const [localCommit,commitDate='unknown',commitMsg='unknown'] = log.split('\0');
  const shortCommit = localCommit !== 'unknown' ? localCommit.slice(0,7) : 'unknown';

  // Auto-version: package.json version + commit count as build suffix
  // e.g. "2.35.0" + 1500 total commits => "2.35.0+1500"
  const autoVersion = totalCommits !== 'unknown'
    ? `${appVersion}+${totalCommits}`
    : appVersion;

  const status = readServerUpdateStatus();
  const { remoteCommit, hasUpdate, behindCount } = update;
  const updateRunning = status.phase === 'running';
  const logExists = status.phase !== 'idle';

  return NextResponse.json({
    version:       autoVersion,
    baseVersion:   appVersion,
    releaseTag:    releaseMeta.releaseTag,
    release:       releaseMeta,
    commit:        shortCommit,
    commitFull:    localCommit,
    commitDate,
    commitMessage: commitMsg,
    gitBranch,
    totalCommits:  totalCommits !== 'unknown' ? parseInt(totalCommits) : 0,
    behindCount,
    remoteCommit:  remoteCommit !== 'unknown' ? remoteCommit.slice(0, 7) : 'unknown',
    hasUpdate,
    remoteCommitFull: remoteCommit,
    updateReady: update.ready,
    updateReason: update.reason,
    updateRunning,
    logExists,
    nodeVersion:   process.version,
    platform:      process.platform,
    uptime:        Math.floor(process.uptime()),
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}
