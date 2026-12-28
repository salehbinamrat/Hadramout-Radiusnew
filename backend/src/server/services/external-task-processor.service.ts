import 'server-only';
import { getErrorMessage } from '@/lib/error-utils';
import { logInfo, logError } from '@/server/logger';
import { prisma } from '@/server/db/client';
import { claimTask, deferPaymentNotice, getDueTasks, markTaskSuccess, markTaskFailed, markTaskForReview, recoverStaleDeviceClaims, recoverStalePaymentClaims } from './external-task.service';

import { subscriberRouterEvidence, hasServicePromise, serviceInvoiceTypes } from './radius/access-policy';
import { disconnectSessions, sessionFields } from './radius/verified-disconnect';

type ClaimedTask = NonNullable<Awaited<ReturnType<typeof claimTask>>>;
class ReviewRequired extends Error {}

const TASK_BATCH_SIZE = 5;
const MAX_TASKS_PER_RUN = 20;

/**
 * Process a batch of external tasks.
 * Called by cron job or manual trigger.
 */
export async function processExternalTasks(): Promise<{
  processed: number;
  succeeded: number;
  failed: number;
  errors: string[];
}> {
  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  const errors: string[] = [];
  const maxPerRun = MAX_TASKS_PER_RUN;
  await recoverStalePaymentClaims();
  await recoverStaleDeviceClaims();

  for (let i = 0; i < maxPerRun; i += TASK_BATCH_SIZE) {
    const batchSize = Math.min(TASK_BATCH_SIZE, maxPerRun - i);

    // Give workers distinct candidates; competing cron processes still
    // have to win the conditional claim for each individual row.
    // Reserve the first batch for restorations so a notification backlog
    // cannot put newly paid customers at the end of the delivery queue.
    const priority = i === 0 ? await getDueTasks(batchSize, true) : [];
    const candidates = priority.length ? priority : await getDueTasks(batchSize);
    if (!candidates.length) break;
    const batchResults = await Promise.allSettled(candidates.map(task => processSingleTask(task.id)));

    for (const result of batchResults) {
      if (result.status === 'fulfilled') {
        if (result.value === 'success') {
          processed++;
          succeeded++;
        } else if (result.value === 'failed') {
          processed++;
          failed++;
        }
        // 'no_task' = no more tasks to process
      } else {
        processed++;
        failed++;
        errors.push('EXTERNAL_TASK_UNAVAILABLE');
      }
    }

    // If all tasks in this batch were 'no_task', stop early
    const noTaskCount = batchResults.filter(
      r => r.status === 'fulfilled' && r.value === 'no_task'
    ).length;
    if (!priority.length && noTaskCount === candidates.length) break;
  }

  return { processed, succeeded, failed, errors };
}

/**
 * Claim and process a single task.
 * A deferred notification waits for activation without consuming retries.
 */
export async function processSingleTask(id: string): Promise<'success' | 'failed' | 'no_task' | 'deferred'> {
  const task = await claimTask(prisma, id);
  if (!task) return 'no_task';
  let deliveredWelcome = false;

  try {
    const result = await executeTask(task);
    if (result === null) {
      if (!await deferPaymentNotice(task.id, task.claimAt)) throw new Error('Payment claim changed');
      return 'deferred';
    }
    deliveredWelcome = result === 'NOTICE_SENT' && (task.operation === 'send_wa' || task.operation === 'send_email');
    if (!await markTaskSuccess(task.id, task.claimAt, result)) throw new Error('External task claim no longer owned');
    logInfo(`[ExternalTask] ✅ ${task.operation} for ${task.entityType}:${task.entityId} — ${result}`);
    return 'success';
  } catch (error: unknown) {
    if (deliveredWelcome) {
      // Completion may have committed despite the lost response. This CAS
      // cannot overwrite a success or another worker's claim.
      await markTaskForReview(task.id, task.claimAt, 'NOTICE_UNCONFIRMED');
      return 'failed';
    }
    if (error instanceof ReviewRequired && task.entityType === 'pppoe_user') {
      await markTaskForReview(task.id, task.claimAt, getErrorMessage(error));
      return 'failed';
    }
    // Never persist provider responses, contact details or credentials.
    const errorMsg = task.operation.startsWith('payment_')
      ? (/^PAYMENT_[A-Z_]+$/.test(getErrorMessage(error)) ? getErrorMessage(error) : 'PAYMENT_TASK_FAILED')
      : 'EXTERNAL_TASK_UNCONFIRMED';
    await markTaskFailed(task.id, task.claimAt, errorMsg);
    logError(`[ExternalTask] ❌ ${task.operation} for ${task.entityType}:${task.entityId} — ${errorMsg}`);
    return 'failed';
  }
}

