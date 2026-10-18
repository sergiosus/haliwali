"use client";

import { useState } from "react";
import { useAdminPrivileges } from "../lib/useAdminPrivileges";

export type AdminContactDraft = {
  authorPublicName: string;
  contactMaxUrl: string;
  contactPhonePublic: boolean;
  contactMaxPublic: boolean;
};

/** Admin-only controls for the public name, phone visibility, and MAX profile of one listing. */
export function AdminListingContactFields({
  draft,
  onChange,
  onApplyPhone,
}: {
  draft: AdminContactDraft;
  onChange: (next: AdminContactDraft) => void;
  onApplyPhone: (phone: string) => void;
}) {
  const { privileged, loaded } = useAdminPrivileges();
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!loaded || !privileged) return null;

  async function applyMine() {
    setBusy(true);
    setHint(null);
    try {
      const res = await fetch("/api/admin/default-contact", { credentials: "include", cache: "no-store" });
      const data = (await res.json().catch(() => ({}))) as {
        name?: string;
        phone?: string;
        maxUrl?: string;
        message?: string;
      };
      if (!res.ok || !data.phone || !data.maxUrl || !data.name) {
        setHint(data.message || "Не удалось подставить контакты по умолчанию");
        return;
      }
      onApplyPhone(data.phone);
      onChange({
        authorPublicName: data.name,
        contactMaxUrl: data.maxUrl,
        contactPhonePublic: true,
        contactMaxPublic: true,
      });
      setHint("Подставлены ваши контакты. Их можно изменить перед публикацией.");
    } catch {
      setHint("Не удалось подставить контакты по умолчанию");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3 rounded-2xl border border-black/10 bg-black/[0.02] p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="text-sm font-semibold text-black/80">Контакты для посетителей</div>
          <p className="mt-1 text-xs leading-relaxed text-black/50">
            Телефон и MAX показываются только если вы включите их для этого объявления. Чужие объявления не получают ваши контакты сами.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => void applyMine()}
          className="inline-flex h-10 shrink-0 items-center justify-center rounded-xl border border-black/15 bg-white px-3 text-sm font-semibold text-black hover:bg-black/[0.03] disabled:opacity-60"
        >
          {busy ? "Загрузка…" : "Подставить мои контакты"}
        </button>
      </div>

      <label className="block text-sm">
        <span className="font-medium text-black/70">Имя для связи</span>
        <input
          type="text"
          value={draft.authorPublicName}
          onChange={(e) => onChange({ ...draft, authorPublicName: e.target.value })}
          placeholder="Имя или название компании"
          maxLength={120}
          className="mt-1 w-full rounded-xl border border-black/15 px-3 py-2.5 text-sm outline-none focus:border-black/25 focus:ring-2 focus:ring-[rgba(255,122,0,0.18)]"
        />
      </label>

      <label className="block text-sm">
        <span className="font-medium text-black/70">Ссылка на профиль MAX</span>
        <input
          type="url"
          value={draft.contactMaxUrl}
          onChange={(e) => onChange({ ...draft, contactMaxUrl: e.target.value })}
          placeholder="https://max.ru/u/…"
          maxLength={500}
          autoComplete="off"
          className="mt-1 w-full rounded-xl border border-black/15 px-3 py-2.5 text-sm outline-none focus:border-black/25 focus:ring-2 focus:ring-[rgba(255,122,0,0.18)]"
        />
      </label>

      <label className="flex items-start gap-2 text-sm text-black/80">
        <input
          type="checkbox"
          className="mt-1"
          checked={draft.contactPhonePublic}
          onChange={(e) => onChange({ ...draft, contactPhonePublic: e.target.checked })}
        />
        <span>Показывать телефон в объявлении</span>
      </label>
      <label className="flex items-start gap-2 text-sm text-black/80">
        <input
          type="checkbox"
          className="mt-1"
          checked={draft.contactMaxPublic}
          onChange={(e) => onChange({ ...draft, contactMaxPublic: e.target.checked })}
        />
        <span>Показывать кнопку «Написать в MAX»</span>
      </label>
      <div className="rounded-xl border border-black/10 bg-black/[0.02] px-3 py-2 text-sm text-black/70">
        <div className="text-xs font-semibold uppercase tracking-wide text-black/45">Посетитель увидит</div>
        <div className="mt-1">
          {draft.contactMaxPublic && draft.contactMaxUrl.trim() ? "Кнопку «Написать в MAX». " : ""}
          {draft.contactPhonePublic ? "Кнопки «Показать телефон» и «Позвонить»." : ""}
          {!draft.contactMaxPublic && !draft.contactPhonePublic
            ? "Только нейтральное сообщение: контакты не указаны."
            : ""}
        </div>
      </div>
      {hint ? <p className="text-xs text-black/55">{hint}</p> : null}
    </div>
  );
}
