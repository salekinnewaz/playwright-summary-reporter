import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  appendRun,
  buildHistoryRun,
  mergeHistories,
  nextRunNumber,
  previousRun,
  readHistory,
  toHistoryOutcome,
  writeHistory,
} from '../src/history';
import { buildTestHistorySignal, findQuarantineCandidates } from '../src/shared/history-signals';
import type { HistoryFile, HistoryRun, TestRecord } from '../src/types';

/** Builds a minimal history run. */
function makeRun(runNumber: number, overrides: Partial<HistoryRun> = {}): HistoryRun {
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
    tests: { 'chromium::a test': { outcome: 'passed', durationMs: 1000 } },
    ...overrides,
  };
}

/** Builds a history file from a list of per-run outcomes for one test id. */
function historyOf(outcomes: ('passed' | 'failed' | 'flaky' | 'skipped')[], durationMs = 1000): HistoryFile {
  return {
    version: 1,
    runs: outcomes.map((outcome, index) =>
      makeRun(index + 1, {
        tests: { 'chromium::a test': { outcome, durationMs } },
        passed: outcome === 'passed' ? 1 : 0,
        failed: outcome === 'failed' ? 1 : 0,
        flaky: outcome === 'flaky' ? 1 : 0,
        skipped: outcome === 'skipped' ? 1 : 0,
      }),
    ),
  };
}

/** Builds the minimal test record the history signal reads. */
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

