/**
 * The compaction round-trip.
 *
 * The HTML report carries a *transport* of the report rather than the report
 * itself, so this is the file that decides whether that transport is honest.
 * Every assertion here is one of three kinds, and a fourth would be a bug:
 *
 *   - detail a reader can reach survives the round trip;
 *   - detail no reader can reach does not survive, and says so;
 *   - a field the wire drops is rebuilt byte-identically by the same helper the
 *     reporter used, so there is no second definition to drift.
 *
 * The fixtures are built through `buildReport`, not hand-written, so a change to
 * the reporter's own shape cannot make these tests pass against a payload the
 * reporter would never produce.
 */

import { describe, expect, it } from 'vitest';

import { buildReport, enrichTests, type BuildReportInput } from '../src/report';
import {
  compactReport,
  expandReport,
  fullTitleFor,
  MAX_PREVIEW_CHARS,
  TRUNCATION_MARKER,
} from '../src/shared/compact';
import { serializeForScript } from '../src/shared/payload';
import { rerunCommandFor } from '../src/shared/paths';
import type { Attachment, SummaryReport, TestOutcome, TestRecord } from '../src/types';
import { compileFailureCategories } from '../src/utils';

/** A text attachment whose preview is `length` characters long. */
function textAttachment(name: string, length: number): Attachment {
  return {
    name,
    contentType: 'text/markdown',
    kind: 'text',
    sizeLabel: `${length} B`,
    preview: 'x'.repeat(length),
  };
}

/** A PNG-shaped attachment carrying a recognisable payload. */
function imageAttachment(name: string): Attachment {
  return {
    name,
    contentType: 'image/png',
    kind: 'image',
    sizeLabel: '1 KB',
    preview: `data:image/png;base64,${name}`,
  };
}

/** Builds one test record with every field the compactor has an opinion about. */
function makeTest(index: number, outcome: TestOutcome, overrides: Partial<TestRecord> = {}): TestRecord {
  const project = 'chromium';
  const title = `test ${index}`;
  const file = `tests/module-${index}.spec.ts`;
  const line = index + 1;
  const isFailure = outcome === 'failed' || outcome === 'timedOut' || outcome === 'interrupted';

  return {
    title,
    project,
    file,
    line,
    duration: 120,
    retries: 0,
    outcome,
    ...(isFailure ? { error: `Expected: ${index}\nReceived: ${index + 1}` } : {}),
    testId: `${project}::${title}`,
    fullTitle: fullTitleFor(project, title),
    workerIndex: 0,
    startTime: 1_700_000_000_000 + index,
    totalDurationMs: 120,
    attempts: [
      {
        retry: 0,
        status: outcome === 'passed' ? 'passed' : 'failed',
        durationMs: 120,
        startTime: 1_700_000_000_000 + index,
        steps: [{ title: 'do the thing', category: 'test.step', durationMs: 60, offsetMs: 0, status: 'passed', depth: 0, steps: [] }],
        attachments: [],
      },
    ],
    ...(isFailure ? { errorStack: `at ${file}:${line}` } : {}),
    ...(isFailure ? { snippet: { file, line, lines: [{ number: line, text: 'expect(a).toBe(b)', isError: true }] } } : {}),
    stdout: `stdout for ${title}`,
    stderr: `stderr for ${title}`,
    attachments: [],
    network: [{ method: 'GET', url: 'https://api.example.com/v1/things', status: 200 }],
    tags: [`@epic:Epic-${index % 4}`, '@severity:normal'],
    annotations: [{ type: 'issue', description: `ISSUE-${index}` }],
    taxonomy: { epic: `Epic-${index % 4}`, feature: 'Feature', story: 'Story', severity: 'normal', owner: 'team-a' },
    severity: 'normal',
    owner: 'team-a',
    rerunCommand: rerunCommandFor(file, line, project),
    ...overrides,
  };
}

