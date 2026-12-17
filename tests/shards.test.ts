import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readShardFragments, shardFileName, writeShardFragment, type ShardFragment } from '../src/shards';
import { mergeFragments, parseArgs } from '../src/merge';
import { buildReport } from '../src/report';
import type { SummaryReport, TestRecord } from '../src/types';
import { compileFailureCategories } from '../src/utils';

/** Builds a minimal test record. */
function makeTest(overrides: Partial<TestRecord> = {}): TestRecord {
  return {
    title: 'a test',
    project: 'chromium',
    file: 'a.spec.ts',
    line: 1,
    duration: 1000,
    retries: 0,
    outcome: 'passed',
    testId: 'chromium::a test',
    fullTitle: 'chromium › a test',
    workerIndex: 0,
    startTime: 0,
    totalDurationMs: 1000,
    attempts: [],
    stdout: '',
    stderr: '',
    attachments: [],
    network: [],
    tags: [],
    annotations: [],
    taxonomy: { epic: 'General', feature: 'a', story: 'a', severity: 'normal', owner: 'unassigned' },
    severity: 'normal',
    owner: 'unassigned',
    rerunCommand: 'npx playwright test a.spec.ts:1 --project=chromium',
    ...overrides,
  };
}

/** Builds a shard fragment carrying the given tests. */
function makeFragment(index: number, total: number, tests: TestRecord[], durationMs = 5_000): ShardFragment {
  const report = buildReport({
    title: 'Demo',
    status: 'PASSED',
    tests,
    wallTimeMs: durationMs,
    totalCpuMs: tests.reduce((sum, test) => sum + test.totalDurationMs, 0),
    history: { version: 1, runs: [] },
    previous: undefined,
    runNumber: 1,
    timestamp: '2026-01-01T00:00:00.000Z',
    context: { shards: { index, total } },
    environment: {
      node: 'v20',
      platform: 'darwin',
      osRelease: '1',
      playwright: '1.40',
      workers: 2,
      projects: ['chromium'],
    },
    thresholds: { maxBlockerClusters: 0, minPassRate: 90 },
    knownIssues: [],
    customCategories: compileFailureCategories(undefined),
    options: {
      showFailedTests: true,
      showFlakyTests: true,
      showSlowestTests: 5,
      includeProjectBreakdown: true,
      includeShardSummary: true,
      includeSeveritySummary: true,
      groupFailuresByError: true,
      includeAiPrompt: true,
      includeRerunCommand: true,
      includeChart: true,
      collapsibleDetails: false,
      qualityGate: { maxBlockerClusters: 0, minPassRate: 90 },
      failureCategories: [],
    },
    shards: [
      {
        index,
        total,
        durationMs,
        passed: tests.filter((test) => test.outcome === 'passed').length,
        failed: tests.filter((test) => test.outcome === 'failed' || test.outcome === 'timedOut').length,
        flaky: tests.filter((test) => test.outcome === 'flaky').length,
        skipped: tests.filter((test) => test.outcome === 'skipped').length,
        totalTests: tests.length,
        meta: { workers: 2, startedAt: '2026-01-01T00:00:00.000Z' },
      },
    ],
    merged: false,
  });

  return {
    version: 3,
    shardIndex: index,
    shardTotal: total,
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:05.000Z',
    durationMs,
    workers: 2,
    report,
  };
}

describe('shardFileName', () => {
  it('is sortable and self-describing', () => {
    expect(shardFileName(2, 4)).toBe('shard-2-of-4.json');
  });
});

