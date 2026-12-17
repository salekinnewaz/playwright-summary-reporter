import { describe, expect, it } from 'vitest';

import {
  buildClusters,
  buildDiff,
  buildEpics,
  buildOwners,
  buildProjectStats,
  buildQuarantine,
  buildReport,
  buildSeverities,
  buildTimeline,
  enrichTests,
  type BuildReportInput,
} from '../src/report';
import type {
  HistoryFile,
  HistoryRun,
  Severity,
  SummaryReport,
  TestOutcome,
  TestRecord,
} from '../src/types';
import { compileFailureCategories } from '../src/utils';

/** Builds a fully-populated test record. */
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

/** Applies an outcome, severity and owner in one go. */
function testRecord(
  overrides: Partial<TestRecord> & { outcome: TestOutcome; severity?: Severity; owner?: string },
): TestRecord {
  const severity = overrides.severity ?? 'normal';
  const owner = overrides.owner ?? 'unassigned';

  return makeTest({
    ...overrides,
    severity,
    owner,
    taxonomy: { epic: 'General', feature: 'a', story: 'a', severity, owner },
  });
}

const NO_CATEGORIES = compileFailureCategories(undefined);

describe('buildProjectStats', () => {
  it('counts a timeout inside the failed bucket', () => {
    const stats = buildProjectStats([testRecord({ outcome: 'timedOut' })]);

    expect(stats[0]?.failed).toBe(1);
    expect(stats[0]?.total).toBe(1);
  });

  it('sorts by project name', () => {
    const stats = buildProjectStats([
      makeTest({ project: 'webkit', testId: 'webkit::a' }),
      makeTest({ project: 'chromium', testId: 'chromium::a' }),
    ]);

    expect(stats.map((entry) => entry.project)).toEqual(['chromium', 'webkit']);
  });

  it('returns nothing for an empty run', () => {
    expect(buildProjectStats([])).toEqual([]);
  });
});

describe('enrichTests', () => {
  it('fingerprints only the failures', () => {
    const tests = [testRecord({ outcome: 'failed', error: 'boom' }), testRecord({ outcome: 'passed', testId: 'chromium::b' })];

    enrichTests(tests, { version: 1, runs: [] }, undefined, NO_CATEGORIES);

    expect(tests[0]?.fingerprint).toMatch(/^FP-[0-9A-F]{4}$/);
    expect(tests[1]?.fingerprint).toBeUndefined();
  });

  it('attaches a history signal to every test', () => {
    const tests = [testRecord({ outcome: 'passed' })];

    enrichTests(tests, { version: 1, runs: [] }, undefined, NO_CATEGORIES);
    expect(tests[0]?.history?.regressionStatus).toBe('stable');
  });
});

