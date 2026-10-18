/**
 * Public listing contacts. Safe to import from client and server.
 * Does not contain any owner's default phone or messenger URL.
 */

const MAX_HOSTS = new Set(["max.ru", "www.max.ru"]);

/** Accept only https URLs on max.ru. Returns the trimmed original string so path casing is preserved. */
export function parseMaxProfileUrl(raw: string): string | null {
  const t = raw.trim();
  if (!t || t.length > 500) return null;
  if (/\s/.test(t)) return null;
  let url: URL;
  try {
    url = new URL(t);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (!MAX_HOSTS.has(host)) return null;
  return t;
}

export function telHrefFromPhone(phone: string): string {
  const trimmed = phone.trim();
  const digits = trimmed.replace(/[^\d+]/g, "");
  const normalized = digits.startsWith("+") ? `+${digits.slice(1).replace(/\D/g, "")}` : digits.replace(/\D/g, "");
  return normalized ? `tel:${normalized}` : "";
}

export type ListingContactWriteInput = {
  phone?: string;
  authorPublicName?: string;
  contactPhonePublic?: boolean;
  contactMaxPublic?: boolean;
  contactMaxUrl?: string;
};

export type ListingContactWriteResult =
  | {
      ok: true;
      phone: string;
      authorPublicName?: string;
      contactPhonePublic: boolean;
      contactMaxPublic: boolean;
      contactMaxUrl: string;
    }
  | { ok: false; error: string; message: string };

/**
 * Admins set contact methods explicitly.
 * Non-admins cannot turn contacts on or replace a stored messenger URL.
 */
export function resolveListingContactWrite(opts: {
  isAdmin: boolean;
  body: Record<string, unknown>;
  /** Phone already parsed onto the listing draft. */
  draftPhone: string;
  /** Name already resolved for the listing draft. */
  draftAuthorPublicName?: string;
  previous?: {
    phone?: string;
    authorPublicName?: string;
    contactPhonePublic?: boolean;
    contactMaxPublic?: boolean;
    contactMaxUrl?: string;
  } | null;
}): ListingContactWriteResult {
  const prev = opts.previous ?? null;
  if (!opts.isAdmin) {
    return {
      ok: true,
      phone: prev ? (prev.phone ?? "").trim() : opts.draftPhone.trim(),
      authorPublicName: prev?.authorPublicName ?? opts.draftAuthorPublicName,
      contactPhonePublic: Boolean(prev?.contactPhonePublic),
      contactMaxPublic: Boolean(prev?.contactMaxPublic),
      contactMaxUrl: (prev?.contactMaxUrl ?? "").trim(),
    };
  }

  const phone =
    typeof opts.body.phone === "string" ? opts.body.phone.trim() : (opts.draftPhone ?? "").trim();
  const nameRaw =
    typeof opts.body.authorPublicName === "string"
      ? opts.body.authorPublicName.trim()
      : (opts.draftAuthorPublicName ?? "").trim();
  const phonePublic = opts.body.contactPhonePublic === true;
  const maxPublic = opts.body.contactMaxPublic === true;
  const maxRaw = typeof opts.body.contactMaxUrl === "string" ? opts.body.contactMaxUrl.trim() : "";
  const maxUrl = maxRaw ? parseMaxProfileUrl(maxRaw) : "";

  if (maxRaw && !maxUrl) {
    return {
      ok: false,
      error: "BAD_CONTACT_URL",
      message: "Ссылка MAX должна начинаться с https:// и вести на max.ru.",
    };
  }
  if (phonePublic && phone.replace(/\D/g, "").length < 7) {
    return {
      ok: false,
      error: "BAD_CONTACT_PHONE",
      message: "Укажите телефон, который можно показать посетителям.",
    };
  }
  if (maxPublic && !maxUrl) {
    return {
      ok: false,
      error: "BAD_CONTACT_URL",
      message: "Включите MAX только вместе со ссылкой на профиль max.ru.",
    };
  }

  return {
    ok: true,
    phone,
    authorPublicName: nameRaw.length >= 2 ? nameRaw : undefined,
    contactPhonePublic: phonePublic,
    contactMaxPublic: maxPublic,
    contactMaxUrl: maxUrl || "",
  };
}
