import { describe, expect, it } from 'vitest';

import {
  formatPixelMismatch,
  parsePixelMismatch,
  samePixelMismatch,
  type PixelMismatch,
} from '../src/shared/pixel-diff';

/**
 * The sentence these tests are built around is the one Playwright itself prints.
 *
 * `node_modules/playwright-core/lib/coreBundle.js` renders it as
 * `` `${count} pixels (ratio ${ratio.toFixed(2)} of all image pixels) are different.` ``
 * with `ratio = Math.ceil(count / (width * height) * 100) / 100` — a *ceiling*
 * to two decimals, which is why the report carries the printed ratio rather
 * than re-deriving it. Every fixture below is that shape.
 */

/** A realistic `toHaveScreenshot` failure, with the mismatch clause in the middle. */
const REAL_FAILURE = [
  'Error: expect(page).toHaveScreenshot(expected) failed',
  '',
  '  Screenshot comparison failed:',
  '  1204 pixels (ratio 0.19 of all image pixels) are different.',
  '',
  '  Expected: /tmp/expected.png',
  '  Received: /tmp/actual.png',
].join('\n');

describe('parsePixelMismatch', () => {
  it('parses the canonical Playwright sentence', () => {
    expect(parsePixelMismatch(REAL_FAILURE)).toEqual({ pixels: 1204, ratio: 0.19 });
  });

  it('parses a count with no thousands separator, which is how Playwright prints it', () => {
    expect(parsePixelMismatch('1204 pixels (ratio 0.19 of all image pixels) are different.')).toEqual({
      pixels: 1204,
      ratio: 0.19,
    });
  });

  it('parses the singular form', () => {
    expect(parsePixelMismatch('1 pixel (ratio 0.01 of all image pixels) are different.')).toEqual({
      pixels: 1,
      ratio: 1 / 100,
    });
  });

  it('parses a whole-number ratio printed without decimals', () => {
    expect(parsePixelMismatch('4800 pixels (ratio 1 of all image pixels) are different.')).toEqual({
      pixels: 4800,
      ratio: 1,
    });
  });

  it('finds the clause inside a multi-line error', () => {
    // The clause is not at the start of the message, and a parser anchored to
    // the whole string would miss every real failure.
    expect(parsePixelMismatch(REAL_FAILURE)).toEqual({ pixels: 1204, ratio: 0.19 });
  });

  it('tolerates the whitespace Playwright varies between versions', () => {
    expect(parsePixelMismatch('1204   pixels  (ratio   0.19   of all image pixels)   are different.')).toEqual({
      pixels: 1204,
      ratio: 0.19,
    });
  });

  it('is case-insensitive, because a wrapper may re-word the sentence', () => {
    expect(parsePixelMismatch('1204 PIXELS (RATIO 0.19 OF ALL IMAGE PIXELS) ARE DIFFERENT.')).toEqual({
      pixels: 1204,
      ratio: 0.19,
    });
  });

  it('returns undefined for an empty or absent message', () => {
    expect(parsePixelMismatch(undefined)).toBeUndefined();
    expect(parsePixelMismatch('')).toBeUndefined();
  });

  it('returns undefined for a non-visual failure', () => {
    expect(parsePixelMismatch('expect(received).toBe(expected)\n\nExpected: 1\nReceived: 2')).toBeUndefined();
  });

  it('does not mistake a passing mention of a pixel count for a measurement', () => {
    // The count alone is not a measurement: without the ratio clause it is a
    // sentence about something else, and a report that printed it as a pixel
    // mismatch would be inventing a number.
    expect(parsePixelMismatch('The canvas rendered 1204 pixels before the timeout.')).toBeUndefined();
    expect(parsePixelMismatch('1204 pixels are different.')).toBeUndefined();
  });

  it('does not accept a clause missing its tail', () => {
    expect(parsePixelMismatch('1204 pixels (ratio 0.19 of all image pixels)')).toBeUndefined();
  });

  it('carries the ratio Playwright printed rather than re-deriving it', () => {
    // Playwright's ratio is a *ceiling* to two decimals: 1204 / (800 * 600) is
    // 0.2508…, so a floor/round derivation would print 0.25 and a re-derived
    // report would disagree with the terminal beside it.
    const parsed = parsePixelMismatch('1204 pixels (ratio 0.26 of all image pixels) are different.');

    expect(parsed?.ratio).toBe(0.26);
  });

  it('reads the first measurement when a message carries several', () => {
    const twice = '1204 pixels (ratio 0.19 of all image pixels) are different. 7 pixels (ratio 0.01 of all image pixels) are different.';

    expect(parsePixelMismatch(twice)).toEqual({ pixels: 1204, ratio: 0.19 });
  });
});

