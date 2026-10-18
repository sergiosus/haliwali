import path from "node:path";
import { NextResponse } from "next/server";
import { checkIpRateLimit, extractIp } from "../../lib/serverAbuse";
import { denyIfMutationOriginForbidden } from "../../lib/serverCsrf";
import { getListingById } from "../../lib/serverListingsStore";
import { getUserIdFromSessionCookie } from "../../lib/serverSession";
import { appendReport } from "../../lib/serverTrustStore";

export const runtime = "nodejs";

const REASON_KEYS = new Set(["fraud", "prohibited", "spam", "insults", "false_info", "other"]);

const REASON_LABELS: Record<string, string> = {
  fraud: "Мошенничество",
  prohibited: "Запрещённый товар/услуга",
  spam: "Спам",
  insults: "Оскорбления",
  false_info: "Недостоверная информация",
  other: "Другое",
};

const RATE_PATH = path.join(process.cwd(), ".data", "report-rate.json");

export async function POST(req: Request) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const sessionUserId = ((await getUserIdFromSessionCookie()) ?? "").trim();
  const limit = await checkIpRateLimit({
    path: RATE_PATH,
    ip: extractIp(req),
    limit: 8,
    windowMs: 10 * 60 * 1000,
  });
  if (!limit.ok) {
    return NextResponse.json({ error: "RATE_LIMIT", message: "Слишком много жалоб. Попробуйте позже." }, { status: 429 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    targetType?: string;
    targetId?: string;
    reason?: string;
    comment?: string;
  };
  const targetType = body.targetType === "listing" || body.targetType === "user" ? body.targetType : "";
  const targetId = (body.targetId ?? "").trim();
  const reasonKey = typeof body.reason === "string" ? body.reason.trim() : "";
  const comment = typeof body.comment === "string" ? body.comment.trim().slice(0, 2000) : "";

  if (!targetType || !targetId || !REASON_KEYS.has(reasonKey)) {
    return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });
  }
  if (targetType === "user" && !sessionUserId) {
    return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  }
  if (targetType === "listing") {
    const listing = await getListingById(targetId);
    if (!listing) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  }

  await appendReport({
    reporterId: sessionUserId || "anonymous",
    targetType,
    targetId,
    reason: REASON_LABELS[reasonKey] ?? reasonKey,
    comment,
  });
  return NextResponse.json({ ok: true });
}
