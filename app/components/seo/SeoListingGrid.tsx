import type { Listing } from "../../lib/listingModel";
import { SeoListingCard } from "./SeoListingCard";

export function SeoListingGrid({ listings }: { listings: Listing[] }) {
  if (listings.length === 0) {
    return (
      <p className="rounded-2xl border border-black/[0.06] bg-white px-4 py-8 text-center text-sm text-black/50">
        Пока нет объявлений в этой категории. Загляните позже или посмотрите соседние разделы.
      </p>
    );
  }
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {listings.map((listing) => (
        <li key={listing.id}>
          <SeoListingCard listing={listing} />
        </li>
      ))}
    </ul>
  );
}

export function SeoListingGridClientHint() {
  // Public posting is gated by server flags; keep SEO pages free of a dead CTA.
  return null;
}
