/**
 * The file-size and load budget, asserted against the *built* template.
 *
 * The two budgets in the v3 spec are whole-file budgets — 3MB for a 10,000-test
 * report, 300KB for a 30-test one — so a test that measures only the payload
 * would be measuring something the spec never promised. The template is 166KB
 * of React, Tailwind and the viewer bundle, and it is a fixed cost every report
 * pays, so it is counted here exactly as a reader would experience it.
 *
 * That makes the built template a hard requirement: `dist/template/report.html`
 * has to exist. Every real entry point builds before it tests — `npm run build`,
 * `prepublishOnly`, and `.github/workflows/ci.yml`, in that order — so the
 * requirement costs nothing in practice. A missing template therefore *fails*
 * rather than skipping: a budget test that cannot see the file it is budgeting
 * is not a budget test, and a green suite that quietly skipped its only size
 * assertion is worse than a red one.
 *
 * The fixture is synthetic, and necessarily so: a real 10,000-test suite cannot
 * be run in a unit test. It is shaped exactly like a collected record and
 * travels through `enrichTests → buildReport → compactReport → renderHtml`, so
 * nothing about the size is modelled — it is measured.
 */

import * as fs from 'fs';
import * as path from 'path';

import { describe, expect, it } from 'vitest';

import { renderHtml } from '../src/html';
import { buildReport, enrichTests, type BuildReportInput } from '../src/report';
import { compactReport } from '../src/shared/compact';
import { serializeForScript } from '../src/shared/payload';
import {
  initialWindow,
  maxWindowRows,
  ROW_HEIGHT,
  TESTS_VIEWPORT_PX,
  visibleRowCount,
  windowFor,
} from '../src/shared/virtual-window';
import type { HistoryFile, SummaryReport, TestOutcome, TestRecord } from '../src/types';
import { compileFailureCategories } from '../src/utils';

/** The built single-file viewer template. */
const TEMPLATE_PATH = path.join(process.cwd(), 'dist', 'template', 'report.html');

/**
 * The template, read at module load so a missing build fails loudly.
 *
 * `npm test` alone does not build, which is a trap worth naming: without this
 * the whole file-size block would report green while measuring nothing. Every
 * entry point that matters builds first — `npm run build`, `prepublishOnly` and
 * CI all run the build before the tests — so requiring it here costs a
 * developer nothing but a `npm run build` after a clean checkout.
 */
const TEMPLATE = fs.readFileSync(TEMPLATE_PATH, 'utf8');

/** The whole-file budget for a 10,000-test report. */
const BUDGET_10K_BYTES = 3 * 1024 * 1024;

/** The whole-file budget for a 30-test report. */
const BUDGET_30_BYTES = 300 * 1024;

/** How many prior runs the fixture carries, matching the 7-run spark window. */
const HISTORY_RUNS = 3;

/** How many workers the run was spread across. */
const WORKERS = 8;

/** Wall-clock start of the synthetic run. */
const RUN_START_MS = Date.UTC(2026, 0, 1, 9, 0, 0);

/** A realistic outcome spread: ~1% failed, ~2% flaky, ~1% skipped, ~1% timed out. */
function outcomeFor(index: number): TestOutcome {
  const bucket = index % 100;

  if (bucket === 0) return 'failed';
  if (bucket === 1 || bucket === 2) return 'flaky';
  if (bucket === 3) return 'skipped';
  if (bucket === 4) return 'timedOut';

  return 'passed';
}

/** A deterministic per-test duration between 100ms and 1,000ms. */
function durationFor(index: number): number {
  return 100 + (index % 900);
}

/** The error text a failing test carries. */
function errorFor(index: number): string {
  return [
    'expect(received).toBe(expected)',
    '',
    `Expected: ${index}`,
    `Received: ${index + 1}`,
    '',
    `    at module-${index % 250}.spec.ts:${(index % 400) + 1}:9`,
  ].join('\n');
}