describe('buildClusters', () => {
  const emptyHistory: HistoryFile = { version: 1, runs: [] };

  it('collapses two failures with the same normalised signature into one cluster', () => {
    const tests = [
      testRecord({ outcome: 'failed', error: 'Timeout 5000ms exceeded waiting for #submit', testId: 'chromium::a' }),
      testRecord({ outcome: 'failed', error: 'Timeout 9000ms exceeded waiting for #cancel', testId: 'chromium::b' }),
    ];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);

    const clusters = buildClusters(tests, emptyHistory, [], NO_CATEGORIES);

    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.count).toBe(2);
    expect(clusters[0]?.tests).toEqual(['chromium::a', 'chromium::b']);
  });

  it('keeps two different root causes apart', () => {
    const tests = [
      testRecord({ outcome: 'failed', error: 'expected 1 to be 2', testId: 'chromium::a' }),
      testRecord({ outcome: 'failed', error: 'net::ERR_CONNECTION_REFUSED', testId: 'chromium::b' }),
    ];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);
    expect(buildClusters(tests, emptyHistory, [], NO_CATEGORIES)).toHaveLength(2);
  });

  it('ignores passing, flaky and skipped tests', () => {
    const tests = [
      testRecord({ outcome: 'passed', testId: 'chromium::a' }),
      testRecord({ outcome: 'flaky', testId: 'chromium::b' }),
      testRecord({ outcome: 'skipped', testId: 'chromium::c' }),
    ];

    expect(buildClusters(tests, emptyHistory, [], NO_CATEGORIES)).toEqual([]);
  });

  it('takes the worst severity in the cluster', () => {
    const tests = [
      testRecord({ outcome: 'failed', error: 'boom', severity: 'minor', testId: 'chromium::a' }),
      testRecord({ outcome: 'failed', error: 'boom', severity: 'blocker', testId: 'chromium::b' }),
    ];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);
    expect(buildClusters(tests, emptyHistory, [], NO_CATEGORIES)[0]?.severity).toBe('blocker');
  });

  it('marks a fingerprint never seen before as new', () => {
    const tests = [testRecord({ outcome: 'failed', error: 'boom' })];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);
    expect(buildClusters(tests, emptyHistory, [], NO_CATEGORIES)[0]?.isNew).toBe(true);
  });

  it('reports the first run a fingerprint was seen in', () => {
    const tests = [testRecord({ outcome: 'failed', error: 'boom' })];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);

    const fingerprint = tests[0]?.fingerprint ?? '';
    const history: HistoryFile = {
      version: 1,
      runs: [
        { ...makeRun(1), tests: { 'chromium::a test': { outcome: 'failed', durationMs: 1, fingerprint } } },
        { ...makeRun(2), tests: {} },
      ],
    };

    const cluster = buildClusters(tests, history, [], NO_CATEGORIES)[0];

    expect(cluster?.isNew).toBe(false);
    expect(cluster?.firstSeenRun).toBe(1);
  });

  it('applies a configured known issue and marks the cluster muted', () => {
    const tests = [testRecord({ outcome: 'failed', error: 'boom' })];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);

    const fingerprint = tests[0]?.fingerprint ?? '';
    const cluster = buildClusters(tests, emptyHistory, [{ fingerprint, issueId: 'ISSUE-7', muted: true }], NO_CATEGORIES)[0];

    expect(cluster?.knownIssue).toEqual({ issueId: 'ISSUE-7', muted: true });
  });

  it('lets a known issue override the owner', () => {
    const tests = [testRecord({ outcome: 'failed', error: 'boom', owner: 'payments-team' })];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);

    const fingerprint = tests[0]?.fingerprint ?? '';
    const cluster = buildClusters(tests, emptyHistory, [{ fingerprint, owner: 'platform' }], NO_CATEGORIES)[0];

    expect(cluster?.owner).toBe('platform');
  });

  it('matches a known issue by pattern when no fingerprint was declared', () => {
    const tests = [testRecord({ outcome: 'failed', error: 'net::ERR_CONNECTION_REFUSED at 127.0.0.1:5432' })];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);

    const cluster = buildClusters(
      tests,
      emptyHistory,
      [{ pattern: 'ERR_CONNECTION_REFUSED', issueId: 'NET-1', title: 'Local database is down', muted: true }],
      NO_CATEGORIES,
    )[0];

    expect(cluster?.knownIssue).toEqual({
      issueId: 'NET-1',
      title: 'Local database is down',
      muted: true,
    });
  });

  it('lets an exact fingerprint win over a pattern that would also match', () => {
    const tests = [testRecord({ outcome: 'failed', error: 'boom' })];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);

    const fingerprint = tests[0]?.fingerprint ?? '';
    const cluster = buildClusters(
      tests,
      emptyHistory,
      [
        { pattern: 'boom', issueId: 'PATTERN' },
        { fingerprint, issueId: 'EXACT' },
      ],
      NO_CATEGORIES,
    )[0];

    expect(cluster?.knownIssue?.issueId).toBe('EXACT');
  });

  it('sorts worst severity first, then by size', () => {
    const tests = [
      testRecord({ outcome: 'failed', error: 'minor boom', severity: 'minor', testId: 'chromium::a' }),
      testRecord({ outcome: 'failed', error: 'blocker boom', severity: 'blocker', testId: 'chromium::b' }),
    ];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);

    const clusters = buildClusters(tests, emptyHistory, [], NO_CATEGORIES);

    expect(clusters[0]?.severity).toBe('blocker');
  });

  it('builds a rerun command covering every test in the cluster', () => {
    const tests = [
      testRecord({ outcome: 'failed', error: 'boom', file: 'a.spec.ts', line: 10, testId: 'chromium::a' }),
      testRecord({ outcome: 'failed', error: 'boom', file: 'b.spec.ts', line: 20, testId: 'chromium::b' }),
    ];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);

    const command = buildClusters(tests, emptyHistory, [], NO_CATEGORIES)[0]?.rerunCommand ?? '';

    expect(command).toContain('a.spec.ts:10 --project=chromium');
    expect(command).toContain('b.spec.ts:20 --project=chromium');
  });

  it('links the cluster into the Failures section', () => {
    const tests = [testRecord({ outcome: 'failed', error: 'boom' })];

    enrichTests(tests, emptyHistory, undefined, NO_CATEGORIES);

    const cluster = buildClusters(tests, emptyHistory, [], NO_CATEGORIES)[0];

    expect(cluster?.deepLink).toBe(`#/failures?cluster=${cluster?.fingerprint}`);
  });
});