/**
 * Execute a single task based on its operation type.
 * Delivery to a provider without an idempotency key is at least once:
 * recovery after a crash between delivery and acknowledgement may repeat it.
 */
async function executeTask(task: ClaimedTask): Promise<string | null> {
  if (task.operation.startsWith('payment_')) {
    const { executePaymentTask } = await import('../finance/payment-tasks');
    return executePaymentTask(task);
  }
  if (task.entityType !== 'pppoe_user' || !task.payload) throw new ReviewRequired('INVALID_TASK_TARGET');
  await verifyAuthority(task);
  if (task.operation === 'reload_radius') {
    const { reloadFreeRadius } = await import('./radius/freeradius.service');
    if (!await ownsClaim(task)) throw new ReviewRequired('CLAIM_CHANGED');
    await reloadFreeRadius();
    return 'RADIUS_RELOAD_REQUEST_PROCESSED';
  }
  switch (task.operation) {
    case 'sync_radius':
    case 'sync_mikrotik_create':
    case 'sync_mikrotik_update':
    case 'sync_mikrotik_delete':
    case 'sync_mikrotik_hotspot_create':
    case 'sync_mikrotik_hotspot_update':
    case 'sync_mikrotik_hotspot_delete':
    case 'sync_mikrotik_arp_create':
    case 'sync_mikrotik_arp_update':
    case 'sync_mikrotik_arp_delete':
      return executeDeviceSync(task);
    case 'coa_disconnect':
      return executeCoaDisconnect(task);
    case 'send_wa':
    case 'send_email':
      return executeWelcome(task);
    default:
      throw new ReviewRequired('UNKNOWN_TASK_OPERATION');
  }
}

