"use client";

import { useEffect, useState } from "react";
import type { Listing } from "./listings";

export type PublicAuthorHint = {
  displayName?: string;
  email?: string;
  name?: string;
  identityLabel?: string;
};

/**
 * Batches existing `/api/listings/views` + `/api/users/[id]/public` calls for compact cards (no API changes).
 */
export function useCompactListingEnrichment(listings: readonly Listing[]) {
  const [viewCounts, setViewCounts] = useState<Record<string, number>>({});
  const [publicByUserId, setPublicByUserId] = useState<Record<string, PublicAuthorHint>>({});

  useEffect(() => {
    if (listings.length === 0) {
      setViewCounts({});
      return;
    }
    const ids = listings.map((l) => l.id).filter(Boolean);
    const qs = ids.map((id) => encodeURIComponent(id)).join(",");
    let cancelled = false;
    void fetch(`/api/listings/views?ids=${qs}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (cancelled || !d || typeof d !== "object") return;
        const c = (d as { counts?: unknown }).counts;
        if (c && typeof c === "object") setViewCounts(c as Record<string, number>);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [listings]);

  useEffect(() => {
    const ownerIds = [...new Set(listings.map((l) => (l.ownerId ?? "").trim()).filter(Boolean))];
    if (ownerIds.length === 0) {
      setPublicByUserId({});
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const qs = ownerIds.map((id) => encodeURIComponent(id)).join(",");
        const r = await fetch(`/api/users/public?ids=${qs}`, {
          credentials: "include",
          cache: "no-store",
        });
        if (!r.ok) return;
        const d = (await r.json()) as { users?: Record<string, PublicAuthorHint> };
        if (cancelled || !d || typeof d.users !== "object" || !d.users) return;
        setPublicByUserId(d.users);
      } catch {
        // enrichment is best-effort
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [listings]);

  return { viewCounts, publicByUserId };
}