/** Everything `buildReport` needs that is not the test list. */
const base: Omit<BuildReportInput, 'tests'> = {
  title: 'Compaction',
  status: 'FAILED',
  wallTimeMs: 1_000,
  totalCpuMs: 1_200,
  history: { version: 1, runs: [] },
  previous: undefined,
  runNumber: 1,
  timestamp: '2026-01-01T00:00:00.000Z',
  context: { shards: { index: 1, total: 1 } },
  environment: { node: 'v20', platform: 'darwin', osRelease: '1', playwright: '1.40', workers: 1, projects: ['chromium'] },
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
    theme: 'auto',
  } satisfies SummaryReport['options'],
  shards: [
    {
      index: 1,
      total: 1,
      durationMs: 1_000,
      passed: 1,
      failed: 1,
      flaky: 0,
      skipped: 0,
      totalTests: 2,
      meta: { workers: 1, startedAt: '2026-01-01T00:00:00.000Z' },
    },
  ],
  merged: false,
};

/** Builds a real report from test records. */
function build(tests: TestRecord[]): SummaryReport {
  enrichTests(tests, { version: 1, runs: [] }, undefined, compileFailureCategories(undefined));

  return buildReport({ ...base, tests });
}

/* -------------------------------------------------------------------------- */
/* What survives                                                               */
/* -------------------------------------------------------------------------- */

describe('detail a reader can reach', () => {
  it('keeps every detail field on a failing test', () => {
    const original = makeTest(1, 'failed');
    const report = build([original]);
    const expanded = expandReport(compactReport(report));
    const test = expanded.tests[0]!;

    expect(test.stdout).toBe(original.stdout);
    expect(test.stderr).toBe(original.stderr);
    expect(test.network).toEqual(original.network);
    expect(test.tags).toEqual(original.tags);
    expect(test.annotations).toEqual(original.annotations);
    expect(test.errorStack).toBe(original.errorStack);
    expect(test.snippet).toEqual(original.snippet);
    expect(test.attempts[0]!.steps).toHaveLength(1);
    expect(test.detailTrimmed).toBeUndefined();
  });

  it('keeps the failing test\'s attachments, not just its text', () => {
    const original = makeTest(1, 'failed', { attachments: [imageAttachment('actual.png')] });
    const expanded = expandReport(compactReport(build([original])));

    expect(expanded.tests[0]!.attachments).toEqual([imageAttachment('actual.png')]);
  });

  it('keeps a flaky test\'s detail, because a flaky test is something to triage', () => {
    const original = makeTest(2, 'flaky');
    const expanded = expandReport(compactReport(build([original])));

    expect(expanded.tests[0]!.stdout).toBe(original.stdout);
    expect(expanded.tests[0]!.attempts[0]!.steps).toHaveLength(1);
    expect(expanded.tests[0]!.detailTrimmed).toBeUndefined();
  });

  it('keeps a timed-out and an interrupted test\'s detail', () => {
    const timedOut = makeTest(3, 'timedOut');
    const interrupted = makeTest(4, 'interrupted');
    const expanded = expandReport(compactReport(build([timedOut, interrupted])));

    expect(expanded.tests[0]!.stdout).toBe(timedOut.stdout);
    expect(expanded.tests[1]!.stdout).toBe(interrupted.stdout);
  });

  it('keeps every aggregate the report computes', () => {
    const report = build([makeTest(1, 'failed'), makeTest(2, 'passed'), makeTest(3, 'skipped')]);
    const expanded = expandReport(compactReport(report));

    expect(expanded.stats).toEqual(report.stats);
    expect(expanded.verdict).toEqual(report.verdict);
    expect(expanded.readiness).toEqual(report.readiness);
    expect(expanded.qualityGate).toEqual(report.qualityGate);
    expect(expanded.owners).toEqual(report.owners);
    expect(expanded.epics).toEqual(report.epics);
    expect(expanded.severities).toEqual(report.severities);
    expect(expanded.projects).toEqual(report.projects);
    expect(expanded.quarantine).toEqual(report.quarantine);
  });

  it('keeps every test, whatever its outcome', () => {
    const tests = [makeTest(1, 'passed'), makeTest(2, 'failed'), makeTest(3, 'skipped'), makeTest(4, 'flaky')];
    const expanded = expandReport(compactReport(build(tests)));

    expect(expanded.tests).toHaveLength(tests.length);
    expect(expanded.tests.map((test) => test.testId)).toEqual(tests.map((test) => test.testId));
  });

  it('keeps the identity, timing and history signal a passing test is sorted and filtered on', () => {
    const original = makeTest(1, 'passed');
    const report = build([original]);
    const expanded = expandReport(compactReport(report));
    const test = expanded.tests[0]!;

    expect(test.title).toBe(original.title);
    expect(test.project).toBe(original.project);
    expect(test.file).toBe(original.file);
    expect(test.line).toBe(original.line);
    expect(test.outcome).toBe(original.outcome);
    expect(test.duration).toBe(original.duration);
    expect(test.totalDurationMs).toBe(original.totalDurationMs);
    expect(test.startTime).toBe(original.startTime);
    expect(test.owner).toBe(original.owner);
    expect(test.severity).toBe(original.severity);
    expect(test.taxonomy).toEqual(original.taxonomy);
    expect(test.history).toEqual(report.tests[0]!.history);
  });
});

