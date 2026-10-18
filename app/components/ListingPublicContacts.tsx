"use client";

import { useState } from "react";

type Reveal =
  | { status: "hidden" }
  | { status: "loading" }
  | { status: "shown"; phone: string; tel: string }
  | { status: "error"; message: string };

const btnClass =
  "inline-flex h-10 items-center justify-center rounded-2xl px-4 text-sm font-semibold";

/**
 * Public contact actions. Phone and MAX URL are loaded only after a click.
 */
export function ListingPublicContacts({
  listingId,
  phoneAvailable,
  maxAvailable,
}: {
  listingId: string;
  phoneAvailable: boolean;
  maxAvailable: boolean;
}) {
  const [phoneState, setPhoneState] = useState<Reveal>({ status: "hidden" });
  const [maxError, setMaxError] = useState<string | null>(null);
  const [maxBusy, setMaxBusy] = useState(false);

  if (!phoneAvailable && !maxAvailable) return null;

  async function reveal(kind: "phone" | "max") {
    const res = await fetch(`/api/listings/${encodeURIComponent(listingId)}/contact`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      phone?: string;
      tel?: string;
      maxUrl?: string;
      message?: string;
    };
    if (!res.ok) {
      throw new Error(data.message || "Не удалось получить контакт");
    }
    return data;
  }

  async function onShowPhone() {
    setPhoneState({ status: "loading" });
    try {
      const data = await reveal("phone");
      if (!data.phone || !data.tel) {
        setPhoneState({ status: "error", message: "Телефон не опубликован" });
        return;
      }
      setPhoneState({ status: "shown", phone: data.phone, tel: data.tel });
    } catch (e) {
      setPhoneState({
        status: "error",
        message: e instanceof Error ? e.message : "Не удалось показать телефон",
      });
    }
  }

  async function onOpenMax() {
    setMaxError(null);
    setMaxBusy(true);
    const popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    try {
      const data = await reveal("max");
      if (!data.maxUrl) {
        popup?.close();
        setMaxError("Ссылка MAX не опубликована");
        return;
      }
      if (popup) {
        popup.location.replace(data.maxUrl);
        return;
      }
      const link = document.createElement("a");
      link.href = data.maxUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.click();
    } catch (e) {
      popup?.close();
      setMaxError(e instanceof Error ? e.message : "Не удалось открыть MAX");
    } finally {
      setMaxBusy(false);
    }
  }

  return (
    <div className="flex w-full flex-col gap-2 sm:w-auto">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {maxAvailable ? (
          <button
            type="button"
            disabled={maxBusy}
            onClick={() => void onOpenMax()}
            className={`${btnClass} bg-orange-500 text-white hover:bg-orange-600 disabled:opacity-60`}
          >
            {maxBusy ? "Открытие…" : "Написать в MAX"}
          </button>
        ) : null}
        {phoneAvailable && phoneState.status !== "shown" ? (
          <button
            type="button"
            disabled={phoneState.status === "loading"}
            onClick={() => void onShowPhone()}
            className={`${btnClass} border border-black/15 bg-white text-black hover:bg-black/[0.03] disabled:opacity-60`}
          >
            {phoneState.status === "loading" ? "Загрузка…" : "Показать телефон"}
          </button>
        ) : null}
        {phoneState.status === "shown" ? (
          <a href={phoneState.tel} className={`${btnClass} bg-black text-white hover:bg-black/90`}>
            Позвонить
          </a>
        ) : null}
      </div>
      {phoneState.status === "shown" ? (
        <div className="text-sm font-medium text-black/80">{phoneState.phone}</div>
      ) : null}
      {phoneState.status === "error" ? <div className="text-sm text-red-700">{phoneState.message}</div> : null}
      {maxError ? <div className="text-sm text-red-700">{maxError}</div> : null}
    </div>
  );
}
