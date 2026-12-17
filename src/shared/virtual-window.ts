/**
 * The Tests table's virtual window arithmetic.
 *
 * A 10,000-row table is 10,000 `<tr>`s and roughly 70,000 DOM nodes, and a first
 * paint measured in seconds. Windowing is what makes the report openable, and
 * the arithmetic behind it is the part that is easy to get subtly wrong: a
 * window one row short paints a blank band at the bottom of the viewport, a
 * window one row long defeats the point, and an off-by-one in the scroll
 * mapping makes rows shift under the cursor while scrolling.
 *
 * It lives here rather than inside the component for one reason: it has to be
 * testable. `sections.tsx` imports React and cannot be loaded by a Node test,
 * so before this the only thing proving the window was bounded was a browser
 * benchmark — a proof that the arithmetic was right *at the two scroll positions
 * the benchmark happened to sample*.
 *
 * Nothing here may touch Node built-ins: the viewer imports it.
 */

/**
 * Rows rendered above and below the viewport.
 *
 * Without an overscan the first scroll frame after a fast wheel flick shows an
 * empty band, because the new window is committed one frame after the scroll
 * event. Eight rows is roughly half a viewport at either density, which covers
 * the gap at a cost of ~16 extra rows.
 */
export const OVERSCAN_ROWS = 8;

/** The height of the scrolling viewport, in pixels. */
export const TESTS_VIEWPORT_PX = 640;

/**
 * The row height per density.
 *
 * Fixed, not measured: the window arithmetic (`scrollTop / rowHeight`) has to
 * agree with the painted row exactly, and a measured height that changes as a
 * longer owner scrolls into view would make the rows under the cursor shift
 * while scrolling. Two lines of 12px owner text fit inside both heights, so
 * nothing is clipped by fixing it.
 */
export const ROW_HEIGHT = { comfortable: 44, compact: 34 } as const;

/** The smallest the table may be before it starts scrolling inside its wrap. */
export const TABLE_MIN_WIDTH = 1_140;

/** An inclusive-exclusive slice of the flat row list. */
export interface RowWindow {
  start: number;
  end: number;
}

/** How many rows fit in the viewport at `rowHeight`. */
export function visibleRowCount(rowHeight: number): number {
  return Math.ceil(TESTS_VIEWPORT_PX / rowHeight);
}

/**
 * The window painted before the user has scrolled.
 *
 * `start` is 0 rather than a clamped overscan, because the top of the table has
 * nothing above it to pre-render.
 */
export function initialWindow(rowHeight: number, rowCount: number): RowWindow {
  return { start: 0, end: Math.min(rowCount, visibleRowCount(rowHeight) + OVERSCAN_ROWS) };
}

/** The window for a scroll offset, clamped to the rows that exist. */
export function windowFor(scrollTop: number, rowHeight: number, rowCount: number): RowWindow {
  const first = Math.floor(scrollTop / rowHeight);

  return {
    start: Math.max(0, first - OVERSCAN_ROWS),
    end: Math.min(rowCount, first + visibleRowCount(rowHeight) + OVERSCAN_ROWS),
  };
}

/**
 * The largest window any scroll position can produce.
 *
 * Mid-scroll the window carries an overscan on *both* sides, so the bound is
 * `visible + 2 × overscan`. The initial and final windows each carry one, which
 * is why a harness that only samples those two positions can assert the smaller
 * number and pass — a bound that holds at the ends and not in the middle is not
 * a bound.
 */
export function maxWindowRows(rowHeight: number): number {
  return visibleRowCount(rowHeight) + OVERSCAN_ROWS * 2;
}