// Re-read grants on every attempt and at the dispatch boundary. A saved scope
// is only a constraint and never a grant. Automated access transitions have
// their own revision/ownership checks and do not originate from an admin.
async function verifyAuthority(task: ClaimedTask) {
  const auth = task.payload.authority;
  // Both producers of welcome messages bind their operator, action and
  // recipient. A missing binding cannot be treated as a scheduled system job.
  if (task.operation === 'send_email' || task.operation === 'send_wa') {
    const verb = auth?.permission === 'customers.create' ? 'create' :
      auth?.permission === 'customers.edit' ? 'approve' : null;
    const channel = task.operation === 'send_email' ? 'email_' : '';
    if (!verb || auth.targets?.length !== 1 ||
        task.payload.idempotencyKey !== `${verb}_user_${channel}${task.entityId}`) {
      throw new ReviewRequired('NOTICE_AUTHORITY_INVALID');
    }
  }
  if (auth === undefined && task.operation !== 'reload_radius') return;
  const now = Date.now();
  if (!auth || typeof auth.actorId !== 'string' || !auth.actorId.trim() ||
      !['customers.edit', 'customers.create', 'customers.delete', 'customers.isolate', 'collector.promise'].includes(auth.permission) ||
      !Number.isSafeInteger(auth.issuedAt) || auth.issuedAt > now + 5000 || now - auth.issuedAt > 86400000 ||
      !Array.isArray(auth.targets) || !auth.targets.length || auth.targets.length > 2) {
    throw new ReviewRequired('AUTHORITY_INVALID_OR_EXPIRED');
  }
  const { buildOperatorScope, canAccessPppoeRecord } = await import('../auth/tenant-scope');
  const { hasPermission } = await import('../auth/permissions');
  const operator = await prisma.adminUser.findUnique({
    where: { id: auth.actorId },
    select: { id: true, role: true, isActive: true, areaId: true, collectorRouterIds: true },
  });
  if (!operator?.isActive || operator.id !== auth.actorId) throw new ReviewRequired('ACTOR_INACTIVE');
  const scope = buildOperatorScope(operator);
  // DELETE requires the global role in addition to its menu permission.
  if (auth.permission === 'customers.delete' && !scope.isGlobal) throw new ReviewRequired('GLOBAL_ROLE_REVOKED');
  for (const target of auth.targets) {
    if (!target || !canAccessPppoeRecord(scope, target)) throw new ReviewRequired('ACTOR_OUT_OF_SCOPE');
  }
  const record = await prisma.pppoeUser.findUnique({
    where: { id: task.entityId }, select: { routerId: true, areaId: true },
  });
  const expected = auth.targets.at(-1);
  if (auth.permission === 'customers.delete' ? record || task.operation !== 'coa_disconnect' :
      !record || record.routerId !== expected.routerId || record.areaId !== expected.areaId) {
    throw new ReviewRequired('AUTHORITY_TARGET_CHANGED');
  }
  // A collector may restore only this live promise on its original service
  // invoice. A paid or withdrawn promise must not dispatch a stale command.
  if (auth.permission === 'collector.promise') {
    if (operator.role !== 'COLLECTOR' || auth.targets.length !== 1 || task.payload.accessStatus !== 'active' ||
        !['sync_mikrotik_update','sync_mikrotik_hotspot_update','coa_disconnect'].includes(task.operation) ||
        typeof auth.promiseId !== 'string' || !auth.promiseId || typeof auth.invoiceId !== 'string' || !auth.invoiceId ||
        (task.operation === 'coa_disconnect' ? !task.payload.expected : !task.payload.accessRevision)) {
      throw new ReviewRequired('COLLECTOR_AUTHORITY_INVALID');
    }
    const promise = await prisma.paymentPromise.findFirst({
      where: { id: auth.promiseId, invoiceId: auth.invoiceId, pppoeUserId: task.entityId,
        createdByAdminId: operator.id, createdByRole: 'collector', status: 'active', promiseDate: { gt: new Date() } },
      select: { id: true },
    });
    if (!promise || !await prisma.invoice.findFirst({
      where: { id: auth.invoiceId, userId: task.entityId, status: { in: ['PENDING', 'OVERDUE'] },
        invoiceType: { in: [...serviceInvoiceTypes] }, paidAt: null },
      select: { id: true },
    })) throw new ReviewRequired('COLLECTOR_PROMISE_CHANGED');
    return;
  }
  if (!scope.isGlobal && !await hasPermission(operator.id, auth.permission)) throw new ReviewRequired('GRANT_REVOKED');
}

async function ownsClaim(task: ClaimedTask) {
  await verifyAuthority(task);
  return !!await prisma.externalTask.findFirst({
    where: { id: task.id, status: 'PROCESSING', lastAttemptAt: task.claimAt }, select: { id: true },
  });
}

