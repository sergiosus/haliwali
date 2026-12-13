import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM encryption for Admitad tokens at rest.
 *
 * Key source: `ADMITAD_TOKEN_ENCRYPTION_KEY` — 32-byte key encoded as
 * 64 hex chars or base64url/base64 (43–44 chars). The key must never be
 * committed; it lives only in the server environment.
 *
 * Stored format: `v1.<iv>.<tag>.<ciphertext>` (all base64url).
 */

const PREFIX = "v1";
const KEY_BYTES = 32;
const IV_BYTES = 12;

export function admitadTokenKeyConfigured(): boolean {
  return parseKey(process.env.ADMITAD_TOKEN_ENCRYPTION_KEY) !== null;
}

function parseKey(raw: string | undefined | null): Buffer | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, "hex");
  try {
    const buf = Buffer.from(value, "base64url");
    if (buf.length === KEY_BYTES) return buf;
    const buf2 = Buffer.from(value, "base64");
    if (buf2.length === KEY_BYTES) return buf2;
  } catch {
    return null;
  }
  return null;
}

function requireKey(): Buffer {
  const key = parseKey(process.env.ADMITAD_TOKEN_ENCRYPTION_KEY);
  if (!key) {
    throw new Error(
      "ADMITAD_TOKEN_ENCRYPTION_KEY is not configured (64 hex chars or base64url 32-byte key).",
    );
  }
  return key;
}

export function encryptAdmitadSecret(plaintext: string): string {
  const key = requireKey();
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

export function decryptAdmitadSecret(payload: string): string {
  const key = requireKey();
  const parts = (payload ?? "").split(".");
  if (parts.length !== 4 || parts[0] !== PREFIX) {
    throw new Error("Invalid encrypted Admitad secret payload.");
  }
  const iv = Buffer.from(parts[1], "base64url");
  const tag = Buffer.from(parts[2], "base64url");
  const ct = Buffer.from(parts[3], "base64url");
  if (iv.length !== IV_BYTES || tag.length !== 16 || ct.length === 0) {
    throw new Error("Invalid encrypted Admitad secret payload.");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
}

/** True when the stored payload looks like our encrypted format (never plaintext). */
export function isEncryptedAdmitadSecret(payload: string | null | undefined): payload is string {
  return typeof payload === "string" && payload.startsWith(`${PREFIX}.`);
}
