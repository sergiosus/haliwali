"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { usePlatformMode } from "../lib/usePlatformMode";

/** Top-level site mode: listings, B2B catalogs, travel. */
export function SiteModeNav() {
  const pathname = usePathname();
  const { yandexMarketEnabled, yandexTravelEnabled } = usePlatformMode();
  const isCatalog = pathname === "/catalogs" || pathname.startsWith("/catalogs/");
  const isMarket = pathname === "/market" || pathname.startsWith("/market/");
  const isTravel = pathname === "/travel" || pathname.startsWith("/travel/");

  const base =
    "inline-flex h-9 items-center justify-center rounded-full border px-3.5 text-xs font-medium transition-colors sm:text-[13px]";
  const active = "border-black/15 bg-black/[0.06] text-black shadow-sm";
  const idle = "border-black/10 bg-white text-black/60 hover:border-black/15 hover:bg-black/[0.03] hover:text-black/80";

  return (
    <nav
      className="flex min-w-0 shrink-0 flex-wrap items-center gap-2"
      aria-label="Режим сайта"
    >
      <Link href="/" className={`${base} ${!isCatalog && !isMarket && !isTravel ? active : idle}`}>
        Объявления
      </Link>
      <Link href="/map" className={`${base} ${pathname === "/map" ? active : idle}`}>
        Карта
      </Link>
      <Link href="/catalogs" className={`${base} ${isCatalog ? active : idle}`}>
        Каталог предложений
      </Link>
      {yandexMarketEnabled ? (
        <Link href="/market" className={`${base} ${isMarket ? active : idle}`}>
          Яндекс Маркет
        </Link>
      ) : null}
      {yandexTravelEnabled ? (
        <Link href="/travel" className={`${base} ${isTravel ? active : idle}`}>
          Яндекс Путешествия
        </Link>
      ) : null}
    </nav>
  );
}