describe('buildDiff', () => {
  it('is unavailable with no previous run', () => {
    const diff = buildDiff([], undefined, 100, 0);

    expect(diff.available).toBe(false);
    expect(diff.newFailures).toEqual([]);
    expect(diff.flakier).toBeUndefined();
  });

  it('keeps the pass-rate delta unrounded', () => {
    const previous: HistoryRun = { ...makeRun(1), passRate: 81.25 };
    const diff = buildDiff([], previous, 100, 0);

    expect(diff.passRateDelta).toBe(18.75);
  });

  it('buckets tests by their regression status', () => {
    const tests = [
      testRecord({ outcome: 'failed', testId: 'a' }),
      testRecord({ outcome: 'failed', testId: 'b' }),
      testRecord({ outcome: 'passed', testId: 'c' }),
      testRecord({ outcome: 'passed', testId: 'd' }),
    ];

    tests[0]!.history = { ...emptySignal('a'), regressionStatus: 'new-failure' };
    tests[1]!.history = { ...emptySignal('b'), regressionStatus: 'known-failure' };
    tests[2]!.history = { ...emptySignal('c'), regressionStatus: 'newly-fixed' };
    tests[3]!.history = { ...emptySignal('d'), isSlower: true };

    const diff = buildDiff(tests, makeRun(1), 100, 0);

    expect(diff.newFailures.map((t) => t.testId)).toEqual(['a']);
    expect(diff.stillFailing.map((t) => t.testId)).toEqual(['b']);
    expect(diff.newlyFixed.map((t) => t.testId)).toEqual(['c']);
    expect(diff.slower.map((t) => t.testId)).toEqual(['d']);
  });

  it('reports a flakier delta only when the flaky count actually grew', () => {
    const previous = { ...makeRun(1), flaky: 1 };

    expect(buildDiff([], previous, 100, 0).flakier).toBeUndefined();
    expect(buildDiff([], previous, 100, 1).flakier).toBeUndefined();
    expect(buildDiff([], previous, 100, 3).flakier).toEqual({
      delta: 2,
      previous: 1,
      current: 3,
      previousRunNumber: 1,
    });
  });
});

