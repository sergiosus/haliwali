"use client";

import { useEffect, useState } from "react";
import type { PlatformModeSnapshot } from "./platformMode";

const DEFAULT_RESTRICTED: PlatformModeSnapshot = {
  publicRegistrationEnabled: false,
  publicPostingEnabled: false,
  publicChatEnabled: false,
  publicLoginEnabled: false,
  yandexMarketEnabled: false,
  yandexTravelEnabled: false,
};

/** Client mirror of server flags (enforcement remains on the API). */
export function usePlatformMode(): PlatformModeSnapshot & { loaded: boolean } {
  const [mode, setMode] = useState<PlatformModeSnapshot>(DEFAULT_RESTRICTED);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const r = await fetch("/api/platform-mode", { cache: "no-store", credentials: "same-origin" });
        const d = (await r.json()) as Partial<PlatformModeSnapshot> & { ok?: boolean };
        if (cancelled || !r.ok) return;
        setMode({
          publicRegistrationEnabled: Boolean(d.publicRegistrationEnabled),
          publicPostingEnabled: Boolean(d.publicPostingEnabled),
          publicChatEnabled: Boolean(d.publicChatEnabled),
          publicLoginEnabled: Boolean(d.publicLoginEnabled),
          yandexMarketEnabled: Boolean(d.yandexMarketEnabled),
          yandexTravelEnabled: Boolean(d.yandexTravelEnabled),
        });
      } catch {
        /* keep restricted defaults */
      } finally {
        if (!cancelled) setLoaded(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return { ...mode, loaded };
}
