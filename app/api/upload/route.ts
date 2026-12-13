import { NextResponse } from "next/server";
import path from "path";
import fs from "fs/promises";
import { randomUUID } from "node:crypto";
import { fileTypeFromBuffer } from "file-type";
import { LISTING_PHOTO_ALLOWED_MIMES, LISTING_PHOTO_MAX_BYTES } from "../../lib/listingPhotoLimits";
import { denyIfMutationOriginForbidden } from "../../lib/serverCsrf";
import { getUserIdFromSessionCookie } from "../../lib/serverSession";
import { moderationBlockedForbidden } from "../../lib/serverUserModerationBlock";
import { adminPrivilegesActive } from "../../lib/serverAdminSession";
import {
  isPublicPostingEnabled,
  PLATFORM_POSTING_DISABLED_MESSAGE,
} from "../../lib/platformMode";
import {
  contentLengthExceeds,
  enforceUploadRateLimits,
  readRequestBodyWithCap,
  UPLOAD_BODY_OVERHEAD_BYTES,
} from "../../lib/serverUploadGuard";

export const runtime = "nodejs";

const ALLOWED_MIMES = new Set<string>(LISTING_PHOTO_ALLOWED_MIMES);

const BODY_CAP_BYTES = LISTING_PHOTO_MAX_BYTES + UPLOAD_BODY_OVERHEAD_BYTES;
const RATE_WINDOW_MS = 60 * 60 * 1000;
const USER_RATE_LIMIT = 30;
const IP_RATE_LIMIT = 60;

function extFromMime(mime: string) {
  if (mime === "image/jpeg") return "jpg";
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  return "";
}

export async function POST(req: Request) {
  const csrf = denyIfMutationOriginForbidden(req);
  if (csrf) return csrf;

  const userId = await getUserIdFromSessionCookie();
  if (!userId) return NextResponse.json({ error: "UNAUTHORIZED" }, { status: 401 });
  const modForbidden = await moderationBlockedForbidden(userId);
  if (modForbidden) return modForbidden;

  const admin = await adminPrivilegesActive();
  if (!isPublicPostingEnabled() && !admin) {
    return NextResponse.json(
      { error: "POSTING_DISABLED", message: PLATFORM_POSTING_DISABLED_MESSAGE },
      { status: 403 },
    );
  }

  if (contentLengthExceeds(req, BODY_CAP_BYTES)) {
    return NextResponse.json({ error: "File too large" }, { status: 413 });
  }

  const limited = await enforceUploadRateLimits({
    req,
    userId,
    ipRatePath: ".data/listing-upload-ip-rate-limits.json",
    userScope: "upload_listing_user",
    userLimit: USER_RATE_LIMIT,
    ipLimit: IP_RATE_LIMIT,
    windowMs: RATE_WINDOW_MS,
  });
  if (limited) return limited;

  const body = await readRequestBodyWithCap(req, BODY_CAP_BYTES);
  if (!body) {
    return NextResponse.json({ error: "File too large" }, { status: 413 });
  }
  if (body.length === 0) {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }

  const reparsed = new Request(req.url, {
    method: req.method,
    headers: req.headers,
    body: new Uint8Array(body),
  });
  const form = await reparsed.formData();
  const file = form.get("file");
  if (!file || !(file instanceof File)) {
    return NextResponse.json({ error: "No file provided" }, { status: 400 });
  }

  if (!file.size || file.size > LISTING_PHOTO_MAX_BYTES) {
    return NextResponse.json({ error: "File too large" }, { status: 413 });
  }

  const uploadsDir = path.join(process.cwd(), "public", "uploads");
  await fs.mkdir(uploadsDir, { recursive: true });

  const buf = Buffer.from(await file.arrayBuffer());
  const ft = await fileTypeFromBuffer(buf);
  const mime = ft?.mime ?? "";
  if (!ALLOWED_MIMES.has(mime)) {
    return NextResponse.json({ error: "Invalid file type" }, { status: 415 });
  }
  const ext = extFromMime(mime);
  if (!ext) return NextResponse.json({ error: "Invalid file type" }, { status: 415 });

  // TODO(VPS): integrate antivirus scanning (e.g., ClamAV) and quarantine on detection.
  const filename = `${randomUUID()}.${ext}`;
  const outPath = path.join(uploadsDir, filename);
  await fs.writeFile(outPath, buf);

  return NextResponse.json({ url: `/uploads/${filename}` });
}