describe('buildQuarantine', () => {
  it('emits a copy-ready fixme snippet', () => {
    const test = makeTest();
    const history: HistoryFile = {
      version: 1,
      runs: ['flaky', 'flaky', 'flaky'].map((outcome, index) => ({
        ...makeRun(index + 1),
        tests: { [test.testId]: { outcome: outcome as 'flaky', durationMs: 1 } },
      })),
    };

    const candidates = buildQuarantine([test], history);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.fixmeSnippet).toContain('test.fixme(true');
    expect(candidates[0]?.fixmeSnippet).toContain('3 of the last 3 runs');
  });

  it('returns nothing when no test is flaky often enough', () => {
    expect(buildQuarantine([makeTest()], { version: 1, runs: [] })).toEqual([]);
  });
});

describe('buildTimeline', () => {
  it('returns no lanes for an empty run', () => {
    expect(buildTimeline([], 1)).toEqual([]);
  });

  it('drops a test that never reached a worker instead of drawing an empty lane', () => {
    // Playwright reports `workerIndex: -1` for a test that never actually ran.
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', workerIndex: 0, startTime: 0 }),
        testRecord({ outcome: 'skipped', workerIndex: -1, startTime: 0, testId: 'chromium::never-ran' }),
      ],
      1,
    );

    expect(lanes.map((lane) => lane.workerIndex)).toEqual([0]);
  });

  it('returns no lanes when every test never reached a worker', () => {
    const lanes = buildTimeline([testRecord({ outcome: 'skipped', workerIndex: -1 })], 1);

    expect(lanes).toEqual([]);
  });

  it('reconciles tests, setup/teardown and idle to the lane duration', () => {
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', startTime: 1000, totalDurationMs: 300 }),
        testRecord({ outcome: 'passed', startTime: 1300, totalDurationMs: 200, testId: 'chromium::b' }),
      ],
      1,
    );

    const lane = lanes[0];

    expect(lane?.testsMs).toBe(500);
    expect((lane?.testsMs ?? 0) + (lane?.setupTeardownMs ?? 0) + (lane?.idleMs ?? 0)).toBe(lane?.durationMs);
  });

  it('keeps every segment inside the lane and summing to its duration', () => {
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', startTime: 0, totalDurationMs: 1_000 }),
        testRecord({ outcome: 'passed', startTime: 4_000, totalDurationMs: 1_000, testId: 'chromium::b' }),
      ],
      1,
    );

    const lane = lanes[0];
    const sum = (lane?.segments ?? []).reduce((total, segment) => total + segment.durationMs, 0);

    expect(sum).toBe(lane?.durationMs);
  });

  it('caps setup/teardown and publishes the remainder as idle', () => {
    // Two tests separated by a 60s gap: the lane is ~61s long, only 2s of which
    // is a test. Worker boot cannot plausibly account for 59s of that.
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', startTime: 0, totalDurationMs: 1_000 }),
        testRecord({ outcome: 'passed', startTime: 60_000, totalDurationMs: 1_000, testId: 'chromium::b' }),
      ],
      1,
    );

    const lane = lanes[0];

    expect(lane?.setupTeardownMs).toBe(8_000);
    expect(lane?.idleMs).toBe((lane?.durationMs ?? 0) - 2_000 - 8_000);
    expect(lane?.segments.some((segment) => segment.kind === 'idle')).toBe(true);
  });

  it('omits the idle segment when there is nothing left over', () => {
    const lanes = buildTimeline(
      [testRecord({ outcome: 'passed', startTime: 0, totalDurationMs: 100 })],
      1,
    );

    expect(lanes[0]?.idleMs).toBe(0);
    expect(lanes[0]?.segments.some((segment) => segment.kind === 'idle')).toBe(false);
  });

  it('groups tests into one lane per worker slot', () => {
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', workerIndex: 0, startTime: 0 }),
        testRecord({ outcome: 'passed', workerIndex: 1, startTime: 0, testId: 'chromium::b' }),
        testRecord({ outcome: 'passed', workerIndex: 1, startTime: 1000, testId: 'chromium::c' }),
      ],
      1,
    );

    expect(lanes.map((lane) => lane.workerIndex)).toEqual([0, 1]);
  });

  it('keeps a restarted worker on one lane instead of drawing a lane per process', () => {
    // Playwright's `workerIndex` is a monotonic counter over worker *processes*.
    // A slot whose process was replaced reports two process indices for one
    // lane — keying lanes on that number is what used to draw 14 lanes for a
    // two-worker run.
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', workerIndex: 0, workerProcessIndex: 0, startTime: 0 }),
        testRecord({ outcome: 'passed', workerIndex: 0, workerProcessIndex: 1, startTime: 2_000, testId: 'chromium::b' }),
        testRecord({ outcome: 'passed', workerIndex: 0, workerProcessIndex: 2, startTime: 4_000, testId: 'chromium::c' }),
      ],
      1,
    );

    expect(lanes).toHaveLength(1);
    expect(lanes[0]?.workerIndex).toBe(0);
    expect(lanes[0]?.restarts).toBe(3);
  });

  it('reports one process for a slot that was never restarted', () => {
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', workerIndex: 0, workerProcessIndex: 0, startTime: 0 }),
        testRecord({ outcome: 'passed', workerIndex: 0, workerProcessIndex: 0, startTime: 1_000, testId: 'chromium::b' }),
      ],
      1,
    );

    expect(lanes[0]?.restarts).toBe(1);
  });

  it('falls back to one process when the result carried no process index', () => {
    const lanes = buildTimeline([testRecord({ outcome: 'passed', workerIndex: 0, startTime: 0 })], 1);

    expect(lanes[0]?.restarts).toBe(1);
  });

  it('gives two shards their own lane for the same worker slot', () => {
    // Both shards ran a "worker 0". Keying on the slot alone would merge two
    // machines' workers into one lane and lose a whole shard's timeline.
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', workerIndex: 0, shardIndex: 1, startTime: 0 }),
        testRecord({ outcome: 'passed', workerIndex: 0, shardIndex: 2, startTime: 0, testId: 'chromium::b' }),
      ],
      1,
    );

    expect(lanes.map((lane) => lane.shardIndex)).toEqual([1, 2]);
    expect(lanes.map((lane) => lane.workerIndex)).toEqual([0, 0]);
  });

  it('measures each shard from its own origin, not a shared clock', () => {
    // Two shards that ran as parallel CI jobs share no clock. One global origin
    // would place shard 2's first test before shard 1's.
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', workerIndex: 0, shardIndex: 1, startTime: 1_000 }),
        testRecord({ outcome: 'passed', workerIndex: 0, shardIndex: 2, startTime: 50_000, testId: 'chromium::b' }),
      ],
      1,
    );

    expect(lanes.map((lane) => lane.startOffsetMs)).toEqual([0, 0]);
    expect(lanes[1]?.durationMs).toBe(1_000);
  });

  it('sorts lanes by shard, then by slot', () => {
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', workerIndex: 1, shardIndex: 2, startTime: 0, testId: 'chromium::d' }),
        testRecord({ outcome: 'passed', workerIndex: 0, shardIndex: 2, startTime: 0, testId: 'chromium::c' }),
        testRecord({ outcome: 'passed', workerIndex: 1, shardIndex: 1, startTime: 0, testId: 'chromium::b' }),
        testRecord({ outcome: 'passed', workerIndex: 0, shardIndex: 1, startTime: 0, testId: 'chromium::a' }),
      ],
      1,
    );

    expect(lanes.map((lane) => `${lane.shardIndex}::${lane.workerIndex}`)).toEqual([
      '1::0',
      '1::1',
      '2::0',
      '2::1',
    ]);
  });

  it('draws no lane for a slot no test ever ran in', () => {
    // The phantom-lane guard: every lane must hold at least one test.
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', workerIndex: 0, startTime: 0 }),
        testRecord({ outcome: 'skipped', workerIndex: -1, startTime: 0, testId: 'chromium::never-ran' }),
      ],
      1,
    );

    expect(lanes).toHaveLength(1);
    expect(lanes.every((lane) => lane.segments.some((segment) => segment.kind === 'test'))).toBe(true);
  });

  it('always emits a hatched setup/teardown segment, even when it is zero-length', () => {
    const lanes = buildTimeline([testRecord({ outcome: 'passed', startTime: 0, totalDurationMs: 100 })], 1);

    expect(lanes[0]?.segments.some((segment) => segment.kind === 'setup-teardown')).toBe(true);
  });

  it('offsets each lane from the start of the run', () => {
    const lanes = buildTimeline(
      [
        testRecord({ outcome: 'passed', workerIndex: 0, startTime: 1000 }),
        testRecord({ outcome: 'passed', workerIndex: 1, startTime: 1500, testId: 'chromium::b' }),
      ],
      1,
    );

    expect(lanes[0]?.startOffsetMs).toBe(0);
    expect(lanes[1]?.startOffsetMs).toBe(500);
  });
});

