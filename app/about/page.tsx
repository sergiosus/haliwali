import Link from "next/link";
import { BackNavButton } from "../components/BackNavButton";
import { legalDocumentBodyClass } from "../lib/legalDocumentBodyClass";

const linkClass =
  "font-medium text-[#2563eb] underline underline-offset-2 hover:opacity-80 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563eb]/35";

export default function AboutPage() {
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
            <h1 className="text-2xl font-semibold tracking-tight text-black md:text-3xl">О сервисе Haliwali</h1>

            <div className={`mt-8 ${legalDocumentBodyClass}`}>
              <section className="space-y-3">
                <p>Haliwali — это онлайн-платформа для размещения объявлений и взаимодействия пользователей.</p>
                <p>
                  Сервис позволяет пользователям публиковать предложения, находить исполнителей, товары и услуги, а также
                  общаться друг с другом напрямую.
                </p>
                <p>
                  Haliwali не является стороной сделок и не участвует в расчетах между пользователями. Все договоренности
                  и расчеты осуществляются напрямую между участниками.
                </p>
                <p>
                  Сервис может использовать сторонние технологии и решения для обеспечения работы отдельных функций,
                  включая карты и средства коммуникации.
                </p>
                <p>
                  В настоящее время регистрация, вход и публикация объявлений для обычных пользователей временно
                  ограничены. Просмотр объявлений, поиск, карта и иные разрешённые разделы остаются доступными всем
                  посетителям.
                </p>
                <p>
                  Партнёрские разделы внешних сервисов — «Яндекс Маркет» и «Яндекс Путешествия» — в настоящее время
                  временно приостановлены. При их работе это переходы и формы на сайтах соответствующих сервисов:
                  Haliwali не продаёт товары Яндекс Маркета, не оказывает услуги бронирования и не является стороной
                  сделок на этих площадках. При переходе по партнёрским ссылкам может применяться партнёрское
                  вознаграждение; условия определяются соответствующей партнёрской программой.
                </p>
                <p>
                  Оператором сервиса является ООО «СМАРИН ГРУПП». Полные сведения об операторе опубликованы на странице{" "}
                  <Link href="/legal-info" className={linkClass}>
                    «Юридическая информация»
                  </Link>
                  .
                </p>
              </section>
            </div>
          </article>
        </main>
      </div>
    </div>
  );
}
