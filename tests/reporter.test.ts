import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import PlaywrightSummaryReporter from '../src/index';
import { buildReport } from '../src/report';
import type { ShardSummary, SummaryReport, TestRecord } from '../src/types';

/** A `TestCase`-shaped stub carrying the fields the reporter reads. */
function makeCase(
  id: string,
  overrides: {
    outcome?: string;
    title?: string;
    file?: string;
    line?: number;
    project?: string;
  } = {},
) {
  const title = overrides.title ?? `test ${id}`;

  return {
    id,
    titlePath: () => ['', overrides.project ?? 'chromium', overrides.file ?? '/repo/spec.ts', title],
    location: { file: overrides.file ?? '/repo/spec.ts', line: overrides.line ?? 7 },
    parent: { title: overrides.project ?? 'chromium', type: 'project', parent: undefined, project: () => undefined },
    outcome: () => overrides.outcome ?? 'expected',
    tags: [],
    annotations: [],
  };
}

/** A `TestResult`-shaped stub. */
function makeResult(overrides: Record<string, unknown> = {}) {
  return {
    status: 'passed',
    duration: 10,
    retry: 0,
    steps: [],
    attachments: [],
    stdout: [],
    stderr: [],
    ...overrides,
  } as never;
}

/** Reaches into the reporter's private report map. */
function records(reporter: PlaywrightSummaryReporter): Map<string, TestRecord> {
  return (reporter as never as { records: Map<string, TestRecord> }).records;
}