describe('buildEpics', () => {
  it('nests feature and story under each epic', () => {
    const epics = buildEpics([
      makeTest({
        taxonomy: { epic: 'Checkout', feature: 'Cart', story: 'Add item', severity: 'normal', owner: 'x' },
      }),
    ]);

    expect(epics[0]?.name).toBe('Checkout');
    expect(epics[0]?.features[0]?.name).toBe('Cart');
    expect(epics[0]?.features[0]?.stories[0]?.name).toBe('Add item');
  });

  it('uses the same pass-rate formula at every level', () => {
    const epics = buildEpics([
      testRecord({ outcome: 'passed', testId: 'a' }),
      testRecord({ outcome: 'passed', testId: 'b' }),
      testRecord({ outcome: 'failed', testId: 'c' }),
      testRecord({ outcome: 'failed', testId: 'd' }),
    ]);

    expect(epics[0]?.passRate).toBe(50);
    expect(epics[0]?.features[0]?.passRate).toBe(50);
    expect(epics[0]?.features[0]?.stories[0]?.passRate).toBe(50);
  });

  it('excludes skipped tests from the pass-rate denominator', () => {
    const epics = buildEpics([
      testRecord({ outcome: 'passed', testId: 'a' }),
      testRecord({ outcome: 'skipped', testId: 'b' }),
    ]);

    expect(epics[0]?.passRate).toBe(100);
  });

  it('sorts epics alphabetically', () => {
    const epics = buildEpics([
      makeTest({ testId: 'a', taxonomy: { epic: 'Zeta', feature: 'f', story: 's', severity: 'normal', owner: 'x' } }),
      makeTest({ testId: 'b', taxonomy: { epic: 'Alpha', feature: 'f', story: 's', severity: 'normal', owner: 'x' } }),
    ]);

    expect(epics.map((epic) => epic.name)).toEqual(['Alpha', 'Zeta']);
  });
});

