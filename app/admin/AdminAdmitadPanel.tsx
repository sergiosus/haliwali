"use client";

import { useCallback, useEffect, useState } from "react";

type AdmitadStatus = {
  configured: boolean;
  encryptionKeyConfigured: boolean;
  postgresEnabled: boolean;
  connected: boolean;
  status: string;
  clientId: string;
  websiteId: number | null;
  websiteName: string;
  websiteSiteUrl: string;
  tokenExpiresAt: string | null;
  tokenScope: string;
  websites: Array<{
    id: number;
    name: string;
    status: string;
    site_url: string;
    kind?: string;
    verification_code?: string;
    validation_passed?: boolean;
  }>;
  connectedByUserId: string;
  connectedAt: string | null;
  lastSyncAt: string | null;
  lastError: string;
  campaignCount: number;
  selectedCampaignCount: number;
};

type AdmitadCampaign = {
  id: number;
  admitad_campaign_id: number;
  name: string;
  description: string;
  status: string;
  connection_status: string;
  goods_type: string;
  feed_csv_url: string | null;
  feed_xml_url: string | null;
  selected: boolean;
  selected_at: string | null;
  synced_at: string;
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: "include",
    cache: "no-store",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("ru-RU");
}

export default function AdminAdmitadPanel() {
  const [status, setStatus] = useState<AdmitadStatus | null>(null);
  const [campaigns, setCampaigns] = useState<AdmitadCampaign[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [websiteChoice, setWebsiteChoice] = useState<string>("");
  const [query, setQuery] = useState("");

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [st, cp] = await Promise.all([
        api<AdmitadStatus>("/api/admin/admitad/status"),
        api<{ campaigns: AdmitadCampaign[] }>("/api/admin/admitad/campaigns"),
      ]);
      setStatus(st);
      setCampaigns(cp.campaigns);
      if (st.websiteId != null) setWebsiteChoice(String(st.websiteId));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось загрузить статус Admitad.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = useCallback(
    async (key: string, fn: () => Promise<void>) => {
      setBusy(key);
      setError(null);
      setNotice(null);
      try {
        await fn();
        await refresh();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Ошибка операции Admitad.");
      } finally {
        setBusy(null);
      }
    },
    [refresh],
  );

  const connect = () =>
    run("connect", async () => {
      const res = await api<{ websites: AdmitadStatus["websites"] }>(
        "/api/admin/admitad/connect",
        { method: "POST", body: "{}" },
      );
      setNotice(`Подключено. Найдено площадок: ${res.websites.length}.`);
    });

  const selectWebsite = () =>
    run("website", async () => {
      const id = Number(websiteChoice);
      if (!Number.isFinite(id) || id <= 0) throw new Error("Выберите площадку.");
      await api("/api/admin/admitad/website", {
        method: "POST",
        body: JSON.stringify({ websiteId: id }),
      });
      setNotice("Площадка выбрана.");
    });

  const sync = () =>
    run("sync", async () => {
      const res = await api<{ synced: number }>("/api/admin/admitad/sync", {
        method: "POST",
        body: "{}",
      });
      setNotice(`Синхронизировано кампаний: ${res.synced}.`);
    });

  const toggleCampaign = (c: AdmitadCampaign) =>
    run(`sel-${c.id}`, async () => {
      await api("/api/admin/admitad/selection", {
        method: "POST",
        body: JSON.stringify({
          admitadCampaignId: c.admitad_campaign_id,
          enabled: !c.selected,
        }),
      });
    });

  const disconnect = () =>
    run("disconnect", async () => {
      await api("/api/admin/admitad/disconnect", { method: "POST", body: "{}" });
      setNotice("Admitad отключён, токены удалены.");
    });

  const filtered = campaigns.filter((c) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      String(c.admitad_campaign_id).includes(q) ||
      c.connection_status.toLowerCase().includes(q)
    );
  });

  if (loading && !status) {
    return <div className="text-sm text-black/60">Загрузка Admitad…</div>;
  }

  const ready = Boolean(status?.configured && status?.encryptionKeyConfigured && status?.postgresEnabled);

  return (
    <div className="space-y-6">
      <div className="rounded-3xl border border-black/10 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-lg font-semibold tracking-tight">Admitad</div>
            <div className="text-sm text-black/60">
              Подключение аккаунта вебмастера, синхронизация программ и выбор кампаний для будущего раздела магазина.
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={[
                "inline-flex items-center rounded-full border px-3 py-1 text-xs font-medium",
                status?.connected
                  ? "border-green-200 bg-green-50 text-green-700"
                  : status?.status === "error"
                    ? "border-red-200 bg-red-50 text-red-700"
                    : "border-black/15 bg-black/[0.04] text-black/60",
              ].join(" ")}
            >
              {status?.connected ? "Подключено" : status?.status === "error" ? "Ошибка" : "Не подключено"}
            </span>
            {status?.connected ? (
              <button
                type="button"
                onClick={disconnect}
                disabled={busy === "disconnect"}
                className="h-9 rounded-full border border-red-200 bg-white px-4 text-sm font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                {busy === "disconnect" ? "…" : "Отключить"}
              </button>
            ) : null}
          </div>
        </div>

        {!ready ? (
          <div className="mt-4 rounded-2xl border border-yellow-200 bg-yellow-50 p-4 text-sm text-yellow-900">
            Интеграция не настроена на сервере. Требуются переменные окружения{" "}
            <code className="rounded bg-black/5 px-1">ADMITAD_CLIENT_ID</code>,{" "}
            <code className="rounded bg-black/5 px-1">ADMITAD_CLIENT_SECRET</code> и{" "}
            <code className="rounded bg-black/5 px-1">ADMITAD_TOKEN_ENCRYPTION_KEY</code>, а также PostgreSQL.
            {!status?.postgresEnabled ? " (PostgreSQL сейчас не используется.)" : null}
          </div>
        ) : null}

        {status?.lastError ? (
          <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800">
            Последняя ошибка: {status.lastError}
          </div>
        ) : null}
        {error ? <div className="mt-4 text-sm text-red-700">{error}</div> : null}
        {notice ? <div className="mt-4 text-sm text-green-700">{notice}</div> : null}

        <div className="mt-5 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-2xl bg-black/[0.03] p-3">
            <div className="text-black/50">Клиент</div>
            <div className="font-medium">{status?.clientId || "—"}</div>
          </div>
          <div className="rounded-2xl bg-black/[0.03] p-3">
            <div className="text-black/50">Площадка</div>
            <div className="font-medium">
              {status?.websiteId ? `${status.websiteName} (#${status.websiteId})` : "не выбрана"}
            </div>
            {status?.websiteSiteUrl ? (
              <div className="text-xs text-black/50">{status.websiteSiteUrl}</div>
            ) : null}
          </div>
          <div className="rounded-2xl bg-black/[0.03] p-3">
            <div className="text-black/50">Токен действует до</div>
            <div className="font-medium">{fmtDate(status?.tokenExpiresAt ?? null)}</div>
          </div>
          <div className="rounded-2xl bg-black/[0.03] p-3">
            <div className="text-black/50">Синхронизация</div>
            <div className="font-medium">{fmtDate(status?.lastSyncAt ?? null)}</div>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-3">
          {!status?.connected ? (
            <button
              type="button"
              onClick={connect}
              disabled={!ready || busy === "connect"}
              className="h-10 rounded-full bg-black px-5 text-sm font-semibold text-white hover:bg-black/90 disabled:opacity-50"
            >
              {busy === "connect" ? "Подключение…" : "Подключить Admitad"}
            </button>
          ) : null}
          {status?.connected && status.websites.length > 0 ? (
            <>
              <select
                value={websiteChoice}
                onChange={(e) => setWebsiteChoice(e.target.value)}
                className="h-10 rounded-full border border-black/15 bg-white px-4 text-sm"
              >
                <option value="">— выберите площадку —</option>
                {status.websites.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.site_url || w.id})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={selectWebsite}
                disabled={busy === "website" || !websiteChoice}
                className="h-10 rounded-full border border-black/20 bg-white px-5 text-sm font-semibold hover:bg-black/5 disabled:opacity-50"
              >
                {busy === "website" ? "…" : "Выбрать площадку"}
              </button>
            </>
          ) : null}
          {status?.connected && status.websiteId != null ? (
            <button
              type="button"
              onClick={sync}
              disabled={busy === "sync"}
              className="h-10 rounded-full border border-black/20 bg-white px-5 text-sm font-semibold hover:bg-black/5 disabled:opacity-50"
            >
              {busy === "sync" ? "Синхронизация…" : "Синхронизировать программы"}
            </button>
          ) : null}
        </div>

        {status?.connected && status.websites.length > 0 ? (
          <div className="mt-4 overflow-x-auto rounded-2xl border border-black/10">
            <table className="min-w-full text-left text-sm">
              <thead>
                <tr className="border-b border-black/10 bg-black/[0.03] text-black/60">
                  <th className="px-4 py-2 font-medium">Площадка</th>
                  <th className="px-4 py-2 font-medium">URL</th>
                  <th className="px-4 py-2 font-medium">Статус</th>
                  <th className="px-4 py-2 font-medium">Верификация</th>
                </tr>
              </thead>
              <tbody>
                {status.websites.map((w) => (
                  <tr key={w.id} className="border-b border-black/5 last:border-0">
                    <td className="px-4 py-2 font-medium">
                      {w.name} <span className="text-black/40">#{w.id}</span>
                      {status.websiteId === w.id ? (
                        <span className="ml-2 rounded-full bg-green-50 px-2 py-0.5 text-xs text-green-700">
                          выбрана
                        </span>
                      ) : null}
                    </td>
                    <td className="px-4 py-2 text-black/70">{w.site_url || "—"}</td>
                    <td className="px-4 py-2 text-black/70">{w.status || "—"}</td>
                    <td className="px-4 py-2 text-black/70">
                      {w.validation_passed ? "пройдена" : w.verification_code ? "ожидает" : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>

      <div className="rounded-3xl border border-black/10 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-lg font-semibold tracking-tight">Программы Admitad</div>
            <div className="text-sm text-black/60">
              Синхронизированные кампании. Отметка «выбрана» разрешает кампанию для будущих публичных поверхностей —
              магазин остаётся выключенным до отдельного этапа.
            </div>
          </div>
          <div className="text-sm text-black/60">
            Всего: {status?.campaignCount ?? 0} · Выбрано: {status?.selectedCampaignCount ?? 0}
          </div>
        </div>

        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Поиск по названию или ID…"
          className="mt-4 h-10 w-full rounded-2xl border border-black/15 bg-white px-4 text-sm sm:max-w-sm"
        />

        <div className="mt-4 overflow-x-auto rounded-2xl border border-black/10">
          <table className="min-w-full text-left text-sm">
            <thead>
              <tr className="border-b border-black/10 bg-black/[0.03] text-black/60">
                <th className="px-4 py-2 font-medium">Кампания</th>
                <th className="px-4 py-2 font-medium">ID</th>
                <th className="px-4 py-2 font-medium">Статус</th>
                <th className="px-4 py-2 font-medium">Связь с площадкой</th>
                <th className="px-4 py-2 font-medium">Фид</th>
                <th className="px-4 py-2 font-medium">Выбрана</th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-black/50">
                    {status?.connected
                      ? "Кампании не синхронизированы — нажмите «Синхронизировать программы»."
                      : "Сначала подключите Admitad и выберите площадку."}
                  </td>
                </tr>
              ) : (
                filtered.map((c) => (
                  <tr key={c.id} className="border-b border-black/5 last:border-0">
                    <td className="max-w-md px-4 py-2">
                      <div className="font-medium">{c.name}</div>
                      {c.description ? (
                        <div className="line-clamp-2 text-xs text-black/50">{c.description}</div>
                      ) : null}
                    </td>
                    <td className="px-4 py-2 text-black/60">{c.admitad_campaign_id}</td>
                    <td className="px-4 py-2 text-black/60">{c.status || "—"}</td>
                    <td className="px-4 py-2">
                      <span
                        className={[
                          "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium",
                          c.connection_status === "active"
                            ? "border-green-200 bg-green-50 text-green-700"
                            : c.connection_status === "declined"
                              ? "border-red-200 bg-red-50 text-red-700"
                              : "border-black/15 bg-black/[0.04] text-black/60",
                        ].join(" ")}
                      >
                        {c.connection_status || "—"}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-black/60">
                      {c.feed_csv_url || c.feed_xml_url ? "есть" : "—"}
                    </td>
                    <td className="px-4 py-2">
                      <button
                        type="button"
                        onClick={() => toggleCampaign(c)}
                        disabled={busy === `sel-${c.id}`}
                        className={[
                          "inline-flex items-center rounded-full border px-3 py-1 text-xs font-semibold disabled:opacity-50",
                          c.selected
                            ? "border-green-300 bg-green-50 text-green-800"
                            : "border-black/15 bg-white text-black/60 hover:bg-black/5",
                        ].join(" ")}
                      >
                        {busy === `sel-${c.id}` ? "…" : c.selected ? "Выбрана" : "Выбрать"}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
