#!/usr/bin/env node
/**
 * Static safety tests for deploy/backups scripts.
 * Run: node scripts/test-backup-safety.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dailyPath = join(root, "deploy/backups/daily-backup.sh");
const offsitePath = join(root, "deploy/backups/offsite-backup.sh.example");

const daily = readFileSync(dailyPath, "utf8");
const offsite = readFileSync(offsitePath, "utf8");

test("daily-backup.sh exists and is bash", () => {
  assert.ok(existsSync(dailyPath));
  assert.ok(daily.startsWith("#!/usr/bin/env bash"));
});

test("daily backup fails closed on errors", () => {
  assert.ok(daily.includes("set -euo pipefail"));
  assert.ok(daily.includes("die "), "has die() error path");
});

test("dump integrity is verified before retention", () => {
  assert.ok(daily.includes("pg_restore --list"), "TOC integrity check");
  assert.ok(daily.indexOf("pg_restore --list") < daily.indexOf("retention"),
    "integrity check precedes retention section");
});

test("retention cannot delete below the keep-floor", () => {
  assert.ok(daily.includes("MIN_KEEP_DUMPS"), "dump keep floor");
  assert.ok(daily.includes("MIN_KEEP_UPLOADS"), "uploads keep floor");
  // The loop must skip the newest N before any deletion:
  assert.ok(daily.includes('-lt "$MIN_KEEP_DUMPS"'), "newest-N dumps protected");
  assert.ok(daily.includes('-lt "$MIN_KEEP_UPLOADS"'), "newest-N uploads protected");
});

test("partial files are never left as final artifacts", () => {
  assert.ok(daily.includes(".partial"), "writes to .partial first");
  assert.ok(daily.includes('mv "$TMP_DUMP"'), "atomic rename for dump");
});

test("offsite script enforces encryption before upload", () => {
  assert.ok(offsite.includes("gpg --batch"), "gpg encryption step");
  assert.ok(offsite.includes("--cipher-algo AES256"));
  assert.ok(offsite.includes("--passphrase-file"), "passphrase from file not CLI");
  const gpgIdx = offsite.indexOf("gpg --batch");
  const rcloneIdx = offsite.indexOf("rclone copy");
  assert.ok(gpgIdx !== -1 && rcloneIdx !== -1 && gpgIdx < rcloneIdx,
    "encryption happens before any rclone upload");
});

test("offsite refuses to run without passphrase file", () => {
  assert.ok(offsite.includes("PASS_FILE"), "passphrase file variable");
  assert.ok(/PASS_FILE.*missing|missing.*PASS_FILE|\[ -f "\$PASS_FILE" \]/.test(offsite),
    "explicit missing-file guard");
});

test("offsite verifies remote size after upload", () => {
  assert.ok(offsite.includes("rclone lsjson"), "remote object inspection");
  assert.ok(offsite.includes("remote size mismatch"), "size verification error");
});

test("offsite remote retention has a copy floor", () => {
  assert.ok(offsite.includes("MIN_REMOTE_COPIES"), "remote keep floor");
  assert.ok(offsite.includes("below floor"), "floor violation detection");
});

test("offsite verifies local dump integrity before upload", () => {
  assert.ok(offsite.includes("pg_restore --list"), "pre-upload integrity check");
  assert.ok(offsite.includes("refusing to upload"), "refusal path");
});

test("offsite is provider-agnostic (no hardcoded provider)") , () => {
  assert.ok(!/backblaze|wasabi|cloudflare|amazonaws|r2\.dev/i.test(offsite),
    "no provider hardcoded — rclone remote only");
  assert.ok(offsite.includes("rclone"), "rclone-based transport");
};

test("no secrets or credentials embedded in backup scripts", () => {
  for (const src of [daily, offsite]) {
    assert.ok(!/password\s*=\s*[^<\s]/i.test(src), "no literal passwords");
    assert.ok(!/aws_secret|client_secret\s*=/i.test(src), "no cloud creds");
  }
});