describe('buildSeverities', () => {
  it('returns one card per severity, even for an empty run', () => {
    expect(buildSeverities([], []).map((card) => card.severity)).toEqual([
      'blocker',
      'critical',
      'normal',
      'minor',
      'trivial',
    ]);
  });

  it('excludes muted failures from the open count', () => {
    const test = testRecord({ outcome: 'failed', error: 'boom', severity: 'blocker' });

    enrichTests([test], { version: 1, runs: [] }, undefined, NO_CATEGORIES);

    const fingerprint = test.fingerprint ?? '';
    const open = buildSeverities([test], []);
    const muted = buildSeverities([test], [{ ...clusterFor(fingerprint), knownIssue: { muted: true } }]);

    expect(open[0]?.open).toBe(1);
    expect(muted[0]?.open).toBe(0);
    expect(muted[0]?.failed).toBe(1);
  });
});

describe('buildOwners', () => {
  it('counts blockers per owner', () => {
    const owners = buildOwners(
      [
        testRecord({ outcome: 'failed', severity: 'blocker', owner: 'payments-team', testId: 'a' }),
        testRecord({ outcome: 'failed', severity: 'normal', owner: 'payments-team', testId: 'b' }),
        testRecord({ outcome: 'passed', owner: 'platform', testId: 'c' }),
      ],
      [],
    );

    const payments = owners.find((owner) => owner.owner === 'payments-team');

    expect(payments?.total).toBe(2);
    expect(payments?.failed).toBe(2);
    expect(payments?.blockers).toBe(1);
  });

  it('sorts the busiest owner first', () => {
    const owners = buildOwners(
      [
        testRecord({ outcome: 'passed', owner: 'quiet', testId: 'a' }),
        testRecord({ outcome: 'failed', owner: 'busy', testId: 'b' }),
      ],
      [],
    );

    expect(owners[0]?.owner).toBe('busy');
  });
});

