"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";

const WIDGET_SCRIPT_SRC = "https://aflt.travel.yandex.ru/widgets/api.js";
const WIDGET_CONTAINER_ID = "travelWidget";
const AFFILIATE_CLID = "15575604";
const LOAD_TIMEOUT_MS = 20000;

type YaTravelAffiliateApi = {
  createWidget: (config: {
    type: "hotelsSearchForm";
    containerId: string;
    widgetParams: Record<string, never>;
    urlParams: {
      origin: string;
      partner: string;
      params: {
        affiliate_clid: string;
        service: string;
        utm_source: string;
        utm_medium: string;
      };
    };
    theme: "light";
  }) => void;
};

type TravelWindow = Window & {
  YaTravelAffiliate?: YaTravelAffiliateApi;
};

function createAffiliateWidget(api: YaTravelAffiliateApi) {
  api.createWidget({
    type: "hotelsSearchForm",
    containerId: WIDGET_CONTAINER_ID,
    widgetParams: {},
    urlParams: {
      origin: "https://travel.yandex.ru/",
      partner: "distribution",
      params: {
        affiliate_clid: AFFILIATE_CLID,
        service: "hotelsSearchForm",
        utm_source: "distribution",
        utm_medium: "cpa",
      },
    },
    theme: "light",
  });
}

export function YandexTravelHotelsWidget() {
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const startedRef = useRef(false);
  const cancelledRef = useRef(false);

  const start = useCallback(() => {
    if (cancelledRef.current || startedRef.current) return;
    const api = (window as TravelWindow).YaTravelAffiliate;
    if (!api?.createWidget) return;
    const container = document.getElementById(WIDGET_CONTAINER_ID);
    if (!container) return;
    startedRef.current = true;
    try {
      createAffiliateWidget(api);
      if (!cancelledRef.current) setStatus("ready");
    } catch {
      startedRef.current = false;
      if (!cancelledRef.current) setStatus("error");
    }
  }, []);

  useEffect(() => {
    cancelledRef.current = false;
    startedRef.current = false;
    const travelWindow = window as TravelWindow;

    function onLoaded() {
      travelWindow.removeEventListener("YaTravelAffiliateLoaded", onLoaded);
      start();
    }

    if (travelWindow.YaTravelAffiliate) {
      start();
    } else {
      travelWindow.addEventListener("YaTravelAffiliateLoaded", onLoaded);
    }

    const timeoutId = window.setTimeout(() => {
      if (!cancelledRef.current && !startedRef.current) setStatus("error");
    }, LOAD_TIMEOUT_MS);

    return () => {
      cancelledRef.current = true;
      window.clearTimeout(timeoutId);
      travelWindow.removeEventListener("YaTravelAffiliateLoaded", onLoaded);
      const container = document.getElementById(WIDGET_CONTAINER_ID);
      if (container) container.replaceChildren();
    };
  }, [start]);

  return (
    <div className="min-w-0 w-full overflow-x-hidden">
      {status === "loading" ? (
        <p className="mb-3 text-sm text-black/55" role="status">
          Загрузка формы поиска отелей…
        </p>
      ) : null}
      {status === "error" ? (
        <p className="mb-3 text-sm text-red-700" role="alert">
          Не удалось загрузить форму поиска. Обновите страницу или откройте{" "}
          <a
            href="https://travel.yandex.ru/"
            className="font-medium text-[#2563eb] underline underline-offset-2 hover:opacity-80"
            rel="noopener noreferrer"
            target="_blank"
          >
            Яндекс Путешествия
          </a>
          .
        </p>
      ) : null}
      <div id={WIDGET_CONTAINER_ID} className="min-h-[220px] min-w-0 w-full overflow-x-hidden" />
      <Script
        src={WIDGET_SCRIPT_SRC}
        strategy="afterInteractive"
        onLoad={start}
        onError={() => {
          if (!cancelledRef.current) setStatus("error");
        }}
      />
    </div>
  );
}