/* -------------------------------------------------------------------------- */
/* What does not survive                                                       */
/* -------------------------------------------------------------------------- */

describe('detail no reader can reach', () => {
  it('drops console output from a passing test', () => {
    const expanded = expandReport(compactReport(build([makeTest(1, 'passed')])));

    expect(expanded.tests[0]!.stdout).toBe('');
    expect(expanded.tests[0]!.stderr).toBe('');
    expect(expanded.tests[0]!.network).toEqual([]);
  });

  it('drops steps and attachments from a passing test', () => {
    const original = makeTest(1, 'passed', { attachments: [imageAttachment('shot.png')] });
    const expanded = expandReport(compactReport(build([original])));

    expect(expanded.tests[0]!.attempts[0]!.steps).toEqual([]);
    expect(expanded.tests[0]!.attachments).toEqual([]);
    expect(expanded.tests[0]!.attempts[0]!.attachments).toEqual([]);
  });

  it('drops console output from a skipped test', () => {
    const expanded = expandReport(compactReport(build([makeTest(1, 'skipped')])));

    expect(expanded.tests[0]!.stdout).toBe('');
    expect(expanded.tests[0]!.detailTrimmed).toBe(true);
  });

  it('says the detail was not carried rather than leaving an empty array to be misread', () => {
    // Without the marker the drawer reads `attachments.length === 0` as "this
    // test attached no files" — a claim about the run that is false.
    const expanded = expandReport(compactReport(build([makeTest(1, 'passed')])));

    expect(expanded.tests[0]!.detailTrimmed).toBe(true);
  });

  it('never puts a trimmed test\'s detail on the wire', () => {
    const wire = compactReport(build([makeTest(1, 'passed')]));
    const serialised = serializeForScript(wire);

    expect(serialised).not.toContain('stdout for test 1');
    expect(serialised).not.toContain('api.example.com');
    expect(serialised).not.toContain('ISSUE-1');
  });

  it('does not mutate the report it compacts', () => {
    // The reporter still writes the full report to its shard fragment, to the
    // Markdown and to every other output, so compaction has to be a copy.
    const original = makeTest(1, 'passed');
    const report = build([original]);
    const before = JSON.stringify(report);

    compactReport(report);

    expect(JSON.stringify(report)).toBe(before);
  });
});

/* -------------------------------------------------------------------------- */
/* What is rebuilt rather than transported                                     */
/* -------------------------------------------------------------------------- */