describe('buildReport', () => {
  const base: Omit<BuildReportInput, 'tests'> = {
    title: 'Demo',
    status: 'PASSED',
    wallTimeMs: 10_000,
    totalCpuMs: 4_000,
    history: { version: 1, runs: [] },
    previous: undefined,
    runNumber: 1,
    timestamp: '2026-01-01T00:00:00.000Z',
    context: { shards: { index: 1, total: 1 } },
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
    customCategories: NO_CATEGORIES,
    options: defaultOptions(),
    shards: [
      {
        index: 1,
        total: 1,
        durationMs: 10_000,
        passed: 1,
        failed: 0,
        flaky: 0,
        skipped: 0,
        totalTests: 1,
        meta: { workers: 2, startedAt: '2026-01-01T00:00:00.000Z' },
      },
    ],
    merged: false,
  };

  it('produces a version-3 payload', () => {
    const report = buildReport({ ...base, tests: [testRecord({ outcome: 'passed' })] });

    expect(report.version).toBe(3);
    expect(report.stats.total).toBe(1);
  });

  it('keeps the four buckets summing to the total', () => {
    const report = buildReport({
      ...base,
      status: 'FAILED',
      tests: [
        testRecord({ outcome: 'passed', testId: 'a' }),
        testRecord({ outcome: 'failed', error: 'boom', testId: 'b' }),
        testRecord({ outcome: 'timedOut', error: 'slow', testId: 'c' }),
        testRecord({ outcome: 'flaky', testId: 'd' }),
        testRecord({ outcome: 'skipped', testId: 'e' }),
      ],
    });

    const { passed, failed, flaky, skipped, total, timedOut } = report.stats;

    expect(passed + failed + flaky + skipped).toBe(total);
    expect(timedOut).toBe(1);
    expect(failed).toBe(2);
  });

  it('derives the verdict, the gate and the readiness score together', () => {
    const report = buildReport({
      ...base,
      status: 'FAILED',
      tests: [
        testRecord({ outcome: 'passed', testId: 'a' }),
        testRecord({ outcome: 'failed', error: 'boom', severity: 'blocker', testId: 'b' }),
      ],
    });

    expect(report.verdict.verdict).toBe('HOLD RELEASE');
    expect(report.qualityGate.passed).toBe(false);
    expect(report.readiness.grade).toBe('Hold');
  });

  it('ships a clean run', () => {
    const report = buildReport({ ...base, tests: [testRecord({ outcome: 'passed' })] });

    expect(report.verdict.verdict).toBe('SHIP IT');
    expect(report.qualityGate.passed).toBe(true);
    expect(report.readiness.score).toBe(100);
  });

  it('never reports a wall time shorter than the slowest shard', () => {
    const report = buildReport({
      ...base,
      wallTimeMs: 2_000,
      tests: [testRecord({ outcome: 'passed', totalDurationMs: 4_000 })],
    });

    // `base.shards[0].durationMs` is 10s, so a 2s measured clock must be
    // clamped up: a wall time below the slowest shard is physically impossible.
    expect(report.stats.durationMs).toBe(10_000);
    expect(report.stats.wallTimeMs).toBe(10_000);
    expect(report.stats.totalCpuMs).toBe(4_000);
  });

  it('keeps the measured wall time when it is already the longest', () => {
    const report = buildReport({
      ...base,
      wallTimeMs: 30_000,
      tests: [testRecord({ outcome: 'passed' })],
    });

    expect(report.stats.durationMs).toBe(30_000);
    expect(report.stats.wallTimeMs).toBe(30_000);
  });

  it('derives the speedup from the clamped wall time, not the measured one', () => {
    const report = buildReport({
      ...base,
      wallTimeMs: 2_000,
      totalCpuMs: 20_000,
      tests: [testRecord({ outcome: 'passed', totalDurationMs: 20_000 })],
    });

    // 20s CPU ÷ 10s clamped wall = 2.00×, not 20s ÷ 2s = 10.00×.
    expect(report.stats.totalCpuMs / report.stats.wallTimeMs).toBe(2);
  });

  it('reports the same duration on every surface', () => {
    const report = buildReport({
      ...base,
      wallTimeMs: 2_000,
      tests: [testRecord({ outcome: 'passed' })],
    });

    // `durationMs` and `wallTimeMs` are one value, so no surface can disagree.
    expect(report.stats.durationMs).toBe(report.stats.wallTimeMs);
    expect(report.stats.durationMs).toBeGreaterThanOrEqual(
      Math.max(...report.shards.map((shard) => shard.durationMs)),
    );
  });

  it('carries the history runs into the payload for the Compare view', () => {
    const history: HistoryFile = { version: 1, runs: [makeRun(1), makeRun(2)] };
    const report = buildReport({ ...base, history, tests: [testRecord({ outcome: 'passed' })] });

    expect(report.history).toHaveLength(2);
  });

  it('marks a merged report as merged', () => {
    const report = buildReport({ ...base, merged: true, tests: [testRecord({ outcome: 'passed' })] });

    expect(report.context.merged).toBe(true);
  });

  it('publishes a 95th-percentile duration that some test actually took', () => {
    const report = buildReport({
      ...base,
      tests: [100, 200, 300, 400, 1_000].map((totalDurationMs, index) =>
        testRecord({ outcome: 'passed', totalDurationMs, testId: `chromium::t${index}` }),
      ),
    });

    // Nearest-rank: ceil(0.95 × 5) - 1 === 4, so the answer is a real duration.
    expect(report.stats.p95DurationMs).toBe(1_000);
  });

  it('reports an empty run as 100% with a SHIP IT verdict', () => {
    const report = buildReport({ ...base, tests: [] });

    expect(report.stats.passRate).toBe(100);
    expect(report.verdict.verdict).toBe('SHIP IT');
  });
});

