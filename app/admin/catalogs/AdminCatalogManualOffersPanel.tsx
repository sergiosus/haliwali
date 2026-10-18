"use client";

import { useCallback, useEffect, useState } from "react";
import { CATALOG_CATEGORY_SEED } from "../../lib/catalogTypes";
import { uploadFiles } from "../../lib/uploadClient";

type ManualOffer = {
  id: number;
  status: string;
  title: string;
  description: string;
  categorySlug: string;
  city: string;
  priceAmount: number | null;
  companyName: string;
  sellerName: string;
  imageUrls: string[];
  contactPhone: string;
  contactPhonePublic: boolean;
  contactMaxUrl: string;
  contactMaxPublic: boolean;
  publishedOfferId: number | null;
};

const emptyForm = {
  title: "",
  description: "",
  categorySlug: "remont",
  city: "",
  price: "",
  companyName: "",
  sellerName: "",
  imageUrls: [] as string[],
  contactPhone: "",
  contactPhonePublic: false,
  contactMaxUrl: "",
  contactMaxPublic: false,
};

function statusLabel(status: string): string {
  if (status === "published") return "Опубликовано";
  if (status === "saved") return "Снято с публикации";
  return "Черновик";
}

export function AdminCatalogManualOffersPanel({ onChanged }: { onChanged?: () => void }) {
  const [offers, setOffers] = useState<ManualOffer[]>([]);
  const [form, setForm] = useState(emptyForm);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const res = await fetch("/api/admin/catalogs/source-offers/manual", { credentials: "include", cache: "no-store" });
    const data = (await res.json().catch(() => ({}))) as { offers?: ManualOffer[] };
    setOffers(data.offers ?? []);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function fill(offer: ManualOffer) {
    setEditingId(offer.id);
    setForm({
      title: offer.title,
      description: offer.description,
      categorySlug: offer.categorySlug || "remont",
      city: offer.city,
      price: offer.priceAmount ? String(offer.priceAmount) : "",
      companyName: offer.companyName,
      sellerName: offer.sellerName,
      imageUrls: offer.imageUrls,
      contactPhone: offer.contactPhone,
      contactPhonePublic: offer.contactPhonePublic,
      contactMaxUrl: offer.contactMaxUrl,
      contactMaxPublic: offer.contactMaxPublic,
    });
    setError("");
    setMessage("");
  }

  function payload() {
    return {
      id: editingId,
      title: form.title,
      description: form.description,
      categorySlug: form.categorySlug,
      city: form.city,
      priceAmount: form.price.trim() ? Number(form.price) : null,
      companyName: form.companyName,
      sellerName: form.sellerName,
      imageUrls: form.imageUrls,
      contactPhone: form.contactPhone,
      contactPhonePublic: form.contactPhonePublic,
      contactMaxUrl: form.contactMaxUrl,
      contactMaxPublic: form.contactMaxPublic,
    };
  }

  async function save() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/admin/catalogs/source-offers/manual", {
        method: editingId ? "PATCH" : "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload()),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; offer?: ManualOffer };
      if (!res.ok || !data.ok || !data.offer) {
        setError(data.message || "Не удалось сохранить");
        return;
      }
      setMessage(editingId ? "Изменения сохранены" : "Черновик сохранён");
      setEditingId(data.offer.id);
      await load();
      onChanged?.();
    } catch {
      setError("Ошибка сети");
    } finally {
      setBusy(false);
    }
  }

  async function act(action: "publish" | "unpublish", id: number) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const res = await fetch("/api/admin/catalogs/source-offers/manual", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, id }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!res.ok || !data.ok) {
        setError(data.message || "Не удалось изменить публикацию");
        return;
      }
      setMessage(action === "publish" ? "Предложение опубликовано" : "Предложение снято с публикации");
      await load();
      onChanged?.();
    } catch {
      setError("Ошибка сети");
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: number) {
    if (!window.confirm("Удалить предложение каталога? Это действие нельзя отменить.")) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/admin/catalogs/source-offers/manual", {
        method: "DELETE",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string };
      if (!res.ok || !data.ok) {
        setError(data.message || "Не удалось удалить");
        return;
      }
      if (editingId === id) {
        setEditingId(null);
        setForm(emptyForm);
      }
      setMessage("Предложение удалено");
      await load();
      onChanged?.();
    } catch {
      setError("Ошибка сети");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Новое предложение</h2>
        <p className="mt-1 text-sm text-black/55">
          Черновик не виден на сайте. Публичная страница показывает только опубликованные предложения.
        </p>
      </div>

      <form
        className="grid gap-3 rounded-2xl border border-black/10 bg-white p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <label className="grid gap-1 text-sm">
          <span className="font-medium">Название</span>
          <input
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            className="h-10 rounded-lg border border-black/15 px-3"
            maxLength={200}
          />
        </label>
        <label className="grid gap-1 text-sm">
          <span className="font-medium">Описание</span>
          <textarea
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            className="min-h-24 rounded-lg border border-black/15 px-3 py-2"
            maxLength={280}
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Категория</span>
            <select
              value={form.categorySlug}
              onChange={(e) => setForm((f) => ({ ...f, categorySlug: e.target.value }))}
              className="h-10 rounded-lg border border-black/15 px-3"
            >
              {CATALOG_CATEGORY_SEED.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.title}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Цена, ₽</span>
            <input
              value={form.price}
              onChange={(e) => setForm((f) => ({ ...f, price: e.target.value }))}
              inputMode="numeric"
              className="h-10 rounded-lg border border-black/15 px-3"
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Город</span>
            <input
              value={form.city}
              onChange={(e) => setForm((f) => ({ ...f, city: e.target.value }))}
              className="h-10 rounded-lg border border-black/15 px-3"
            />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="font-medium">Компания или поставщик</span>
            <input
              value={form.companyName}
              onChange={(e) => setForm((f) => ({ ...f, companyName: e.target.value }))}
              className="h-10 rounded-lg border border-black/15 px-3"
            />
          </label>
          <label className="grid gap-1 text-sm sm:col-span-2">
            <span className="font-medium">Контактное лицо</span>
            <input
              value={form.sellerName}
              onChange={(e) => setForm((f) => ({ ...f, sellerName: e.target.value }))}
              className="h-10 rounded-lg border border-black/15 px-3"
            />
          </label>
        </div>

        <div className="grid gap-2 text-sm">
          <span className="font-medium">Изображения</span>
          <input
            type="file"
            accept="image/*"
            multiple
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              e.currentTarget.value = "";
              if (files.length === 0) return;
              setBusy(true);
              setError("");
              void uploadFiles(files)
                .then((urls) => {
                  setForm((f) => ({ ...f, imageUrls: [...f.imageUrls, ...urls].slice(0, 8) }));
                })
                .catch(() => setError("Не удалось загрузить изображение"))
                .finally(() => setBusy(false));
            }}
          />
          {form.imageUrls.length > 0 ?
            <ul className="flex flex-wrap gap-2">
              {form.imageUrls.map((url) => (
                <li key={url} className="relative">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={url} alt="" className="h-16 w-16 rounded-lg object-cover" />
                  <button
                    type="button"
                    className="absolute right-0 top-0 rounded bg-white px-1 text-xs"
                    onClick={() => setForm((f) => ({ ...f, imageUrls: f.imageUrls.filter((item) => item !== url) }))}
                  >
                    Удалить
                  </button>
                </li>
              ))}
            </ul>
          : <p className="text-xs text-black/45">Можно сохранить черновик без фото. Для публикации нужна цена или изображение.</p>}
        </div>

        <div className="grid gap-2 rounded-xl bg-black/[0.03] p-3 text-sm">
          <div className="font-medium">Контакты на публичной странице</div>
          <input
            value={form.contactPhone}
            onChange={(e) => setForm((f) => ({ ...f, contactPhone: e.target.value }))}
            placeholder="Телефон"
            className="h-10 rounded-lg border border-black/15 px-3"
          />
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.contactPhonePublic}
              onChange={(e) => setForm((f) => ({ ...f, contactPhonePublic: e.target.checked }))}
            />
            Показывать телефон
          </label>
          <input
            value={form.contactMaxUrl}
            onChange={(e) => setForm((f) => ({ ...f, contactMaxUrl: e.target.value }))}
            placeholder="https://max.ru/u/…"
            className="h-10 rounded-lg border border-black/15 px-3"
          />
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={form.contactMaxPublic}
              onChange={(e) => setForm((f) => ({ ...f, contactMaxPublic: e.target.checked }))}
            />
            Показывать кнопку MAX
          </label>
        </div>

        {error ? <p className="text-sm text-red-700">{error}</p> : null}
        {message ? <p className="text-sm text-emerald-800">{message}</p> : null}

        <div className="flex flex-wrap gap-2">
          <button type="submit" disabled={busy} className="h-10 rounded-full bg-[#ff7a00] px-4 text-sm font-semibold text-black disabled:opacity-60">
            {busy ? "Сохранение…" : editingId ? "Сохранить изменения" : "Сохранить черновик"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setEditingId(null);
              setForm(emptyForm);
              setError("");
              setMessage("");
            }}
            className="h-10 rounded-full border border-black/15 px-4 text-sm"
          >
            Очистить форму
          </button>
        </div>
      </form>

      <ul className="space-y-3">
        {offers.map((offer) => (
          <li key={offer.id} className="rounded-2xl border border-black/10 bg-white p-4 text-sm">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="font-semibold">{offer.title}</div>
                <div className="mt-1 text-black/55">
                  {statusLabel(offer.status)}
                  {offer.publishedOfferId ? ` · № ${offer.publishedOfferId}` : ""}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="rounded-full border border-black/15 px-3 py-1" onClick={() => fill(offer)}>
                  Редактировать
                </button>
                {offer.status === "published" ?
                  <button type="button" disabled={busy} className="rounded-full border border-black/15 px-3 py-1" onClick={() => void act("unpublish", offer.id)}>
                    Снять с публикации
                  </button>
                : <button type="button" disabled={busy} className="rounded-full border border-black/15 px-3 py-1" onClick={() => void act("publish", offer.id)}>
                    Опубликовать
                  </button>}
                <button type="button" disabled={busy} className="rounded-full border border-red-200 px-3 py-1 text-red-800" onClick={() => void remove(offer.id)}>
                  Удалить
                </button>
              </div>
            </div>
          </li>
        ))}
      </ul>
      {offers.length === 0 ? <p className="text-sm text-black/50">Ручных предложений пока нет.</p> : null}
    </div>
  );
}
