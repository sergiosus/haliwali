import path from "node:path";
import { readUsersDb } from "./serverUsersStore";
import { readReplyStats, fastReplyEligible } from "./serverTrustStore";
import { countSellerActiveListingsBatch } from "./serverListingsStore";
import { phoneVerifiedUserIdSet } from "./serverPhoneVerified";
import { isUserPubliclyRemoved, PURGED_PUBLIC_LABEL } from "./serverUserSoftDelete";
import { getSafePublicName } from "@/lib/utils/getSafePublicName";

export const PUBLIC_USER_PROFILES_PATH = path.join(process.cwd(), ".data", "verified-users.json");

export type PublicUserProfile = {
  userId: string;
  name?: string;
  identityLabel?: string;
  displayName: string;
  createdAt: number;
  lastSeenAt: number | null;
  phoneVerified: boolean;
  fastReply: boolean;
  activeListingCount: number;
};

/**
 * Public profile payloads for many users with a constant number of store
 * reads (users db, reply stats, phone owners, listing counts are each loaded
 * once). Replaces the per-card `/api/users/[id]/public` N+1 pattern.
 */
export async function getPublicUserProfilesBatch(
  userIds: readonly string[],
  usersPath: string = PUBLIC_USER_PROFILES_PATH,
): Promise<Record<string, PublicUserProfile>> {
  const ids = [...new Set(userIds.map((x) => (x ?? "").trim()).filter(Boolean))].slice(0, 200);
  const out: Record<string, PublicUserProfile> = {};
  if (ids.length === 0) return out;

  const db = await readUsersDb(usersPath);
  const stats = await readReplyStats();
  const verified = await phoneVerifiedUserIdSet(ids);
  const listingCounts = await countSellerActiveListingsBatch(ids);

  for (const id of ids) {
    const u = db.usersById[id];
    if (!u) continue;
    const removed = isUserPubliclyRemoved(u);
    const name = removed ? undefined : `${u.name ?? ""}`.trim() || undefined;
    const displayName = removed
      ? PURGED_PUBLIC_LABEL
      : getSafePublicName({ userId: id, name: u.name, displayName: u.displayName });
    const identityLabel = removed ? PURGED_PUBLIC_LABEL : displayName;
    out[id] = {
      userId: id,
      ...(name ? { name } : {}),
      ...(identityLabel ? { identityLabel } : {}),
      displayName,
      createdAt: u.createdAt,
      lastSeenAt: u.lastSeenAt ?? null,
      phoneVerified: verified.has(id),
      fastReply: fastReplyEligible(stats[id]),
      activeListingCount: listingCounts[id] ?? 0,
    };
  }
  return out;
}
