"use client";

import Link from "next/link";

const linkClass = "text-gray-500 hover:text-gray-700 hover:underline";

const FOOTER_LINKS = [
  { href: "/legal-info", label: "Юридическая информация" },
  { href: "/privacy", label: "Политика конфиденциальности" },
  { href: "/terms", label: "Пользовательское соглашение" },
  { href: "/about", label: "О сервисе" },
  { href: "/contact", label: "Обратная связь" },
] as const;

export function SiteFooter() {
  return (
    <footer className="border-t border-black/10">
      <div className="mx-auto flex max-w-7xl flex-col items-center gap-3 px-4 py-6 text-center text-sm text-gray-500 sm:px-6">
        <p>ООО «СМАРИН ГРУПП»</p>
        <nav
          aria-label="Сведения о сервисе"
          className="flex max-w-full flex-wrap items-center justify-center gap-y-1.5 xl:flex-nowrap"
        >
          {FOOTER_LINKS.map((item, index) => (
            <span key={item.href} className="inline-flex items-center whitespace-nowrap">
              <Link href={item.href} className={linkClass}>
                {item.label}
              </Link>
              {index < FOOTER_LINKS.length - 1 ? (
                <span className="px-2 text-gray-400" aria-hidden>
                  ·
                </span>
              ) : null}
            </span>
          ))}
        </nav>
        <p>© 2026 Haliwali</p>
      </div>
    </footer>
  );
}
