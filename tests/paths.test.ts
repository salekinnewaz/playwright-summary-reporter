import { execFileSync } from 'child_process';
import * as fs from 'fs';

import { describe, expect, it } from 'vitest';

import { quoteShellArg, testTarget, toPosix } from '../src/shared/paths';

/**
 * Whether a POSIX shell is available to round-trip a quoted argument through.
 *
 * The quoting is POSIX by construction, so on Windows the *shape* assertions
 * still run but the shell round-trip is skipped rather than failing on a
 * missing `/bin/sh` — a Windows contributor running `npm test` must not see a
 * red suite for a file the reporter itself never executes there.
 */
const HAS_POSIX_SHELL = process.platform !== 'win32' && fs.existsSync('/bin/sh');

/**
 * Round-trips a quoted argument through a real shell.
 *
 * Asserting the *shape* of the quoting proves nothing: `'` + `'\''` + `'` is
 * only correct because a shell unescapes it back to the original string. This
 * asks `/bin/sh` what the argument actually expands to, which is the property
 * the rerun command depends on.
 */
function shellExpandsTo(quoted: string): string {
  return execFileSync('/bin/sh', ['-c', `printf '%s' ${quoted}`], { encoding: 'utf8' });
}

describe('toPosix', () => {
  it('normalises Windows separators', () => {
    expect(toPosix('C:\\repo\\tests\\a.spec.ts')).toBe('C:/repo/tests/a.spec.ts');
  });

  it('leaves a POSIX path untouched', () => {
    expect(toPosix('tests/a.spec.ts')).toBe('tests/a.spec.ts');
  });

  it('is idempotent', () => {
    const once = toPosix('a\\b\\c');

    expect(toPosix(once)).toBe(once);
  });
});

describe('quoteShellArg', () => {
  it('leaves a safe argument bare, so ordinary commands stay readable', () => {
    expect(quoteShellArg('tests/a.spec.ts')).toBe('tests/a.spec.ts');
    expect(quoteShellArg('chromium')).toBe('chromium');
    expect(quoteShellArg('a-b_c.d:e,f@g%h+i=j')).toBe('a-b_c.d:e,f@g%h+i=j');
  });

  it('quotes an argument containing a space', () => {
    expect(quoteShellArg('tests/my suite.spec.ts')).toBe("'tests/my suite.spec.ts'");
  });

  it('quotes an empty argument rather than emitting nothing', () => {
    // An unquoted empty string is invisible to the shell: the argument vanishes
    // and every later argument shifts by one.
    expect(quoteShellArg('')).toBe("''");
  });

  it('escapes an embedded single quote', () => {
    expect(quoteShellArg("it's.spec.ts")).toBe("'it'\\''s.spec.ts'");
  });

  it('quotes every shell metacharacter', () => {
    for (const value of ['a;b', 'a&b', 'a|b', 'a$b', 'a`b', 'a(b)', 'a*b', 'a?b', 'a"b', 'a\\b', 'a\tb']) {
      expect(quoteShellArg(value).startsWith("'")).toBe(true);
    }
  });

  it('quotes a non-ASCII path', () => {
    expect(quoteShellArg('ünï.spec.ts')).toBe("'ünï.spec.ts'");
  });

  it('does not quote a leading dash, which a shell would otherwise read as a flag', () => {
    // `-leading-dash` needs no quoting to survive, and quoting it is harmless —
    // what matters is that the argument reaches the program intact.
    expect(quoteShellArg('-leading-dash')).toBe('-leading-dash');
  });

  it.runIf(HAS_POSIX_SHELL)('survives a real shell for every awkward input', () => {
    for (const value of [
      'tests/my suite.spec.ts',
      "it's.spec.ts",
      'a;b.spec.ts',
      'a$b.spec.ts',
      'a`b.spec.ts',
      'a&b.spec.ts',
      'a|b.spec.ts',
      'a(b).spec.ts',
      'a*b.spec.ts',
      'a"b.spec.ts',
      'a\\b.spec.ts',
      'ünï.spec.ts',
      'a\tb.spec.ts',
      "quote'\"mix.spec.ts",
    ]) {
      expect(shellExpandsTo(quoteShellArg(value))).toBe(value);
    }
  });
});

describe('testTarget', () => {
  it('appends the line to a POSIX path', () => {
    expect(testTarget('tests/a.spec.ts', 10)).toBe('tests/a.spec.ts:10');
  });

  it('quotes the whole file:line token, not just the path', () => {
    // Quoting only the path half would still hand Playwright two arguments,
    // because the shell splits on whitespace before Playwright sees anything.
    expect(testTarget('tests/my suite.spec.ts', 10)).toBe("'tests/my suite.spec.ts:10'");
  });

  it('normalises a Windows path before quoting', () => {
    expect(testTarget('C:\\repo\\tests\\a.spec.ts', 7)).toBe('C:/repo/tests/a.spec.ts:7');
  });

  it('keeps a Windows path with a space quoted after normalisation', () => {
    expect(testTarget('C:\\my repo\\a.spec.ts', 3)).toBe("'C:/my repo/a.spec.ts:3'");
  });

  it('escapes a quote that survives normalisation', () => {
    expect(testTarget("it's.spec.ts", 4)).toBe("'it'\\''s.spec.ts:4'");
  });

  it.runIf(HAS_POSIX_SHELL)('survives a real shell as one argument', () => {
    for (const [file, line] of [
      ['tests/a.spec.ts', 10],
      ['tests/my suite.spec.ts', 10],
      ['C:\\repo\\tests\\a.spec.ts', 7],
      ['C:\\my repo\\a.spec.ts', 3],
      ["it's.spec.ts", 4],
    ] as const) {
      expect(shellExpandsTo(testTarget(file, line))).toBe(`${toPosix(file)}:${line}`);
    }
  });
});
