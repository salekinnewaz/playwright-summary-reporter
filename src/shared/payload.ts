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

/** The character set a base64 payload is drawn from. */
const B64_ALPHABET = /^[A-Za-z0-9+/]+=*$/;

/** Decodes base64 into bytes without assuming a Node `Buffer`. */
function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }

  return bytes;
}

/** Encodes bytes as base64 without assuming a Node `Buffer`. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';

  // Chunked so a multi-megabyte payload cannot blow the argument limit of
  // `String.fromCharCode`, which silently truncates rather than throwing.
  const CHUNK = 0x8000;

  for (let index = 0; index < bytes.length; index += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(index, index + CHUNK));
  }

  return btoa(binary);
}

/** Gunzips bytes into UTF-8 text. */
async function gunzipToText(bytes: Uint8Array): Promise<string> {
  // Copied into a plain `ArrayBuffer` because a `Uint8Array`'s buffer is typed
  // `ArrayBufferLike`, which the DOM lib refuses to treat as a `BlobPart`.
  const buffer = new ArrayBuffer(bytes.byteLength);

  new Uint8Array(buffer).set(bytes);

  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'));

  return new Response(stream).text();
}

/** Gzips UTF-8 text into bytes. */
export async function gzipText(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));

  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Reads the text of an embedded payload back into a report.
 *
 * The placeholder is always a JSON document, which is what makes the two wire
 * formats a single parse path rather than two: a compressed payload is a JSON
 * *string* holding base64, and an uncompressed one is the report object
 * itself. Anything that starts with `{` is therefore already the report, and
 * anything that starts with `"` is base64 that still has to be inflated.
 *
 * A payload that is neither is not one this reporter wrote, and saying so is
 * better than rendering an empty report.
 */
export async function decodePayload(text: string): Promise<unknown> {
  const trimmed = text.trim();

  if (trimmed.length === 0 || trimmed === 'null') {
    return undefined;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('[playwright-summary-reporter] The embedded payload is not valid JSON.');
  }

  if (typeof parsed !== 'string') {
    return parsed;
  }

  if (!B64_ALPHABET.test(parsed)) {
    throw new Error('[playwright-summary-reporter] The embedded payload is neither a report nor compressed data.');
  }

  try {
    return JSON.parse(await gunzipToText(base64ToBytes(parsed)));
  } catch {
    throw new Error(
      '[playwright-summary-reporter] The compressed payload could not be inflated. ' +
        'This browser may not support DecompressionStream, which the report needs to read itself.',
    );
  }
}
