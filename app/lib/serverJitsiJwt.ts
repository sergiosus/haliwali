import { createHmac } from "node:crypto";
import { JITSI_DOMAIN, jitsiRoomNameForChatId } from "./jitsiRoomName";

/**
 * Jitsi JWT (HS256) support for private rooms.
 *
 * The application signs short-lived tokens server-side after call
 * authorization. The signing secret must only exist in server env
 * (`JITSI_JWT_APP_SECRET`) — it is never exposed to the browser.
 *
 * When `JITSI_JWT_APP_SECRET` is unset the token endpoint reports
 * `enabled: false` and the client joins without a token (anonymous
 * prosody mode). This allows a staged rollout:
 *   1. deploy app (secret unset) — behavior unchanged;
 *   2. set JITSI_JWT_* in app env — tokens issued, Jitsi still anonymous;
 *   3. enable JWT auth on Jitsi (ENABLE_AUTH=1, ENABLE_GUESTS=0) — enforced.
 */

export type JitsiJwtConfig = {
  appId: string;
  secret: string;
  audience: string;
  subject: string;
  ttlSeconds: number;
};

const DEFAULT_TTL_SECONDS = 2 * 60 * 60; // 2h — covers long calls; refresh remount refetches
const MIN_TTL_SECONDS = 60;
const MAX_TTL_SECONDS = 12 * 60 * 60;

export function getJitsiJwtConfig(): JitsiJwtConfig | null {
  const secret = (process.env.JITSI_JWT_APP_SECRET ?? "").trim();
  if (!secret) return null;
  const ttlRaw = Number.parseInt(process.env.JITSI_JWT_TTL_SECONDS ?? "", 10);
  const ttlSeconds =
    Number.isFinite(ttlRaw) && ttlRaw > 0
      ? Math.min(Math.max(ttlRaw, MIN_TTL_SECONDS), MAX_TTL_SECONDS)
      : DEFAULT_TTL_SECONDS;
  return {
    appId: (process.env.JITSI_JWT_APP_ID ?? "haliwali").trim() || "haliwali",
    secret,
    audience: (process.env.JITSI_JWT_AUDIENCE ?? "meet.jitsi").trim() || "meet.jitsi",
    subject: (process.env.JITSI_JWT_SUBJECT ?? "meet.jitsi").trim() || "meet.jitsi",
    ttlSeconds,
  };
}

function base64UrlEncode(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64url");
}

export type JitsiJwtClaims = {
  iss: string;
  aud: string;
  sub: string;
  room: string;
  iat: number;
  nbf: number;
  exp: number;
  context: {
    user: {
      id: string;
      name: string;
    };
  };
};

/** Deterministic Jitsi room name for an authorized call record (server-side only). */
export function jitsiRoomNameForCall(chatId: string): string {
  return jitsiRoomNameForChatId(chatId);
}

/**
 * Sign a Jitsi JWT. Claims follow the docker-jitsi-meet / prosody
 * `token_verification` expectations: `aud` = prosody host ("meet.jitsi"),
 * `iss` = JWT_APP_ID, `sub` = domain, `room` binds the token to one room,
 * `context.user` carries the display identity.
 */
export function signJitsiJwt(
  cfg: JitsiJwtConfig,
  opts: { userId: string; displayName?: string; roomName: string; nowMs?: number },
): { token: string; expiresAtMs: number; claims: JitsiJwtClaims } {
  const nowSec = Math.floor((opts.nowMs ?? Date.now()) / 1000);
  const displayName = (opts.displayName ?? "").trim().slice(0, 120) || "Участник";
  const claims: JitsiJwtClaims = {
    iss: cfg.appId,
    aud: cfg.audience,
    sub: cfg.subject,
    room: opts.roomName,
    iat: nowSec,
    nbf: nowSec - 30,
    exp: nowSec + cfg.ttlSeconds,
    context: {
      user: {
        id: opts.userId,
        name: displayName,
      },
    },
  };

  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(JSON.stringify(claims));
  const signature = createHmac("sha256", cfg.secret)
    .update(`${header}.${payload}`)
    .digest("base64url");

  return {
    token: `${header}.${payload}.${signature}`,
    expiresAtMs: claims.exp * 1000,
    claims,
  };
}

export { JITSI_DOMAIN };