describe('derived fields', () => {
  it('rebuilds the rerun command byte-identically', () => {
    const original = makeTest(1, 'failed');
    const expanded = expandReport(compactReport(build([original])));

    expect(expanded.tests[0]!.rerunCommand).toBe(original.rerunCommand);
  });

  it('rebuilds the full title byte-identically', () => {
    const original = makeTest(1, 'failed');
    const expanded = expandReport(compactReport(build([original])));

    expect(expanded.tests[0]!.fullTitle).toBe(original.fullTitle);
  });

  it('rebuilds them for a passing test too', () => {
    const original = makeTest(1, 'passed');
    const expanded = expandReport(compactReport(build([original])));

    expect(expanded.tests[0]!.rerunCommand).toBe(original.rerunCommand);
    expect(expanded.tests[0]!.fullTitle).toBe(original.fullTitle);
  });

  it('carries neither on the wire', () => {
    const wire = compactReport(build([makeTest(1, 'failed')]));

    // Scoped to the test records, not the whole payload: a cluster keeps its own
    // `rerunCommand`, and that one is not derived — a cluster spans several files
    // and lines, so there is nothing to rebuild it from and it has to travel.
    const serialised = serializeForScript(wire.tests);

    expect(serialised).not.toContain('npx playwright test');
    expect(serialised).not.toContain('chromium › test 1');
  });

  it('still carries the cluster rerun command, which nothing can rebuild', () => {
    const wire = compactReport(build([makeTest(1, 'failed')]));

    expect(wire.clusters[0]!.rerunCommand).toContain('npx playwright test');
  });

  it('quotes a path and a project name that the shell would otherwise split', () => {
    // The rebuilt command has to survive a file name and a project name that
    // are both hostile to an unquoted shell, which is the whole reason the
    // helper exists rather than a template string at each call site.
    const expanded = expandReport(
      compactReport(build([makeTest(1, 'failed', { file: 'tests/my suite.spec.ts', project: 'my project' })])),
    );

    expect(expanded.tests[0]!.rerunCommand).toBe(
      "npx playwright test 'tests/my suite.spec.ts:2' --project='my project'",
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Attachment interning                                                        */
/* -------------------------------------------------------------------------- */

describe('attachment interning', () => {
  it('stores an attachment repeated across attempts once', () => {
    const shared = imageAttachment('actual.png');
    const test = makeTest(1, 'failed', {
      attachments: [shared],
      attempts: [
        { retry: 0, status: 'failed', durationMs: 100, startTime: 1, steps: [], attachments: [shared] },
        { retry: 1, status: 'failed', durationMs: 100, startTime: 2, steps: [], attachments: [shared] },
      ],
    });

    const wire = compactReport(build([test]));

    expect(wire.attachments).toHaveLength(1);
  });

  it('resolves every reference back to the original bytes', () => {
    const shared = imageAttachment('actual.png');
    const other = imageAttachment('diff.png');
    const test = makeTest(1, 'failed', {
      attachments: [shared, other],
      attempts: [
        { retry: 0, status: 'failed', durationMs: 100, startTime: 1, steps: [], attachments: [shared] },
        { retry: 1, status: 'failed', durationMs: 100, startTime: 2, steps: [], attachments: [shared, other] },
      ],
    });

    const expanded = expandReport(compactReport(build([test])));

    expect(expanded.tests[0]!.attachments).toEqual([shared, other]);
    expect(expanded.tests[0]!.attempts[0]!.attachments).toEqual([shared]);
    expect(expanded.tests[0]!.attempts[1]!.attachments).toEqual([shared, other]);
  });

  it('keeps two attachments that differ only by name apart', () => {
    const wire = compactReport(
      build([makeTest(1, 'failed', { attachments: [imageAttachment('a.png'), imageAttachment('b.png')] })]),
    );

    expect(wire.attachments).toHaveLength(2);
  });

  it('drops an index that points outside the table rather than rendering undefined', () => {
    const wire = compactReport(build([makeTest(1, 'failed', { attachments: [imageAttachment('a.png')] })]));

    wire.tests[0]!.attachments = [0, 99];
    wire.tests[0]!.attempts[0]!.attachments = [42];

    const expanded = expandReport(wire);

    expect(expanded.tests[0]!.attachments).toEqual([imageAttachment('a.png')]);
    expect(expanded.tests[0]!.attempts[0]!.attachments).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Preview capping                                                             */
/* -------------------------------------------------------------------------- */

describe('preview capping', () => {
  it('leaves a preview under the cap alone and unmarked', () => {
    const attachment = textAttachment('error-context', MAX_PREVIEW_CHARS);
    const wire = compactReport(build([makeTest(1, 'failed', { attachments: [attachment] })]));

    expect(wire.attachments[0]!.preview).toBe(attachment.preview);
    expect(wire.attachments[0]!.truncated).toBeUndefined();
  });

  it('caps a preview over the limit and marks it', () => {
    const attachment = textAttachment('error-context', MAX_PREVIEW_CHARS * 4);
    const wire = compactReport(build([makeTest(1, 'failed', { attachments: [attachment] })]));

    expect(wire.attachments[0]!.preview).toHaveLength(MAX_PREVIEW_CHARS + 1 + TRUNCATION_MARKER.length);
    expect(wire.attachments[0]!.preview).toContain(TRUNCATION_MARKER);
    expect(wire.attachments[0]!.truncated).toBe(true);
  });

  it('never caps an image preview, however large', () => {
    // The cap is about a DOM snapshot that runs to megabytes. A screenshot is
    // bytes a reader looks at, and cutting one would render a broken image.
    const attachment: Attachment = {
      name: 'huge.png',
      contentType: 'image/png',
      kind: 'image',
      sizeLabel: '9 MB',
      preview: `data:image/png;base64,${'A'.repeat(MAX_PREVIEW_CHARS * 4)}`,
    };

    const wire = compactReport(build([makeTest(1, 'failed', { attachments: [attachment] })]));

    expect(wire.attachments[0]!.preview).toBe(attachment.preview);
    expect(wire.attachments[0]!.truncated).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/* Cross-references                                                            */
/* -------------------------------------------------------------------------- */

describe('cross-references', () => {
  it('rebuilds a cluster\'s titles from its member ids', () => {
    const report = build([makeTest(1, 'failed'), makeTest(2, 'failed')]);

    expect(report.clusters.length).toBeGreaterThan(0);

    const expanded = expandReport(compactReport(report));

    expect(expanded.clusters).toEqual(report.clusters);
  });

  it('rebuilds a diff bucket from its ids', () => {
    const report = build([makeTest(1, 'failed')]);
    const expanded = expandReport(compactReport(report));

    expect(expanded.diff.newFailures).toEqual(report.diff.newFailures);
    expect(expanded.diff.stillFailing).toEqual(report.diff.stillFailing);
    expect(expanded.diff.newlyFixed).toEqual(report.diff.newlyFixed);
    expect(expanded.diff.slower).toEqual(report.diff.slower);
  });

  it('drops a diff id with no matching record rather than emitting undefined', () => {
    const wire = compactReport(build([makeTest(1, 'failed')]));

    wire.diff.newFailures = ['chromium::test 1', 'chromium::never ran'];

    const expanded = expandReport(wire);

    expect(expanded.diff.newFailures.map((test) => test.testId)).toEqual(['chromium::test 1']);
  });

  it('rebuilds a timeline test segment\'s label from its test', () => {
    const report = build([makeTest(1, 'passed')]);
    const expanded = expandReport(compactReport(report));

    expect(expanded.timeline).toEqual(report.timeline);
  });

  it('leaves a synthetic timeline segment\'s label alone', () => {
    const report = build([makeTest(1, 'passed')]);
    const wire = compactReport(report);

    wire.timeline[0]!.segments.push({
      kind: 'idle',
      label: 'Idle',
      startOffsetMs: 0,
      durationMs: 10,
    });

    const expanded = expandReport(wire);

    expect(expanded.timeline[0]!.segments.at(-1)!.label).toBe('Idle');
  });
});

/* -------------------------------------------------------------------------- */
/* Both wire formats                                                           */
/* -------------------------------------------------------------------------- */

describe('plain payloads', () => {
  it('returns a payload that was never compacted unchanged', () => {
    // An imported JSON report and a hand-built payload never go through
    // `compactReport`, and must not be mangled by `expandReport`.
    const report = build([makeTest(1, 'passed')]);

    expect(expandReport(report)).toBe(report);
  });

  it('round-trips a compacted payload through JSON without losing anything reachable', () => {
    const report = build([makeTest(1, 'failed'), makeTest(2, 'passed')]);
    const wire = compactReport(report);

    const expanded = expandReport(JSON.parse(serializeForScript(wire)));

    expect(expanded.tests[0]!.stdout).toBe(report.tests[0]!.stdout);
    expect(expanded.tests[0]!.errorStack).toBe(report.tests[0]!.errorStack);
    expect(expanded.tests[1]!.stdout).toBe('');
  });
});
