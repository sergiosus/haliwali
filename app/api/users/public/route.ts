import { NextResponse } from "next/server";
import { getPublicUserProfilesBatch, PUBLIC_USER_PROFILES_PATH } from "../../../lib/serverPublicUserProfile";

export const runtime = "nodejs";

const MAX_IDS = 100;

/** Batch public profiles: GET /api/users/public?ids=id1,id2,... */
export async function GET(req: Request) {
  const idsParam = new URL(req.url).searchParams.get("ids") ?? "";
  const ids = idsParam
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, MAX_IDS);
  if (ids.length === 0) {
    return NextResponse.json({ ok: true, users: {} });
  }
  const users = await getPublicUserProfilesBatch(ids, PUBLIC_USER_PROFILES_PATH);
  return NextResponse.json({ ok: true, users });
}
