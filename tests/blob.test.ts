import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readBlobFragment, readBlobFragments } from '../src/blob';
import { parseSourceExcerpt } from '../src/collector';
import { parseArgs, resolveHistoryPath } from '../src/merge';
import { readShardFragments } from '../src/shards';

/**
 * A real Playwright blob report, produced by running `examples/demo-suite` with
 * `--shard=1/2`. A committed fixture rather than a synthetic one, because the
 * whole point of this importer is to survive whatever Playwright actually
 * writes — a hand-built zip would only prove it can read a hand-built zip.
 */
const FIXTURE = path.join(__dirname, 'fixtures', 'blob-report.zip');

/** Builds an uncompressed zip holding the given entries. */
function makeZip(entries: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const crc = zlib.crc32(data);

    const local = Buffer.alloc(30);

    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);

    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);

    locals.push(local, nameBytes, data);
    centrals.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }

  const directory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);

  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, directory, eocd]);
}

/** Writes a blob-shaped zip into `dir`. */
function writeBlob(dir: string, name: string, events: unknown[]): string {
  const file = path.join(dir, name);

  fs.writeFileSync(file, makeZip({ 'report.jsonl': `${events.map((event) => JSON.stringify(event)).join('\n')}\n` }));

  return file;
}

/** The minimum event stream a blob needs to import as one passing test. */
function minimalEvents(overrides: { version?: number; omitMetadata?: boolean } = {}): unknown[] {
  const events: unknown[] = [
    { method: 'onBlobReportMetadata', params: { version: overrides.version ?? 2, shard: { current: 1, total: 1 } } },
    { method: 'onConfigure', params: { config: { version: '1.65.1', workers: 1, rootDir: '/repo/tests' } } },
    {
      method: 'onProject',
      params: {
        project: {
          name: 'chromium',
          suites: [
            {
              title: 'a.spec.ts',
              location: { file: 'a.spec.ts', line: 0, column: 0 },
              entries: [
                { testId: 't1', title: 'passes', location: { file: 'a.spec.ts', line: 3, column: 1 }, tags: [], annotations: [] },
              ],
            },
          ],
        },
      },
    },
    { method: 'onBegin', params: undefined },
    { method: 'onTestBegin', params: { testId: 't1', result: { id: 'r1', retry: 0, workerIndex: 0, parallelIndex: 0, startTime: 1_000 } } },
    { method: 'onTestEnd', params: { test: { testId: 't1', expectedStatus: 'passed', timeout: 30_000, annotations: [] }, result: { id: 'r1', duration: 12, status: 'passed', errors: [] } } },
    { method: 'onEnd', params: { result: { status: 'passed', startTime: 900, duration: 200 } } },
  ];

  return overrides.omitMetadata ? events.slice(1) : events;
}

describe('parseSourceExcerpt', () => {
  it('reads the numbered lines and marks the one Playwright pointed at', () => {
    const raw = [
      '[90m 51 |[39m',
      '[90m 52 |[39m       if (retry === 0) {',
      '[31m[1m>[22m[39m[90m 53 |[39m         throw new Error(1);',
      '[90m     |[39m               [31m[1m^[22m[39m',
      '[90m 54 |[39m       }',
    ].join('\n');

    expect(parseSourceExcerpt(raw)).toEqual([
      { number: 51, text: '', isError: false },
      { number: 52, text: '      if (retry === 0) {', isError: false },
      { number: 53, text: '        throw new Error(1);', isError: true },
      { number: 54, text: '      }', isError: false },
    ]);
  });

  it('returns nothing for text that is not an excerpt', () => {
    expect(parseSourceExcerpt('Error: boom\n    at a.spec.ts:1:1')).toEqual([]);
  });
});

