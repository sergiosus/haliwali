import type { ListingStatus } from "./listingModel";

/**
 * Resolve listing moderation status for create/replace.
 * Never trust client `approved` / `auto` for non-admin users.
 */
export function resolveListingStatusForWrite(opts: {
  clientStatus: ListingStatus | null | undefined;
  isAdmin: boolean;
  /** Prefer keeping previous status on owner edits unless admin overrides. */
  previousStatus?: ListingStatus | null;
  mode: "create" | "replace";
}): ListingStatus {
  const { isAdmin, mode, previousStatus } = opts;
  const client = opts.clientStatus ?? null;

  if (isAdmin) {
    if (
      client === "pending" ||
      client === "auto" ||
      client === "approved" ||
      client === "rejected" ||
      client === "draft" ||
      client === "unpublished"
    ) {
      return client;
    }
    return mode === "create" ? "approved" : (previousStatus ?? "approved");
  }

  // Public / non-admin: only pending (or auto via server policy later). Never publish from client.
  if (mode === "replace" && previousStatus) {
    // Owner edits stay in review queue unless already rejected → pending again.
    if (previousStatus === "rejected") return "pending";
    if (previousStatus === "pending") return "pending";
    // Was live (auto/approved): send back to pending for re-review after edit.
    return "pending";
  }

  return "pending";
}
