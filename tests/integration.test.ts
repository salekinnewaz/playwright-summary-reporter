/**
 * End-to-end reporter fixtures.
 *
 * Every case here drives the reporter's real public lifecycle — `onBegin`,
 * `onTestEnd` per attempt, `onError`, `onEnd` — over a real Playwright-shaped
 * suite tree, then asserts on the artifacts that actually reached disk. Nothing
 * is stubbed inside the reporter and nothing is mocked: an assertion that
 * passes here means the shipped code path produced the file.
 *
 * The matrix the v3 spec calls for: pass / fail / flaky / skip / interrupted /
 * global-error, retries, attachments, annotations, a 2-shard merge and a
 * 3-run history.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import PlaywrightSummaryReporter from '../src/index';
import { mergeFragments, type MergeOptions } from '../src/merge';
import { readShardFragments } from '../src/shards';
import { DATA_GLOBAL, DATA_PLACEHOLDER, readEmbeddedPayload, renderHtml } from '../src/html';
import { expandReport } from '../src/shared/compact';
import { readHistory } from '../src/history';
import { serializeForScript } from '../src/shared/payload';
import { resolveOptions, formatDuration } from '../src/utils';
import type { SummaryReport, SummaryReporterOptions } from '../src/types';
import { buildRun, drive, type TestSpec } from './fixtures/playwright';

/**
 * Strings that must never appear in a shipped report.
 *
 * They are the fingerprints of the sample data the v2 viewer embedded. Their
 * absence is the regression guard for "the report is built from the run, not
 * from a bundled fixture".
 */
const SAMPLE_DATA_MARKERS = ['run-482', 'Run #482', 'stripe-3ds', 'Velveto', 'feat/stripe-3ds-v2'];

/**
 * A stand-in for the built viewer template.
 *
 * `readTemplate()` resolves the bundled template relative to `__dirname`, which
 * under Vitest is `src/` rather than `dist/`, so the reporter itself cannot
 * write HTML here. Rather than build the viewer for every unit run, the HTML
 * assertions drive `renderHtml` — the same injection the shipped template uses —
 * against a template carrying the real `DATA_PLACEHOLDER`. Everything the
 * browser does with the payload is covered by `examples/demo-suite`, which
 * opens the real file.
 */
const TEMPLATE = `<!doctype html><html><head><meta charset="utf-8"><title>report</title></head><body><script>var ${DATA_GLOBAL} = ${DATA_PLACEHOLDER};</script></body></html>`;

let dir = '';

/** A reporter writing into the throwaway directory, with no ambient outputs. */
function makeReporter(overrides: SummaryReporterOptions = {}): PlaywrightSummaryReporter {
  return new PlaywrightSummaryReporter({
    outputFile: path.join(dir, 'summary.md'),
    htmlOutputFile: path.join(dir, 'summary.html'),
    historyFile: path.join(dir, 'history.json'),
    shardOutputDir: path.join(dir, 'shards'),
    writeToGitHubSummary: false,
    openHtmlReport: 'never',
    ...overrides,
  });
}

/** A passing test spec. */
function passing(overrides: Partial<TestSpec> = {}): TestSpec {
  return {
    title: 'passes',
    project: 'chromium',
    file: 'tests/a.spec.ts',
    line: 10,
    attempts: [{ status: 'passed', duration: 100 }],
    ...overrides,
  };
}

/**
 * The report the reporter actually wrote.
 *
 * Read back out of the shard fragment, which is the reporter's own serialised
 * `SummaryReport` — the same payload the HTML, the PR comment and the Slack
 * message are all built from.
 */
function writtenReport(): SummaryReport {
  const fragment = readShardFragments(path.join(dir, 'shards'))[0];

  if (!fragment) {
    throw new Error(`No shard fragment was written to ${path.join(dir, 'shards')}`);
  }

  return fragment.report;
}

/** Renders a report through the real injection, as the shipped template does. */
function renderedHtml(report: SummaryReport): string {
  return renderHtml(TEMPLATE, report);
}