// Only the provider's explicit success counts. "already exists" or "not found"
// in an exception could refer to a router or foreign record, not our account.
async function executeDeviceSync(task: ClaimedTask): Promise<string> {
  const { operation, entityId, payload } = task;
  const arp = operation.startsWith('sync_mikrotik_arp_');
  const hotspot = operation.startsWith('sync_mikrotik_hotspot_');
  const radius = operation === 'sync_radius';
  const action = operation.endsWith('_delete') ? 'delete' : operation.endsWith('_update') ? 'update' : 'create';
  const user = await prisma.pppoeUser.findUnique({
    where: { id: entityId },
    select: {
      id: true, username: true, password: true, routerId: true, areaId: true, updatedAt: true,
      status: true, approvalStatus: true, syncedToRadius: true, connectionType: true,
      ipAddress: true, macAddress: true, expiredAt: true, autoIsolationEnabled: true,
      profile: { select: { groupName: true, mikrotikProfileName: true, name: true } },
      router: { select: { id: true, type: true, authMode: true, isActive: true, updatedAt: true,
        ipAddress: true, nasname: true, port: true } },
    },
  });
  const router = user?.router;
  if (!user || user.id !== entityId || !router?.isActive || !user.routerId || router.id !== user.routerId ||
      router.id !== payload.routerId || (payload.areaId !== undefined && payload.areaId !== user.areaId) ||
      (payload.routerRevision === undefined ? router.updatedAt > task.createdAt :
        payload.routerRevision !== router.updatedAt.toISOString()) ||
      (user.approvalStatus !== null && user.approvalStatus !== 'approved') ||
      !['active', 'isolated', 'blocked', 'stop'].includes(user.status) ||
      user.connectionType !== (arp ? 'STATIC_IP' : hotspot ? 'HOTSPOT' : 'PPPOE') ||
      (!arp && user.username !== (payload.username ?? payload.newUsername))) {
    throw new ReviewRequired('DEVICE_TARGET_CHANGED');
  }
  const transition = payload.accessRevision !== undefined;
  if (transition && (user.updatedAt.toISOString() !== payload.accessRevision || user.status !== payload.accessStatus ||
      !['active', 'stop', 'isolated'].includes(user.status) || action !== 'update' || radius || arp)) {
    throw new ReviewRequired('ACCESS_CHANGED');
  }
  const host = (await subscriberRouterEvidence(prisma, [router])).get(router.id)?.liveHost;
  if (!host) throw new ReviewRequired('DEVICE_AMBIGUOUS');
  if (radius) {
    if (router.authMode !== 'radius' || payload.pppoeUserId !== user.id) throw new ReviewRequired('RADIUS_TARGET_CHANGED');
    const { syncSingleUserToRadius } = await import('./radius/radius-sync-queue.service');
    if (!await ownsClaim(task)) throw new ReviewRequired('CLAIM_CHANGED');
    await syncSingleUserToRadius(user.id, { routerId: router.id, username: user.username, areaId: user.areaId, updatedAt: user.updatedAt, router });
    return 'RADIUS_SYNCED';
  }
  // A deleted owner, an automatic rename and a stale delete that now refers
  // to a live account all require review. Never rediscover ownership by name.
  if (router.type !== 'mikrotik' || action === 'delete' || (payload.oldUsername && payload.oldUsername !== user.username)) {
    throw new ReviewRequired('DEVICE_OWNERSHIP_REVIEW');
  }
  const current = async () => {
    const fresh = await prisma.pppoeUser.findUnique({
      where: { id: user.id },
      select: { id: true, username: true, updatedAt: true, routerId: true,
        router: { select: { id: true, updatedAt: true } } },
    });
    return fresh?.id === user.id && fresh.username === user.username && fresh.routerId === router.id &&
      fresh.updatedAt.getTime() === user.updatedAt.getTime() && fresh.router?.id === router.id &&
      fresh.router.updatedAt.getTime() === router.updatedAt.getTime() &&
      (await subscriberRouterEvidence(prisma, [router])).get(router.id)?.liveHost === host && await ownsClaim(task);
  };
  const now = new Date();
  const expired = user.status === 'active' && user.autoIsolationEnabled && user.expiredAt && user.expiredAt <= now &&
    !await hasServicePromise(prisma, user.id, now);
  if (task.payload.authority !== undefined && !await current()) throw new ReviewRequired('DEVICE_TARGET_CHANGED');
  if (arp) {
    if (!user.ipAddress || user.ipAddress !== (payload.ipAddress ?? payload.newIpAddress) ||
        user.status !== 'active' || expired) throw new ReviewRequired('ARP_TARGET_CHANGED');
    const { manageArpEntry } = await import('./mikrotik/arp-hotspot.service');
    const result = await manageArpEntry(router.id, action, {
      ipAddress: user.ipAddress, oldIpAddress: payload.oldIpAddress, macAddress: user.macAddress || '',
      ownerId: user.id, current, host, port: router.port,
    });
    if (!result.success) throw Error('ARP_UNCONFIRMED');
    return 'ARP_CONFIRMED';
  }
  if (router.authMode !== 'local' || user.syncedToRadius || !user.password) {
    throw new ReviewRequired('LOCAL_OWNERSHIP_REQUIRED');
  }
  const params = {
    username: user.username, password: user.password,
    profile: user.status === 'isolated' ? 'isolir' : user.profile?.mikrotikProfileName || user.profile?.groupName || user.profile?.name,
    disabled: user.status === 'blocked' || user.status === 'stop' || (hotspot && user.status === 'isolated') || !!expired,
    expected: { id: user.id, updatedAt: user.updatedAt, host, port: router.port }, current,
  };
  const result = hotspot
    ? await (await import('./mikrotik/arp-hotspot.service')).manageHotspotUser(router.id, action,
        { ...params, ...(transition && { existingOnly: true }), ipAddress: user.ipAddress || '' })
    : await (await import('./mikrotik/ppp-secret.service')).managePppSecret(router.id, action, params);
  if (!result.success) throw Error('LOCAL_SYNC_UNCONFIRMED');
  if (transition) {
    if (!await current()) throw new ReviewRequired('ACCESS_CHANGED');
    if (hotspot) {
      const { kickHotspotSession } = await import('./mikrotik/arp-hotspot.service');
      if (await current()) await kickHotspotSession(router.id, user.username);
    } else {
      const { kickPppoeSession } = await import('./mikrotik/ppp-secret.service');
      await kickPppoeSession(router.id, user.username, { host, port: router.port, current });
    }
  }
  return 'LOCAL_SYNC_CONFIRMED';
}

