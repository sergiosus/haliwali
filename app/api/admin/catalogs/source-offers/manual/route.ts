import { NextResponse } from "next/server";
import { getAdminPrivilegedFailure, restDenyPrivilegedAdminResponse } from "../../../../../lib/serverAdminSession";
import {
  createManualSourceOffer,
  deleteManualSourceOffer,
  getManualSourceOffer,
  listManualSourceOffers,
  parseManualOfferWrite,
  publishManualSourceOffer,
  unpublishManualSourceOffer,
  updateManualSourceOffer,
} from "../../../../../lib/serverCatalogManualOffer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function denyAdmin() {
  return getAdminPrivilegedFailure().then(restDenyPrivilegedAdminResponse);
}

export async function GET() {
  const deny = await denyAdmin();
  if (deny) return deny;
  const offers = await listManualSourceOffers();
  return NextResponse.json({ ok: true, offers });
}

export async function POST(req: Request) {
  const deny = await denyAdmin();
  if (deny) return deny;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action ?? "");
  const id = Number(body.id);

  if (action === "publish" || action === "unpublish") {
    if (!Number.isFinite(id) || id <= 0) {
      return NextResponse.json({ ok: false, message: "Не выбрано предложение" }, { status: 400 });
    }
    if (action === "unpublish") {
      const item = await unpublishManualSourceOffer(id);
      if (!item) return NextResponse.json({ ok: false, message: "Предложение не найдено" }, { status: 404 });
      return NextResponse.json({ ok: true, offer: item });
    }
    const result = await publishManualSourceOffer(id);
    if (!result.ok) return NextResponse.json({ ok: false, message: result.message }, { status: 400 });
    return NextResponse.json({ ok: true, offer: result.item });
  }

  const parsed = parseManualOfferWrite(body);
  if (!parsed.ok) return NextResponse.json({ ok: false, message: parsed.message }, { status: 400 });
  const offer = await createManualSourceOffer(parsed.value);
  return NextResponse.json({ ok: true, offer });
}

export async function PATCH(req: Request) {
  const deny = await denyAdmin();
  if (deny) return deny;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = Number(body.id);
  if (!Number.isFinite(id) || id <= 0) {
    return NextResponse.json({ ok: false, message: "Не выбрано предложение" }, { status: 400 });
  }
  if (!("imageUrls" in body)) {
    const existing = await getManualSourceOffer(id);
    if (existing) body.imageUrls = existing.imageUrls;
  }
  const parsed = parseManualOfferWrite(body);
  if (!parsed.ok) return NextResponse.json({ ok: false, message: parsed.message }, { status: 400 });
  const offer = await updateManualSourceOffer(id, parsed.value);
  if (!offer) return NextResponse.json({ ok: false, message: "Предложение не найдено" }, { status: 404 });
  return NextResponse.json({ ok: true, offer });
}

export async function DELETE(req: Request) {
  const deny = await denyAdmin();
  if (deny) return deny;
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = Number(body.id);
  if (!Number.isFinite(id) || id <= 0) {
    return NextResponse.json({ ok: false, message: "Не выбрано предложение" }, { status: 400 });
  }
  const existing = await getManualSourceOffer(id);
  if (!existing) return NextResponse.json({ ok: false, message: "Предложение не найдено" }, { status: 404 });
  const ok = await deleteManualSourceOffer(id);
  return NextResponse.json({ ok });
}