/** Runs a whole fixture through a fresh reporter and returns what it wrote. */
async function run(
  specs: TestSpec[],
  options: {
    reporter?: SummaryReporterOptions;
    endStatus?: 'passed' | 'failed' | 'timedout' | 'interrupted';
    emit?: (spec: TestSpec) => boolean;
    errors?: { message?: string; stack?: string }[];
    shard?: { current: number; total: number };
    workers?: number;
  } = {},
): Promise<SummaryReport> {
  const reporter = makeReporter(options.reporter);
  const fixture = buildRun(specs, {
    // A shard is always configured so the reporter emits a fragment, which is
    // how the written payload is read back without building the viewer.
    shard: options.shard ?? { current: 1, total: 1 },
    ...(options.workers ? { workers: options.workers } : {}),
  });

  await drive(reporter, fixture, {
    ...(options.endStatus ? { endStatus: options.endStatus } : {}),
    ...(options.emit ? { emit: options.emit } : {}),
    ...(options.errors ? { errors: options.errors } : {}),
  });

  return writtenReport();
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-integration-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

/* -------------------------------------------------------------------------- */
/* Outcome matrix                                                              */
/* -------------------------------------------------------------------------- */

describe('outcome matrix', () => {
  it('reports a fully green run as SHIP IT with a 100% pass rate', async () => {
    const report = await run([passing(), passing({ title: 'also passes', line: 20 })]);

    expect(report.status).toBe('PASSED');
    expect(report.stats.total).toBe(2);
    expect(report.stats.passed).toBe(2);
    expect(report.stats.passRate).toBe(100);
    expect(report.verdict.verdict).toBe('SHIP IT');
    expect(report.qualityGate.passed).toBe(true);
    expect(report.readiness.score).toBe(100);
  });

  it('holds the release for a single blocker failure and fingerprints it', async () => {
    const report = await run([
      passing(),
      passing({
        title: 'declines an expired card',
        line: 30,
        outcome: 'unexpected',
        tags: ['@severity:blocker'],
        attempts: [{ status: 'failed', duration: 200, error: { message: 'Timeout 5000ms exceeded' } }],
      }),
    ]);

    expect(report.status).toBe('FAILED');
    expect(report.stats.failed).toBe(1);
    expect(report.stats.passRate).toBe(50);
    expect(report.verdict.verdict).toBe('HOLD RELEASE');
    expect(report.clusters).toHaveLength(1);
    expect(report.clusters[0]?.fingerprint).toMatch(/^FP-[0-9A-F]{4}$/);
    expect(report.tests.find((test) => test.title === 'declines an expired card')?.fingerprint).toBe(
      report.clusters[0]?.fingerprint,
    );
  });

  it('excludes a skipped test from the pass-rate denominator', async () => {
    const report = await run([
      passing(),
      passing({
        title: 'is skipped',
        line: 40,
        outcome: 'skipped',
        attempts: [{ status: 'skipped', duration: 0 }],
      }),
    ]);

    expect(report.stats.total).toBe(2);
    expect(report.stats.skipped).toBe(1);
    // 1 passed of 1 executed — the skipped test is not a failure and not a pass.
    expect(report.stats.passRate).toBe(100);
  });

  it('classifies a failed-then-passed test as flaky, not failed, and not a clean pass', async () => {
    const report = await run([
      passing({
        title: 'retries a racing request',
        outcome: 'flaky',
        attempts: [
          { status: 'failed', duration: 100, error: { message: 'ECONNRESET' } },
          { status: 'passed', duration: 90, retry: 1 },
        ],
      }),
    ]);

    expect(report.stats.flaky).toBe(1);
    expect(report.stats.failed).toBe(0);
    expect(report.stats.passed).toBe(0);
    // Flaky is its own bucket: a flaky-only run is not FAILED…
    expect(report.status).toBe('PASSED');
    // …but it is not a 100% pass rate either, because flaky is in the denominator.
    expect(report.stats.passRate).toBe(0);
    // Both attempts survive, so the first failure is still inspectable.
    expect(report.tests[0]?.attempts).toHaveLength(2);
    expect(report.tests[0]?.attempts[0]?.error).toContain('ECONNRESET');
    expect(report.tests[0]?.retries).toBe(1);
  });

  it('counts every attempt in the CPU total, not just the last one', async () => {
    const report = await run([
      passing({
        title: 'retries',
        outcome: 'flaky',
        attempts: [
          { status: 'failed', duration: 400 },
          { status: 'passed', duration: 600, retry: 1 },
        ],
      }),
    ]);

    // The spec requires CPU = the sum of test durations, where a test's
    // duration is every attempt added up.
    expect(report.stats.totalCpuMs).toBe(1_000);
    expect(report.tests[0]?.totalDurationMs).toBe(1_000);
  });

  it('folds a timeout into the failed bucket while still counting it separately', async () => {
    const report = await run([
      passing({
        title: 'times out',
        outcome: 'unexpected',
        attempts: [{ status: 'timedOut', duration: 30_000, error: { message: 'Test timeout of 30000ms exceeded' } }],
      }),
    ]);

    expect(report.stats.failed).toBe(1);
    expect(report.stats.timedOut).toBe(1);
    expect(report.stats.total).toBe(report.stats.passed + report.stats.failed + report.stats.flaky + report.stats.skipped);
    expect(report.status).toBe('FAILED');
  });
});

/* -------------------------------------------------------------------------- */
/* Interrupted runs and run-level errors                                      */
/* -------------------------------------------------------------------------- */

describe('interrupted runs', () => {
  it('lists a planned test that never ran instead of quietly shrinking the run', async () => {
    const report = await run(
      [passing(), passing({ title: 'never started', line: 55 })],
      { endStatus: 'interrupted', emit: (spec) => spec.title !== 'never started' },
    );

    expect(report.status).toBe('INTERRUPTED');
    expect(report.stats.total).toBe(1);
    expect(report.stats.notRun).toBe(1);
    expect(report.notRunTests).toHaveLength(1);
    expect(report.notRunTests[0]?.title).toBe('never started');
    expect(report.notRunTests[0]?.line).toBe(55);
    // The rerun command is what makes the stranded test actionable.
    expect(report.notRunTests[0]?.rerunCommand).toContain('tests/a.spec.ts:55');
  });

  it('classifies an interrupted result as a failure, never as a pass', async () => {
    const report = await run(
      [
        passing({
          title: 'was interrupted',
          outcome: 'unexpected',
          attempts: [{ status: 'interrupted', duration: 40, error: { message: 'run interrupted' } }],
        }),
      ],
      { endStatus: 'interrupted' },
    );

    expect(report.stats.failed).toBe(1);
    expect(report.stats.interrupted).toBe(1);
    expect(report.tests[0]?.outcome).toBe('interrupted');
  });

  it('forces HOLD on a run-level error even when every test passed', async () => {
    const report = await run([passing()], {
      errors: [{ message: 'Worker process exited unexpectedly' }],
    });

    expect(report.stats.failed).toBe(0);
    expect(report.stats.passRate).toBe(100);
    expect(report.globalErrors).toHaveLength(1);
    expect(report.globalErrors[0]).toContain('Worker process exited unexpectedly');
    expect(report.verdict.verdict).toBe('HOLD RELEASE');
    expect(report.qualityGate.passed).toBe(false);
    // A run-level error is a verdict and gate concern, not an arithmetic one:
    // the readiness formula is a function of clusters, pass rate and flakiness
    // only, so it stays at a perfect 100 and the grade stays `Ready`. The
    // release is still held — by the verdict and by the gate's global-error
    // row, both of which are unconditional.
    expect(report.readiness.score).toBe(100);
    expect(report.readiness.grade).toBe('Ready');
    expect(report.qualityGate.checks.find((check) => check.id === 'globalError')?.passed).toBe(false);
  });

  it('redacts a credential that appears in a run-level error', async () => {
    const report = await run([passing()], {
      errors: [{ message: 'boot failed using sk_test_51FAKE999SECRET1234567890' }],
    });

    expect(report.globalErrors[0]).toContain('sk_test_');
    expect(report.globalErrors[0]).not.toContain('51FAKE999');
  });
});

/* -------------------------------------------------------------------------- */
/* Attachments                                                                 */
/* -------------------------------------------------------------------------- */

describe('attachments', () => {
  /** A one-pixel PNG — the smallest valid image the viewer can render. */
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  it('inlines an image attachment as a data URL', async () => {
    const report = await run([
      passing({
        attachments: undefined,
        title: 'attaches a screenshot',
        attempts: [
          {
            status: 'passed',
            duration: 10,
            attachments: [{ name: 'screenshot.png', contentType: 'image/png', body: PNG }],
          },
        ],
      }),
    ]);

    const attachment = report.tests[0]?.attachments[0];

    expect(attachment?.kind).toBe('image');
    expect(attachment?.preview).toMatch(/^data:image\/png;base64,/);
    expect(attachment?.sizeBytes).toBe(PNG.byteLength);
  });

  it('omits an image larger than the per-file budget rather than inlining it', async () => {
    const report = await run(
      [
        passing({
          title: 'attaches a huge screenshot',
          attempts: [
            {
              status: 'passed',
              duration: 10,
              attachments: [{ name: 'huge.png', contentType: 'image/png', body: PNG }],
            },
          ],
        }),
      ],
      { reporter: { html: { maxEmbedBytes: 8 } } },
    );

    const attachment = report.tests[0]?.attachments[0];

    expect(attachment?.kind).toBe('omitted');
    expect(attachment?.preview).toBeUndefined();
    expect(attachment?.note).toContain('budget');
  });

  it('inlines nothing at all when embedding is disabled', async () => {
    const report = await run(
      [
        passing({
          title: 'attaches a screenshot',
          attempts: [
            {
              status: 'passed',
              duration: 10,
              attachments: [{ name: 'screenshot.png', contentType: 'image/png', body: PNG }],
            },
          ],
        }),
      ],
      { reporter: { html: { embedAttachments: false } } },
    );

    expect(report.tests[0]?.attachments[0]?.preview).toBeUndefined();
  });

  it('redacts a credential inside a text attachment preview', async () => {
    const report = await run([
      passing({
        title: 'attaches a log',
        attempts: [
          {
            status: 'passed',
            duration: 10,
            attachments: [
              {
                name: 'run.log',
                contentType: 'text/plain',
                body: Buffer.from('authorising with sk_test_51FAKE999SECRET1234567890\n', 'utf8'),
              },
            ],
          },
        ],
      }),
    ]);

    const attachment = report.tests[0]?.attachments[0];

    expect(attachment?.kind).toBe('text');
    expect(attachment?.preview).toContain('sk_test_');
    expect(attachment?.preview).not.toContain('51FAKE999');
  });

  it('groups an expected/actual/diff triple for the visual-diff slider', async () => {
    const report = await run([
      passing({
        title: 'visual baseline',
        attempts: [
          {
            status: 'passed',
            duration: 10,
            attachments: [
              { name: 'expected.png', contentType: 'image/png', body: PNG },
              { name: 'actual.png', contentType: 'image/png', body: PNG },
              { name: 'diff.png', contentType: 'image/png', body: PNG },
            ],
          },
        ],
      }),
    ]);

    const triple = report.tests[0]?.visualDiff;

    expect(triple?.expected?.name).toBe('expected.png');
    expect(triple?.actual?.name).toBe('actual.png');
    expect(triple?.diff?.name).toBe('diff.png');
  });

  it('keeps a path-bearing attachment relative to the report, never absolute', async () => {
    const artifact = path.join(dir, 'trace.zip');

    fs.writeFileSync(artifact, Buffer.from('PK', 'utf8'));

    const report = await run([
      passing({
        title: 'attaches a trace',
        attempts: [
          {
            status: 'passed',
            duration: 10,
            attachments: [{ name: 'trace.zip', contentType: 'application/zip', path: artifact }],
          },
        ],
      }),
    ]);

    const attachment = report.tests[0]?.attachments[0];

    expect(attachment?.kind).toBe('trace');
    expect(attachment?.path).toBe('trace.zip');
    expect(path.isAbsolute(attachment?.path ?? '')).toBe(false);
  });

  it('marks an attachment whose file is gone as absent, not omitted', async () => {
    const artifact = path.join(dir, 'vanished.png');

    // Never written. The reporter reads attachments during `onTestEnd`, so the
    // state that matters is "not on disk at collection time" — a Playwright
    // result can legitimately point at a path that a parallel worker, a
    // `--output` cleanup or a container teardown already removed.
    const report = await run([
      passing({
        title: 'attaches a screenshot that disappeared',
        attempts: [
          {
            status: 'passed',
            duration: 10,
            attachments: [{ name: 'vanished.png', contentType: 'image/png', path: artifact }],
          },
        ],
      }),
    ]);

    const attachment = report.tests[0]?.attachments[0];

    // `omitted` means "over the budget, deliberately not inlined"; `absent`
    // means "the file is gone". The viewer draws a placeholder for the second
    // and a size note for the first, so collapsing them would hide which one
    // happened.
    expect(attachment?.kind).toBe('absent');
    expect(attachment?.preview).toBeUndefined();
    expect(attachment?.note).toContain('no longer on disk');
  });

  it('does not link an attachment that lives outside the report directory', async () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-outside-'));

    try {
      const artifact = path.join(outside, 'trace.zip');

      fs.writeFileSync(artifact, Buffer.from('PK', 'utf8'));

      const report = await run([
        passing({
          title: 'attaches an out-of-tree trace',
          attempts: [
            {
              status: 'passed',
              duration: 10,
              attachments: [{ name: 'trace.zip', contentType: 'application/zip', path: artifact }],
            },
          ],
        }),
      ]);

      // The collector has no relative form for a file outside the report's own
      // directory, so it records the absolute path. That is correct data and an
      // unusable `href` — the viewer renders it as text rather than a link that
      // would resolve against the report directory and 404.
      expect(path.isAbsolute(report.tests[0]?.attachments[0]?.path ?? '')).toBe(true);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('inlines a video within budget, so the player has a source to play', async () => {
    // Video used to be refused outright, which made `maxEmbedBytes` mean "a cap
    // on screenshots" and left a small video unplayable in a report with budget
    // to spare. The budget is what governs inlining, not the media type.
    const report = await run([
      passing({
        title: 'attaches a recording',
        attempts: [
          {
            status: 'passed',
            duration: 10,
            attachments: [{ name: 'video.webm', contentType: 'video/webm', body: Buffer.from('WEBM-BYTES') }],
          },
        ],
      }),
    ]);

    const attachment = report.tests[0]?.attachments[0];

    expect(attachment?.kind).toBe('video');
    expect(attachment?.preview).toMatch(/^data:video\/webm;base64,/);
  });

  it('inlines a trace within budget, so the download link points at real bytes', async () => {
    const report = await run([
      passing({
        title: 'attaches a trace body',
        attempts: [
          {
            status: 'passed',
            duration: 10,
            attachments: [{ name: 'trace.zip', contentType: 'application/zip', body: Buffer.from('PK') }],
          },
        ],
      }),
    ]);

    const attachment = report.tests[0]?.attachments[0];

    expect(attachment?.kind).toBe('trace');
    expect(attachment?.preview).toMatch(/^data:application\/zip;base64,/);
  });

  it('links rather than inlines a video over budget, and says which', async () => {
    const report = await run(
      [
        passing({
          title: 'attaches a huge recording',
          attempts: [
            {
              status: 'passed',
              duration: 10,
              attachments: [{ name: 'video.webm', contentType: 'video/webm', body: Buffer.from('WEBM-BYTES') }],
            },
          ],
        }),
      ],
      { reporter: { html: { maxEmbedBytes: 4 } } },
    );

    const attachment = report.tests[0]?.attachments[0];

    // `video` rather than `omitted`: the viewer still renders a video-shaped
    // placeholder and a link, which is a different thing from a generic binary.
    expect(attachment?.kind).toBe('video');
    expect(attachment?.preview).toBeUndefined();
    expect(attachment?.note).toContain('budget');
  });

  it('stamps the attempt index on every attachment', async () => {
    // `buildRecord` flattens every attempt's attachments into one list, so the
    // position of a video in that list no longer identifies the attempt that
    // recorded it. Without the stamp the player would show another attempt's
    // steps as this video's chapters.
    const report = await run([
      passing({
        title: 'retries with a recording on each attempt',
        outcome: 'flaky',
        attempts: [
          {
            status: 'failed',
            duration: 10,
            error: { message: 'boom' },
            attachments: [{ name: 'first.webm', contentType: 'video/webm', body: Buffer.from('A') }],
          },
          {
            status: 'passed',
            duration: 10,
            attachments: [{ name: 'second.webm', contentType: 'video/webm', body: Buffer.from('B') }],
          },
        ],
      }),
    ]);

    const attachments = report.tests[0]?.attachments ?? [];

    expect(attachments).toHaveLength(2);
    expect(attachments[0]?.attemptIndex).toBe(0);
    expect(attachments[1]?.attemptIndex).toBe(1);
  });

  it('survives the wire format with the attempt index intact', async () => {
    // The index is the only thing that links a flattened attachment back to its
    // attempt, so it has to survive interning and expansion, not just collection.
    const report = await run([
      passing({
        title: 'retries with a recording on each attempt',
        outcome: 'flaky',
        attempts: [
          {
            status: 'failed',
            duration: 10,
            error: { message: 'boom' },
            attachments: [{ name: 'first.webm', contentType: 'video/webm', body: Buffer.from('A') }],
          },
          {
            status: 'passed',
            duration: 10,
            attachments: [{ name: 'second.webm', contentType: 'video/webm', body: Buffer.from('B') }],
          },
        ],
      }),
    ]);

    const expanded = expandReport(readEmbeddedPayload(renderedHtml(report))!);

    expect(expanded.tests[0]?.attachments.map((attachment) => attachment.attemptIndex)).toEqual([0, 1]);
  });
});

/* -------------------------------------------------------------------------- */
/* Visual diffs and the one pixel measurement                                  */
/* -------------------------------------------------------------------------- */

describe('visual diffs', () => {
  /** A one-pixel PNG — the smallest valid image the viewer can render. */
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );

  /** A realistic `toHaveScreenshot` failure, carrying Playwright's own sentence. */
  const SCREENSHOT_FAILURE = [
    'Error: expect(page).toHaveScreenshot(expected) failed',
    '',
    '  1204 pixels (ratio 0.19 of all image pixels) are different.',
    '',
    '  Expected: expected.png',
    '  Received: actual.png',
  ].join('\n');

  /** A visual failure carrying the expected/actual/diff triple. */
  function visualFailure(overrides: Partial<TestSpec> = {}): TestSpec {
    return {
      title: 'matches the baseline',
      project: 'chromium',
      file: 'tests/visual.spec.ts',
      line: 12,
      outcome: 'unexpected',
      attempts: [
        {
          status: 'failed',
          duration: 200,
          error: { message: SCREENSHOT_FAILURE },
          attachments: [
            { name: 'expected.png', contentType: 'image/png', body: PNG },
            { name: 'actual.png', contentType: 'image/png', body: PNG },
            { name: 'diff.png', contentType: 'image/png', body: PNG },
          ],
        },
      ],
      ...overrides,
    };
  }

  it('parses the pixel mismatch off a real toHaveScreenshot failure', async () => {
    const report = await run([visualFailure()]);

    expect(report.tests[0]?.pixelMismatch).toEqual({ pixels: 1204, ratio: 0.19 });
  });

  it('keeps the pixel mismatch out of a failure that carries none', async () => {
    // A visual failure whose error is only `expect(received).toBe(expected)` has
    // no pixel count, and inventing one would be a number about a run that never
    // produced it.
    const report = await run([
      passing({
        title: 'fails without a pixel count',
        outcome: 'unexpected',
        attempts: [{ status: 'failed', duration: 10, error: { message: 'expect(received).toBe(expected)' } }],
      }),
    ]);

    expect(report.tests[0]?.pixelMismatch).toBeUndefined();
  });

  it('parses the count even when the error is long enough to be truncated', async () => {
    // The mismatch sentence sits in the middle of a `toHaveScreenshot` failure,
    // so a `maxErrorLength` cap would cut the number a reviewer is looking for
    // if it were parsed from the cleaned message instead of the raw one.
    const report = await run([visualFailure()], { reporter: { maxErrorLength: 40 } });

    // The cap appends a single ellipsis to a body cut at a word boundary, so the
    // stored message is at most one character longer than the cap.
    expect(report.tests[0]?.error?.length).toBeLessThanOrEqual(41);
    expect(report.tests[0]?.error).not.toContain('pixels (ratio');
    expect(report.tests[0]?.pixelMismatch).toEqual({ pixels: 1204, ratio: 0.19 });
  });

  it('carries the cluster measurement that sits beside its sample error', async () => {
    const report = await run([visualFailure(), visualFailure({ title: 'matches the baseline too', line: 40 })]);

    expect(report.clusters).toHaveLength(1);
    expect(report.clusters[0]?.pixelMismatch).toEqual({ pixels: 1204, ratio: 0.19 });
    // Absent rather than `false`: the flag only exists to say members disagree,
    // so an agreeing cluster carries no field at all.
    expect(report.clusters[0]?.pixelMismatchVaries).toBeUndefined();
  });

  it('flags a cluster whose members disagree rather than averaging them', async () => {
    // Two different pixel counts under one fingerprint is two regressions
    // wearing one fingerprint; a mean would print a count no test ever reported.
    const report = await run([
      visualFailure(),
      visualFailure({
        title: 'matches the baseline too',
        line: 40,
        attempts: [
          {
            status: 'failed',
            duration: 200,
            error: { message: SCREENSHOT_FAILURE.replace('1204 pixels (ratio 0.19', '7 pixels (ratio 0.01') },
            attachments: [
              { name: 'expected.png', contentType: 'image/png', body: PNG },
              { name: 'actual.png', contentType: 'image/png', body: PNG },
            ],
          },
        ],
      }),
    ]);

    expect(report.clusters).toHaveLength(1);
    expect(report.clusters[0]?.pixelMismatchVaries).toBe(true);
    // Still a real measurement, taken from the member whose error the card shows.
    expect(report.clusters[0]?.pixelMismatch).toBeDefined();
  });

  it('puts no pixel measurement on a cluster that is not a visual regression', async () => {
    const report = await run([
      passing({
        title: 'times out',
        outcome: 'unexpected',
        attempts: [{ status: 'timedOut', duration: 5000, error: { message: 'Timeout 5000ms exceeded' } }],
      }),
    ]);

    expect(report.clusters[0]?.pixelMismatch).toBeUndefined();
    expect(report.clusters[0]?.pixelMismatchVaries).toBeUndefined();
  });

  it('renders the one pixel string into the Markdown cluster table', async () => {
    // The Markdown and the HTML are built from the same `formatPixelMismatch`,
    // so a reviewer comparing the two is reading one measurement.
    await run([visualFailure()]);

    const markdown = fs.readFileSync(path.join(dir, 'summary.v3.md'), 'utf8');

    expect(markdown).toContain('1,204 pixels (ratio 0.19)');
  });

  it('survives the wire format with the measurement intact', async () => {
    const report = await run([visualFailure()]);
    const expanded = expandReport(readEmbeddedPayload(renderedHtml(report))!);

    expect(expanded.tests[0]?.pixelMismatch).toEqual({ pixels: 1204, ratio: 0.19 });
    expect(expanded.clusters[0]?.pixelMismatch).toEqual({ pixels: 1204, ratio: 0.19 });
  });

  it('drops the measurement from a passing test on the wire, and needs to', async () => {
    // A passing test has no mismatch to carry; the field is detail reachable only
    // from a drawer with nothing to triage.
    const report = await run([passing()]);
    const expanded = expandReport(readEmbeddedPayload(renderedHtml(report))!);

    expect(expanded.tests[0]?.pixelMismatch).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/* Taxonomy and annotations                                                    */
/* -------------------------------------------------------------------------- */

describe('taxonomy', () => {
  it('resolves epic, feature, story, severity and owner from native tags', async () => {
    const report = await run([
      passing({
        title: 'a tagged test',
        tags: [
          '@epic:Checkout',
          '@feature:Payments',
          '@story:Decline a card',
          '@severity:critical',
          '@owner:payments-team',
        ],
      }),
    ]);

    expect(report.tests[0]?.taxonomy).toMatchObject({
      epic: 'Checkout',
      feature: 'Payments',
      story: 'Decline a card',
      severity: 'critical',
      owner: 'payments-team',
    });
  });

  it('lets an annotation win over a tag', async () => {
    const report = await run([
      passing({
        title: 'an annotated test',
        tags: ['@severity:minor'],
        annotations: [{ type: 'severity', description: 'blocker' }],
      }),
    ]);

    expect(report.tests[0]?.severity).toBe('blocker');
  });

  it('falls back to the describe block and spec file when no tags are present', async () => {
    const report = await run([
      passing({ title: 'an untagged test', describes: ['Search', 'Keyword'], file: 'tests/catalog.spec.ts' }),
    ]);

    // The epic falls back to the outermost describe; the feature falls back to
    // the spec-file basename, which is the only stable name a file has.
    expect(report.tests[0]?.taxonomy.epic).toBe('Search');
    expect(report.tests[0]?.taxonomy.feature).toBe('catalog');
    expect(report.tests[0]?.severity).toBe('normal');
    expect(report.tests[0]?.owner).toBe('unassigned');
  });

  it('resolves an owner from the owners option when no owner tag exists', async () => {
    const report = await run([passing({ title: 'declines a card' })], {
      reporter: { owners: { 'payments-team': ['declines a card'] } },
    });

    expect(report.tests[0]?.owner).toBe('payments-team');
  });

  it('builds the epic tree, the severity cards and the owner load from the same tests', async () => {
    const report = await run([
      passing({ title: 'a', tags: ['@epic:Checkout', '@feature:Payments', '@severity:blocker'] }),
      passing({
        title: 'b',
        line: 20,
        tags: ['@epic:Checkout', '@feature:Payments', '@severity:normal'],
        outcome: 'unexpected',
        attempts: [{ status: 'failed', duration: 10, error: { message: 'boom' } }],
      }),
      passing({ title: 'c', line: 30, tags: ['@epic:Search', '@feature:Keyword', '@owner:search-team'] }),
    ]);

    expect(report.epics.map((epic) => epic.name).sort()).toEqual(['Checkout', 'Search']);
    expect(report.epics.find((epic) => epic.name === 'Checkout')?.features[0]?.name).toBe('Payments');

    const blocker = report.severities.find((entry) => entry.severity === 'blocker');

    expect(blocker?.total).toBe(1);
    expect(report.owners.map((owner) => owner.owner)).toContain('unassigned');
    expect(report.owners.map((owner) => owner.owner)).toContain('search-team');
  });
});

/* -------------------------------------------------------------------------- */
/* Known issues, muting and the quality gate                                  */
/* -------------------------------------------------------------------------- */

describe('known issues and the quality gate', () => {
  /** A run with one blocker failure, whose fingerprint is read off the result. */
  async function blockerRun(reporter?: SummaryReporterOptions): Promise<SummaryReport> {
    return run(
      [
        passing({
          title: 'a known blocker',
          outcome: 'unexpected',
          tags: ['@severity:blocker'],
          attempts: [{ status: 'failed', duration: 10, error: { message: 'Timeout 5000ms exceeded' } }],
        }),
      ],
      reporter ? { reporter } : {},
    );
  }

  it('blocks the gate on an unmuted blocker', async () => {
    const report = await blockerRun();

    expect(report.qualityGate.passed).toBe(false);
    expect(report.qualityGate.checks.find((check) => check.id === 'blockers')?.actual).toBe('1');
    expect(report.verdict.verdict).toBe('HOLD RELEASE');
  });

  it('keeps a muted cluster out of the verdict and the gate while still surfacing it', async () => {
    const unmuted = await blockerRun();
    const fingerprint = unmuted.clusters[0]?.fingerprint ?? '';

    // `minPassRate: 0` because the fixture is a single failing test — its pass
    // rate is 0% whether or not the failure is muted, and a pass-rate breach
    // would hold the verdict for a reason that has nothing to do with muting.
    const report = await blockerRun({
      knownIssues: { [fingerprint]: { issueId: 'PAY-1234', muted: true } },
      qualityGate: { maxBlockerClusters: 0, minPassRate: 0 },
    });

    expect(report.clusters).toHaveLength(1);
    expect(report.clusters[0]?.knownIssue?.muted).toBe(true);
    expect(report.verdict.verdict).toBe('SHIP IT');
    expect(report.verdict.unmutedClusters).toBe(0);
    expect(report.verdict.mutedClusters).toBe(1);
    // The muted issue is still named, never silently dropped.
    expect(report.verdict.subline).toContain('+1 muted known issue');
    expect(report.verdict.subline).toContain(fingerprint);
    expect(report.verdict.subline).toContain('PAY-1234');
    expect(report.qualityGate.passed).toBe(true);
  });

  it('fails the gate on the pass-rate threshold alone', async () => {
    const report = await run(
      [
        passing(),
        passing({
          title: 'fails',
          line: 20,
          outcome: 'unexpected',
          attempts: [{ status: 'failed', duration: 10, error: { message: 'boom' } }],
        }),
      ],
      { reporter: { qualityGate: { maxBlockerClusters: 5, minPassRate: 90 } } },
    );

    expect(report.stats.passRate).toBe(50);
    expect(report.qualityGate.checks.find((check) => check.id === 'blockers')?.passed).toBe(true);
    expect(report.qualityGate.checks.find((check) => check.id === 'passRate')?.passed).toBe(false);
    expect(report.qualityGate.passed).toBe(false);
  });

  it('fails the gate on the flaky-count threshold', async () => {
    const report = await run(
      [
        passing({
          title: 'flaky',
          outcome: 'flaky',
          attempts: [
            { status: 'failed', duration: 10 },
            { status: 'passed', duration: 10, retry: 1 },
          ],
        }),
      ],
      { reporter: { qualityGate: { maxBlockerClusters: 0, minPassRate: 0, maxFlakyTests: 0 } } },
    );

    expect(report.qualityGate.checks.find((check) => check.id === 'flaky')?.passed).toBe(false);
    expect(report.qualityGate.passed).toBe(false);
  });

  it('sets a non-zero exit code only when the gate is configured to fail the build', async () => {
    const previous = process.exitCode;

    try {
      await blockerRun({ qualityGate: { maxBlockerClusters: 0, minPassRate: 90, failBuildOnBreach: true } });

      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = previous;
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Rerun commands                                                             */
/* -------------------------------------------------------------------------- */

describe('rerun commands', () => {
  it('quotes a spec path containing a space and the line number together', async () => {
    const report = await run([
      passing({
        title: 'a spaced spec',
        file: 'tests/my suite.spec.ts',
        line: 12,
        outcome: 'unexpected',
        attempts: [{ status: 'failed', duration: 10, error: { message: 'boom' } }],
      }),
    ]);

    expect(report.tests[0]?.rerunCommand).toBe(
      "npx playwright test 'tests/my suite.spec.ts:12' --project=chromium",
    );
  });

  it('quotes a project name that would otherwise be split by the shell', async () => {
    const report = await run([
      passing({
        title: 'a spaced project',
        project: 'my project',
        outcome: 'unexpected',
        attempts: [{ status: 'failed', duration: 10, error: { message: 'boom' } }],
      }),
    ]);

    expect(report.tests[0]?.rerunCommand).toContain("--project='my project'");
  });

  it('normalises a Windows-style path before building the command', async () => {
    const report = await run([
      passing({
        title: 'a windows spec',
        file: 'C:\\repo\\tests\\a.spec.ts',
        outcome: 'unexpected',
        attempts: [{ status: 'failed', duration: 10, error: { message: 'boom' } }],
      }),
    ]);

    expect(report.tests[0]?.rerunCommand).toContain('C:/repo/tests/a.spec.ts:');
    expect(report.tests[0]?.rerunCommand).not.toContain('\\');
  });

  it('builds a cluster rerun command that targets every member', async () => {
    const report = await run([
      passing({
        title: 'first',
        line: 10,
        outcome: 'unexpected',
        attempts: [{ status: 'failed', duration: 10, error: { message: 'Timeout 5000ms exceeded waiting for #a' } }],
      }),
      passing({
        title: 'second',
        line: 20,
        outcome: 'unexpected',
        attempts: [{ status: 'failed', duration: 10, error: { message: 'Timeout 9000ms exceeded waiting for #b' } }],
      }),
    ]);

    expect(report.clusters).toHaveLength(1);
    expect(report.clusters[0]?.rerunCommand).toContain('tests/a.spec.ts:10');
    expect(report.clusters[0]?.rerunCommand).toContain('tests/a.spec.ts:20');
  });
});

/* -------------------------------------------------------------------------- */
/* Secrets on every surface                                                   */
/* -------------------------------------------------------------------------- */

describe('secret redaction across surfaces', () => {
  const SECRET = 'sk_test_51FAKE999SECRET1234567890';

  it('redacts stdout, stderr, the error message and the network log', async () => {
    const report = await run([
      passing({
        title: 'leaks a credential',
        outcome: 'unexpected',
        attempts: [
          {
            status: 'failed',
            duration: 10,
            error: { message: `request failed with ${SECRET}` },
            stdout: [`stdout ${SECRET}`],
            stderr: [`stderr ${SECRET}`],
            attachments: [
              {
                name: 'network',
                contentType: 'application/json',
                body: Buffer.from(JSON.stringify([{ method: 'GET', url: `https://api.example.com?token=${SECRET}` }]), 'utf8'),
              },
            ],
          },
        ],
      }),
    ]);

    const test = report.tests[0];

    expect(test?.error).not.toContain('51FAKE999');
    expect(test?.stdout).not.toContain('51FAKE999');
    expect(test?.stderr).not.toContain('51FAKE999');
    expect(test?.network[0]?.url).not.toContain('51FAKE999');
    expect(test?.network[0]?.url).toContain('token=');
  });

  it('redacts a credential in a step error', async () => {
    const report = await run([
      passing({
        title: 'leaks in a step',
        outcome: 'unexpected',
        attempts: [
          {
            status: 'failed',
            duration: 10,
            error: { message: 'step failed' },
            steps: [{ title: 'authorise', error: { message: `using ${SECRET}` } }],
          },
        ],
      }),
    ]);

    expect(report.tests[0]?.attempts[0]?.steps[0]?.error).toContain('sk_test_');
    expect(report.tests[0]?.attempts[0]?.steps[0]?.error).not.toContain('51FAKE999');
  });

  it('leaves no unredacted credential anywhere in the rendered HTML', async () => {
    const report = await run([
      passing({
        title: 'leaks everywhere',
        outcome: 'unexpected',
        attempts: [
          {
            status: 'failed',
            duration: 10,
            error: { message: `failed with ${SECRET}`, stack: `at f (${SECRET})` },
            stdout: [`${SECRET}`],
            stderr: [`${SECRET}`],
          },
        ],
      }),
    ]);

    const html = renderedHtml(report);

    // The file on disk is a compressed transport, so scanning it for a raw
    // secret proves nothing — base64 would hide one just as well as it hides
    // the mask. Both assertions therefore read the payload back the way the
    // viewer does, and the raw file is scanned separately for the literal.
    expect(html).not.toContain('51FAKE999');

    const decoded = expandReport(readEmbeddedPayload(html)!);

    expect(JSON.stringify(decoded)).not.toContain('51FAKE999');
    expect(JSON.stringify(decoded)).toContain('sk_test_');
  });
});

/* -------------------------------------------------------------------------- */
/* Escaping and payload safety                                                */
/* -------------------------------------------------------------------------- */

describe('payload safety', () => {
  it('embeds a script-breaking test title without terminating the script block', async () => {
    const report = await run([
      passing({ title: '</script><script>alert(1)</script>' }),
    ]);

    const html = renderedHtml(report);

    // The payload must survive intact…
    expect(report.tests[0]?.title).toBe('</script><script>alert(1)</script>');
    // …and the rendered file must contain exactly the template's own script
    // tags, never one smuggled in through a test title.
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('</script><script>');

    // The shipped file is base64, which would satisfy the two assertions above
    // without the escaping doing anything at all. The uncompressed wire format
    // is what those assertions are really about, so it is asserted too.
    const plain = renderHtml(TEMPLATE, report, { compress: false });

    expect(plain).not.toContain('<script>alert(1)</script>');
    expect(plain).not.toContain('</script><script>');
    expect(expandReport(readEmbeddedPayload(html)!).tests[0]?.title).toBe('</script><script>alert(1)</script>');
  });

  it('keeps an HTML comment opener from commenting out the payload', async () => {
    const report = await run([passing({ title: '<!-- injected -->' })]);

    expect(renderedHtml(report)).not.toContain('<!-- injected -->');
    expect(renderHtml(TEMPLATE, report, { compress: false })).not.toContain('<!-- injected -->');
  });

  it('renders a payload that parses as JSON on the way back out', async () => {
    const report = await run([passing({ title: 'a › b \u2028 c' })]);

    expect(report.tests[0]?.title).toBe('a › b \u2028 c');

    // Round-tripped through the same path the viewer uses, not just asserted on
    // the report object the fixture happened to build.
    expect(expandReport(readEmbeddedPayload(renderedHtml(report))!).tests[0]?.title).toBe('a › b \u2028 c');
  });

  it('never serialises a non-finite number', async () => {
    // `JSON.stringify` turns NaN and Infinity into `null`, which would make a
    // duration silently disappear. The reporter must not produce one in the
    // first place, so the assertion is that the round-trip is lossless.
    const report = await run([passing({ attempts: [{ status: 'passed', duration: 0 }] })]);

    expect(report.stats.totalCpuMs).toBe(0);
    expect(JSON.parse(serializeForScript(report))).toEqual(report);
  });
});

/* -------------------------------------------------------------------------- */
/* Sharded runs                                                                */
/* -------------------------------------------------------------------------- */

describe('two-shard merge', () => {
  const mergeOptions: MergeOptions = {
    shardDir: 'shards',
    html: path.join('merged.html'),
    md: path.join('merged.md'),
    history: false,
  };

  /** Runs one shard of a two-shard matrix into the shared shard directory. */
  async function runShard(current: 1 | 2, specs: TestSpec[]): Promise<void> {
    const reporter = makeReporter();
    const fixture = buildRun(specs, { shard: { current, total: 2 }, workers: 2 });

    await drive(reporter, fixture);
  }

  it('merges two shards into one report with a unioned test set', async () => {
    await runShard(1, [passing({ title: 'shard one test' })]);
    await runShard(2, [passing({ title: 'shard two test', line: 20 })]);

    const fragments = readShardFragments(path.join(dir, 'shards'));

    expect(fragments.map((fragment) => fragment.shardIndex)).toEqual([1, 2]);

    const merged = mergeFragments(fragments, { version: 1, runs: [] }, mergeOptions);

    expect(merged.tests.map((test) => test.title).sort()).toEqual(['shard one test', 'shard two test']);
    expect(merged.stats.total).toBe(2);
    expect(merged.context.merged).toBe(true);
    expect(merged.shards).toHaveLength(2);
  });

  it('recomputes the verdict from the merged tests, not from either shard alone', async () => {
    await runShard(1, [passing({ title: 'green shard' })]);
    await runShard(2, [
      passing({
        title: 'red shard',
        line: 20,
        outcome: 'unexpected',
        tags: ['@severity:blocker'],
        attempts: [{ status: 'failed', duration: 10, error: { message: 'boom' } }],
      }),
    ]);

    const merged = mergeFragments(
      readShardFragments(path.join(dir, 'shards')),
      { version: 1, runs: [] },
      mergeOptions,
    );

    // Shard 1 on its own was a clean run; the merged report must not be.
    expect(merged.verdict.verdict).toBe('HOLD RELEASE');
    expect(merged.stats.passRate).toBe(50);
  });

  it('never reports a merged wall time shorter than its slowest shard', async () => {
    await runShard(1, [passing({ title: 'a', attempts: [{ status: 'passed', duration: 900 }] })]);
    await runShard(2, [passing({ title: 'b', line: 20, attempts: [{ status: 'passed', duration: 9_000 }] })]);

    const merged = mergeFragments(
      readShardFragments(path.join(dir, 'shards')),
      { version: 1, runs: [] },
      mergeOptions,
    );
    const slowest = Math.max(...merged.shards.map((shard) => shard.durationMs));

    expect(merged.stats.durationMs).toBeGreaterThanOrEqual(slowest);
    expect(merged.stats.wallTimeMs).toBeGreaterThanOrEqual(slowest);
  });

  it('keeps the CPU total reconcilable with the merged test durations', async () => {
    await runShard(1, [passing({ title: 'a', attempts: [{ status: 'passed', duration: 400 }] })]);
    await runShard(2, [passing({ title: 'b', line: 20, attempts: [{ status: 'passed', duration: 600 }] })]);

    const merged = mergeFragments(
      readShardFragments(path.join(dir, 'shards')),
      { version: 1, runs: [] },
      mergeOptions,
    );

    const summed = merged.tests.reduce((sum, test) => sum + test.totalDurationMs, 0);

    expect(merged.stats.totalCpuMs).toBe(summed);
  });

  it('unions the never-ran tests of an interrupted shard into the merged report', async () => {
    const reporter = makeReporter();

    await drive(
      reporter,
      buildRun([passing({ title: 'ran' }), passing({ title: 'stranded', line: 99 })], {
        shard: { current: 1, total: 2 },
      }),
      { endStatus: 'interrupted', emit: (spec) => spec.title !== 'stranded' },
    );

    const merged = mergeFragments(
      readShardFragments(path.join(dir, 'shards')),
      { version: 1, runs: [] },
      mergeOptions,
    );

    expect(merged.notRunTests.map((test) => test.title)).toContain('stranded');
    expect(merged.stats.notRun).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* History across runs                                                        */
/* -------------------------------------------------------------------------- */

describe('three-run history', () => {
  /** Runs the same suite three times, changing only the second run's outcome. */
  async function threeRuns(): Promise<SummaryReport> {
    const specs = (failing: boolean): TestSpec[] => [
      passing({ title: 'stable', attempts: [{ status: 'passed', duration: 100 }] }),
      passing({
        title: 'regresses',
        line: 20,
        outcome: failing ? 'unexpected' : 'expected',
        attempts: [{ status: failing ? 'failed' : 'passed', duration: 100 }],
        ...(failing ? { } : {}),
      }),
    ];

    await run(specs(false));
    await run(specs(true));
    return run(specs(false));
  }

  it('numbers the runs and keeps the earlier ones in the history file', async () => {
    const report = await threeRuns();
    const history = readHistory(path.join(dir, 'history.json'));

    expect(report.context.runNumber).toBe(3);
    expect(history.runs.map((entry) => entry.runNumber)).toEqual([1, 2, 3]);
  });

  it('classifies a failure that appeared in run 2 and cleared in run 3 as newly fixed', async () => {
    const report = await threeRuns();
    const test = report.tests.find((entry) => entry.title === 'regresses');

    expect(test?.history?.regressionStatus).toBe('newly-fixed');
    expect(report.diff.available).toBe(true);
    expect(report.diff.newlyFixed.map((entry) => entry.title)).toContain('regresses');
    expect(report.diff.previousRunNumber).toBe(2);
  });

  it('marks a failure with no failing predecessor as a new failure', async () => {
    await run([passing({ title: 'stable' })]);

    const report = await run([
      passing({ title: 'stable' }),
      passing({
        title: 'breaks',
        line: 20,
        outcome: 'unexpected',
        attempts: [{ status: 'failed', duration: 10, error: { message: 'boom' } }],
      }),
    ]);

    expect(report.tests.find((test) => test.title === 'breaks')?.history?.regressionStatus).toBe('new-failure');
    expect(report.diff.newFailures.map((test) => test.title)).toContain('breaks');
  });

  it('builds a 7-run outcome spark from the retained history', async () => {
    await threeRuns();

    const report = await run([passing({ title: 'stable' }), passing({ title: 'regresses', line: 20 })]);
    const stable = report.tests.find((test) => test.title === 'stable');

    // The spark is built from the *prior* runs only — the current run's own
    // outcome is rendered by the row itself, so it is not duplicated here.
    expect(stable?.history?.last7Outcomes).toEqual(['passed', 'passed', 'passed']);
  });

  it('computes the pass-rate delta from unrounded values', async () => {
    await run([
      passing({ title: 'a' }),
      passing({ title: 'b', line: 20 }),
      passing({ title: 'c', line: 30 }),
      passing({ title: 'd', line: 40 }),
    ]);

    const report = await run([
      passing({ title: 'a' }),
      passing({
        title: 'b',
        line: 20,
        outcome: 'unexpected',
        attempts: [{ status: 'failed', duration: 10, error: { message: 'boom' } }],
      }),
      passing({ title: 'c', line: 30 }),
      passing({ title: 'd', line: 40 }),
    ]);

    // 100% → 75%: the delta is exact, not the difference of two rounded values.
    expect(report.diff.previousPassRate).toBe(100);
    expect(report.stats.passRate).toBe(75);
    expect(report.diff.passRateDelta).toBe(-25);
  });

  it('flags a quarantine candidate once a test is flaky in three of the last runs', async () => {
    const flakySpec = (): TestSpec =>
      passing({
        title: 'chronically flaky',
        outcome: 'flaky',
        attempts: [
          { status: 'failed', duration: 10 },
          { status: 'passed', duration: 10, retry: 1 },
        ],
      });

    await run([flakySpec()]);
    await run([flakySpec()]);
    await run([flakySpec()]);
    // Quarantine reads the *prior* runs, so the fourth run is the first one
    // whose window already holds three flaky predecessors.
    const report = await run([flakySpec()]);

    expect(report.quarantine.map((entry) => entry.testId)).toContain('chromium::chronically flaky');
    expect(report.quarantine[0]?.flakyRuns).toBe(3);
    expect(report.quarantine[0]?.fixmeSnippet).toContain('test.fixme(true');
  });

  it('keeps the history file readable when a previous run was empty', async () => {
    await run([]);

    const history = readHistory(path.join(dir, 'history.json'));

    expect(history.runs).toHaveLength(1);
    expect(history.runs[0]?.total).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Output surfaces                                                            */
/* -------------------------------------------------------------------------- */

describe('output surfaces', () => {
  it('writes the v2 Markdown verbatim and the v3 document beside it', async () => {
    await run([passing()]);

    expect(fs.existsSync(path.join(dir, 'summary.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'summary.v3.md'))).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'summary.v3.md'), 'utf8')).toContain('Readiness Score');
  });

  it('writes the PR comment and the Slack payload when configured', async () => {
    await run([passing()], {
      reporter: {
        prCommentFile: path.join(dir, 'pr.md'),
        slackPayloadFile: path.join(dir, 'slack.json'),
      },
    });

    expect(fs.readFileSync(path.join(dir, 'pr.md'), 'utf8')).toContain('SHIP IT');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'slack.json'), 'utf8')).text).toContain('SHIP IT');
  });

  it('carries the shard arithmetic into the v3 Markdown the reporter wrote', async () => {
    // The HTML Shard cards and the v3 Markdown both render wall time, CPU,
    // speedup and load spread. They are the same three functions in both
    // documents, so this asserts the shipped file rather than the function —
    // a second formula in either surface would show up here as two numbers.
    await run([passing({ title: 'a', attempts: [{ status: 'passed', duration: 400 }] })], { workers: 2 });

    const v3 = fs.readFileSync(path.join(dir, 'summary.v3.md'), 'utf8');
    const report = writtenReport();

    expect(v3).toContain('### Shards');
    expect(v3).toContain('| Parallel speedup |');
    expect(v3).toContain('| Load spread | 0.0% |');

    // A single shard has nothing to spread, and the wall time is the run's own.
    expect(report.shards).toHaveLength(1);
    expect(v3).toContain(`| Total CPU (every shard) | ${formatDuration(report.stats.totalCpuMs)} |`);
  });

  it('skips the HTML report entirely when it is disabled', async () => {
    const reporter = makeReporter({ htmlOutputFile: false });

    await drive(reporter, buildRun([passing()]));

    expect(fs.existsSync(path.join(dir, 'summary.html'))).toBe(false);
    // The Markdown still has to be written — disabling one output is not
    // disabling the reporter.
    expect(fs.existsSync(path.join(dir, 'summary.md'))).toBe(true);
  });

  it('honours the html object form over the flat option', () => {
    const resolved = resolveOptions({
      htmlOutputFile: path.join(dir, 'flat.html'),
      html: { outputFile: path.join(dir, 'object.html') },
    });

    // Asserted on the resolved options rather than on disk: the reporter
    // cannot write HTML under Vitest because the bundled template resolves
    // relative to `dist/`, and the resolution is the behaviour under test.
    expect(resolved.htmlOutputFile).toBe(path.join(dir, 'object.html'));
    expect(resolved.html.outputFile).toBe(path.join(dir, 'object.html'));
  });

  it('writes nothing to disk for a history file that is disabled', async () => {
    const reporter = makeReporter({ historyFile: false });

    await drive(reporter, buildRun([passing()]));

    expect(fs.existsSync(path.join(dir, 'history.json'))).toBe(false);
  });

  it('refuses an invalid option with a namespaced error rather than a silent fallback', () => {
    expect(() => makeReporter({ theme: 'sepia' as never })).toThrow(/Invalid option `theme`/);
  });

  it('renders the template with a payload the viewer can read back', async () => {
    const report = await run([passing()]);
    const html = renderedHtml(report);

    expect(html).toContain(DATA_GLOBAL);

    // The payload has to come back out of the script block as a report the
    // viewer can render — that is the contract the boot script depends on.
    const embedded = readEmbeddedPayload(html);

    expect(embedded).toBeDefined();
    expect(expandReport(embedded!).tests[0]?.title).toBe('passes');
  });
});

/* -------------------------------------------------------------------------- */
/* No sample data                                                              */
/* -------------------------------------------------------------------------- */

describe('no sample data', () => {
  it('never emits the v2 viewer sample markers in any artifact', async () => {
    const report = await run([
      passing({ title: 'a real test' }),
      passing({
        title: 'a real failure',
        line: 20,
        outcome: 'unexpected',
        tags: ['@epic:Checkout', '@severity:blocker'],
        attempts: [{ status: 'failed', duration: 10, error: { message: 'Timeout 5000ms exceeded' } }],
      }),
    ]);

    const artifacts = [
      renderedHtml(report),
      fs.readFileSync(path.join(dir, 'summary.md'), 'utf8'),
      fs.readFileSync(path.join(dir, 'summary.v3.md'), 'utf8'),
      JSON.stringify(readShardFragments(path.join(dir, 'shards'))),
    ];

    for (const contents of artifacts) {
      for (const marker of SAMPLE_DATA_MARKERS) {
        expect(contents).not.toContain(marker);
      }
    }
  });

  it('takes every number in the report from the run that produced it', async () => {
    const report = await run([
      passing({ title: 'a', attempts: [{ status: 'passed', duration: 300 }] }),
      passing({ title: 'b', line: 20, attempts: [{ status: 'passed', duration: 700 }] }),
    ]);

    expect(report.stats.total).toBe(2);
    expect(report.stats.totalCpuMs).toBe(1_000);
    expect(report.tests.map((test) => test.title).sort()).toEqual(['a', 'b']);
  });

  it('never publishes the runner layout through a stack trace', async () => {
    const cwd = process.cwd();
    const report = await run([
      passing({
        title: 'fails deep in the tree',
        outcome: 'unexpected',
        attempts: [
          {
            status: 'failed',
            duration: 10,
            error: {
              message: 'boom',
              stack: `Error: boom\n    at f (${path.join(cwd, 'tests', 'a.spec.ts')}:12:5)`,
            },
          },
        ],
      }),
    ]);

    // `file`, `location.file` and the snippet were already relativised; the
    // stack was the one opaque string that still named the machine. The report
    // travels further than the runner that produced it.
    const serialised = JSON.stringify(report);

    expect(serialised).not.toContain(cwd);
    expect(serialised).not.toContain(os.homedir());
    expect(report.tests[0]?.errorStack).toContain('tests/a.spec.ts:12:5');
  });
});
