import type { Prisma, pppoeProfile } from '@prisma/client';

type Tx = Prisma.TransactionClient;
export class ProfileGroupConflict extends Error {}

// The caller holds a serializable transaction across the profile and its SQL policy.
// Do not adopt existing groups or rewrite another package's attributes.
export async function checkGroup(tx: Tx, name: string, owner?: string) {
  if (!name || name.length > 64 || /[\u0000-\u001f\u007f]/.test(name) ||
      await tx.pppoeProfile.findFirst({ where: { groupName: name, ...(owner ? { id: { not: owner } } : {}) }, select: { id: true } })) {
    throw new ProfileGroupConflict();
  }
  const where = { groupname: name };
  if (!owner && (await tx.radgroupreply.findFirst({ where }) || await tx.radgroupcheck.findFirst({ where }) ||
      await tx.radusergroup.findFirst({ where }))) throw new ProfileGroupConflict();
}

export async function clearManagedRules(tx: Tx, groupname: string) {
  await tx.radgroupreply.deleteMany({ where: { groupname, attribute: { in: ['Mikrotik-Group', 'Mikrotik-Rate-Limit'] } } });
  await tx.radgroupcheck.deleteMany({ where: { groupname, attribute: 'Simultaneous-Use' } });
}

export async function syncProfile(tx: Tx, profile: pppoeProfile, oldName?: string) {
  const groupname = profile.groupName;
  if (oldName) await clearManagedRules(tx, oldName);
  if (oldName && oldName !== groupname) {
    // Only move the current subscribers' mappings, preserving priority and NAS scope.
    await tx.$executeRaw`UPDATE radusergroup AS g JOIN pppoe_users AS u
      ON g.username = u.username AND g.nas_identifier <=> u.routerId
      SET g.groupname = ${groupname} WHERE u.profileId = ${profile.id} AND g.groupname = ${oldName}`;
    if (await tx.radusergroup.findFirst({ where: { groupname: oldName } })) throw new ProfileGroupConflict();
    await tx.radgroupreply.updateMany({ where: { groupname: oldName }, data: { groupname } });
    await tx.radgroupcheck.updateMany({ where: { groupname: oldName }, data: { groupname } });
  }
  const rate = profile.rateLimit || `${profile.downloadSpeed}M/${profile.uploadSpeed}M`;
  await tx.radgroupreply.createMany({ data: [
    { groupname, attribute: 'Mikrotik-Group', op: ':=', value: profile.mikrotikProfileName || groupname },
    { groupname, attribute: 'Mikrotik-Rate-Limit', op: ':=', value: rate },
  ] });
  if (profile.sharedUser) {
    await tx.radgroupcheck.create({ data: { groupname, attribute: 'Simultaneous-Use', op: ':=', value: '1' } });
  }
}
