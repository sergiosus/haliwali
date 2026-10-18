"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { PLATFORM_POSTING_DISABLED_MESSAGE } from "../lib/platformMode";
import { useAdminPrivileges } from "../lib/useAdminPrivileges";
import { usePlatformMode } from "../lib/usePlatformMode";

/** Blocks public posting UI when flags are off; privileged admins may proceed. */
export function PostAccessGate({ children }: { children: ReactNode }) {
  const { publicPostingEnabled, loaded: modeLoaded } = usePlatformMode();
  const { privileged, loaded: adminLoaded } = useAdminPrivileges();

  if (!modeLoaded || !adminLoaded) {
    return (
      <div className="min-h-full bg-black/[0.03] px-4 py-10 text-black">
        <div className="mx-auto max-w-lg rounded-xl border border-gray-200 bg-white p-6 text-sm text-black/60 shadow-sm">
          Загрузка…
        </div>
      </div>
    );
  }

  if (!publicPostingEnabled && !privileged) {
    return (
      <div className="min-h-full bg-black/[0.03] px-4 py-10 text-black">
        <div className="mx-auto max-w-lg rounded-xl border border-gray-200 bg-white p-6 shadow-sm md:p-8">
          <h1 className="text-xl font-semibold text-gray-900">Размещение недоступно</h1>
          <p className="mt-3 text-sm leading-relaxed text-black/60">{PLATFORM_POSTING_DISABLED_MESSAGE}</p>
          <Link
            href="/"
            className="mt-6 inline-flex h-11 items-center justify-center rounded-2xl bg-black px-5 text-sm font-semibold text-white"
          >
            На главную
          </Link>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