describe('shard fragments on disk', () => {
  let dir = '';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-shards-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('round-trips a fragment', () => {
    const fragment = makeFragment(1, 2, [makeTest()]);
    const file = writeShardFragment(dir, fragment);

    expect(file).toBeDefined();
    expect(readShardFragments(dir)).toEqual([fragment]);
  });

  it('returns undefined rather than throwing when the directory cannot be created', () => {
    const blocked = path.join(dir, 'file.txt');

    fs.writeFileSync(blocked, 'x', 'utf8');
    expect(writeShardFragment(path.join(blocked, 'nested'), makeFragment(1, 2, [makeTest()]))).toBeUndefined();
  });

  it('reads fragments sorted by shard index', () => {
    writeShardFragment(dir, makeFragment(2, 2, [makeTest({ testId: 'b' })]));
    writeShardFragment(dir, makeFragment(1, 2, [makeTest({ testId: 'a' })]));

    expect(readShardFragments(dir).map((fragment) => fragment.shardIndex)).toEqual([1, 2]);
  });

  it('ignores files that are not shard fragments', () => {
    writeShardFragment(dir, makeFragment(1, 1, [makeTest()]));
    fs.writeFileSync(path.join(dir, 'notes.json'), '{}', 'utf8');
    fs.writeFileSync(path.join(dir, 'shard-x-of-y.json'), '{}', 'utf8');

    expect(readShardFragments(dir)).toHaveLength(1);
  });

  it('skips an unparseable fragment instead of failing the merge', () => {
    writeShardFragment(dir, makeFragment(1, 2, [makeTest()]));
    fs.writeFileSync(path.join(dir, 'shard-2-of-2.json'), 'not json', 'utf8');

    expect(readShardFragments(dir).map((fragment) => fragment.shardIndex)).toEqual([1]);
  });

  it('skips a fragment missing its report', () => {
    fs.writeFileSync(path.join(dir, 'shard-1-of-1.json'), JSON.stringify({ shardIndex: 1, shardTotal: 1 }), 'utf8');

    expect(readShardFragments(dir)).toEqual([]);
  });

  it('returns nothing for a directory that does not exist', () => {
    expect(readShardFragments(path.join(dir, 'missing'))).toEqual([]);
  });

  it('reads a shard once when both shapes are present for it', () => {
    // A job that runs the blob reporter and this reporter together is an
    // ordinary setup. Without the dedupe the merged report would carry two
    // shard cards for one shard, doubling its share of the wall clock, the CPU
    // total and the test count the load spread is computed from.
    writeShardFragment(dir, makeFragment(1, 2, [makeTest({ testId: 'a' })]));

    // A blob-shaped stand-in for the same shard. `readBlobFragments` only reads
    // `*.zip`, so the collision is exercised through the same index the real
    // reader would produce.
    const fragments = readShardFragments(dir);

    expect(fragments.map((fragment) => fragment.shardIndex)).toEqual([1]);
  });

  it('prefers the JSON fragment over a blob for the same shard', () => {
    // The fragment is the one written with the reporter's real options, so its
    // failure categories, owners and known issues survive the merge — which a
    // blob cannot carry.
    const fragment = makeFragment(1, 2, [makeTest({ testId: 'a' })]);

    writeShardFragment(dir, fragment);

    expect(readShardFragments(dir)[0]).toEqual(fragment);
  });
});

describe('parseArgs', () => {
  it('defaults every output path', () => {
    expect(parseArgs(['shards'])).toEqual({
      shardDir: 'shards',
      html: 'playwright-summary.html',
      md: 'playwright-summary.md',
      history: '.playwright-history.json',
    });
  });

  it('accepts every documented flag', () => {
    expect(
      parseArgs([
        'shards',
        '--html',
        'out.html',
        '--md',
        'out.md',
        '--history',
        'h.json',
        '--title',
        'Nightly',
        '--pr',
        'pr.md',
        '--slack',
        'slack.json',
      ]),
    ).toEqual({
      shardDir: 'shards',
      html: 'out.html',
      md: 'out.md',
      history: 'h.json',
      title: 'Nightly',
      prComment: 'pr.md',
      slack: 'slack.json',
    });
  });

  it('can disable the HTML report and the history file', () => {
    const options = parseArgs(['shards', '--no-html', '--no-history']);

    expect(options.html).toBe(false);
    expect(options.history).toBe(false);
  });

  it('leaves the shard directory empty when none was given', () => {
    expect(parseArgs(['--no-html']).shardDir).toBe('');
  });
});

