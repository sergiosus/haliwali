"use client";

import { useAdminPrivileges } from "../lib/useAdminPrivileges";
import { usePlatformMode } from "../lib/usePlatformMode";

/** Optional public display name when admin publishes for a third party. */
export function AdminThirdPartyAuthorField({
  value,
  onChange,
}: {
  value: string;
  onChange: (next: string) => void;
}) {
  const { privileged } = useAdminPrivileges();
  const { publicPostingEnabled } = usePlatformMode();
  if (!privileged) return null;

  return (
    <label className="block text-sm">
      <span className="font-medium text-black/70">
        Имя / компания в объявлении
        {!publicPostingEnabled ? <span className="font-normal text-black/45"> (для третьих лиц)</span> : null}
      </span>
      <input
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Например: ИП Иванов или Автосервис Север"
        className="mt-1 w-full rounded-xl border border-black/15 px-3 py-2.5 text-sm outline-none focus:border-black/25 focus:ring-2 focus:ring-[rgba(255,122,0,0.18)]"
        maxLength={120}
      />
      <span className="mt-1 block text-xs text-black/45">
        Отображается вместо вашего имени. Телефон в форме — контакт для этого объявления.
      </span>
    </label>
  );
}