async function executeCoaDisconnect(task: ClaimedTask): Promise<string> {
  const { username, createdAt, routerId, routerRevision, sessions, expected } = task.payload;
  if (!username || !Array.isArray(sessions) || sessions.length > 32 || expected === undefined ||
      !Number.isFinite(Date.parse(createdAt))) throw new ReviewRequired('SESSION_SNAPSHOT_REQUIRED');
  if (!sessions.length) return 'NO_SESSION_AT_ENQUEUE';
  if (!routerId || !routerRevision) throw new ReviewRequired('SESSION_TARGET_REQUIRED');
  const current = async () => {
    const [owner, login, router, voucher] = await Promise.all([
      prisma.pppoeUser.findUnique({ where: { id: task.entityId }, select: {
        id: true, username: true, routerId: true, areaId: true, updatedAt: true, approvalStatus: true, status: true,
      } }),
      prisma.pppoeUser.findUnique({ where: { username }, select: { id: true } }),
      prisma.router.findUnique({ where: { id: routerId }, select: { id: true, isActive: true, authMode: true, updatedAt: true } }),
      prisma.hotspotVoucher.findUnique({ where: { code: username }, select: { id: true } }),
    ]);
    if (voucher || (login && login.id !== task.entityId) || !router?.isActive || router.id !== routerId ||
        router.authMode !== 'radius' || router.updatedAt.toISOString() !== routerRevision || !await ownsClaim(task)) return false;
    if (expected === null) return !owner && !login;
    return owner?.id === task.entityId && owner.username === expected.username && owner.routerId === expected.routerId &&
      owner.areaId === expected.areaId && owner.updatedAt.toISOString() === expected.updatedAt &&
      (task.payload.accessStatus === undefined || owner.status === task.payload.accessStatus) &&
      (owner.approvalStatus === null || owner.approvalStatus === 'approved');
  };
  if (!await current()) throw new ReviewRequired('SESSION_OWNER_CHANGED');
  const ids = sessions.map((row: { radacctid: string }) => BigInt(row.radacctid));
  const open = async () => prisma.radacct.findMany({
    where: { username, radacctid: { in: ids }, acctstoptime: null }, select: sessionFields,
  });
  const rows = await open();
  if (!rows.length) return 'CAPTURED_SESSIONS_CLOSED';
  if (rows.some(row => !sessions.some((saved: Record<string, unknown>) =>
    saved.radacctid === String(row.radacctid) && saved.username === row.username && saved.acctuniqueid === row.acctuniqueid &&
    saved.acctsessionid === row.acctsessionid && saved.nasipaddress === row.nasipaddress &&
    saved.framedipaddress === row.framedipaddress && saved.acctstarttime === row.acctstarttime?.toISOString()))) {
    throw new ReviewRequired('SESSION_IDENTITY_CHANGED');
  }
  const { sendDisconnectRequest } = await import('./radius/coa.service');
  // Acknowledged sessions can still be open while the NAS delivers the
  // final counters. Persist each receipt under the same task claim so that
  // retries poll accounting instead of issuing another Disconnect-Request.
  const saved = task.payload.acknowledgedIds ?? [];
  if (!Array.isArray(saved) || saved.length > sessions.length ||
      saved.some(id => typeof id !== 'string' || !sessions.some((row: { radacctid: string }) => row.radacctid === id))) {
    throw new ReviewRequired('SESSION_RECEIPT_INVALID');
  }
  const waiting = new Set<string>(saved);
  let confirmed = 0;
  for (const row of rows) {
    const id = String(row.radacctid);
    if (waiting.has(id)) continue;
    const receipts = new Set<bigint>();
    confirmed += await disconnectSessions({ routerId, username, createdAt: new Date(createdAt) },
      sendDisconnectRequest, current, [row], receipts);
    if (!receipts.has(row.radacctid)) continue;
    waiting.add(id);
    const recorded = await prisma.externalTask.updateMany({
      where: { id: task.id, status: 'PROCESSING', lastAttemptAt: task.claimAt },
      data: { payload: { ...task.payload, acknowledgedIds: [...waiting] } },
    });
    if (recorded.count !== 1) throw Error('DISCONNECT_CLAIM_CHANGED');
  }
  const remaining = await open();
  if (remaining.length) throw Error(remaining.every(row => waiting.has(String(row.radacctid)))
    ? 'AWAITING_ACCOUNTING_STOP' : 'DISCONNECT_UNCONFIRMED');
  return confirmed === sessions.length ? 'DISCONNECT_CONFIRMED' : 'CAPTURED_SESSIONS_CLOSED';
}

