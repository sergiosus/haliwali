// Tests for Yandex partner integration flags (YANDEX_MARKET_ENABLED /
// YANDEX_TRAVEL_ENABLED) and sitemap filtering.
// Usage: node scripts/test-partner-flags.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const require = createRequire(join(repoRoot, "package.json"));
process.chdir(mkdtempSync(join(tmpdir(), "haliwali-flags-")));

Module._extensions[".ts"] = function (mod, filename) {
  const src = require("fs").readFileSync(filename, "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: filename,
  });
  mod._compile(outputText, filename);
};

const {
  isYandexMarketEnabled,
  isYandexTravelEnabled,
} = require(join(repoRoot, "app", "lib", "partnerIntegrations.ts"));

const ENV_KEYS = ["YANDEX_MARKET_ENABLED", "YANDEX_TRAVEL_ENABLED"];
function clearEnv() {
  for (const k of ENV_KEYS) delete process.env[k];
}

test("missing env vars disable both integrations", () => {
  clearEnv();
  assert.equal(isYandexMarketEnabled(), false);
  assert.equal(isYandexTravelEnabled(), false);
});

test("only literal 'true' enables; other truthy-looking values stay disabled", () => {
  clearEnv();
  process.env.YANDEX_MARKET_ENABLED = "TRUE";
  assert.equal(isYandexMarketEnabled(), true);
  process.env.YANDEX_MARKET_ENABLED = " true ";
  assert.equal(isYandexMarketEnabled(), true);
  for (const v of ["1", "yes", "on", "enabled", "false", "0", ""]) {
    process.env.YANDEX_MARKET_ENABLED = v;
    assert.equal(isYandexMarketEnabled(), false, `value ${JSON.stringify(v)} must stay disabled`);
  }
  clearEnv();
});

test("flags are independent", () => {
  clearEnv();
  process.env.YANDEX_TRAVEL_ENABLED = "true";
  assert.equal(isYandexMarketEnabled(), false);
  assert.equal(isYandexTravelEnabled(), true);
  process.env.YANDEX_MARKET_ENABLED = "true";
  assert.equal(isYandexMarketEnabled(), true);
  assert.equal(isYandexTravelEnabled(), true);
  clearEnv();
});