/** Builds one synthetic test record, shaped exactly like a collected one. */
function makeTest(index: number): TestRecord {
  const outcome = outcomeFor(index);
  const project = ['chromium', 'firefox', 'webkit'][index % 3] ?? 'chromium';
  const title = `Suite ${index % 40} › test ${index} does a thing`;
  const file = `tests/module-${index % 250}.spec.ts`;
  const line = (index % 400) + 1;
  const duration = durationFor(index);
  const isFailure = outcome === 'failed' || outcome === 'timedOut';
  const severity = isFailure && index % 500 === 0 ? 'blocker' : isFailure ? 'critical' : 'normal';
  const owner = `team-${index % 12}`;
  const workerIndex = index % WORKERS;

  // Spread the tests across the run so every worker lane has a real shape.
  const slot = Math.floor(index / WORKERS);
  const startTime = RUN_START_MS + slot * 600 + (index % WORKERS) * 37;

  const attempts = outcome === 'flaky' ? 2 : 1;

  return {
    title,
    project,
    file,
    line,
    duration,
    retries: attempts - 1,
    outcome,
    ...(isFailure ? { error: errorFor(index), category: 'assertion' } : {}),

    testId: `${project}::${title}`,
    fullTitle: `${project} › ${title}`,
    workerIndex,
    startTime,
    startTimeOffsetMs: startTime - RUN_START_MS,
    totalDurationMs: duration * attempts,
    attempts: Array.from({ length: attempts }, (_, attempt) => ({
      retry: attempt,
      status: outcome === 'flaky' && attempt === 0 ? 'failed' : outcome === 'skipped' ? 'skipped' : outcome,
      durationMs: duration,
      startTime: startTime + attempt * duration,
      ...(outcome === 'flaky' && attempt === 0 ? { error: 'first attempt raced the index rebuild' } : {}),
      steps: [
        {
          title: 'Before Hooks',
          category: 'hook',
          durationMs: 12,
          offsetMs: 0,
          status: 'passed',
          depth: 0,
          steps: [
            {
              title: 'Fixture "browser"',
              category: 'fixture',
              durationMs: 8,
              offsetMs: 0,
              status: 'passed',
              depth: 1,
              steps: [],
            },
          ],
        },
        {
          title: `Expect the ${index % 40}th widget to render`,
          category: 'expect',
          durationMs: Math.max(1, duration - 12),
          offsetMs: 12,
          status: isFailure ? 'failed' : 'passed',
          depth: 0,
          steps: [],
        },
      ],
      attachments: [],
    })),
    ...(isFailure
      ? {
          errorStack: `Error: boom\n    at ${file}:${line}:9`,
          errors: [{ message: errorFor(index), location: { file, line, column: 9 } }],
        }
      : {}),
    stdout: index % 200 === 0 ? `[test ${index}] rendered the page in ${duration}ms` : '',
    stderr: '',
    attachments:
      index % 400 === 0
        ? [
            {
              name: 'error-context',
              contentType: 'text/markdown',
              kind: 'text',
              sizeLabel: '1.2 KB',
              preview: `# Instructions\n\n- Test ${index} failed.`,
            },
          ]
        : [],
    network:
      index % 500 === 0
        ? [{ method: 'GET', url: `https://api.example.com/v1/items/${index}`, status: 200, durationMs: 42 }]
        : [],
    tags: [`@epic:Epic-${index % 40}`, `@feature:Feature-${index % 120}`, `@severity:${severity}`],
    annotations: [],
    taxonomy: {
      epic: `Epic-${index % 40}`,
      feature: `Feature-${index % 120}`,
      story: `Story-${index % 300}`,
      severity,
      owner,
    },
    severity,
    owner,
    rerunCommand: `npx playwright test ${file}:${line} --project=${project}`,
  };
}

/**
 * Builds the retained history the run diffs against.
 *
 * Each run carries an entry for every test, because that is what the real
 * history file holds and the payload ships it. Leaving it out would understate
 * the size this test is here to bound.
 */