describe('buildTestHistorySignal', () => {
  it('keeps at most the last 7 outcomes for the spark, oldest first', () => {
    const history = historyOf(['passed', 'passed', 'passed', 'failed', 'passed', 'passed', 'passed', 'passed', 'failed']);
    const signal = buildTestHistorySignal(makeTest(), history, previousRun(history));

    expect(signal.last7Outcomes).toHaveLength(7);
    expect(signal.last7Outcomes[0]).toBe('passed');
    expect(signal.last7Outcomes[6]).toBe('failed');
  });

  it('keeps at most the last 10 runs for the detail tab', () => {
    const history = historyOf(new Array(12).fill('passed'));
    const signal = buildTestHistorySignal(makeTest(), history, previousRun(history));

    expect(signal.last10Runs).toHaveLength(10);
    expect(signal.last10Runs[0]?.runNumber).toBe(3);
  });

  it('reads "skipped" for a run that never recorded the test', () => {
    const history: HistoryFile = { version: 1, runs: [makeRun(1, { tests: {} })] };
    const signal = buildTestHistorySignal(makeTest(), history, undefined);

    expect(signal.last7Outcomes).toEqual(['skipped']);
  });

  it('classifies a first-ever failure as new', () => {
    const history = historyOf(['passed', 'passed']);
    const signal = buildTestHistorySignal(
      makeTest({ outcome: 'failed' }),
      history,
      previousRun(history),
    );

    expect(signal.regressionStatus).toBe('new-failure');
  });

  it('classifies a failure that was also failing last run as known', () => {
    const history = historyOf(['passed', 'failed']);
    const signal = buildTestHistorySignal(
      makeTest({ outcome: 'failed' }),
      history,
      previousRun(history),
    );

    expect(signal.regressionStatus).toBe('known-failure');
  });

  it('classifies a previously failing test that now passes as newly fixed', () => {
    const history = historyOf(['passed', 'failed']);
    const signal = buildTestHistorySignal(
      makeTest({ outcome: 'passed' }),
      history,
      previousRun(history),
    );

    expect(signal.regressionStatus).toBe('newly-fixed');
  });

  it('treats a test that failed two runs ago but passed last run as stable', () => {
    const history = historyOf(['failed', 'passed']);
    const signal = buildTestHistorySignal(
      makeTest({ outcome: 'passed' }),
      history,
      previousRun(history),
    );

    expect(signal.regressionStatus).toBe('stable');
  });

  it('counts a flaky test as passing for the diff', () => {
    const history = historyOf(['failed']);
    const signal = buildTestHistorySignal(
      makeTest({ outcome: 'flaky' }),
      history,
      previousRun(history),
    );

    expect(signal.regressionStatus).toBe('newly-fixed');
  });

  it('treats a timeout as a failure', () => {
    const history = historyOf(['passed']);
    const signal = buildTestHistorySignal(
      makeTest({ outcome: 'timedOut' }),
      history,
      previousRun(history),
    );

    expect(signal.regressionStatus).toBe('new-failure');
  });

  it('uses the median of the last 5 runs as the duration baseline', () => {
    const history: HistoryFile = {
      version: 1,
      runs: [100, 100, 100, 100, 100, 5000].map((durationMs, index) =>
        makeRun(index + 1, { tests: { 'chromium::a test': { outcome: 'passed', durationMs } } }),
      ),
    };

    // The last 5 runs are 100, 100, 100, 5000, 5000 => median 100.
    expect(buildTestHistorySignal(makeTest(), history, undefined).medianDurationMs).toBe(100);
  });

  it('flags a test as slower only when both the percentage and the absolute delta clear the bar', () => {
    const history: HistoryFile = {
      version: 1,
      runs: [1000, 1000, 1000].map((durationMs, index) =>
        makeRun(index + 1, { tests: { 'chromium::a test': { outcome: 'passed', durationMs } } }),
      ),
    };

    // +30% but only +300ms — below the 1000ms floor.
    expect(buildTestHistorySignal(makeTest({ totalDurationMs: 1300 }), history, undefined).isSlower).toBe(false);

    // +130% and +1300ms — both clear.
    expect(buildTestHistorySignal(makeTest({ totalDurationMs: 2300 }), history, undefined).isSlower).toBe(true);
  });

  it('reports the first run in which the test failed', () => {
    const history = historyOf(['passed', 'failed', 'failed']);
    const signal = buildTestHistorySignal(
      makeTest({ outcome: 'failed' }),
      history,
      previousRun(history),
    );

    expect(signal.firstFailingRun).toBe(2);
  });

  it('synthesises a first-failing run when history predates the failure', () => {
    const history = historyOf(['passed']);
    const signal = buildTestHistorySignal(
      makeTest({ outcome: 'failed' }),
      history,
      previousRun(history),
    );

    expect(signal.firstFailingRun).toBe(2);
  });

  it('counts flaky runs inside the 7-run window', () => {
    const history = historyOf(['flaky', 'passed', 'flaky', 'passed', 'flaky']);
    const signal = buildTestHistorySignal(makeTest(), history, previousRun(history));

    expect(signal.flakyRuns).toBe(3);
  });

  it('produces a zero delta when there is no usable baseline', () => {
    const signal = buildTestHistorySignal(makeTest(), { version: 1, runs: [] }, undefined);

    expect(signal.medianDurationMs).toBe(0);
    expect(signal.durationDeltaPct).toBe(0);
    expect(signal.isSlower).toBe(false);
    expect(signal.regressionStatus).toBe('stable');
  });
});

describe('findQuarantineCandidates', () => {
  it('flags a test flaky in at least 3 of the last 7 runs', () => {
    const history = historyOf(['flaky', 'flaky', 'passed', 'flaky']);
    const candidates = findQuarantineCandidates([makeTest()], history);

    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.flakyRuns).toBe(3);
    expect(candidates[0]?.windowRuns).toBe(4);
  });

  it('does not flag a test below the threshold', () => {
    expect(findQuarantineCandidates([makeTest()], historyOf(['flaky', 'flaky', 'passed']))).toEqual([]);
  });

  it('only looks at the last 7 runs', () => {
    const history = historyOf(['flaky', 'flaky', 'flaky', 'passed', 'passed', 'passed', 'passed', 'passed', 'passed']);
    const candidates = findQuarantineCandidates([makeTest()], history);

    expect(candidates).toEqual([]);
  });

  it('honours a custom threshold', () => {
    expect(findQuarantineCandidates([makeTest()], historyOf(['flaky', 'flaky']), 2)).toHaveLength(1);
  });
});

