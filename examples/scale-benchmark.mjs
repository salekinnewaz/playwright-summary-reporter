#!/usr/bin/env node
/**
 * 10,000-test scale benchmark for the reporter and the HTML viewer.
 *
 * `tests/performance.test.ts` guards the Node side of the pipeline — it proves
 * `enrichTests → buildReport → serializeForScript` cannot go quadratic. It
 * cannot say anything about the browser, and the browser is where a 10,000-row
 * report actually falls over: an un-windowed table is 10,000 `<tr>`s, ~70,000
 * DOM nodes, and a first paint measured in seconds.
 *
 * So this harness does both halves against the *built* package (`dist/`), which
 * is what users install:
 *
 *   1. Node — build a 10,000-test report through the real pipeline, time each
 *      stage, and measure the emitted single-file HTML.
 *   2. Browser — open that HTML off `file://` in headless Chromium and assert
 *      the things that make it usable at scale: a bounded DOM, a scrollbar that
 *      describes every row, a tail that repaints, filters that narrow quickly,
 *      and a scroll sweep that holds 60fps.
 *
 * Nothing here is mocked. The fixture is synthetic — a 10,000-test run cannot be
 * produced by a real suite in a reasonable time — but every record is shaped
 * exactly like a collected one and travels through the reporter's own code, so
 * a regression in clustering, history signals or the virtual window shows up
 * here rather than in a customer's CI.
 *
 * Run it with `npm run bench:scale` (or `node examples/scale-benchmark.mjs`).
 */

import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');

const {
  buildReport,
  enrichTests,
  serializeForScript,
  readTemplate,
  renderHtml,
  writeHtml,
  compileFailureCategories,
} = require(path.join(root, 'dist', 'index.js'));

/** How many tests the fixture builds. */
const SCALE = 10_000;

/** How many prior runs the fixture carries, matching the 7-run spark window. */
const HISTORY_RUNS = 3;

/** How many workers the run was spread across. */
const WORKERS = 8;

/** Where the benchmark report is written. */
const OUT_DIR = path.join(root, 'examples', '.scale');
const OUT_FILE = path.join(OUT_DIR, 'playwright-summary.html');

/** The row height the viewer paints at comfortable density, in pixels. */
const ROW_HEIGHT = 44;

/** The viewer's scrolling viewport height, in pixels. */
const VIEWPORT_PX = 640;

/** Rows the viewer renders above and below the viewport. */
const OVERSCAN_ROWS = 8;

/** The largest number of `<tr>`s the window may ever put in the DOM. */
const WINDOW_ROWS = Math.ceil(VIEWPORT_PX / ROW_HEIGHT) + OVERSCAN_ROWS;

/** Frames to sweep across the whole table when measuring scroll performance. */
const SWEEP_FRAMES = 240;

/* -------------------------------------------------------------------------- */
/* Assertions                                                                  */
/* -------------------------------------------------------------------------- */

const checks = [];
const failures = [];