describe('formatPixelMismatch', () => {
  it('renders the one string every surface shows', () => {
    expect(formatPixelMismatch({ pixels: 1204, ratio: 0.19 })).toBe('1,204 pixels (ratio 0.19)');
  });

  it('groups the count for reading while the stored value stays a number', () => {
    expect(formatPixelMismatch({ pixels: 1_204_000, ratio: 0.19 })).toBe('1,204,000 pixels (ratio 0.19)');
  });

  it('prints two ratio decimals even when the ratio is whole', () => {
    // `toFixed(2)` rather than `String(ratio)`, so a ratio of 1 reads `1.00` and
    // matches the terminal rather than looking like a different number.
    expect(formatPixelMismatch({ pixels: 4800, ratio: 1 })).toBe('4,800 pixels (ratio 1.00)');
  });

  it('renders a sub-hundredth ratio without rounding it away to zero', () => {
    expect(formatPixelMismatch({ pixels: 3, ratio: 0.01 })).toBe('3 pixels (ratio 0.01)');
  });

  it('is a pure function of the measurement — no hidden state between calls', () => {
    const mismatch: PixelMismatch = { pixels: 42, ratio: 0.07 };

    expect(formatPixelMismatch(mismatch)).toBe(formatPixelMismatch({ ...mismatch }));
  });
});

describe('samePixelMismatch', () => {
  it('treats identical measurements as the same comparison', () => {
    expect(samePixelMismatch({ pixels: 1204, ratio: 0.19 }, { pixels: 1204, ratio: 0.19 })).toBe(true);
  });

  it('separates a different count', () => {
    expect(samePixelMismatch({ pixels: 1204, ratio: 0.19 }, { pixels: 1205, ratio: 0.19 })).toBe(false);
  });

  it('separates a different ratio', () => {
    expect(samePixelMismatch({ pixels: 1204, ratio: 0.19 }, { pixels: 1204, ratio: 0.2 })).toBe(false);
  });

  it('compares the ratio at the two decimals that are actually rendered', () => {
    // 0.190 and 0.1904 render as the same string, so treating them as different
    // comparisons would show "varies" on a card whose members print identically.
    expect(samePixelMismatch({ pixels: 1204, ratio: 0.19 }, { pixels: 1204, ratio: 0.1904 })).toBe(true);
  });

  it('treats two absent measurements as equal', () => {
    expect(samePixelMismatch(undefined, undefined)).toBe(true);
  });

  it('treats a present and an absent measurement as different', () => {
    expect(samePixelMismatch({ pixels: 1204, ratio: 0.19 }, undefined)).toBe(false);
    expect(samePixelMismatch(undefined, { pixels: 1204, ratio: 0.19 })).toBe(false);
  });
});

describe('one measurement across every surface', () => {
  it('produces the identical string the drawer, the artifacts tab, the cluster card and the Markdown render', () => {
    // The whole point of the shared module: the four surfaces cannot disagree
    // because there is only one formatter, and it is driven by one parse.
    const parsed = parsePixelMismatch(REAL_FAILURE);

    expect(parsed).toBeDefined();
    expect(formatPixelMismatch(parsed as PixelMismatch)).toBe('1,204 pixels (ratio 0.19)');
  });

  it('never invents a measurement for a failure that carries none', () => {
    // A visual failure whose error is only `expect(received).toBe(expected)` has
    // no pixel count, and every surface must show nothing rather than a zero.
    const parsed = parsePixelMismatch('expect(received).toBe(expected)\n\nExpected: 1\nReceived: 2');

    expect(parsed).toBeUndefined();
  });
});
