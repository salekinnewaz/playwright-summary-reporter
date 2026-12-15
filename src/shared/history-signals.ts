/**
 * Per-test history signals shared by the Node reporter and the browser viewer.
 *
 * This is the pure half of `src/history.ts`: it derives outcomes, medians and
 * regression status from an already-loaded history file and touches no disk, so
 * the single-file HTML viewer can rebuild a report from imported JSON.
 */

import { isFailureOutcome, median } from './metrics';
import type {
  HistoryFile,
  HistoryRun,
  RegressionStatus,
  TestHistorySignal,
  TestRecord,
} from '../types';

/** How many runs feed the 7-run outcome sparks. */
const SPARK_WINDOW = 7;

/** How many runs are retained per test for the detailed history tab. */
const DETAIL_WINDOW = 10;

/** How many runs feed the duration baseline. */
const BASELINE_WINDOW = 5;

/**
 * Derives the per-test history signal.
 *
 * `previous` is the run immediately before this one, so a test that failed last
 * time and passes now is `newly-fixed` even when it also failed two runs ago —
 * the diff is always run-over-run, never run-over-baseline.
 */
export function buildTestHistorySignal(
  test: TestRecord,
  history: HistoryFile,
  previous: HistoryRun | undefined,
): TestHistorySignal {
  const runs = history.runs;

  const last7 = runs.slice(-SPARK_WINDOW);
  const last10 = runs.slice(-DETAIL_WINDOW);
  const baselineRuns = runs.slice(-BASELINE_WINDOW);

  const last7Outcomes = last7.map((run) => run.tests[test.testId]?.outcome ?? 'skipped');

  const last10Runs = last10
    .filter((run) => run.tests[test.testId] !== undefined)
    .map((run) => ({
      runNumber: run.runNumber,
      outcome: run.tests[test.testId]?.outcome ?? 'skipped',
      durationMs: run.tests[test.testId]?.durationMs ?? 0,
    }));

  const baselineDurations = baselineRuns
    .map((run) => run.tests[test.testId]?.durationMs)
    .filter((value): value is number => typeof value === 'number' && value > 0);

  const medianDurationMs = median(baselineDurations);
  const durationDeltaPct = medianDurationMs > 0
    ? ((test.totalDurationMs - medianDurationMs) / medianDurationMs) * 100
    : 0;

  const failedNow = isFailureOutcome(test.outcome);
  const previousEntry = previous?.tests[test.testId];
  const failedBefore = previousEntry?.outcome === 'failed';
  const passedNow = test.outcome === 'passed' || test.outcome === 'flaky';

  let regressionStatus: RegressionStatus = 'stable';

  if (failedNow && !failedBefore) {
    regressionStatus = 'new-failure';
  } else if (failedNow && failedBefore) {
    regressionStatus = 'known-failure';
  } else if (passedNow && failedBefore) {
    regressionStatus = 'newly-fixed';
  }

  // The first run in which this test was ever recorded as failing.
  let firstFailingRun: number | undefined;

  for (const run of runs) {
    if (run.tests[test.testId]?.outcome === 'failed') {
      firstFailingRun = run.runNumber;
      break;
    }
  }

  if (firstFailingRun === undefined && failedNow) {
    firstFailingRun = previous ? previous.runNumber + 1 : 1;
  }

  const flakyRuns = last7Outcomes.filter((outcome) => outcome === 'flaky').length;

  return {
    testId: test.testId,
    last7Outcomes,
    last10Runs,
    medianDurationMs,
    regressionStatus,
    ...(firstFailingRun !== undefined ? { firstFailingRun } : {}),
    durationDeltaPct,
    isSlower: durationDeltaPct >= 20 && test.totalDurationMs - medianDurationMs >= 1000,
    flakyRuns,
  };
}

/**
 * Quarantine candidates: tests flaky in at least 3 of the last 7 runs.
 *
 * `windowRuns` is reported alongside `flakyRuns` so the UI can say "4 of 7"
 * rather than implying a full window existed when the file is young.
 */
export function findQuarantineCandidates(
  tests: TestRecord[],
  history: HistoryFile,
  threshold = 3,
  window = SPARK_WINDOW,
): { testId: string; flakyRuns: number; windowRuns: number }[] {
  const runs = history.runs.slice(-window);
  const totalRuns = runs.length;

  return tests
    .map((test) => {
      const flakyRuns = runs.filter((run) => run.tests[test.testId]?.outcome === 'flaky').length;

      return { testId: test.testId, flakyRuns, windowRuns: totalRuns };
    })
    .filter((candidate) => candidate.flakyRuns >= threshold);
}
