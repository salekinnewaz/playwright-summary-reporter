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
import { DATA_GLOBAL, DATA_PLACEHOLDER, renderHtml } from '../src/html';
import { readHistory } from '../src/history';
import { serializeForScript } from '../src/shared/payload';
import { resolveOptions } from '../src/utils';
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
    // A run that did not complete can never be graded Ready.
    expect(report.readiness.grade).toBe('Hold');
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
      qualityGate: { maxBlockerFailures: 0, minPassRate: 0 },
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
      { reporter: { qualityGate: { maxBlockerFailures: 5, minPassRate: 90 } } },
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
      { reporter: { qualityGate: { maxBlockerFailures: 0, minPassRate: 0, maxFlakyTests: 0 } } },
    );

    expect(report.qualityGate.checks.find((check) => check.id === 'flaky')?.passed).toBe(false);
    expect(report.qualityGate.passed).toBe(false);
  });

  it('sets a non-zero exit code only when the gate is configured to fail the build', async () => {
    const previous = process.exitCode;

    try {
      await blockerRun({ qualityGate: { maxBlockerFailures: 0, minPassRate: 90, failBuildOnBreach: true } });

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

    expect(html).not.toContain('51FAKE999');
    expect(html).toContain('sk_test_');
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
  });

  it('keeps an HTML comment opener from commenting out the payload', async () => {
    const report = await run([passing({ title: '<!-- injected -->' })]);

    expect(renderedHtml(report)).not.toContain('<!-- injected -->');
  });

  it('renders a payload that parses as JSON on the way back out', async () => {
    const report = await run([passing({ title: 'a › b \u2028 c' })]);

    expect(report.tests[0]?.title).toBe('a › b \u2028 c');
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

    // The payload has to come back out of the script block as valid JSON —
    // that is the contract the viewer's importer depends on.
    const embedded = html.slice(html.indexOf(`var ${DATA_GLOBAL} = `) + `var ${DATA_GLOBAL} = `.length, html.lastIndexOf(';'));

    expect(JSON.parse(embedded).tests[0].title).toBe('passes');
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
});
