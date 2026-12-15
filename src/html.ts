import * as fs from 'fs';
import * as path from 'path';

import { serializeForScript } from './shared/payload';
import type { SummaryReport } from './types';

export { serializeForScript };

/** The global the viewer reads its payload from. */
export const DATA_GLOBAL = '__PLAYWRIGHT_SUMMARY_DATA__';

/** The placeholder the build pipeline writes into the HTML template. */
export const DATA_PLACEHOLDER = '/*__PLAYWRIGHT_SUMMARY_DATA__*/null';

/**
 * Injects a payload into the prebuilt single-file template.
 *
 * The template is bundled at package-build time, so at runtime this is a pure
 * string operation — no bundler, no network, no CDN.
 */
export function renderHtml(template: string, report: SummaryReport): string {
  const payload = serializeForScript(report);

  if (!template.includes(DATA_PLACEHOLDER)) {
    throw new Error(
      '[playwright-summary-reporter] The HTML template is missing its data placeholder. ' +
        'Rebuild the package with `npm run build:viewer`.',
    );
  }

  return template.replace(DATA_PLACEHOLDER, () => payload);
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