/** A fully-populated `TestRecord` for `buildReport` inputs. */
function makeRecord(overrides: Partial<TestRecord> = {}): TestRecord {
  return {
    title: 'a test',
    project: 'chromium',
    file: 'a.spec.ts',
    line: 1,
    duration: 1_000,
    retries: 0,
    outcome: 'passed',
    testId: 'chromium::a test',
    fullTitle: 'chromium › a test',
    workerIndex: 0,
    startTime: 0,
    totalDurationMs: 1_000,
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

/** The render options `buildReport` needs. */
function baseOptions(): SummaryReport['options'] {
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
    qualityGate: { maxBlockerFailures: 0, minPassRate: 90 },
    failureCategories: [],
    theme: 'dark',
  };
}

describe('onError', () => {
  let dir = '';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-onerror-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('records a run-level error and holds the release', async () => {
    const reporter = new PlaywrightSummaryReporter({
      outputFile: path.join(dir, 'out.md'),
      htmlOutputFile: false,
      historyFile: false,
      writeToGitHubSummary: false,
    });

    reporter.onTestEnd(makeCase('a') as never, makeResult());
    reporter.onError({ message: 'Worker process exited unexpectedly' } as never);

    await reporter.onEnd({ status: 'passed' } as never);

    const globalErrors = (reporter as never as { globalErrors: string[] }).globalErrors;

    expect(globalErrors).toHaveLength(1);
    expect(globalErrors[0]).toContain('Worker process exited unexpectedly');
  });

  it('redacts a credential that appears in a run-level error', () => {
    const reporter = new PlaywrightSummaryReporter({
      outputFile: path.join(dir, 'out.md'),
      htmlOutputFile: false,
      historyFile: false,
    });

    reporter.onError({ message: 'boot failed using sk_test_51FAKE999SECRET1234567890' } as never);

    const globalErrors = (reporter as never as { globalErrors: string[] }).globalErrors;

    expect(globalErrors[0]).not.toContain('51FAKE999');
    expect(globalErrors[0]).toContain('sk_test_');
  });

  it('ignores an empty error rather than recording a blank line', () => {
    const reporter = new PlaywrightSummaryReporter({
      outputFile: path.join(dir, 'out.md'),
      htmlOutputFile: false,
      historyFile: false,
    });

    reporter.onError({ message: '   ' } as never);

    expect((reporter as never as { globalErrors: string[] }).globalErrors).toHaveLength(0);
  });
});

describe('never-ran tests', () => {
  it('lists a planned test that never produced a result', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-notrun-'));

    try {
      const reporter = new PlaywrightSummaryReporter({
        outputFile: path.join(dir, 'out.md'),
        htmlOutputFile: false,
        historyFile: false,
        writeToGitHubSummary: false,
      });

      const ran = makeCase('ran', { title: 'ran ok' });
      const stranded = makeCase('stranded', { title: 'never started', line: 42 });

      reporter.onBegin({ workers: 1, projects: [] } as never, {
        allTests: () => [ran, stranded],
        suites: [],
      } as never);

      reporter.onTestEnd(ran as never, makeResult());

      const notRun = (
        reporter as never as { collectNotRunTests(): SummaryReport['notRunTests'] }
      ).collectNotRunTests();

      expect(notRun).toHaveLength(1);
      expect(notRun[0]?.title).toBe('never started');
      expect(notRun[0]?.line).toBe(42);
      expect(notRun[0]?.rerunCommand).toContain(':42');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports nothing when every planned test ran', async () => {
    const reporter = new PlaywrightSummaryReporter({
      outputFile: 'unused.md',
      htmlOutputFile: false,
      historyFile: false,
    });

    const only = makeCase('only');

    reporter.onBegin({ workers: 1, projects: [] } as never, {
      allTests: () => [only],
      suites: [],
    } as never);

    reporter.onTestEnd(only as never, makeResult());

    const notRun = (
      reporter as never as { collectNotRunTests(): SummaryReport['notRunTests'] }
    ).collectNotRunTests();

    expect(notRun).toEqual([]);
  });
});

describe('interrupted outcome', () => {
  it('classifies an interrupted result as a failure, not a pass', () => {
    const reporter = new PlaywrightSummaryReporter({
      outputFile: 'unused.md',
      htmlOutputFile: false,
      historyFile: false,
    });

    reporter.onTestEnd(
      makeCase('i1', { outcome: 'unexpected' }) as never,
      makeResult({ status: 'interrupted', duration: 5, error: { message: 'run interrupted' } }),
    );

    expect(records(reporter).get('i1')?.outcome).toBe('interrupted');
  });

  it('folds an interrupted test into the failed bucket', () => {
    const reporter = new PlaywrightSummaryReporter({
      outputFile: 'unused.md',
      htmlOutputFile: false,
      historyFile: false,
    });

    reporter.onTestEnd(
      makeCase('i1', { outcome: 'unexpected' }) as never,
      makeResult({ status: 'interrupted', duration: 5 }),
    );
    reporter.onTestEnd(makeCase('p1') as never, makeResult());

    const data = (
      reporter as never as { buildSummary(result: unknown, duration: number): { failed: number; total: number } }
    ).buildSummary({ status: 'interrupted' }, 100);

    expect(data.failed).toBe(1);
    expect(data.total).toBe(2);
  });
});

describe('flaky-only runs', () => {
  it('does not read as FAILED when nothing actually failed', () => {
    const reporter = new PlaywrightSummaryReporter({
      outputFile: 'unused.md',
      htmlOutputFile: false,
      historyFile: false,
    });

    reporter.onTestEnd(makeCase('f1', { outcome: 'flaky' }) as never, makeResult({ retry: 1 }));

    const data = (
      reporter as never as { buildSummary(result: unknown, duration: number): { status: string } }
    ).buildSummary({ status: 'passed' }, 100);

    expect(data.status).toBe('PASSED');
  });
});

describe('guarded writes', () => {
  let dir = '';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-writes-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('warns instead of throwing when the Markdown path is unwritable', () => {
    const blocked = path.join(dir, 'file.txt');

    fs.writeFileSync(blocked, 'x', 'utf8');

    const reporter = new PlaywrightSummaryReporter({
      outputFile: path.join(blocked, 'nested', 'out.md'),
      htmlOutputFile: false,
      historyFile: false,
      writeToGitHubSummary: false,
    });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    try {
      expect(() => (reporter as never as { writeFile(m: string): void }).writeFile('# hi')).not.toThrow();
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('still writes the GitHub step summary when the Markdown path failed', () => {
    const blocked = path.join(dir, 'file.txt');
    const summaryPath = path.join(dir, 'summary.md');

    fs.writeFileSync(blocked, 'x', 'utf8');

    const reporter = new PlaywrightSummaryReporter({
      outputFile: path.join(blocked, 'nested', 'out.md'),
      htmlOutputFile: false,
      historyFile: false,
    });

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const previous = process.env.GITHUB_STEP_SUMMARY;

    process.env.GITHUB_STEP_SUMMARY = summaryPath;

    try {
      (reporter as never as { writeFile(m: string): void }).writeFile('# hi');
      (reporter as never as { appendToGitHubSummary(m: string): void }).appendToGitHubSummary('## hi');

      expect(fs.readFileSync(summaryPath, 'utf8')).toContain('## hi');
    } finally {
      if (previous === undefined) {
        delete process.env.GITHUB_STEP_SUMMARY;
      } else {
        process.env.GITHUB_STEP_SUMMARY = previous;
      }

      warn.mockRestore();
    }
  });
});

describe('GitHub step-summary limit', () => {
  let dir = '';

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-summary-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('truncates a summary larger than 1 MiB and says so', () => {
    const summaryPath = path.join(dir, 'summary.md');
    const reporter = new PlaywrightSummaryReporter({
      outputFile: path.join(dir, 'out.md'),
      htmlOutputFile: false,
      historyFile: false,
    });

    const previous = process.env.GITHUB_STEP_SUMMARY;

    process.env.GITHUB_STEP_SUMMARY = summaryPath;

    try {
      (reporter as never as { appendToGitHubSummary(m: string): void }).appendToGitHubSummary(
        'x'.repeat(2 * 1024 * 1024),
      );

      const written = fs.readFileSync(summaryPath, 'utf8');

      expect(written.length).toBeLessThanOrEqual(1024 * 1024);
      expect(written).toContain('Summary truncated');
      expect(written).toContain('out.md');
    } finally {
      if (previous === undefined) {
        delete process.env.GITHUB_STEP_SUMMARY;
      } else {
        process.env.GITHUB_STEP_SUMMARY = previous;
      }
    }
  });

  it('leaves a small summary untouched', () => {
    const summaryPath = path.join(dir, 'summary.md');
    const reporter = new PlaywrightSummaryReporter({
      outputFile: path.join(dir, 'out.md'),
      htmlOutputFile: false,
      historyFile: false,
    });

    const previous = process.env.GITHUB_STEP_SUMMARY;

    process.env.GITHUB_STEP_SUMMARY = summaryPath;

    try {
      (reporter as never as { appendToGitHubSummary(m: string): void }).appendToGitHubSummary('## small');

      expect(fs.readFileSync(summaryPath, 'utf8')).toBe('## small');
    } finally {
      if (previous === undefined) {
        delete process.env.GITHUB_STEP_SUMMARY;
      } else {
        process.env.GITHUB_STEP_SUMMARY = previous;
      }
    }
  });
});

describe('wall time never trails the slowest shard', () => {
  it('clamps a measured clock that is shorter than the shard it contains', () => {
    // The shard summary claims 60s while the measured clock says 5ms: the clamp
    // has to win, or the report would claim a run finished faster than it ran.
    const shards: ShardSummary[] = [
      {
        index: 1,
        total: 1,
        durationMs: 60_000,
        passed: 1,
        failed: 0,
        flaky: 0,
        skipped: 0,
        totalTests: 1,
        meta: { workers: 1, startedAt: '2026-01-01T00:00:00.000Z' },
      },
    ];

    const report = buildReport({
      title: 'Clamped',
      status: 'PASSED',
      tests: [makeRecord()],
      wallTimeMs: 5,
      totalCpuMs: 120_000,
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
        workers: 1,
        projects: ['chromium'],
      },
      thresholds: { maxBlockerFailures: 0, minPassRate: 90 },
      knownIssues: {},
      customCategories: [],
      options: baseOptions(),
      shards,
      merged: false,
    });

    expect(report.stats.durationMs).toBe(60_000);
    expect(report.stats.wallTimeMs).toBe(60_000);
    // 120s CPU ÷ 60s wall = 2.00×, never 120s ÷ 5ms = 24000×.
    expect(report.stats.totalCpuMs / report.stats.wallTimeMs).toBe(2);
  });

  it('holds for a real reporter run end to end', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'psr-wall-'));

    try {
      const reporter = new PlaywrightSummaryReporter({
        outputFile: path.join(dir, 'out.md'),
        htmlOutputFile: false,
        historyFile: false,
        writeToGitHubSummary: false,
      });

      const ran = makeCase('wall');

      reporter.onBegin({ workers: 1, projects: [] } as never, {
        allTests: () => [ran],
        suites: [],
      } as never);
      reporter.onTestEnd(ran as never, makeResult());

      await reporter.onEnd({ status: 'passed' } as never);

      // `onEnd` measures the real clock, so it is never below the single shard
      // it wrote — the clamp is a safety net, not a correction, and the
      // rendered duration must not fall through to the 1ms floor.
      const v3 = fs.readFileSync(path.join(dir, 'out.v3.md'), 'utf8');
      const kpiDuration = /\| Duration \| \*\*(.+?)\*\* \|/.exec(v3)?.[1];

      expect(kpiDuration).toBeDefined();
      expect(kpiDuration).not.toBe('0ms');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
