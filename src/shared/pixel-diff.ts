/**
 * The one pixel count and ratio every surface renders.
 *
 * `toHaveScreenshot` fails with a single, canonical sentence:
 *
 * ```text
 * 1204 pixels (ratio 0.19 of all image pixels) are different.
 * ```
 *
 * The drawer, the attachments tab, the cluster card and the Markdown all want
 * that number, and four independent regexes would be four ways to disagree.
 * The count is parsed **once**, at collection time, and stored on the record;
 * every surface renders the same string through {@link formatPixelMismatch}.
 *
 * The ratio is carried as the number Playwright printed rather than
 * recomputed from the images. Playwright derives it as
 * `ceil(count / (width × height) × 100) / 100` and prints two decimals —
 * a report that re-derived it from a different image pair would show a
 * plausible number that is not the one the run produced.
 *
 * Nothing here may touch Node built-ins: the viewer imports it.
 */

/** How many differing pixels a visual comparison found, and what share of the image that is. */
export interface PixelMismatch {
  /** Differing pixels, as Playwright counted them. */
  pixels: number;
  /** Share of all image pixels, already rounded by Playwright to two decimals. */
  ratio: number;
}

/**
 * Playwright's `toHaveScreenshot` mismatch sentence.
 *
 * Anchored to the whole clause, and the count is only accepted as an integer so
 * a sentence that merely mentions "1204 pixels" in passing is not mistaken for
 * a measurement. Playwright renders the count with no thousands separator
 * (`1204`, not `1,204`), and this reporter keeps whatever it finds — a raw
 * message written by a team is not Playwright's to reformat.
 */
const MISMATCH_PATTERN = /(\d+)\s+pixels?\s+\(ratio\s+(\d+(?:\.\d+)?)\s+of\s+all\s+image\s+pixels\)\s+are\s+different/i;

/**
 * Parses Playwright's pixel-mismatch sentence out of an error message.
 *
 * Returns `undefined` when the message carries no such measurement — a
 * visual failure whose error is only `expect(received).toBe(expected)` has no
 * pixel count, and inventing one would be a number about a run that never
 * produced it.
 */
export function parsePixelMismatch(message: string | undefined): PixelMismatch | undefined {
  if (!message) {
    return undefined;
  }

  const match = MISMATCH_PATTERN.exec(message);

  if (!match) {
    return undefined;
  }

  const pixels = Number(match[1]);
  const ratio = Number(match[2]);

  if (!Number.isFinite(pixels) || !Number.isFinite(ratio)) {
    return undefined;
  }

  return { pixels, ratio };
}

/**
 * The single string every surface renders for a pixel mismatch.
 *
 * Two decimals on the ratio because that is what Playwright printed and what a
 * reviewer will see in the terminal beside the report. The count is grouped
 * only at render time, so the stored value stays a plain number.
 */
export function formatPixelMismatch(mismatch: PixelMismatch): string {
  return `${mismatch.pixels.toLocaleString('en-US')} pixels (ratio ${mismatch.ratio.toFixed(2)})`;
}

/**
 * Whether two measurements describe the same comparison.
 *
 * Used where several tests share a root cause: a cluster can only show one
 * number, and it shows the one belonging to the test whose error it already
 * displays. A cluster whose members disagree is not silently averaged — the
 * disagreement is visible instead, because a visual root cause that produced
 * two different pixel counts is two different regressions wearing one
 * fingerprint.
 */
export function samePixelMismatch(a: PixelMismatch | undefined, b: PixelMismatch | undefined): boolean {
  if (!a || !b) {
    return a === b;
  }

  return a.pixels === b.pixels && a.ratio.toFixed(2) === b.ratio.toFixed(2);
}
