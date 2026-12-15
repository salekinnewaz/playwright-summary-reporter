import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildTestRerunCommand, readSourceSnippet, relativePosix } from '../src/collector';

/**
 * Reads a snippet, failing the test if the file could not be found — a silent
 * `undefined` would make every assertion below vacuously pass.
 */
function requireSnippet(file: string, line: number): NonNullable<ReturnType<typeof readSourceSnippet>> {
  const snippet = readSourceSnippet(file, line);

  if (!snippet) {
    throw new Error(`Expected a snippet for ${file}:${line}`);
  }

  return snippet;
}

describe('relativePosix', () => {
  it('makes a path inside the working directory relative', () => {
    const target = path.join(process.cwd(), 'tests', 'a.spec.ts');

    expect(relativePosix(target)).toBe('tests/a.spec.ts');
  });

  it('normalises Windows separators on the way out', () => {
    const target = path.join(process.cwd(), 'tests', 'a.spec.ts');

    expect(relativePosix(target)).not.toContain('\\');
  });

  it('keeps the absolute path for a file outside the working directory', () => {
    // A relative path that climbs out of the report's directory would not
    // resolve for whoever opens the report, so the absolute form is the only
    // one that still points at the file.
    const outside = path.join(path.parse(process.cwd()).root, 'elsewhere', 'a.spec.ts');

    expect(relativePosix(outside)).toBe(relativePosix(outside));
    expect(path.isAbsolute(relativePosix(outside))).toBe(true);
  });
});

describe('readSourceSnippet', () => {
  let dir = '';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-snippet-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('stores a path relative to the working directory, never the runner layout', () => {
    // The report is emailed, archived and merged across machines, so a payload
    // naming `/Users/<someone>/…` would publish the runner's home directory.
    const file = path.join(process.cwd(), 'tests', 'collector.test.ts');
    const snippet = requireSnippet(file, 1);

    expect(path.isAbsolute(snippet.file)).toBe(false);
    expect(snippet.file).toBe('tests/collector.test.ts');
    expect(snippet.file).not.toContain(os.homedir());
  });

  it('keeps a Windows-style absolute path from reaching the payload', () => {
    const file = path.join(process.cwd(), 'tests', 'collector.test.ts');
    const snippet = requireSnippet(file, 1);

    expect(snippet.file).not.toContain('\\');
  });

  it('marks the failing line and carries its neighbours', () => {
    const file = path.join(dir, 'spec.ts');

    fs.writeFileSync(
      file,
      ['one', 'two', 'three', 'four', 'five', 'six', 'seven'].join('\n'),
      'utf8',
    );

    const snippet = requireSnippet(file, 4);

    expect(snippet.line).toBe(4);
    expect(snippet.lines.map((line) => line.text)).toEqual(['one', 'two', 'three', 'four', 'five', 'six', 'seven']);
    expect(snippet.lines.filter((line) => line.isError)).toHaveLength(1);
    expect(snippet.lines.find((line) => line.isError)?.number).toBe(4);
  });

  it('clamps the window at the start of the file', () => {
    const file = path.join(dir, 'spec.ts');

    fs.writeFileSync(file, 'one\ntwo\nthree\n', 'utf8');

    expect(requireSnippet(file, 1).lines[0]?.number).toBe(1);
  });

  it('clamps the window at the end of the file', () => {
    const file = path.join(dir, 'spec.ts');

    // No trailing newline, so the file has exactly three lines and the clamp
    // is genuinely exercised — a trailing newline would split into a fourth,
    // empty entry and the window would legitimately reach it.
    fs.writeFileSync(file, 'one\ntwo\nthree', 'utf8');

    const snippet = requireSnippet(file, 3);

    expect(snippet.lines[snippet.lines.length - 1]?.number).toBe(3);
  });

  it('returns undefined for a file that no longer exists', () => {
    // A merged shard may have been produced on a different machine, where the
    // spec file was never on disk at all.
    expect(readSourceSnippet(path.join(dir, 'gone.spec.ts'), 1)).toBeUndefined();
  });

  it('returns undefined rather than reading a nonsensical location', () => {
    const file = path.join(dir, 'spec.ts');

    fs.writeFileSync(file, 'one\n', 'utf8');

    expect(readSourceSnippet(file, 0)).toBeUndefined();
    expect(readSourceSnippet(file, -1)).toBeUndefined();
    expect(readSourceSnippet(file, Number.NaN)).toBeUndefined();
    expect(readSourceSnippet('', 1)).toBeUndefined();
  });
});

describe('buildTestRerunCommand', () => {
  it('targets the file and line for the named project', () => {
    expect(buildTestRerunCommand('tests/a.spec.ts', 10, 'chromium')).toBe(
      'npx playwright test tests/a.spec.ts:10 --project=chromium',
    );
  });

  it('quotes a path containing a space', () => {
    expect(buildTestRerunCommand('tests/my suite.spec.ts', 10, 'chromium')).toBe(
      "npx playwright test 'tests/my suite.spec.ts:10' --project=chromium",
    );
  });

  it('normalises a Windows path before quoting', () => {
    expect(buildTestRerunCommand('C:\\repo\\tests\\a.spec.ts', 7, 'chromium')).toBe(
      'npx playwright test C:/repo/tests/a.spec.ts:7 --project=chromium',
    );
  });

  it('quotes a project name that would otherwise be split by the shell', () => {
    expect(buildTestRerunCommand('tests/a.spec.ts', 10, 'my project')).toBe(
      "npx playwright test tests/a.spec.ts:10 --project='my project'",
    );
  });
});