async function executeWelcome(task: ClaimedTask): Promise<string> {
  const { template, data, idempotencyKey } = task.payload;
  if (template !== 'admin_create_user' || !data || !idempotencyKey) throw new ReviewRequired('NOTICE_TARGET_REQUIRED');
  const email = task.operation === 'send_email';
  const user = await prisma.pppoeUser.findUnique({
    where: { id: task.entityId },
    select: { id: true, username: true, password: true, status: true, approvalStatus: true, email: true, phone: true, updatedAt: true,
      routerId: true, areaId: true, name: true, customerId: true, expiredAt: true, profile: { select: { name: true } } },
  });
  if (!user || user.id !== task.entityId || user.username !== data.username || user.status !== 'active' ||
      (user.approvalStatus !== null && user.approvalStatus !== 'approved') ||
      data.routerId !== user.routerId || data.areaId !== user.areaId ||
      (email ? !user.email || user.email !== data.email : !user.phone || user.phone !== data.customerPhone)) {
    throw new ReviewRequired('NOTICE_TARGET_CHANGED');
  }
  const current = async () => {
    const fresh = await prisma.pppoeUser.findUnique({
      where: { id: user.id },
      select: { id: true, updatedAt: true, email: true, phone: true, routerId: true, areaId: true },
    });
    return fresh?.id === user.id && +fresh.updatedAt === +user.updatedAt &&
      fresh.email === user.email && fresh.phone === user.phone && fresh.routerId === user.routerId &&
      fresh.areaId === user.areaId && await ownsClaim(task);
  };
  const common = { username: user.username, password: user.password, customerName: user.name,
    profileName: user.profile?.name || '', area: data.area };
  if (email) {
    const { EmailService } = await import('./notifications/email.service');
    const company = await prisma.company.findFirst({ select: { name: true, phone: true } });
    if (!await current()) throw new ReviewRequired('NOTICE_TARGET_CHANGED');
    const result = await EmailService.sendAdminCreateUser({ ...common, email: user.email!,
      companyName: company?.name || '', companyPhone: company?.phone || '' }).catch(() => null);
    if (!result?.success) throw new ReviewRequired('NOTICE_UNCONFIRMED');
  } else {
    const { sendAdminCreateUser } = await import('./notifications/whatsapp-templates.service');
    if (!await current()) throw new ReviewRequired('NOTICE_TARGET_CHANGED');
    const result = await sendAdminCreateUser({ ...common, customerPhone: user.phone!,
      customerId: user.customerId || undefined, expiredAt: user.expiredAt || undefined }).catch(() => null);
    if (result === 'template inactive') return 'NOTICE_TEMPLATE_INACTIVE';
    if (result !== 'whatsapp sent') throw new ReviewRequired('NOTICE_UNCONFIRMED');
  }
  // A transport timeout can occur after delivery. Only a confirmed response
  // completes the claim. An ambiguous delivery requires manual reconciliation.
  return 'NOTICE_SENT';
}
