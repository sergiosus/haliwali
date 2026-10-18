import path from "node:path";
import { NextResponse } from "next/server";
import { revealManualOfferContact } from "../../../../../lib/serverCatalogManualOffer";
import { checkIpRateLimit, extractIp } from "../../../../../lib/serverAbuse";
import { denyIfMutationOriginForbidden } from "../../../../../lib/serverCsrf";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RATE_PATH = path.join(process.cwd(), ".data", "catalog-contact-reveal-rate.json");

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const { id: raw } = await ctx.params;
  const id = Number(raw);
  if (!Number.isFinite(id) || id <= 0) {
    return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });
  }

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

  const body = (await req.json().catch(() => ({}))) as { kind?: string };
  const kind = body.kind === "max" ? "max" : body.kind === "phone" ? "phone" : "";
  if (!kind) return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });

  const revealed = await revealManualOfferContact(id, kind);
  if (!revealed) {
    return NextResponse.json({ error: "NOT_AVAILABLE", message: "Контакт не опубликован" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, ...revealed });
}