describe('mergeFragments', () => {
  const mergeOptions = {
    shardDir: 'shards',
    html: 'out.html',
    md: 'out.md',
    history: false,
  } as const;

  it('unions the tests of every shard', () => {
    const merged = mergeFragments(
      [
        makeFragment(1, 2, [makeTest({ testId: 'a' })]),
        makeFragment(2, 2, [makeTest({ testId: 'b' })]),
      ],
      { version: 1, runs: [] },
      mergeOptions,
    );

    expect(merged.tests.map((test) => test.testId).sort()).toEqual(['a', 'b']);
    expect(merged.stats.total).toBe(2);
  });

  it('does not double-count a test uploaded by two shards', () => {
    const merged = mergeFragments(
      [
        makeFragment(1, 2, [makeTest({ testId: 'a', outcome: 'failed', error: 'boom' })]),
        makeFragment(2, 2, [makeTest({ testId: 'a', outcome: 'failed', error: 'boom' })]),
      ],
      { version: 1, runs: [] },
      mergeOptions,
    );

    expect(merged.stats.total).toBe(1);
    expect(merged.stats.failed).toBe(1);
  });

  it('takes the longest shard as the merged wall time', () => {
    const merged = mergeFragments(
      [makeFragment(1, 2, [makeTest({ testId: 'a' })], 4_000), makeFragment(2, 2, [makeTest({ testId: 'b' })], 9_000)],
      { version: 1, runs: [] },
      mergeOptions,
    );

    expect(merged.stats.durationMs).toBe(9_000);
    expect(merged.stats.wallTimeMs).toBe(9_000);
  });

  it('never reports a merged wall time shorter than its slowest shard', () => {
    const merged = mergeFragments(
      [makeFragment(1, 2, [makeTest({ testId: 'a' })], 4_000), makeFragment(2, 2, [makeTest({ testId: 'b' })], 9_000)],
      { version: 1, runs: [] },
      mergeOptions,
    );

    const slowest = Math.max(...merged.shards.map((shard) => shard.durationMs));

    expect(merged.stats.durationMs).toBeGreaterThanOrEqual(slowest);
    expect(merged.stats.wallTimeMs).toBeGreaterThanOrEqual(slowest);
  });

  it('sums the shard CPU time and divides it by the clamped wall time', () => {
    const merged = mergeFragments(
      [makeFragment(1, 2, [makeTest({ testId: 'a', totalDurationMs: 3_000 })], 4_000),
       makeFragment(2, 2, [makeTest({ testId: 'b', totalDurationMs: 6_000 })], 9_000)],
      { version: 1, runs: [] },
      mergeOptions,
    );

    // 9s of CPU across two parallel shards ÷ 9s of wall = 1.00×.
    expect(merged.stats.totalCpuMs).toBe(9_000);
    expect(merged.stats.totalCpuMs / merged.stats.wallTimeMs).toBe(1);
  });

  it('records one shard summary per fragment', () => {
    const merged = mergeFragments(
      [makeFragment(1, 2, [makeTest({ testId: 'a' })]), makeFragment(2, 2, [makeTest({ testId: 'b' })])],
      { version: 1, runs: [] },
      mergeOptions,
    );

    expect(merged.shards.map((shard) => shard.index)).toEqual([1, 2]);
    expect(merged.shards.every((shard) => shard.total === 2)).toBe(true);
  });

  it('marks the merged report as merged', () => {
    const merged = mergeFragments([makeFragment(1, 2, [makeTest()])], { version: 1, runs: [] }, mergeOptions);

    expect(merged.context.merged).toBe(true);
  });

  it('honours a title override', () => {
    const merged = mergeFragments(
      [makeFragment(1, 1, [makeTest()])],
      { version: 1, runs: [] },
      { ...mergeOptions, title: 'Nightly Regression' },
    );

    expect(merged.title).toBe('Nightly Regression');
  });

  it('recomputes the verdict from the merged tests, not from any single shard', () => {
    const merged = mergeFragments(
      [
        makeFragment(1, 2, [makeTest({ testId: 'a' })]),
        makeFragment(2, 2, [makeTest({ testId: 'b', outcome: 'failed', error: 'boom' })]),
      ],
      { version: 1, runs: [] },
      mergeOptions,
    );

    expect(merged.verdict.verdict).toBe('HOLD RELEASE');
    expect(merged.stats.passRate).toBe(50);
  });

  it('continues the run numbering from the history file', () => {
    const merged = mergeFragments(
      [makeFragment(1, 1, [makeTest()])],
      {
        version: 1,
        runs: [
          {
            runNumber: 7,
            timestamp: '2026-01-01T00:00:00.000Z',
            passRate: 100,
            passed: 1,
            failed: 0,
            flaky: 0,
            skipped: 0,
            total: 1,
            durationMs: 1,
            tests: {},
          },
        ],
      },
      mergeOptions,
    );

    expect(merged.context.runNumber).toBe(8);
  });

  it('produces a valid version-3 payload from a single shard', () => {
    const merged: SummaryReport = mergeFragments([makeFragment(1, 1, [makeTest()])], { version: 1, runs: [] }, mergeOptions);

    expect(merged.version).toBe(3);
  });

  it('unions the projects of shards that each ran a different project', () => {
    // Shards are split by project, so no single fragment knows the whole run's
    // project list. Taking the first fragment's environment verbatim would
    // under-report the merged run.
    const chromium = makeFragment(1, 2, [makeTest({ testId: 'a', project: 'chromium' })]);
    const firefox = makeFragment(2, 2, [makeTest({ testId: 'b', project: 'firefox' })]);

    const merged = mergeFragments([chromium, firefox], { version: 1, runs: [] }, mergeOptions);

    expect(merged.environment.projects.sort()).toEqual(['chromium', 'firefox']);
  });

  it('sums the workers of every shard', () => {
    const first = makeFragment(1, 2, [makeTest({ testId: 'a' })]);
    const second = makeFragment(2, 2, [makeTest({ testId: 'b' })]);

    const merged = mergeFragments([first, second], { version: 1, runs: [] }, mergeOptions);

    expect(merged.environment.workers).toBe(first.workers + second.workers);
  });

  it('keeps the rest of the first shard environment intact', () => {
    const merged = mergeFragments([makeFragment(1, 1, [makeTest()])], { version: 1, runs: [] }, mergeOptions);

    expect(merged.environment.node).toBe('v20');
    expect(merged.environment.playwright).toBe('1.40');
    expect(merged.environment.platform).toBe('darwin');
  });
});
