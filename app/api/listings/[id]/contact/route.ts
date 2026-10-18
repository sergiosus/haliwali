import path from "node:path";
import { NextResponse } from "next/server";
import { isValidPhone, normalizePhone } from "../../../../lib/identity";
import { isListingPubliclyListed } from "../../../../lib/listingModel";
import { parseMaxProfileUrl, telHrefFromPhone } from "../../../../lib/listingPublicContact";
import { normalizeListingId } from "../../../../lib/listingId";
import { checkIpRateLimit, extractIp } from "../../../../lib/serverAbuse";
import { denyIfMutationOriginForbidden } from "../../../../lib/serverCsrf";
import { getListingById } from "../../../../lib/serverListingsStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RATE_PATH = path.join(process.cwd(), ".data", "contact-reveal-rate.json");

/**
 * Reveals only contact methods the administrator marked public.
 * The listing payload itself does not include the phone or MAX URL.
 * A button does not stop a determined scraper; the rate limit only slows bulk reads.
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const { id: raw } = await ctx.params;
  const id = normalizeListingId(raw ?? "");
  if (!id) return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });

  const ip = extractIp(req);
  const limit = await checkIpRateLimit({
    path: RATE_PATH,
    ip,
    limit: 40,
    windowMs: 10 * 60 * 1000,
  });
  if (!limit.ok) {
    return NextResponse.json(
      { error: "RATE_LIMIT", message: "Слишком много запросов. Попробуйте позже." },
      { status: 429 },
    );
  }

  let body: { kind?: string } = {};
  try {
    body = (await req.json()) as { kind?: string };
  } catch {
    body = {};
  }
  const kind = body.kind === "phone" || body.kind === "max" ? body.kind : "";
  if (!kind) return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });

  const listing = await getListingById(id);
  if (!listing || !isListingPubliclyListed(listing)) {
    return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  const resBody: { ok: true; phone?: string; tel?: string; maxUrl?: string } = { ok: true };

  if (kind === "phone" && listing.contactPhonePublic && isValidPhone(listing.phone ?? "")) {
    const phone = (listing.phone ?? "").trim();
    const tel = telHrefFromPhone(normalizePhone(phone) || phone);
    if (tel) {
      resBody.phone = phone;
      resBody.tel = tel;
    }
  }

  if (kind === "max" && listing.contactMaxPublic) {
    const maxUrl = parseMaxProfileUrl(listing.contactMaxUrl ?? "");
    if (maxUrl) resBody.maxUrl = maxUrl;
  }

  const res = NextResponse.json(resBody);
  res.headers.set("Cache-Control", "no-store, max-age=0");
  return res;
}
