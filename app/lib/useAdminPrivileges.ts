"use client";

import { useEffect, useState } from "react";
import { useAuth } from "./auth";

/** Client hint for privileged admin UI (APIs still enforce server-side). */
export function useAdminPrivileges(): { privileged: boolean; loaded: boolean } {
  const auth = useAuth();
  const [privileged, setPrivileged] = useState(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (auth.status !== "ready") return;
    if (!auth.userId) {
      setPrivileged(false);
      setLoaded(true);
      return;
    }
    void (async () => {
      try {
        const r = await fetch("/api/admin/privileges", { cache: "no-store", credentials: "include" });
        const d = (await r.json()) as { privileged?: boolean };
        if (!cancelled) setPrivileged(Boolean(d.privileged));
      } catch {
        if (!cancelled) setPrivileged(false);
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [auth.status, auth.userId]);

  return { privileged, loaded };
}
