import { NextResponse } from "next/server";
import { normalizePublicSiteOrigin, siteUrl } from "./siteUrl";

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function originFromConfiguredUrl(raw: string): string | null {
  const t = raw.trim().replace(/\/+$/, "");
  if (!t) return null;
  try {
    const url = new URL(t.includes("://") ? t : `https://${t}`);
    return `${url.protocol}//${url.host}`;
  } catch {
    return null;
  }
}

/** Origins explicitly trusted for cookie/session-backed mutations (CSRF mitigation via `Origin`). */
export function allowedMutationOrigins(): Set<string> {
  const s = new Set<string>();
  for (const raw of [
    process.env.NEXT_PUBLIC_SITE_URL ?? "",
    process.env.SITE_URL ?? "",
    siteUrl(),
  ]) {
    const configured = normalizePublicSiteOrigin(raw) ?? raw.trim();
    const o = originFromConfiguredUrl(configured);
    if (o) s.add(o);
  }
  return s;
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    const h = u.hostname.toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
  } catch {
    return false;
  }
}

function originFromReferer(referer: string | null): string | null {
  if (!referer?.trim()) return null;
  try {
    const u = new URL(referer.trim());
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

/**
 * For POST/PUT/PATCH/DELETE: require a trusted `Origin` (or `Referer` host in production)
 * matching configured site URLs (or loopback in development).
 */
export function denyIfMutationOriginForbidden(req: Request): NextResponse | null {
  const method = (req.method ?? "GET").toUpperCase();
  if (!MUTATING.has(method)) return null;

  const allowed = allowedMutationOrigins();
  const originHdr = req.headers.get("origin")?.trim() ?? "";
  const fromReferer = originFromReferer(req.headers.get("referer"));

  if (originHdr) {
    if (/^null$/i.test(originHdr)) {
      if (process.env.NODE_ENV === "production") {
        return NextResponse.json(
          { error: "FORBIDDEN", message: "Недопустимый запрос (origin)." },
          { status: 403 },
        );
      }
      return null;
    }
    if (process.env.NODE_ENV !== "production" && isLoopbackOrigin(originHdr)) return null;
    if (allowed.has(originHdr)) return null;
    return NextResponse.json({ error: "FORBIDDEN", message: "Недопустимый запрос (origin)." }, { status: 403 });
  }

  // No Origin: in production require Referer matching allowed site origins.
  if (process.env.NODE_ENV === "production") {
    if (fromReferer && allowed.has(fromReferer)) return null;
    return NextResponse.json(
      { error: "FORBIDDEN", message: "Недопустимый запрос (origin)." },
      { status: 403 },
    );
  }

  return null;
}
