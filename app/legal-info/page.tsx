import type { Metadata } from "next";
import { BackNavButton } from "../components/BackNavButton";

const linkClass =
  "font-medium text-[#2563eb] underline underline-offset-2 hover:opacity-80 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]/35";

export const metadata: Metadata = {
  title: "Юридическая информация | Haliwali",
  description: "Сведения об операторе сервиса Haliwali — ООО «СМАРИН ГРУПП».",
  alternates: { canonical: "/legal-info" },
};

const DETAILS: { label: string; value: string }[] = [
  {
    label: "Полное наименование",
    value: "Общество с ограниченной ответственностью «СМАРИН ГРУПП»",
  },
  { label: "Сокращённое наименование", value: "ООО «СМАРИН ГРУПП»" },
  { label: "ОГРН", value: "1261800001176" },
  { label: "ИНН", value: "1800046648" },
  { label: "КПП", value: "180001001" },
  { label: "Генеральный директор", value: "Гришин Сергей Викторович" },
  {
    label: "Юридический адрес",
    value: "427120, Удмуртская Республика, Якшур-Бодьинский район, с. Лынга, ул. Западная, д. 13",
  },
];

export default function LegalInfoPage() {
  return (
    <div className="min-h-full bg-black/[0.03] text-black">
      <div className="mx-auto w-full max-w-[1100px] px-4 sm:px-6">
        <header className="flex items-center py-4">
          <BackNavButton className="text-sm text-black/60 hover:text-black" />
        </header>

        <main className="pb-16 pt-2 md:pb-20 md:pt-4">
          <article
            className={[
              "mx-auto w-full max-w-[1024px] rounded-2xl border border-black/[0.08] bg-white px-6 py-8 shadow-[0_8px_30px_rgba(0,0,0,0.06)]",
              "sm:px-8 sm:py-9 md:px-10 md:py-10",
            ].join(" ")}
          >
            <h1 className="text-2xl font-semibold tracking-tight text-black md:text-3xl">
              Юридическая информация
            </h1>
            <p className="mt-3 max-w-[720px] text-[15px] leading-[1.7] text-black/70 md:text-base">
              Оператор сервиса Haliwali.
            </p>

            <dl className="mt-8 max-w-[720px] space-y-4 text-[15px] leading-[1.6] text-black/80 md:text-base">
              {DETAILS.map((row) => (
                <div key={row.label}>
                  <dt className="font-medium text-black/90">{row.label}</dt>
                  <dd className="mt-1">{row.value}</dd>
                </div>
              ))}
              <div>
                <dt className="font-medium text-black/90">Сайт</dt>
                <dd className="mt-1">
                  <a href="https://haliwali.ru" className={linkClass}>
                    https://haliwali.ru
                  </a>
                </dd>
              </div>
            </dl>
          </article>
        </main>
      </div>
    </div>
  );
}
