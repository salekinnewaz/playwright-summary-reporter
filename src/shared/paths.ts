/**
 * Path normalisation shared by the Node reporter and the browser viewer.
 *
 * Nothing here may touch Node built-ins — the viewer imports this file.
 */

/**
 * Normalises any path to POSIX separators.
 *
 * Windows and Linux shards must produce byte-identical fingerprints and
 * clickable links, so a backslash may never reach a fingerprint input, a rerun
 * command or a link. `path.sep` is deliberately not consulted: a backslash is
 * a separator on every platform we target, and the global replace covers both
 * without dragging `path` into the browser bundle.
 */
export function toPosix(value: string): string {
  return value.replace(/\\/g, '/');
}

/** Characters that force a shell argument to be quoted. */
const NEEDS_QUOTING = /[^\w@%+=:,./-]/;

/**
 * Quotes a single argument for a POSIX shell.
 *
 * A spec path can legitimately contain a space (`tests/my suite.spec.ts`) or a
 * quote, and an unquoted command silently targets the wrong file — or nothing
 * at all. Single quotes are used because they suppress every form of shell
 * expansion, and an embedded single quote is closed, escaped and reopened.
 */
export function quoteShellArg(value: string): string {
  if (value.length > 0 && !NEEDS_QUOTING.test(value)) {
    return value;
  }

  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Builds the `file:line` target Playwright uses to run a single test.
 *
 * Quoting is applied to the whole `file:line` token, not just the path: the
 * shell splits on whitespace before Playwright ever sees the argument, so
 * quoting only the path half would still hand Playwright two arguments.
 */
export function testTarget(file: string, line: number): string {
  return quoteShellArg(`${toPosix(file)}:${line}`);
}

/**
 * The copy-ready rerun command for one test.
 *
 * It lives here rather than in the collector because the payload compactor
 * drops the precomputed `rerunCommand` from the wire format and the viewer
 * rebuilds it — from the same three inputs, through the same function, so the
 * rebuilt command is byte-identical to the one the reporter would have written.
 */
export function rerunCommandFor(file: string, line: number, project: string): string {
  return `npx playwright test ${testTarget(file, line)} --project=${quoteShellArg(project)}`;
}