function makeHistory(tests: TestRecord[]): HistoryFile {
  const runs = [];

  for (let runIndex = 0; runIndex < HISTORY_RUNS; runIndex += 1) {
    const runNumber = runIndex + 1;
    const entries: HistoryFile['runs'][number]['tests'] = {};
    let passed = 0;
    let failed = 0;
    let flaky = 0;
    let skipped = 0;

    for (const [index, test] of tests.entries()) {
      // Rotate which tests failed in each historical run, so the diff has real
      // new-failure / newly-fixed / still-failing material to work with.
      const historical = outcomeFor(index + runNumber * 7);
      const durationMs = durationFor(index) + runIndex * 15;

      entries[test.testId] = {
        outcome: historical === 'timedOut' ? 'failed' : historical,
        durationMs,
      };

      if (historical === 'passed') passed += 1;
      else if (historical === 'flaky') flaky += 1;
      else if (historical === 'skipped') skipped += 1;
      else failed += 1;
    }

    runs.push({
      runNumber,
      timestamp: new Date(RUN_START_MS - (HISTORY_RUNS - runIndex) * 3_600_000).toISOString(),
      branch: 'main',
      commit: `000000${runNumber}`,
      passRate: (passed / Math.max(1, passed + failed + flaky)) * 100,
      passed,
      failed,
      flaky,
      skipped,
      total: tests.length,
      durationMs: 690_000,
      tests: entries,
    });
  }

  return { version: 1, runs };
}

/** Builds a full report for `count` synthetic tests. */
function buildScaleReport(count: number): SummaryReport {
  const tests = Array.from({ length: count }, (_, index) => makeTest(index));
  const history = makeHistory(tests);
  const previous = history.runs[history.runs.length - 1];
  const customCategories = compileFailureCategories(undefined);
  const totalCpuMs = tests.reduce((sum, test) => sum + test.totalDurationMs, 0);
  const wallTimeMs = 690_000;

  const bucketSize = (outcome: TestOutcome): number => tests.filter((test) => test.outcome === outcome).length;

  enrichTests(tests, history, previous, customCategories);

  const base: BuildReportInput = {
    title: 'Scale Budget',
    status: 'FAILED',
    tests,
    wallTimeMs,
    totalCpuMs,
    history,
    previous,
    runNumber: HISTORY_RUNS + 1,
    timestamp: new Date(RUN_START_MS).toISOString(),
    context: { shards: { index: 1, total: 1 } },
    environment: {
      node: process.version,
      platform: process.platform,
      osRelease: '',
      playwright: '1.65.1',
      workers: WORKERS,
      projects: ['chromium', 'firefox', 'webkit'],
    },
    thresholds: { maxBlockerClusters: 0, minPassRate: 90 },
    knownIssues: [],
    customCategories,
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
      theme: 'dark',
    },
    shards: [
      {
        index: 1,
        total: 1,
        durationMs: wallTimeMs,
        passed: bucketSize('passed'),
        failed: bucketSize('failed') + bucketSize('timedOut'),
        flaky: bucketSize('flaky'),
        skipped: bucketSize('skipped'),
        totalTests: count,
        meta: { workers: WORKERS, startedAt: new Date(RUN_START_MS).toISOString() },
      },
    ],
    merged: false,
  };

  return buildReport(base);
}

/** The size of a rendered report on disk, in bytes. */
function renderedBytes(report: SummaryReport): number {
  return Buffer.byteLength(renderHtml(TEMPLATE, report), 'utf8');
}

