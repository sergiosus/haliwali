import { NextResponse } from "next/server";
import { isValidPhone } from "../../../lib/identity";
import { parseMaxProfileUrl } from "../../../lib/listingPublicContact";
import { getOwnerDefaultContact } from "../../../lib/ownerDefaultContact";
import { adminPrivilegesActive } from "../../../lib/serverAdminSession";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Privileged admins may copy the owner's default public contacts into a listing form. */
export async function GET() {
  if (!(await adminPrivilegesActive())) {
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  }
  const contact = getOwnerDefaultContact();
  const maxUrl = parseMaxProfileUrl(contact.maxUrl);
  if (!contact.name || !isValidPhone(contact.phone) || !maxUrl) {
    return NextResponse.json(
      { ok: false, message: "Контакты владельца не заданы на сервере." },
      { headers: { "Cache-Control": "no-store, max-age=0" } },
    );
  }
  const res = NextResponse.json({
    ok: true,
    name: contact.name,
    phone: contact.phone,
    maxUrl,
  });
  res.headers.set("Cache-Control", "no-store, max-age=0");
  return res;
}
