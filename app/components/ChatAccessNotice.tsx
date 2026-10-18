"use client";

import Link from "next/link";
import { PLATFORM_CHAT_DISABLED_MESSAGE } from "../lib/platformMode";
import { useAdminPrivileges } from "../lib/useAdminPrivileges";
import { usePlatformMode } from "../lib/usePlatformMode";

/** Returns null while loading or when chat is allowed; otherwise a blocked-state panel. */
export function useChatAccessAllowed(): {
  ready: boolean;
  allowed: boolean;
} {
  const { publicChatEnabled, loaded: modeLoaded } = usePlatformMode();
  const { privileged, loaded: adminLoaded } = useAdminPrivileges();
  const ready = modeLoaded && adminLoaded;
  return { ready, allowed: ready && (publicChatEnabled || privileged) };
}

export function ChatDisabledPanel({ className }: { className?: string }) {
  return (
    <div className={className ?? "rounded-3xl border border-black/10 bg-white p-6"}>
      <div className="text-lg font-semibold tracking-tight">Сообщения недоступны</div>
      <p className="mt-2 text-sm leading-relaxed text-black/60">{PLATFORM_CHAT_DISABLED_MESSAGE}</p>
      <Link
        href="/"
        className="mt-4 inline-flex h-10 items-center justify-center rounded-xl bg-black px-4 text-sm font-semibold text-white"
      >
        На главную
      </Link>
    </div>
  );
}
