// Regression tests for app/lib/jsonLd.ts - JSON-LD script-breakout escaping.
// Runs the real TypeScript source through the `typescript` compiler (devDependency)
// so no build step or extra test framework is required.
// Usage: node scripts/test-jsonld-escape.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcPath = join(root, "app", "lib", "jsonLd.ts");

const { outputText } = ts.transpileModule(readFileSync(srcPath, "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  fileName: srcPath,
});

const dir = mkdtempSync(join(tmpdir(), "jsonld-test-"));
const jsPath = join(dir, "jsonLd.cjs");
writeFileSync(jsPath, outputText);
const { serializeJsonLdForScript } = await import(pathToFileURL(jsPath).href);

test("escapes </script> breakout attempts", () => {
  const payload = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: "</script><script>alert(document.cookie)</script>",
    description: "x</SCRIPT ><svg onload=alert(1)>",
  };
  const html = serializeJsonLdForScript(payload);
  assert.equal(html.includes("<"), false, "serialized JSON-LD must not contain a literal '<'");
  assert.equal(html.includes("</script"), false);
  assert.deepEqual(JSON.parse(html), payload, "payload must round-trip through JSON.parse");
});

test("escapes mixed-case and nested script-breakout payloads", () => {
  const payload = [
    { a: "</ScRiPt>", b: { c: ["<script>", "</style><img src=x onerror=alert(1)>"] } },
    "plain & <> chars",
  ];
  const html = serializeJsonLdForScript(payload);
  assert.equal(/[<>]/.test(html), false);
  assert.deepEqual(JSON.parse(html), payload);
});

test("escapes HTML-significant chars but preserves valid structured data", () => {
  const payload = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    name: "A & B <C>",
    itemListElement: [{ "@type": "ListItem", position: 1, name: "Home" }],
  };
  const html = serializeJsonLdForScript(payload);
  const parsed = JSON.parse(html);
  assert.equal(parsed["@type"], "BreadcrumbList");
  assert.equal(parsed.name, "A & B <C>");
  assert.equal(parsed.itemListElement[0].position, 1);
});

test("escapes U+2028/U+2029 line separators", () => {
  const payload = { name: "a b c" };
  const html = serializeJsonLdForScript(payload);
  assert.equal(html.includes(" "), false);
  assert.equal(html.includes(" "), false);
  assert.deepEqual(JSON.parse(html), payload);
});

test("handles empty and primitive payloads", () => {
  assert.equal(serializeJsonLdForScript(null), "null");
  assert.equal(serializeJsonLdForScript({}), "{}");
  assert.equal(serializeJsonLdForScript([]), "[]");
});
