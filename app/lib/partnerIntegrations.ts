/**
 * Yandex partner integration flags (Market affiliate link page, Travel widget).
 *
 * Env: YANDEX_MARKET_ENABLED / YANDEX_TRAVEL_ENABLED.
 * ONLY the literal value "true" (case-insensitive, trimmed) enables an
 * integration. Missing, empty or any other value keeps it disabled, so a
 * fresh deploy never exposes affiliate placements accidentally.
 *
 * Server routes/pages MUST call these helpers — UI hiding is cosmetic only.
 */

function isExplicitlyEnabled(raw: string | undefined): boolean {
  return raw !== undefined && raw.trim().toLowerCase() === "true";
}

export function isYandexMarketEnabled(): boolean {
  return isExplicitlyEnabled(process.env.YANDEX_MARKET_ENABLED);
}

export function isYandexTravelEnabled(): boolean {
  return isExplicitlyEnabled(process.env.YANDEX_TRAVEL_ENABLED);
}