describe('readHistory', () => {
  let dir = '';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-history-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('returns an empty history when disabled', () => {
    expect(readHistory(false)).toEqual({ version: 1, runs: [] });
  });

  it('returns an empty history when the file does not exist', () => {
    expect(readHistory(path.join(dir, 'missing.json'))).toEqual({ version: 1, runs: [] });
  });

  it('returns an empty history for a corrupt file rather than throwing', () => {
    const file = path.join(dir, 'corrupt.json');

    fs.writeFileSync(file, 'not json at all', 'utf8');
    expect(readHistory(file)).toEqual({ version: 1, runs: [] });
  });

  it('returns an empty history when `runs` is not an array', () => {
    const file = path.join(dir, 'wrong-shape.json');

    fs.writeFileSync(file, JSON.stringify({ version: 1, runs: 'nope' }), 'utf8');
    expect(readHistory(file)).toEqual({ version: 1, runs: [] });
  });

  it('drops individual runs that do not match the schema', () => {
    const file = path.join(dir, 'mixed.json');

    fs.writeFileSync(
      file,
      JSON.stringify({ version: 1, runs: [makeRun(1), { runNumber: 'two' }, null, makeRun(3)] }),
      'utf8',
    );

    expect(readHistory(file).runs.map((run) => run.runNumber)).toEqual([1, 3]);
  });

  it('round-trips a written history', () => {
    const file = path.join(dir, 'nested', 'history.json');
    const history: HistoryFile = { version: 1, runs: [makeRun(1), makeRun(2)] };

    expect(writeHistory(file, history)).toBe(true);
    expect(readHistory(file)).toEqual(history);
  });

  it('reports failure instead of throwing when the path cannot be written', () => {
    expect(writeHistory(false, { version: 1, runs: [] })).toBe(false);
  });
});

describe('history bookkeeping', () => {
  it('continues run numbers from the highest recorded run', () => {
    expect(nextRunNumber({ version: 1, runs: [makeRun(1), makeRun(4)] })).toBe(5);
    expect(nextRunNumber({ version: 1, runs: [] })).toBe(1);
  });

  it('returns the newest run as the previous run', () => {
    const history = { version: 1 as const, runs: [makeRun(1), makeRun(2)] };

    expect(previousRun(history)?.runNumber).toBe(2);
    expect(previousRun({ version: 1, runs: [] })).toBeUndefined();
  });

  it('folds a timeout into the failed outcome', () => {
    expect(toHistoryOutcome('timedOut')).toBe('failed');
    expect(toHistoryOutcome('passed')).toBe('passed');
    expect(toHistoryOutcome('flaky')).toBe('flaky');
  });

  it('stores the pass rate unrounded', () => {
    const run = buildHistoryRun({
      runNumber: 1,
      timestamp: '2026-01-01T00:00:00.000Z',
      passRate: 81.25,
      passed: 13,
      failed: 2,
      flaky: 1,
      skipped: 0,
      total: 16,
      durationMs: 1000,
      tests: [],
    });

    expect(run.passRate).toBe(81.25);
  });

  it('records the fingerprint of a failing test', () => {
    const run = buildHistoryRun({
      runNumber: 1,
      timestamp: '2026-01-01T00:00:00.000Z',
      passRate: 0,
      passed: 0,
      failed: 1,
      flaky: 0,
      skipped: 0,
      total: 1,
      durationMs: 1000,
      tests: [makeTest({ outcome: 'failed', fingerprint: 'FP-ABCD' })],
    });

    expect(run.tests['chromium::a test']?.fingerprint).toBe('FP-ABCD');
  });

  it('appends a run and prunes to the limit, keeping the newest', () => {
    const history: HistoryFile = { version: 1, runs: [makeRun(1), makeRun(2)] };
    const next = appendRun(history, makeRun(3), 2);

    expect(next.runs.map((run) => run.runNumber)).toEqual([2, 3]);
  });

  it('does not mutate the history it was given', () => {
    const history: HistoryFile = { version: 1, runs: [makeRun(1)] };

    appendRun(history, makeRun(2), 20);
    expect(history.runs).toHaveLength(1);
  });

  it('always keeps at least one run', () => {
    expect(appendRun({ version: 1, runs: [] }, makeRun(1), 0).runs).toHaveLength(1);
  });
});

