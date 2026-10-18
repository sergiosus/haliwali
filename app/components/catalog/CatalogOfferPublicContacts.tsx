"use client";

import { useState } from "react";

type Reveal =
  | { status: "hidden" }
  | { status: "loading" }
  | { status: "shown"; phone: string; tel: string }
  | { status: "error"; message: string };

/** Phone and MAX for a published manual catalog offer. Values load only after a click. */
export function CatalogOfferPublicContacts({
  offerId,
  phoneAvailable,
  maxAvailable,
}: {
  offerId: number;
  phoneAvailable: boolean;
  maxAvailable: boolean;
}) {
  const [phoneState, setPhoneState] = useState<Reveal>({ status: "hidden" });
  const [maxError, setMaxError] = useState<string | null>(null);
  const [maxBusy, setMaxBusy] = useState(false);

  if (!phoneAvailable && !maxAvailable) return null;

  async function reveal(kind: "phone" | "max") {
    const res = await fetch(`/api/catalogs/source-offers/${offerId}/contact`, {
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
    if (!res.ok) throw new Error(data.message || "Не удалось получить контакт");
    return data;
  }

  return (
    <div className="mt-4 flex flex-col gap-2">
      {phoneAvailable ?
        phoneState.status === "shown" ?
          <a href={phoneState.tel} className="text-sm font-semibold text-[#2563eb] underline">
            {phoneState.phone}
          </a>
        : <button
            type="button"
            disabled={phoneState.status === "loading"}
            onClick={() => {
              setPhoneState({ status: "loading" });
              void reveal("phone")
                .then((data) => {
                  if (!data.phone || !data.tel) {
                    setPhoneState({ status: "error", message: "Телефон не опубликован" });
                    return;
                  }
                  setPhoneState({ status: "shown", phone: data.phone, tel: data.tel });
                })
                .catch((e: unknown) => {
                  setPhoneState({
                    status: "error",
                    message: e instanceof Error ? e.message : "Не удалось показать телефон",
                  });
                });
            }}
            className="inline-flex h-10 w-fit items-center justify-center rounded-full border border-black/15 px-4 text-sm font-semibold"
          >
            {phoneState.status === "loading" ? "Загрузка…" : "Показать телефон"}
          </button>
      : null}
      {phoneState.status === "error" ? <p className="text-sm text-red-700">{phoneState.message}</p> : null}
      {maxAvailable ?
        <button
          type="button"
          disabled={maxBusy}
          onClick={() => {
            setMaxError(null);
            setMaxBusy(true);
            const popup = window.open("about:blank", "_blank");
            if (popup) popup.opener = null;
            void reveal("max")
              .then((data) => {
                if (!data.maxUrl) {
                  popup?.close();
                  setMaxError("Ссылка MAX не опубликована");
                  return;
                }
                if (popup) popup.location.replace(data.maxUrl);
                else window.open(data.maxUrl, "_blank", "noopener,noreferrer");
              })
              .catch((e: unknown) => {
                popup?.close();
                setMaxError(e instanceof Error ? e.message : "Не удалось открыть MAX");
              })
              .finally(() => setMaxBusy(false));
          }}
          className="inline-flex h-10 w-fit items-center justify-center rounded-full bg-black px-4 text-sm font-semibold text-white disabled:opacity-60"
        >
          {maxBusy ? "Открываем…" : "Написать в MAX"}
        </button>
      : null}
      {maxError ? <p className="text-sm text-red-700">{maxError}</p> : null}
    </div>
  );
}
