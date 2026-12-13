import { NextResponse } from "next/server";
import { checkIdentifierRateLimit, checkIpRateLimit, extractIp } from "./serverAbuse";

/** Slack for multipart boundaries/fields around the file payload. */
export const UPLOAD_BODY_OVERHEAD_BYTES = 256 * 1024;

/**
 * Read the full request body with a hard byte cap enforced *during* transfer.
 * Returns the buffer, or null when the cap is exceeded (caller should 413).
 * Content-Length is never trusted — chunked/absent lengths are handled identically.
 */
export async function readRequestBodyWithCap(req: Request, maxBytes: number): Promise<Buffer | null> {
  const body = req.body;
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

/** Cheap pre-check only — NOT authoritative (spoofable/missing on chunked requests). */
export function contentLengthExceeds(req: Request, maxBytes: number): boolean {
  const raw = req.headers.get("content-length");
  if (!raw) return false;
  const n = Number(raw);
  return Number.isFinite(n) && n > maxBytes;
}

/**
 * Authenticated-user rate limit (primary, unspoofable) + IP rate limit
 * (secondary, depends on proxy overwriting X-Forwarded-For).
 * Store failures propagate — callers must not swallow them (fail closed).
 * Returns a 429 response when limited, or null when allowed.
 */
export async function enforceUploadRateLimits(opts: {
  req: Request;
  userId: string;
  ipRatePath: string;
  userScope: string;
  userLimit: number;
  ipLimit: number;
  windowMs: number;
}): Promise<NextResponse | null> {
  const uid = opts.userId.trim();
  if (uid) {
    const userRl = await checkIdentifierRateLimit({
      scope: opts.userScope,
      identifier: uid,
      limit: opts.userLimit,
      windowMs: opts.windowMs,
    });
    if (!userRl.ok) {
      return NextResponse.json({ error: "RATE_LIMIT" }, { status: 429 });
    }
  }
  const ipRl = await checkIpRateLimit({
    path: opts.ipRatePath,
    ip: extractIp(opts.req),
    limit: opts.ipLimit,
    windowMs: opts.windowMs,
  });
  if (!ipRl.ok) {
    return NextResponse.json({ error: "RATE_LIMIT" }, { status: 429 });
  }
  return null;
}
