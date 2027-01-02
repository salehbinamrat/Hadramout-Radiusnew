import type { DB } from './authority';
import { deny } from './authority';

// Legacy readers see inactive technical profiles. Only the scoped issuance
// transaction can opt into an edition. AAA reads the pinned terms by profileId.
export const privateProfile = (id: string) => /^plan-/i.test(id);
export const plansEnabled = () => process.env.TENANT_PLANS_ENABLED === 'true';
export const publication = (
  s: { status: string; startsAt: Date | null; endsAt: Date | null },
  now = new Date(),
) =>
  s.status !== 'PUBLISHED'
    ? s.status
    : s.endsAt && s.endsAt <= now
      ? 'UNPUBLISHED'
      : s.startsAt && s.startsAt > now
        ? 'SCHEDULED'
        : 'PUBLISHED';

export const destinationProof = {
  select: {
    routerId: true,
    networkId: true,
    assignedAt: true,
    router: {
      select: {
        membership: {
          select: { assignedAt: true, networkId: true, network: { select: { organizationId: true } } },
        },
      },
    },
  },
} as const;
type Destination = {
  routerId: string;
  networkId: string;
  assignedAt: Date;
  router: {
    membership: null | { assignedAt: Date; networkId: string; network: { organizationId: string | null } };
  };
};
export function pinned(destinations: Destination[], org: string) {
  return (
    destinations.length > 0 &&
    destinations.every((d) => {
      const live = d.router.membership;
      return (
        live?.network.organizationId === org &&
        live.networkId === d.networkId &&
        +d.assignedAt === +live.assignedAt
      );
    })
  );
}
export function covers(available: string[], requested: string[]) {
  const unique = new Set(requested);
  return (
    !!requested.length && unique.size === requested.length && requested.every((id) => available.includes(id))
  );
}

export async function issuanceEdition(db: DB, profileId: string, organizationId: string, requested: string[]) {
  if (!plansEnabled()) deny();
  const plan = await db.planEdition.findUnique({
    where: { profileId },
    include: {
      destinations: destinationProof,
      resource: true,
      profile: true,
    },
  });
  if (
    !plan ||
    plan.profileId !== profileId ||
    plan.resource.organizationId !== organizationId ||
    plan.resource.proof !== plan.profile.createdAt.toISOString() ||
    publication(plan) !== 'PUBLISHED' ||
    !pinned(plan.destinations, organizationId) ||
    !covers(
      plan.destinations.map((d) => d.routerId),
      requested,
    )
  )
    deny();
  return plan;
}
