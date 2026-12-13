import { NextResponse } from "next/server";
import { denyIfMutationOriginForbidden } from "../../../lib/serverCsrf";
import { getUserIdFromSessionCookie } from "../../../lib/serverSession";
import { moderationBlockedForbidden } from "../../../lib/serverUserModerationBlock";
import { getCall } from "../../../lib/serverCallsStore";
import { chatUserBlockedForbidden } from "../../../lib/serverChatUserBlock";
import { getJitsiJwtConfig, jitsiRoomNameForCall, signJitsiJwt } from "../../../lib/serverJitsiJwt";
import { fetchStoredUserById } from "../../../lib/serverUsersStore";
import path from "node:path";

export const runtime = "nodejs";

const USERS_PATH = path.join(process.cwd(), ".data", "verified-users.json");
const isDev = process.env.NODE_ENV === "development";

/**
 * POST /api/calls/jitsi-token { callId }
 *
 * Issues a short-lived Jitsi JWT for the authorized call room.
 * Authorization mirrors the calls API: session identity + call
 * participant + call state. The room name is derived server-side from
 * the stored call record — the client cannot choose a room.
 *
 * When Jitsi JWT auth is not configured on the server
 * (`JITSI_JWT_APP_SECRET` unset) the endpoint returns `enabled:false`
 * so the client keeps the current anonymous-join behavior.
 */
export async function POST(req: Request) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const userId = await getUserIdFromSessionCookie();
  if (!userId) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const modForbidden = await moderationBlockedForbidden(userId);
  if (modForbidden) return modForbidden;

  const body = (await req.json().catch(() => ({}))) as { callId?: string };
  const callId = String(body.callId ?? "").trim();
  if (!callId) return NextResponse.json({ error: "BAD_REQUEST" }, { status: 400 });

  const call = await getCall(callId);
  if (!call) return NextResponse.json({ error: "NOT_FOUND" }, { status: 404 });
  if (!call.participantIds.includes(userId)) {
    return NextResponse.json({ error: "FORBIDDEN" }, { status: 403 });
  }
  if (call.status === "ended" || call.status === "declined") {
    return NextResponse.json({ error: "NOT_ACTIVE" }, { status: 409 });
  }
  // Pending calls must be within their TTL; active calls stay joinable
  // even after expiresAt (it bounds the pending ring window, not talk time).
  if (call.status === "pending" && call.expiresAt <= Date.now()) {
    return NextResponse.json({ error: "EXPIRED" }, { status: 410 });
  }
  if (call.status !== "pending" && call.status !== "active") {
    return NextResponse.json({ error: "NOT_ACTIVE" }, { status: 409 });
  }

  const peerId = call.participantIds.find((id) => id !== userId);
  if (peerId) {
    const blockedForbidden = await chatUserBlockedForbidden(userId, peerId);
    if (blockedForbidden) return blockedForbidden;
  }

  const cfg = getJitsiJwtConfig();
  if (!cfg) {
    return NextResponse.json({ ok: true, enabled: false });
  }

  const caller = await fetchStoredUserById(USERS_PATH, userId);
  const stored =
    caller && typeof caller === "object"
      ? (caller as { displayName?: unknown; name?: unknown })
      : null;
  const displayName =
    String(stored?.displayName ?? "").trim() ||
    String(stored?.name ?? "").trim() ||
    "";

  const roomName = jitsiRoomNameForCall(call.chatId);
  const { token, expiresAtMs } = signJitsiJwt(cfg, {
    userId,
    displayName,
    roomName,
  });

  if (isDev) {
    console.info("[calls/jitsi-token] issued", { callId, userId, roomName });
  }

  return NextResponse.json({
    ok: true,
    enabled: true,
    token,
    room: roomName,
    expiresAt: expiresAtMs,
  });
}