describe('readBlobFragment', () => {
  it('imports a real Playwright blob report', () => {
    const fragment = readBlobFragment(FIXTURE);

    expect(fragment).toBeDefined();
    expect(fragment?.version).toBe(3);
    expect(fragment?.shardIndex).toBe(1);
    expect(fragment?.shardTotal).toBe(2);
    expect(fragment?.workers).toBe(2);
    expect(fragment?.durationMs).toBeGreaterThan(0);
  });

  it('reconstructs every planned test, including the retried one', () => {
    const report = readBlobFragment(FIXTURE)?.report;

    expect(report?.tests).toHaveLength(15);
    expect(report?.stats.total).toBe(15);

    const flaky = report?.tests.filter((test) => test.outcome === 'flaky') ?? [];

    expect(flaky).toHaveLength(1);
    expect(flaky[0]?.retries).toBe(1);
    expect(flaky[0]?.attempts.map((attempt) => attempt.status)).toEqual(['failed', 'passed']);
  });

  it('counts the buckets so they always sum back to the total', () => {
    const stats = readBlobFragment(FIXTURE)?.report.stats;

    expect(stats).toBeDefined();
    expect((stats?.passed ?? 0) + (stats?.failed ?? 0) + (stats?.flaky ?? 0) + (stats?.skipped ?? 0)).toBe(stats?.total);
  });

  it('classifies a skipped test as skipped rather than failed', () => {
    const skipped = readBlobFragment(FIXTURE)?.report.tests.filter((test) => test.outcome === 'skipped') ?? [];

    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.title).toContain('Apple Pay');
  });

  it('keeps the describe trail in the title and the taxonomy', () => {
    const test = readBlobFragment(FIXTURE)?.report.tests.find((entry) => entry.title.startsWith('Account ›'));

    expect(test?.title).toBe('Account › signs a user in with an email and password');
    expect(test?.testId).toBe('chromium::Account › signs a user in with an email and password');
    expect(test?.taxonomy.epic).toBe('Account');
    expect(test?.taxonomy.owner).toBe('identity-team');
    expect(test?.severity).toBe('critical');
  });

  it('reads the runtime annotation a test pushed onto its result', () => {
    const test = readBlobFragment(FIXTURE)?.report.tests.find((entry) => entry.title.includes('declines an expired card'));

    expect(test?.annotations).toEqual([{ type: 'issue', description: 'PAY-4417' }]);
    expect(test?.taxonomy.issue).toBe('PAY-4417');
  });

  it('rebuilds the nested step tree of an attempt', () => {
    const test = readBlobFragment(FIXTURE)?.report.tests.find((entry) => entry.title.includes('declines an expired card'));
    const steps = test?.attempts.at(-1)?.steps ?? [];

    expect(steps.length).toBeGreaterThan(0);
    expect(steps[0]?.title).toBe('Before Hooks');
    expect(steps[0]?.steps.length).toBeGreaterThan(0);
    expect(steps[0]?.depth).toBe(0);
    expect(steps[0]?.steps[0]?.depth).toBe(1);
  });

  it('inlines a base64 attachment and links a resource file', () => {
    const test = readBlobFragment(FIXTURE)?.report.tests.find((entry) => entry.visualDiff !== undefined);
    const images = test?.attachments.filter((attachment) => attachment.kind === 'image') ?? [];

    expect(images.length).toBeGreaterThan(0);
    expect(images[0]?.preview).toMatch(/^data:image\/png;base64,/);
    // No assets directory was given, so a resource is read out of the zip and
    // inlined as text rather than left dangling.
    expect(test?.attachments.some((attachment) => attachment.kind === 'text')).toBe(true);
  });

  it('reads a network log the test attached', () => {
    const test = readBlobFragment(FIXTURE)?.report.tests.find((entry) => entry.network.length > 0);

    expect(test?.network).toHaveLength(3);
    expect(test?.network[0]?.url).toContain('access_token=••••••••');
  });

  it('redacts stdout and never leaks the producing machine', () => {
    const report = readBlobFragment(FIXTURE)?.report;
    const serialised = JSON.stringify(report);

    expect(report?.tests.some((test) => test.stdout.includes('sk_test_••••••••'))).toBe(true);
    expect(serialised).not.toContain('sk_test_51FAKE999SECRET1234567890');
    expect(serialised).not.toContain('/Users/');
  });

  it('falls back to the excerpt Playwright rendered when the file is gone', () => {
    const test = readBlobFragment(FIXTURE)?.report.tests.find((entry) => entry.title.includes('declines an expired card'));

    expect(test?.snippet?.lines.length).toBeGreaterThan(0);
    expect(test?.snippet?.lines.some((line) => line.isError)).toBe(true);
    expect(test?.errors?.[0]?.location?.file).toBe('checkout.spec.ts');
  });

  it('fingerprints the same root cause into one cluster', () => {
    const clusters = readBlobFragment(FIXTURE)?.report.clusters ?? [];
    const blockers = clusters.filter((cluster) => cluster.severity === 'blocker');

    expect(blockers).toHaveLength(1);
    expect(blockers[0]?.count).toBe(2);
    expect(blockers[0]?.fingerprint).toMatch(/^FP-[0-9A-F]{4}$/);
  });

  it('holds the release when a blocker failed', () => {
    const report = readBlobFragment(FIXTURE)?.report;

    expect(report?.verdict.verdict).toBe('HOLD RELEASE');
    expect(report?.qualityGate.passed).toBe(false);
  });

  it('returns undefined for a file that is not a zip', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-blob-'));
    const file = path.join(dir, 'not-a-zip.zip');

    fs.writeFileSync(file, 'definitely not a zip', 'utf8');

    expect(readBlobFragment(file)).toBeUndefined();
    expect(readBlobFragment(path.join(dir, 'missing.zip'))).toBeUndefined();

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns undefined for a zip with no report.jsonl', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-blob-'));
    const file = path.join(dir, 'empty.zip');

    fs.writeFileSync(file, makeZip({ 'readme.txt': 'nothing here' }));

    expect(readBlobFragment(file)).toBeUndefined();

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns undefined for a blob version it does not understand', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-blob-'));
    const file = writeBlob(dir, 'future.zip', minimalEvents({ version: 99 }));

    expect(readBlobFragment(file)).toBeUndefined();

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns undefined when the metadata event is missing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-blob-'));
    const file = writeBlob(dir, 'nometa.zip', minimalEvents({ omitMetadata: true }));

    expect(readBlobFragment(file)).toBeUndefined();

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns undefined rather than throwing on a malformed event line', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-blob-'));
    const file = path.join(dir, 'broken.zip');

    fs.writeFileSync(file, makeZip({ 'report.jsonl': '{not json\n' }));

    expect(readBlobFragment(file)).toBeUndefined();

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('imports a v1 blob whose suites and tests are sibling arrays', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-blob-'));
    const file = writeBlob(dir, 'v1.zip', [
      { method: 'onBlobReportMetadata', params: { version: 1 } },
      { method: 'onConfigure', params: { config: { version: '1.40.0', workers: 1 } } },
      {
        method: 'onProject',
        params: {
          project: {
            name: 'chromium',
            suites: [
              {
                title: 'a.spec.ts',
                location: { file: 'a.spec.ts', line: 0, column: 0 },
                suites: [],
                tests: [
                  { testId: 't1', title: 'passes', location: { file: 'a.spec.ts', line: 3, column: 1 }, tags: [], annotations: [] },
                ],
              },
            ],
          },
        },
      },
      { method: 'onTestBegin', params: { testId: 't1', result: { id: 'r1', retry: 0, workerIndex: 0, parallelIndex: 0, startTime: 1_000 } } },
      { method: 'onTestEnd', params: { test: { testId: 't1', expectedStatus: 'passed' }, result: { id: 'r1', duration: 5, status: 'passed', errors: [] } } },
      { method: 'onEnd', params: { result: { status: 'passed', startTime: 900, duration: 100 } } },
    ]);

    const fragment = readBlobFragment(file);

    expect(fragment?.report.tests).toHaveLength(1);
    expect(fragment?.report.tests[0]?.outcome).toBe('passed');

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reports a planned test that never produced a result as not-run', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-blob-'));
    const file = writeBlob(dir, 'interrupted.zip', minimalEvents().filter((event) => (event as { method: string }).method !== 'onTestEnd'));

    const fragment = readBlobFragment(file);

    expect(fragment?.report.tests).toHaveLength(0);
    expect(fragment?.report.notRunTests).toHaveLength(1);
    expect(fragment?.report.notRunTests[0]?.rerunCommand).toBe('npx playwright test a.spec.ts:3 --project=chromium');

    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('records a run-level error', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-blob-'));
    const file = writeBlob(dir, 'global.zip', [
      ...minimalEvents(),
      { method: 'onError', params: { error: { message: 'Error: /repo/tests/a.spec.ts exploded' } } },
    ]);

    expect(readBlobFragment(file)?.report.globalErrors).toEqual(['Error: a.spec.ts exploded']);

    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('readBlobFragments', () => {
  let dir = '';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-blobs-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads every zip in the directory and ignores everything else', () => {
    fs.copyFileSync(FIXTURE, path.join(dir, 'report-1.zip'));
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'hello', 'utf8');

    expect(readBlobFragments(dir)).toHaveLength(1);
  });

  it('returns nothing for a directory that does not exist', () => {
    expect(readBlobFragments(path.join(dir, 'missing'))).toEqual([]);
  });

  it('extracts resources into the assets directory when one is given', () => {
    fs.copyFileSync(FIXTURE, path.join(dir, 'report-1.zip'));

    const assetsDir = path.join(dir, 'assets');
    const fragment = readBlobFragments(dir, {
      assetsDir,
      budget: { perFile: 0, remainingTotal: 0, htmlDir: dir },
    })[0];

    expect(fs.readdirSync(assetsDir).length).toBeGreaterThan(0);
    expect(fragment?.report.tests.some((test) => test.attachments.some((attachment) => attachment.path?.startsWith('assets/')))).toBe(true);
  });
});

describe('readShardFragments with blob input', () => {
  it('picks up a blob report from the merge input directory', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-mixed-'));

    fs.copyFileSync(FIXTURE, path.join(dir, 'report-1.zip'));

    expect(readShardFragments(dir)).toHaveLength(1);

    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('merge CLI arguments', () => {
  it('accepts the documented subcommand form', () => {
    expect(parseArgs(['merge', 'blobs']).shardDir).toBe('blobs');
  });

  it('still accepts the standalone bin form', () => {
    expect(parseArgs(['blobs']).shardDir).toBe('blobs');
  });

  it('resolves a history directory to the file inside it', () => {
    expect(resolveHistoryPath('.playwright-history')).toBe(
      path.join('.playwright-history', '.playwright-history.json'),
    );
  });

  it('keeps an explicit .json history path', () => {
    expect(resolveHistoryPath('runs/history.json')).toBe('runs/history.json');
  });

  it('leaves a disabled history alone', () => {
    expect(resolveHistoryPath(false)).toBe(false);
  });
});