describe('mergeHistories', () => {
  it('unions the tests of two shards that share a run number', () => {
    const merged = mergeHistories([
      { version: 1, runs: [makeRun(1, { tests: { a: { outcome: 'passed', durationMs: 1 } }, passed: 1, failed: 0, total: 1 })] },
      { version: 1, runs: [makeRun(1, { tests: { b: { outcome: 'failed', durationMs: 2 } }, passed: 0, failed: 1, total: 1 })] },
    ]);

    expect(merged.runs).toHaveLength(1);
    expect(Object.keys(merged.runs[0]?.tests ?? {}).sort()).toEqual(['a', 'b']);
    expect(merged.runs[0]?.passed).toBe(1);
    expect(merged.runs[0]?.failed).toBe(1);
    expect(merged.runs[0]?.total).toBe(2);
  });

  it('sorts merged runs by run number', () => {
    const merged = mergeHistories([
      { version: 1, runs: [makeRun(3)] },
      { version: 1, runs: [makeRun(1), makeRun(2)] },
    ]);

    expect(merged.runs.map((run) => run.runNumber)).toEqual([1, 2, 3]);
  });

  it('does not double-count a run every shard inherited from the same history file', () => {
    // Every shard reads the same history file before it runs, so each fragment
    // carries a full copy of run #1 — summing the counters would triple it.
    const shared = makeRun(1, {
      tests: {
        a: { outcome: 'passed', durationMs: 1 },
        b: { outcome: 'failed', durationMs: 2 },
      },
      passed: 1,
      failed: 1,
      total: 2,
      passRate: 50,
    });

    const merged = mergeHistories([
      { version: 1, runs: [shared] },
      { version: 1, runs: [shared] },
      { version: 1, runs: [shared] },
    ]);

    expect(merged.runs).toHaveLength(1);
    expect(merged.runs[0]?.total).toBe(2);
    expect(merged.runs[0]?.passed).toBe(1);
    expect(merged.runs[0]?.failed).toBe(1);
    expect(merged.runs[0]?.passRate).toBe(50);
  });

  it('recomputes the pass rate from the unioned tests rather than the reported counters', () => {
    // The counters on the fragments disagree with the tests they carry; the
    // unioned test map is the only source that cannot be wrong.
    const merged = mergeHistories([
      {
        version: 1,
        runs: [
          makeRun(1, {
            tests: { a: { outcome: 'passed', durationMs: 1 } },
            passed: 99,
            failed: 99,
            total: 198,
            passRate: 50,
          }),
        ],
      },
      {
        version: 1,
        runs: [
          makeRun(1, {
            tests: { b: { outcome: 'passed', durationMs: 1 } },
            passed: 0,
            failed: 0,
            total: 0,
            passRate: 0,
          }),
        ],
      },
    ]);

    expect(merged.runs[0]?.total).toBe(2);
    expect(merged.runs[0]?.passed).toBe(2);
    expect(merged.runs[0]?.passRate).toBe(100);
  });

  it('takes the longest shard duration as the merged run duration', () => {
    const merged = mergeHistories([
      { version: 1, runs: [makeRun(1, { durationMs: 1000, tests: { a: { outcome: 'passed', durationMs: 1 } } })] },
      { version: 1, runs: [makeRun(1, { durationMs: 4000, tests: { b: { outcome: 'passed', durationMs: 1 } } })] },
    ]);

    expect(merged.runs[0]?.durationMs).toBe(4000);
  });

  it('returns an empty history for no input', () => {
    expect(mergeHistories([])).toEqual({ version: 1, runs: [] });
  });
});
