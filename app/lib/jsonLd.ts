/**
 * Serialize a JSON-LD payload for embedding inside <script type="application/ld+json">.
 *
 * JSON.stringify does not escape "<", so a string value containing "</script>"
 * would terminate the script element early and allow HTML/JS injection.
 * Escaping "<" (and ">"/"&" defensively, plus JS line separators) as JSON unicode
 * escapes keeps the payload valid JSON while making script-element breakout
 * impossible.
 */
export function serializeJsonLdForScript(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}
