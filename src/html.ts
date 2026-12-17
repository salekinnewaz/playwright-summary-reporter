import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

import { compactReport } from './shared/compact';
import { serializeForScript } from './shared/payload';
import type { SummaryReport, WireReport } from './types';

export { serializeForScript };

/** The global the viewer reads its payload from. */
export const DATA_GLOBAL = '__PLAYWRIGHT_SUMMARY_DATA__';

/** The placeholder the build pipeline writes into the HTML template. */
export const DATA_PLACEHOLDER = '/*__PLAYWRIGHT_SUMMARY_DATA__*/null';

/** Options for {@link renderHtml}. */
export interface RenderHtmlOptions {
  /**
   * Whether to compact and gzip the payload. On by default — the file has to
   * stay openable at 10,000 tests, and a plain 21MB JSON blob is not.
   * Turning it off is only useful when a test wants to read the embedded
   * payload without inflating it.
   */
  compress?: boolean;
}

/** Compresses UTF-8 text to base64-encoded gzip. */
function gzipToBase64(text: string): string {
  return zlib.gzipSync(Buffer.from(text, 'utf8'), { level: 9 }).toString('base64');
}

/** Expands a base64-encoded gzip payload back into text. */
function base64ToText(value: string): string {
  return zlib.gunzipSync(Buffer.from(value, 'base64')).toString('utf8');
}

/**
 * Injects a payload into the prebuilt single-file template.
 *
 * The template is bundled at package-build time, so at runtime this is a pure
 * string operation — no bundler, no network, no CDN.
 *
 * The payload is compacted and gzipped, and embedded as a JSON *string* rather
 * than as an object. That keeps the assignment a single expression the boot
 * script can inflate, and it keeps `DATA_PLACEHOLDER` and `DATA_GLOBAL` exactly
 * as they were — the wire format changed underneath a contract that did not.
 */
export function renderHtml(
  template: string,
  report: SummaryReport,
  options: RenderHtmlOptions = {},
): string {
  if (!template.includes(DATA_PLACEHOLDER)) {
    throw new Error(
      '[playwright-summary-reporter] The HTML template is missing its data placeholder. ' +
        'Rebuild the package with `npm run build:viewer`.',
    );
  }

  const compress = options.compress !== false;
  const payload = serializeForScript(compress ? compactReport(report) : report);
  const expression = compress ? JSON.stringify(gzipToBase64(payload)) : payload;

  return template.replace(DATA_PLACEHOLDER, () => expression);
}

/**
 * Reads the payload back out of a rendered report.
 *
 * Node-side counterpart to the browser's boot script, for tests and tooling
 * that need to assert on what a report actually carries. It accepts both wire
 * formats — a gzipped base64 string and a plain object — because the report
 * itself does.
 */
export function readEmbeddedPayload(html: string): SummaryReport | WireReport | undefined {
  const pattern = new RegExp(`${DATA_GLOBAL}\\s*=\\s*([\\s\\S]*?);\\s*</script>`);
  const match = html.match(pattern);

  if (!match?.[1]) {
    return undefined;
  }

  const parsed: unknown = JSON.parse(match[1]);

  if (typeof parsed !== 'string') {
    return parsed as SummaryReport;
  }

  return JSON.parse(base64ToText(parsed)) as WireReport;
}

/** Resolves the baked-in template path relative to the compiled reporter. */
export function resolveTemplatePath(): string {
  return path.join(__dirname, 'template', 'report.html');
}

/** Reads the prebuilt template, returning `undefined` when it is missing. */
export function readTemplate(customPath?: string): string | undefined {
  const target = customPath ?? resolveTemplatePath();

  try {
    return fs.readFileSync(target, 'utf8');
  } catch {
    return undefined;
  }
}

/** Writes the rendered report, creating parent directories. */
export function writeHtml(file: string, html: string): boolean {
  try {
    const target = path.resolve(file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, html, 'utf8');

    return true;
  } catch {
    return false;
  }
}