function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail });

  if (!condition) {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

function bytes(value) {
  if (value >= 1024 * 1024) {
    return `${(value / (1024 * 1024)).toFixed(2)} MB`;
  }

  return `${(value / 1024).toFixed(1)} KB`;
}

/* -------------------------------------------------------------------------- */
/* Fixture                                                                     */
/* -------------------------------------------------------------------------- */

/** Wall-clock start of the synthetic run. */
const RUN_START_MS = Date.UTC(2026, 0, 1, 9, 0, 0);

/** A realistic outcome spread: ~1% failed, ~2% flaky, ~1% skipped. */
function outcomeFor(index) {
  const bucket = index % 100;

  if (bucket === 0) return 'failed';
  if (bucket === 1 || bucket === 2) return 'flaky';
  if (bucket === 3) return 'skipped';
  if (bucket === 4) return 'timedOut';

  return 'passed';
}

/** A deterministic per-test duration between 100ms and 1,000ms. */
function durationFor(index) {
  return 100 + (index % 900);
}

/** The error text a failing test carries. */
function errorFor(index) {
  return [
    'expect(received).toBe(expected)',
    '',
    `Expected: ${index}`,
    `Received: ${index + 1}`,
    '',
    `    at module-${index % 250}.spec.ts:${(index % 400) + 1}:9`,
  ].join('\n');
}

/** The stable identity history is keyed by. */
function testIdFor(index) {
  const project = ['chromium', 'firefox', 'webkit'][index % 3] ?? 'chromium';

  return `${project}::Suite ${index % 40} › test ${index} does a thing`;
}

/** Builds one synthetic test record, shaped exactly like a collected one. */
function makeTest(index, runStartMs) {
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

  // Spread the tests across the run so every worker lane has a real shape and
  // the Gantt's setup/idle arithmetic has something to reconcile.
  const slot = Math.floor(index / WORKERS);
  const startTime = runStartMs + slot * 600 + (index % WORKERS) * 37;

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

    testId: testIdFor(index),
    fullTitle: `${project} › ${title}`,
    workerIndex,
    startTime,
    startTimeOffsetMs: startTime - runStartMs,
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
          errors: [
            {
              message: errorFor(index),
              location: { file, line, column: 9 },
            },
          ],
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
 * Each run carries an entry for every one of the 10,000 tests, because that is
 * what the real history file holds — and the payload ships it, so leaving it
 * out would understate the HTML size the benchmark reports.
 */
function makeHistory(tests) {
  const runs = [];

  for (let runIndex = 0; runIndex < HISTORY_RUNS; runIndex += 1) {
    const runNumber = runIndex + 1;
    const entries = {};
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

/* -------------------------------------------------------------------------- */
/* 1. Node pipeline                                                            */
/* -------------------------------------------------------------------------- */

section('1. Node pipeline (10,000 tests)');

const tests = Array.from({ length: SCALE }, (_, index) => makeTest(index, RUN_START_MS));
const history = makeHistory(tests);
const previous = history.runs[history.runs.length - 1];
const customCategories = compileFailureCategories(undefined);

const totalCpuMs = tests.reduce((sum, test) => sum + test.totalDurationMs, 0);
const wallTimeMs = 690_000;

/** Counts the tests in one outcome bucket, for the shard summary. */
const bucketSize = (outcome) => tests.filter((test) => test.outcome === outcome).length;

const tEnrich = performance.now();
enrichTests(tests, history, previous, customCategories);
const enrichMs = performance.now() - tEnrich;

const tBuild = performance.now();
const report = buildReport({
  title: 'Scale Benchmark',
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
    knownIssues: [],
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
      totalTests: SCALE,
      meta: { workers: WORKERS, startedAt: new Date(RUN_START_MS).toISOString() },
    },
  ],
  merged: false,
});
const buildMs = performance.now() - tBuild;

const tSerialize = performance.now();
const payload = serializeForScript(report);
const serializeMs = performance.now() - tSerialize;

const template = readTemplate();

check('The built HTML template is present', Boolean(template), 'run `npm run build` first');

const tRender = performance.now();
const html = renderHtml(template ?? '', report);
const renderMs = performance.now() - tRender;

fs.mkdirSync(OUT_DIR, { recursive: true });

const tWrite = performance.now();
const wrote = writeHtml(OUT_FILE, html);
const writeMs = performance.now() - tWrite;

const htmlBytes = fs.statSync(OUT_FILE).size;
const historyBytes = Buffer.byteLength(serializeForScript(report.history), 'utf8');
const pipelineMs = enrichMs + buildMs + serializeMs + renderMs + writeMs;

check('The report was written', wrote, OUT_FILE);
check('Every test made it into the report', report.tests.length === SCALE, String(report.tests.length));
check(
  'The result buckets sum back to the total',
  report.stats.passed + report.stats.failed + report.stats.flaky + report.stats.skipped === SCALE,
  JSON.stringify(report.stats),
);
check('Failures were clustered', report.clusters.length > 0, String(report.clusters.length));
check('History signals were built', report.tests.every((test) => test.history !== undefined));
check('The timeline has one lane per worker', report.timeline.length === WORKERS, String(report.timeline.length));

check(
  'The Gantt lane arithmetic reconciles exactly',
  report.timeline.every((lane) => lane.testsMs + lane.setupTeardownMs + lane.idleMs === lane.durationMs),
  JSON.stringify(report.timeline.map((lane) => [lane.testsMs, lane.setupTeardownMs, lane.idleMs, lane.durationMs])),
);

check('The whole Node pipeline stays under 5s', pipelineMs < 5_000, `${pipelineMs.toFixed(0)}ms`);

console.log(`  enrichTests            ${enrichMs.toFixed(0).padStart(6)} ms`);
console.log(`  buildReport            ${buildMs.toFixed(0).padStart(6)} ms`);
console.log(`  serializeForScript     ${serializeMs.toFixed(0).padStart(6)} ms`);
console.log(`  renderHtml             ${renderMs.toFixed(0).padStart(6)} ms`);
console.log(`  writeHtml              ${writeMs.toFixed(0).padStart(6)} ms`);
console.log(`  ${'─'.repeat(40)}`);
console.log(`  total                  ${pipelineMs.toFixed(0).padStart(6)} ms`);
console.log('');
console.log(`  payload                ${bytes(Buffer.byteLength(payload, 'utf8')).padStart(10)}`);
console.log(`  of which history       ${bytes(historyBytes).padStart(10)}`);
console.log(`  HTML on disk           ${bytes(htmlBytes).padStart(10)}`);

/* -------------------------------------------------------------------------- */
/* 2. Browser                                                                  */
/* -------------------------------------------------------------------------- */

section('2. Browser (headless Chromium, file://)');

const { chromium } = require('@playwright/test');

const browser = await chromium.launch({
  headless: true,
  args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
const remoteRequests = [];

page.on('console', (message) => {
  if (message.type() === 'error') {
    consoleErrors.push(message.text());
  }
});
page.on('pageerror', (error) => pageErrors.push(error.message));
page.on('requestfailed', (request) => failedRequests.push(request.url()));
page.on('request', (request) => {
  const url = request.url();

  if (!url.startsWith('file://') && !url.startsWith('data:') && !url.startsWith('blob:')) {
    remoteRequests.push(url);
  }
});

const tBoot = Date.now();
await page.goto(pathToFileURL(OUT_FILE).href, { waitUntil: 'load' });
await page.waitForSelector('[data-testid="verdict-banner"]');
const bootMs = Date.now() - tBoot;

check('0 console errors', consoleErrors.length === 0, consoleErrors.join(' | '));
check('0 page errors', pageErrors.length === 0, pageErrors.join(' | '));
check('0 failed requests', failedRequests.length === 0, failedRequests.join(' | '));
check('0 remote requests', remoteRequests.length === 0, remoteRequests.join(' | '));
check('The report boots in under 5s', bootMs < 5_000, `${bootMs}ms`);

await page.click('[data-testid="nav-tests"]');
await page.waitForSelector('[data-testid="tests-scroller"]');

const geometry = await page.evaluate(() => {
  const scroller = document.querySelector('[data-testid="tests-scroller"]');
  const table = scroller?.querySelector('table');
  const head = table?.querySelector('thead');
  const row = scroller?.querySelector('tbody tr[data-testid^="test-row-"]');

  return {
    scrollHeight: scroller?.scrollHeight ?? 0,
    clientHeight: scroller?.clientHeight ?? 0,
    headHeight: head?.getBoundingClientRect().height ?? 0,
    rowHeight: row?.getBoundingClientRect().height ?? 0,
    rowCount: Number(table?.getAttribute('aria-rowcount') ?? 0),
    rendered: document.querySelectorAll('[data-testid^="test-row-"]').length,
    domNodes: document.querySelectorAll('*').length,
  };
});

check('Rows are the comfortable 44px', geometry.rowHeight === ROW_HEIGHT, `${geometry.rowHeight}px`);
check(
  'The DOM holds at most one window of rows',
  geometry.rendered > 0 && geometry.rendered <= WINDOW_ROWS,
  `${geometry.rendered} rows, window is ${WINDOW_ROWS}`,
);
check(
  'The scroll height describes every one of the 10,000 rows',
  Math.abs(geometry.scrollHeight - (SCALE * ROW_HEIGHT + geometry.headHeight)) <= 1,
  `${geometry.scrollHeight}px vs ${SCALE * ROW_HEIGHT + geometry.headHeight}px`,
);
check('aria-rowcount announces the full result set', geometry.rowCount === SCALE + 1, String(geometry.rowCount));
check(
  'The whole page stays under 3,000 DOM nodes',
  geometry.domNodes < 3_000,
  `${geometry.domNodes} nodes — an un-windowed table would be ~70,000`,
);

// Scroll to the bottom: the tail must repaint, which is the whole difference
// between windowing and paginating.
await page.evaluate(() => {
  const scroller = document.querySelector('[data-testid="tests-scroller"]');

  if (scroller) {
    scroller.scrollTop = scroller.scrollHeight;
  }
});
await page.waitForTimeout(150);

const tail = await page.evaluate(() => {
  const scroller = document.querySelector('[data-testid="tests-scroller"]');
  const rows = [...document.querySelectorAll('[data-testid^="test-row-"]')];
  const last = rows[rows.length - 1];

  return {
    rendered: rows.length,
    lastIndex: Number(last?.getAttribute('aria-rowindex') ?? 0),
    headerStuck:
      Math.abs(
        (document.querySelector('[data-testid="tests-scroller"] thead th')?.getBoundingClientRect().top ?? 0) -
          (scroller?.getBoundingClientRect().top ?? 0),
      ) <= 2,
  };
});

check('Scrolling to the bottom renders row 10,000', tail.lastIndex === SCALE + 1, `last aria-rowindex ${tail.lastIndex}`);
check('The window stays bounded at the bottom', tail.rendered <= WINDOW_ROWS, String(tail.rendered));
check('The header stays pinned while scrolled', tail.headerStuck);

await page.evaluate(() => {
  const scroller = document.querySelector('[data-testid="tests-scroller"]');

  if (scroller) {
    scroller.scrollTop = 0;
  }
});
await page.waitForTimeout(100);

/* --- scroll sweep: the 60fps claim ---------------------------------------- */

const sweep = await page.evaluate(async (frames) => {
  const scroller = document.querySelector('[data-testid="tests-scroller"]');

  if (!scroller) {
    return { fps: 0, worstMs: 0, p95Ms: 0, frames: 0 };
  }

  const deltas = [];
  const step = Math.max(1, Math.floor(scroller.scrollHeight / frames));
  let previous = performance.now();
  let started = 0;
  let finished = 0;

  await new Promise((resolve) => {
    let frame = 0;

    const tick = (now) => {
      if (frame === 0) {
        started = now;
      } else {
        deltas.push(now - previous);
      }

      previous = now;
      scroller.scrollTop = Math.min(scroller.scrollHeight, frame * step);
      frame += 1;

      if (frame <= frames) {
        requestAnimationFrame(tick);
      } else {
        finished = now;
        resolve();
      }
    };

    requestAnimationFrame(tick);
  });

  const sorted = [...deltas].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;

  return {
    fps: deltas.length / Math.max(1e-9, (finished - started) / 1000),
    worstMs: sorted[sorted.length - 1] ?? 0,
    p95Ms: p95,
    frames: deltas.length,
  };
}, SWEEP_FRAMES);

check(
  `A ${SWEEP_FRAMES}-frame scroll sweep holds 60fps`,
  sweep.fps >= 55,
  `${sweep.fps.toFixed(1)} fps, p95 frame ${sweep.p95Ms.toFixed(1)}ms, worst ${sweep.worstMs.toFixed(1)}ms`,
);

/* --- filtering ------------------------------------------------------------ */

const windowLabel = () => page.textContent('[data-testid="tests-window"]');

const before = await windowLabel();
const tFilter = Date.now();
await page.selectOption('select[aria-label="Status"]', 'failed');
await page.waitForFunction((prev) => document.querySelector('[data-testid="tests-window"]')?.textContent !== prev, before);
const filterMs = Date.now() - tFilter;

const filteredGeometry = await page.evaluate(() => {
  const scroller = document.querySelector('[data-testid="tests-scroller"]');
  const table = scroller?.querySelector('table');
  const head = table?.querySelector('thead');

  return {
    rowCount: Number(table?.getAttribute('aria-rowcount') ?? 0),
    scrollHeight: scroller?.scrollHeight ?? 0,
    headHeight: head?.getBoundingClientRect().height ?? 0,
    rendered: document.querySelectorAll('[data-testid^="test-row-"]').length,
  };
});

// The status filter matches one `outcome`, so it selects the tests whose outcome
// is literally `failed` — a timed-out test has its own "Timed out" option and is
// counted inside `stats.failed`, not here. Asserting against `stats.failed`
// would be asserting against a different bucket than the filter reads.
const expectedFailed = bucketSize('failed');

check(
  'Filtering by status narrows to exactly the failed tests',
  filteredGeometry.rowCount === expectedFailed + 1,
  `${filteredGeometry.rowCount - 1} rows vs ${expectedFailed} failed tests`,
);
check(
  'The scroll height shrinks with the filter',
  Math.abs(filteredGeometry.scrollHeight - (expectedFailed * ROW_HEIGHT + filteredGeometry.headHeight)) <= 1,
  `${filteredGeometry.scrollHeight}px`,
);

// The timeout bucket must be reachable on its own — otherwise a run where every
// failure timed out would have no way to narrow to them.
await page.selectOption('select[aria-label="Status"]', 'timedOut');
await page.waitForTimeout(120);

const timedOutGeometry = await page.evaluate(() => {
  const table = document.querySelector('[data-testid="tests-scroller"] table');

  return Number(table?.getAttribute('aria-rowcount') ?? 0);
});

check(
  'The timed-out bucket has its own filter',
  timedOutGeometry === bucketSize('timedOut') + 1,
  `${timedOutGeometry - 1} rows vs ${bucketSize('timedOut')} timed-out tests`,
);
check('Filtering keeps the DOM bounded', filteredGeometry.rendered <= WINDOW_ROWS, String(filteredGeometry.rendered));
check('Filtering 10,000 tests is interactive', filterMs < 1_000, `${filterMs}ms`);

await page.selectOption('select[aria-label="Status"]', '');

const beforeSearch = await windowLabel();
const tSearch = Date.now();
await page.fill('[data-testid="tests-search"]', 'module-7');
await page.waitForFunction(
  (prev) => document.querySelector('[data-testid="tests-window"]')?.textContent !== prev,
  beforeSearch,
);
const searchMs = Date.now() - tSearch;

const searched = await page.evaluate(() => {
  const scroller = document.querySelector('[data-testid="tests-scroller"]');
  const table = scroller?.querySelector('table');

  return {
    rowCount: Number(table?.getAttribute('aria-rowcount') ?? 0),
    rendered: document.querySelectorAll('[data-testid^="test-row-"]').length,
  };
});

check('Search narrows the result set', searched.rowCount > 1 && searched.rowCount < SCALE, String(searched.rowCount));
check('Search keeps the DOM bounded', searched.rendered <= WINDOW_ROWS, String(searched.rendered));
check('Searching 10,000 tests is interactive', searchMs < 1_000, `${searchMs}ms`);

await page.fill('[data-testid="tests-search"]', '');

/* --- memory --------------------------------------------------------------- */

const heap = await page.evaluate(() => {
  const gc = window.gc;
  const before = performance.memory?.usedJSHeapSize ?? 0;

  if (typeof gc === 'function') {
    gc();
  }

  return { used: before, afterGc: performance.memory?.usedJSHeapSize ?? 0 };
});

/* --- 375px ---------------------------------------------------------------- */

// The document itself must never scroll sideways; a wide table inside a scroll
// container is fine, the page moving is not. Every section is checked, because a
// 10,000-row table is the one most likely to drag the page sideways.
await page.setViewportSize({ width: 375, height: 812 });
await page.waitForTimeout(150);

const narrowOverflows = [];

for (const sectionPath of ['/overview', '/behaviors', '/tests', '/failures', '/shards', '/markdown']) {
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#${sectionPath}`);
  await page.waitForTimeout(200);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

  if (overflow !== 0) {
    narrowOverflows.push(`${sectionPath}: ${overflow}px`);
  }
}

check('No horizontal overflow at 375px in any section, with 10,000 tests', narrowOverflows.length === 0, narrowOverflows.join(' | '));

await browser.close();

/* -------------------------------------------------------------------------- */
/* Report                                                                      */
/* -------------------------------------------------------------------------- */

console.log('');
console.log(`  boot to interactive   ${bootMs.toFixed(0).padStart(6)} ms`);
console.log(`  DOM nodes             ${geometry.domNodes.toFixed(0).padStart(6)}`);
console.log(`  rows in the DOM       ${geometry.rendered.toFixed(0).padStart(6)}  (window ${WINDOW_ROWS})`);
console.log(`  scroll sweep          ${sweep.fps.toFixed(1).padStart(6)} fps  (p95 ${sweep.p95Ms.toFixed(1)}ms, worst ${sweep.worstMs.toFixed(1)}ms)`);
console.log(`  status filter         ${filterMs.toFixed(0).padStart(6)} ms`);
console.log(`  search                ${searchMs.toFixed(0).padStart(6)} ms`);
console.log(`  JS heap               ${bytes(heap.used).padStart(10)}  (${bytes(heap.afterGc)} after gc)`);

console.log(`\n${'─'.repeat(72)}`);
for (const entry of checks) {
  console.log(`${entry.ok ? '✅' : '❌'} ${entry.name}${entry.ok || !entry.detail ? '' : ` — ${entry.detail}`}`);
}
console.log('─'.repeat(72));
console.log(
  `${checks.filter((entry) => entry.ok).length}/${checks.length} checks passed · ` +
    `${SCALE.toLocaleString('en-US')} tests · ${bytes(htmlBytes)} HTML · ${OUT_FILE}`,
);

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:`);
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  process.exit(1);
}

console.log('\nAll 10,000-test scale checks passed.');
