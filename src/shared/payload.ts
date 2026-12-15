/**
 * Script-safe payload serialisation shared by the Node reporter and the
 * browser viewer.
 *
 * Nothing here may touch Node built-ins — the viewer uses it to write a clean
 * standalone HTML export.
 */

/**
 * Serialises a payload for safe embedding inside a `<script>` element.
 *
 * `</script>` and `<!--` are the two sequences that can terminate or comment
 * out a script block regardless of JSON quoting, so every `<` and `>` becomes
 * a `\\u003c` / `\\u003e` escape — which is valid JSON and cannot be confused
 * with markup. U+2028 and U+2029 are escaped for the same reason: JavaScript
 * treats them as line terminators inside string literals, so a raw one turns
 * otherwise valid JSON into a syntax error.
 */
export function serializeForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}
