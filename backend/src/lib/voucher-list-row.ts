// Map only the public voucher list contract. Raw SQL alias columns may contain
// bigint values; never spread the raw row into a JSON response.
export function mapVoucherListRow(v: Record<string, any>) {
  const quota = v['profile.usageQuota'];
  // The export preserves the historical balance. Only elapsed validity can
  // be carried forward on resume; a pre-activation cutoff is still absolute.
  const remainingAtPauseMs = v.pauseDeadline && v.pausedAt && Number(v.pauseFreeze)
    ? Math.max(0, new Date(v.pauseDeadline).getTime() - new Date(v.pausedAt).getTime()) : null;
  return {
    ...(typeof v.scopeLabel==='string'?{scopeLabel:v.scopeLabel}:{}),
    historicalUsage: Boolean(Number(v.historicalUsage)), available: Boolean(Number(v.available)), id: v.id, code: v.code, password: v.password,
    profileId: v.profileId, routerId: v.routerId, agentId: v.agentId,
    voucherType: v.voucherType, codeType: v.codeType, status: v.status,
    createdAt: v.createdAt, updatedAt: v.updatedAt, batchCode: v.batchCode,
    pausedAt: v.pausedAt ?? null, pauseRevision: v.pauseRevision ?? 0,
    pauseFreeze: Boolean(Number(v.pauseFreeze)), disconnectState: v.disconnectState ?? null,
    pauseLeaseUntil: v.pauseLeaseUntil ?? null,
    remainingAtPauseMs,
    frozenMs: v.firstLoginAt ? remainingAtPauseMs : null,
    expiresAt: v.expiresAt ?? (!v.firstLoginAt && v.pausedAt && Number(v.pauseFreeze) ? v.pauseDeadline : null), firstLoginAt: v.firstLoginAt,
    lastUsedBy: v.lastUsedBy, orderId: v.orderId,
    profile: {
      name: v['profile.name'],
      sellingPrice: v['profile.sellingPrice'],
      validityValue: v['profile.validityValue'],
      validityUnit: v['profile.validityUnit'],
      usageQuota: quota == null ? null : Number.isSafeInteger(Number(quota)) ? Number(quota) : String(quota),
      usageDuration: v['profile.usageDuration'],
    },
    router: v['router.id'] ? { id: v['router.id'], name: v['router.name'], shortname: v['router.shortname'] } : null,
    agent: v['agent.id'] ? { id: v['agent.id'], name: v['agent.name'], phone: v['agent.phone'] } : null,
  };
}