/** Formats a byte count the way the proof artifacts report it. */
function label(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(2)} MB` : `${(bytes / 1024).toFixed(1)} KB`;
}

/* -------------------------------------------------------------------------- */
/* File size                                                                   */
/* -------------------------------------------------------------------------- */

describe('file size budget', () => {
  it('renders a 10,000-test report inside 3MB', () => {
    const report = buildScaleReport(10_000);
    const bytes = renderedBytes(report);

    expect(report.tests).toHaveLength(10_000);
    expect(bytes).toBeLessThanOrEqual(BUDGET_10K_BYTES);
    console.log(`  10,000 tests → ${label(bytes)} (budget ${label(BUDGET_10K_BYTES)})`);
  });

  it('renders a 30-test report inside 300KB', () => {
    const report = buildScaleReport(30);
    const bytes = renderedBytes(report);

    expect(report.tests).toHaveLength(30);
    expect(bytes).toBeLessThanOrEqual(BUDGET_30_BYTES);
    console.log(`  30 tests → ${label(bytes)} (budget ${label(BUDGET_30_BYTES)})`);
  });

  it('earns the budget through compaction rather than through a thin fixture', () => {
    // A budget can be met by a fixture that carries nothing. This asserts the
    // opposite: the same report, serialised as plain JSON, is far over budget,
    // so the number above is the wire format doing work rather than the fixture
    // being cheap.
    const report = buildScaleReport(10_000);
    const plain = Buffer.byteLength(serializeForScript(report), 'utf8');
    const compacted = Buffer.byteLength(serializeForScript(compactReport(report)), 'utf8');

    expect(plain).toBeGreaterThan(BUDGET_10K_BYTES);
    expect(compacted).toBeLessThan(plain);

    console.log(`  plain JSON ${label(plain)} → compacted ${label(compacted)}`);
  });

  it('caps a single oversized text preview instead of letting it dominate the file', () => {
    // One `error-context` attachment on a large page runs to megabytes. The
    // report needs enough of it to recognise the failure, not the whole DOM.
    const report = buildScaleReport(30);
    const test = report.tests.find((candidate) => candidate.attachments.length > 0)!;

    test.attachments[0] = {
      name: 'error-context',
      contentType: 'text/markdown',
      kind: 'text',
      sizeLabel: '4.0 MB',
      preview: 'x'.repeat(400_000),
    };

    const wire = compactReport(report);

    expect(wire.attachments).toHaveLength(1);
    expect(wire.attachments[0]!.preview!.length).toBeLessThan(4_000);
    expect(wire.attachments[0]!.truncated).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Row virtualization                                                          */
/* -------------------------------------------------------------------------- */

describe('row virtualization', () => {
  it('never renders more than one window, at any scroll position', () => {
    // The ends of the scroll range carry an overscan on one side only, so a
    // harness that samples the top and the bottom can assert a bound that does
    // not hold mid-scroll. This sweeps every offset instead.
    for (const rowHeight of [ROW_HEIGHT.comfortable, ROW_HEIGHT.compact]) {
      const rowCount = 10_000;
      const maxScroll = rowCount * rowHeight - TESTS_VIEWPORT_PX;

      for (let scrollTop = 0; scrollTop <= maxScroll; scrollTop += rowHeight) {
        const { start, end } = windowFor(scrollTop, rowHeight, rowCount);

        expect(end - start).toBeLessThanOrEqual(maxWindowRows(rowHeight));
        expect(end - start).toBeGreaterThan(0);
        expect(start).toBeGreaterThanOrEqual(0);
        expect(end).toBeLessThanOrEqual(rowCount);
      }
    }
  });

  it('always covers the rows the viewport is actually showing', () => {
    // A window one row short paints a blank band at the bottom of the viewport,
    // which is the failure mode a size-only assertion cannot see.
    for (const rowHeight of [ROW_HEIGHT.comfortable, ROW_HEIGHT.compact]) {
      const rowCount = 10_000;
      const maxScroll = rowCount * rowHeight - TESTS_VIEWPORT_PX;
      const visible = visibleRowCount(rowHeight);

      for (let scrollTop = 0; scrollTop <= maxScroll; scrollTop += rowHeight * 7) {
        const first = Math.floor(scrollTop / rowHeight);
        const last = Math.min(rowCount - 1, first + visible - 1);
        const { start, end } = windowFor(scrollTop, rowHeight, rowCount);

        expect(start).toBeLessThanOrEqual(first);
        expect(end).toBeGreaterThan(last);
      }
    }
  });

  it('renders the whole result set when it is smaller than one window', () => {
    // A 12-row result must not report "rows 1–12 of 12 rendered" while showing
    // a window that starts at row 9, and must not pad a window past the end.
    const { start, end } = windowFor(0, ROW_HEIGHT.comfortable, 12);

    expect(start).toBe(0);
    expect(end).toBe(12);
  });

  it('keeps the last row reachable at the bottom of a 10,000-row table', () => {
    const rowHeight = ROW_HEIGHT.comfortable;
    const rowCount = 10_000;
    const maxScroll = rowCount * rowHeight - TESTS_VIEWPORT_PX;
    const { end } = windowFor(maxScroll, rowHeight, rowCount);

    expect(end).toBe(rowCount);
  });

  it('starts a fresh result set at the top', () => {
    // Filters, search, sort and grouping all produce a different flat array, and
    // leaving the scroller parked at row 9,000 of a result set that now has 12
    // rows would paint an empty table until the user scrolls back up.
    expect(initialWindow(ROW_HEIGHT.comfortable, 10_000)).toEqual({ start: 0, end: visibleRowCount(ROW_HEIGHT.comfortable) + 8 });
    expect(initialWindow(ROW_HEIGHT.comfortable, 12)).toEqual({ start: 0, end: 12 });
  });
});
