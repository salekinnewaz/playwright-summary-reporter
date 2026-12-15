/**
 * Scale guard for the reporter's hot path.
 *
 * A 10,000-test suite is the size where a reporter that is accidentally
 * quadratic stops being a slow test run and starts being a broken CI job — the
 * report is produced *after* the suite finishes, so its cost lands entirely on
 * the wall clock the user is waiting on.
 *
 * The fixture is synthetic on purpose and it never ships: it exists only to
 * drive `enrichTests` → `buildReport` → `serializeForScript`, which is exactly
 * the pipeline the reporter runs in `onEnd`. Nothing here is mocked, so a
 * regression in clustering, history signals or timeline construction shows up
 * as a timeout rather than as a green test.
 *
 * The budget is deliberately loose. It is a guard against an accidental O(n²),
 * not a benchmark: a machine two or three times slower than the one it was
 * written on must still pass, and a genuinely quadratic implementation misses
 * it by an order of magnitude.
 */

import { describe, expect, it } from 'vitest';

import { buildReport, enrichTests, type BuildReportInput } from '../src/report';
import { serializeForScript } from '../src/shared/payload';
import type { SummaryReport, TestOutcome, TestRecord } from '../src/types';
import { compileFailureCategories } from '../src/utils';

/** How many tests the scale fixture builds. */
const SCALE = 10_000;

/**
 * The whole pipeline has to stay under this. Measured at roughly 80ms for
 * 10,000 tests; the ceiling leaves room for a slow CI box while still catching
 * anything quadratic (which lands in the tens of seconds).
 */
const BUDGET_MS = 5_000;

/** A realistic outcome spread, so clustering and severity cards do real work. */
function outcomeFor(index: number): TestOutcome {
  const bucket = index % 100;

  if (bucket === 0) {
    return 'failed';
  }

  if (bucket === 1 || bucket === 2) {
    return 'flaky';
  }

  if (bucket === 3) {
    return 'skipped';
  }

  return 'passed';
}

/** Builds one synthetic test record, shaped exactly like a collected one. */
function makeTest(index: number): TestRecord {
  const outcome = outcomeFor(index);
  const project = ['chromium', 'firefox', 'webkit'][index % 3] ?? 'chromium';
  const title = `test ${index} does a thing`;
  const isFailure = outcome === 'failed';
  const severity = isFailure && index % 500 === 0 ? 'blocker' : 'normal';

  return {
    title,
    project,
    file: `tests/module-${index % 250}.spec.ts`,
    line: (index % 400) + 1,
    duration: 100 + (index % 900),
    retries: outcome === 'flaky' ? 1 : 0,
    outcome,
    ...(isFailure ? { error: `expect(received).toBe(expected)\n\nExpected: ${index}\nReceived: ${index + 1}` } : {}),
    testId: `${project}::${title}`,
    fullTitle: `${project} › suite › ${title}`,
    workerIndex: index % 8,
    startTime: 1_700_000_000_000 + index,
    totalDurationMs: 100 + (index % 900),
    attempts: [],
    stdout: '',
    stderr: '',
    attachments: [],
    network: [],
    tags: [`@epic:Epic-${index % 40}`, `@feature:Feature-${index % 120}`, `@severity:${severity}`],
    annotations: [],
    taxonomy: {
      epic: `Epic-${index % 40}`,
      feature: `Feature-${index % 120}`,
      story: `Story-${index % 300}`,
      severity,
      owner: `team-${index % 12}`,
    },
    severity,
    owner: `team-${index % 12}`,
    rerunCommand: `npx playwright test tests/module-${index % 250}.spec.ts:${(index % 400) + 1} --project=${project}`,
  };
}

const base: Omit<BuildReportInput, 'tests'> = {
  title: 'Scale',
  status: 'FAILED',
  wallTimeMs: 60_000,
  totalCpuMs: 600_000,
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
    workers: 8,
    projects: ['chromium', 'firefox', 'webkit'],
  },
  thresholds: { maxBlockerFailures: 0, minPassRate: 90 },
  knownIssues: {},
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
    qualityGate: { maxBlockerFailures: 0, minPassRate: 90 },
    failureCategories: [],
    theme: 'auto',
  } satisfies SummaryReport['options'],
  shards: [
    {
      index: 1,
      total: 1,
      durationMs: 60_000,
      passed: 9_600,
      failed: 100,
      flaky: 200,
      skipped: 100,
      totalTests: SCALE,
      meta: { workers: 8, startedAt: '2026-01-01T00:00:00.000Z' },
    },
  ],
  merged: false,
};

describe('10,000-test scale', () => {
  it('builds and serialises a full report inside the budget', () => {
    const tests = Array.from({ length: SCALE }, (_, index) => makeTest(index));

    const started = performance.now();

    enrichTests(tests, { version: 1, runs: [] }, undefined, compileFailureCategories(undefined));

    const report = buildReport({ ...base, tests });
    const payload = serializeForScript(report);

    const elapsed = performance.now() - started;

    expect(report.stats.total).toBe(SCALE);
    // 100 of 10,000 land on `index % 100 === 0`; the bucket split is asserted
    // so a fixture that silently stopped producing failures cannot make the
    // clustering work disappear and the timing meaningless.
    expect(report.stats.failed).toBe(SCALE / 100);
    expect(report.clusters.length).toBeGreaterThan(0);
    expect(payload.length).toBeGreaterThan(1_000_000);

    expect(elapsed).toBeLessThan(BUDGET_MS);
  });

  it('keeps every derived number consistent at scale', () => {
    const tests = Array.from({ length: SCALE }, (_, index) => makeTest(index));

    enrichTests(tests, { version: 1, runs: [] }, undefined, compileFailureCategories(undefined));

    const report = buildReport({ ...base, tests });

    expect(report.stats.passed + report.stats.failed + report.stats.flaky + report.stats.skipped).toBe(SCALE);
    // Skipped is excluded from the denominator, so the pass rate is over the
    // 9,900 executed tests rather than all 10,000 — 9,600 of them passed.
    expect(report.stats.passRate).toBeCloseTo((9_600 / 9_900) * 100, 5);
    expect(report.tests).toHaveLength(SCALE);
  });
});
