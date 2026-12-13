import { NextResponse } from "next/server";
import { getPublicUserProfilesBatch, PUBLIC_USER_PROFILES_PATH } from "../../../../lib/serverPublicUserProfile";

export const runtime = "nodejs";

export async function GET(_req: Request, ctx: { params: Promise<{ userId: string }> }) {
  const { userId: raw } = await ctx.params;
  const id = decodeURIComponent(raw ?? "").trim();
  if (!id) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });

  const users = await getPublicUserProfilesBatch([id], PUBLIC_USER_PROFILES_PATH);
  const profile = users[id];
  if (!profile) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  return NextResponse.json(profile);
}
