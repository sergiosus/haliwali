import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackNavButton } from "../components/BackNavButton";
import { YandexTravelHotelsWidget } from "../components/travel/YandexTravelHotelsWidget";
import { isYandexTravelEnabled } from "../lib/partnerIntegrations";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Путешествия | Haliwali",
  description: "Поиск отелей через партнёрскую форму Яндекс Путешествий на Haliwali.",
  alternates: { canonical: "/travel" },
};

export default function TravelPage() {
  if (!isYandexTravelEnabled()) notFound();
  return (
    <div className="min-h-full min-w-0 overflow-x-hidden bg-black/[0.03] text-black">
      <div className="mx-auto w-full max-w-[1100px] px-4 sm:px-6">
        <header className="flex items-center py-4">
          <BackNavButton className="text-sm text-black/60 hover:text-black" />
        </header>

        <main className="pb-16 pt-2 md:pb-20 md:pt-4">
          <article
            className={[
              "mx-auto w-full min-w-0 max-w-[1024px] rounded-2xl border border-black/[0.08] bg-white px-6 py-8 shadow-[0_8px_30px_rgba(0,0,0,0.06)]",
              "sm:px-8 sm:py-9 md:px-10 md:py-10",
            ].join(" ")}
          >
            <h1 className="text-2xl font-semibold tracking-tight text-black md:text-3xl">Путешествия</h1>
            <h2 className="mt-6 text-lg font-semibold tracking-tight text-black md:text-xl">Поиск отелей</h2>
            <p className="mt-2 text-sm leading-relaxed text-black/65 md:text-[15px]">
              Подберите отель по датам и направлению. Форма открывает бронирование на сайте Яндекс Путешествий.
            </p>

            <div className="mt-6 min-w-0">
              <YandexTravelHotelsWidget />
            </div>

            <p className="mt-6 text-xs leading-relaxed text-black/50 md:text-[13px]">
              Реклама. Форма поиска отелей предоставляется партнёрской программой Яндекс Путешествий. Переход и
              бронирование выполняются на сайте travel.yandex.ru. Haliwali не является стороной сделки по проживанию и
              не обрабатывает оплату за отели.
            </p>
          </article>
        </main>
      </div>
    </div>
  );
}