/* -------------------------------------------------------------------------- */

/** A history run with just enough fields for the diff helpers. */
function makeRun(runNumber: number): HistoryRun {
  return {
    runNumber,
    timestamp: `2026-01-0${runNumber}T00:00:00.000Z`,
    passRate: 100,
    passed: 1,
    failed: 0,
    flaky: 0,
    skipped: 0,
    total: 1,
    durationMs: 1000,
    tests: {},
  };
}

/** A history signal with every field zeroed. */
function emptySignal(testId: string): NonNullable<TestRecord['history']> {
  return {
    testId,
    last7Outcomes: [],
    last10Runs: [],
    medianDurationMs: 0,
    regressionStatus: 'stable',
    durationDeltaPct: 0,
    isSlower: false,
    flakyRuns: 0,
  };
}

/** A minimal cluster carrying one fingerprint. */
function clusterFor(fingerprint: string): SummaryReport['clusters'][number] {
  return {
    fingerprint,
    category: 'runtime',
    signature: 'boom',
    sampleError: 'boom',
    count: 1,
    tests: [],
    titles: [],
    projects: [],
    files: [],
    severity: 'blocker',
    owner: 'unassigned',
    isNew: true,
    rerunCommand: '',
    deepLink: '',
  };
}

/** The render options every report carries. */
function defaultOptions(): SummaryReport['options'] {
  return {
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
  };
}
