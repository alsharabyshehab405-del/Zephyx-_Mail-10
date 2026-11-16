// Dependency-free rules for organization membership/incident updates, kept apart from enterprise.service.ts so they can be
// unit-tested without a database.

export const OWNER_CHANGE_MESSAGE = "Owner membership cannot be changed through this endpoint";

/**
 * The owner row is immutable through the member endpoints: it can neither be modified (demoted) nor can anyone else be
 * made owner. addMember() used to skip the first half of this rule because its upsert rewrote the role of an existing
 * membership, so an admin could demote the owner by "re-adding" the owner's e-mail address with a lower role.
 */
export function assertMembershipChangeAllowed(currentRole: string | null | undefined, nextRole: string): void {
  if (currentRole === "owner" || nextRole === "owner") {
    throw Object.assign(new Error(OWNER_CHANGE_MESSAGE), { statusCode: 400 });
  }
}

/**
 * Value for security_incidents.resolved_at after a status change:
 *  - `undefined`  -> no status in the patch, leave the column untouched
 *  - existing date -> already resolved, keep the original resolution time
 *  - new Date()   -> transitioning to "resolved"
 *  - `null`       -> any other status (a re-opened incident must not keep a stale resolution time)
 */
export function nextResolvedAt(
  existing: { status: string; resolvedAt: Date | null },
  nextStatus: string | undefined,
  now: Date = new Date(),
): Date | null | undefined {
  if (nextStatus === undefined) return undefined;
  if (nextStatus !== "resolved") return null;
  return existing.status === "resolved" && existing.resolvedAt ? existing.resolvedAt : now;
}
