import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BackNavButton } from "../components/BackNavButton";
import { isYandexMarketEnabled } from "../lib/partnerIntegrations";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Яндекс Маркет | Haliwali",
  description:
    "Переход в Яндекс Маркет — маркетплейс с миллионами товаров и быстрой доставкой. Покупки совершаются на сайте Яндекс Маркета.",
  alternates: { canonical: "/market" },
};

const MARKET_URL = "https://market.yandex.ru/?clid=15576455";

const linkClass =
  "inline-flex h-11 items-center justify-center rounded-full bg-black px-6 text-sm font-semibold text-white transition-colors hover:bg-black/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-black/30 sm:text-[15px]";

export default function MarketPage() {
  if (!isYandexMarketEnabled()) notFound();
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
            <h1 className="text-2xl font-semibold tracking-tight text-black md:text-3xl">Яндекс Маркет</h1>
            <p className="mt-3 max-w-[720px] text-[15px] leading-relaxed text-black/65 md:text-base">
              Яндекс Маркет — маркетплейс, где можно найти электронику, товары для дома, одежду и миллионы других
              товаров с быстрой доставкой. Каталог, цены, наличие и оформление заказа доступны на сайте Яндекс Маркета.
            </p>

            <div className="mt-6 min-w-0">
              <a
                href={MARKET_URL}
                target="_blank"
                rel="noopener noreferrer sponsored"
                className={linkClass}
              >
                Перейти в Яндекс Маркет
              </a>
            </div>

            <p className="mt-6 text-xs leading-relaxed text-black/50 md:text-[13px]">
              Реклама. Переход выполняется на сайт market.yandex.ru. Haliwali не продаёт товары Яндекс Маркета, не
              является стороной сделки и не обрабатывает оплату. Покупки, доставка и возвраты регулируются правилами
              Яндекс Маркета. Рекламодатель: ООО «Яндекс Маркет», ИНН 9704254424. ERID:{" "}
              <span className="font-medium text-black/60">MvGzQC9JbZnS6fV7C3JpBXNW</span>.
            </p>
          </article>
        </main>
      </div>
    </div>
  );
}
