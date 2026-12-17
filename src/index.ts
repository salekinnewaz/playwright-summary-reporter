import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestError,
  TestResult,
} from '@playwright/test/reporter';

import {
  buildAttempt,
  buildRecord,
  collectConfig,
  relativePosix,
  relativiseText,
  resolveProject,
  titleSegments,
  type AttachmentBudget,
  type CollectedConfig,
} from './collector';
import { formatSummary, formatV3Summary } from './formatter';
import { readTemplate, renderHtml, writeHtml } from './html';
import { rerunCommandFor } from './shared/paths';
import {
  appendRun,
  buildHistoryRun,
  nextRunNumber,
  previousRun,
  readHistory,
  writeHistory,
} from './history';
import { buildPrComment } from './outputs/pr-comment';
import { buildSlackPayload } from './outputs/slack';
import { buildReport, enrichTests } from './report';
import { writeShardFragment } from './shards';
import { formatPassRate1, isFailureOutcome } from './shared/metrics';
import { redactSecrets } from './shared/redact';
import type {
  HistoryFile,
  NotRunTest,
  ResolvedOptions,
  RunEnvironment,
  RunStatus,
  ShardSummary,
  SummaryData,
  SummaryReporterOptions,
  TestAttempt,
  TestOutcome,
  TestRecord,
} from './types';
import { cleanErrorMessage, compileFailureCategories, MAX_GLOBAL_ERROR_LENGTH, resolveOptions, serializeKnownIssues, stripAnsi } from './utils';

/** GitHub caps a job summary at 1 MiB; anything past it is silently dropped. */
const GITHUB_STEP_SUMMARY_LIMIT = 1024 * 1024;

/**
 * The CI runner this process is on, when one can be identified.
 *
 * The name is what makes a shard table readable: "shard 2 of 4 on GitHub
 * Actions" says something a duration alone does not. An unrecognised CI is
 * reported generically rather than guessed at.
 */
function resolveRunner(): string | undefined {
  if (process.env.GITHUB_ACTIONS) return 'GitHub Actions';
  if (process.env.GITLAB_CI) return 'GitLab CI';
  if (process.env.CIRCLECI) return 'CircleCI';
  if (process.env.BUILDKITE) return 'Buildkite';
  if (process.env.TF_BUILD) return 'Azure Pipelines';
  if (process.env.JENKINS_URL) return 'Jenkins';
  if (process.env.TRAVIS) return 'Travis CI';
  if (process.env.CI) return 'CI';

  return undefined;
}

/**
 * `playwright-summary-reporter` — a zero-dependency Playwright reporter that
 * writes a Markdown summary, a single-file offline HTML report, a PR comment
 * body and a Slack payload, and keeps a persistent run history for diffing.
 *
 * ```ts
 * reporter: [['playwright-summary-reporter', { outputFile: 'test-summary.md' }]]
 * ```
 */
export default class PlaywrightSummaryReporter implements Reporter {
  private readonly options: ResolvedOptions;
  private readonly records = new Map<string, TestRecord>();
  private readonly attempts = new Map<string, TestAttempt[]>();
  private readonly customCategories: ReturnType<typeof compileFailureCategories>;
  private startTime = 0;
  /** Every test Playwright planned to run, keyed by `test.id`. */
  private readonly planned = new Map<string, TestCase>();
  /** Ids of tests that reached `onTestBegin`, so an interrupted test is known. */
  private readonly began = new Set<string>();
  /** Errors raised outside any test, redacted. */
  private readonly globalErrors: string[] = [];
  /** The CI runner the process is on, when one can be identified. */
  private readonly runner: string | undefined;
  private config: CollectedConfig | undefined;
  private budget: AttachmentBudget | undefined;

  constructor(options?: SummaryReporterOptions) {
    this.options = resolveOptions(options);
    this.customCategories = compileFailureCategories(this.options.failureCategories);
    this.runner = resolveRunner();
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.startTime = Date.now();
    this.config = collectConfig(config, suite);

    for (const test of suite.allTests()) {
      this.planned.set(test.id, test);
    }

    const htmlDir = typeof this.options.htmlOutputFile === 'string'
      ? path.dirname(path.resolve(this.options.htmlOutputFile))
      : process.cwd();

    this.budget = {
      perFile: this.options.html.embedAttachments ? this.options.html.maxEmbedBytes : 0,
      remainingTotal: this.options.html.embedAttachments ? this.options.maxTotalInlineBytes : 0,
      htmlDir,
    };
  }

  /**
   * Records that a test has started.
   *
   * Playwright creates the result object here — before any step, attachment or
   * error exists — so `onTestBegin` is the only hook that fires for a test that
   * begins and is then killed mid-flight. Recording it is what lets the
   * never-ran list distinguish a test that was interrupted while running from
   * one that never reached a worker at all.
   */
  onTestBegin(test: TestCase, _result: TestResult): void {
    this.began.add(test.id);
  }

  /**
   * This reporter writes files; it never writes to stdout as a report.
   *
   * Returning `false` stops Playwright from reserving the terminal for this
   * reporter and buffering the `list`/`line` reporters around it.
   */
  printsToStdio(): boolean {
    return false;
  }

  /**
   * Captures an error Playwright raised outside any test.
   *
   * A run-level error means the suite never completed, so no amount of green
   * test rows can make the run shippable. It is recorded here and forces the
   * verdict to HOLD in `buildReport`.
   */
  onError(error: TestError): void {
    const raw = error?.message ?? error?.stack ?? String(error ?? 'Unknown run-level error');
    const cleaned = cleanErrorMessage(relativiseText(redactSecrets(stripAnsi(raw))), MAX_GLOBAL_ERROR_LENGTH);

    if (cleaned.length > 0) {
      this.globalErrors.push(cleaned);
    }
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    // A test emits one result per retry attempt. Every attempt is kept — a
    // test that failed and then passed must still show its first failure, and
    // must be classified flaky rather than passed.
    const key = test.id;
    const attempts = this.attempts.get(key) ?? [];
    // The attempt's position in the list, not `result.retry`: a blob import
    // rebuilds attempts in event order, and the index is what the flattened
    // attachment list has to point back at.
    const attempt = buildAttempt(result, this.budget ?? this.fallbackBudget(), attempts.length);

    attempts.push(attempt);
    this.attempts.set(key, attempts);

    this.records.set(
      key,
      buildRecord({
        test,
        outcome: this.resolveOutcome(test, result),
        attempts,
        finalResult: result,
        maxErrorLength: this.options.maxErrorLength,
        customCategories: this.customCategories,
        owners: this.options.owners,
        ...(this.startTime > 0 ? { runStartMs: this.startTime } : {}),
        ...(this.config?.shard
          ? { shardIndex: this.config.shard.current, shardTotal: this.config.shard.total }
          : {}),
        ...(this.runner ? { runner: this.runner } : {}),
      }),
    );
  }

  async onEnd(result: FullResult): Promise<void> {
    const duration = this.startTime > 0 ? Date.now() - this.startTime : 0;
    const tests = [...this.records.values()];
    const notRunTests = this.collectNotRunTests();

    const history = readHistory(this.resolveHistoryFile());
    const previous = previousRun(history);
    const runNumber = nextRunNumber(history);
    const timestamp = new Date().toISOString();

    enrichTests(tests, history, previous, this.customCategories);

    const data = this.buildSummary(result, duration);
    const markdown = formatSummary(data, this.options);

    this.writeFile(markdown);
    this.appendToGitHubSummary(markdown);

    const context = this.buildContext();
    const environment = this.buildEnvironment();
    const totalCpuMs = tests.reduce((sum, test) => sum + test.totalDurationMs, 0);

    const shardIndex = this.config?.shard?.current ?? 1;
    const shardTotal = this.config?.shard?.total ?? 1;

    const shards: ShardSummary[] = [
      {
        index: shardIndex,
        total: shardTotal,
        durationMs: duration,
        passed: data.passed,
        failed: data.failed,
        flaky: data.flaky,
        skipped: data.skipped,
        totalTests: data.total,
        meta: {
          ...(context.branch ? { branch: context.branch } : {}),
          ...(context.commit ? { commit: context.commit } : {}),
          ...(context.ci ? { ci: context.ci } : {}),
          ...(this.runner ? { runner: this.runner } : {}),
          workers: this.config?.workers ?? 1,
          startedAt: new Date(this.startTime || Date.now()).toISOString(),
        },
      },
    ];

    const report = buildReport({
      title: this.options.title,
      status: data.status,
      tests,
      wallTimeMs: duration,
      totalCpuMs,
      history,
      previous,
      runNumber,
      timestamp,
      context: { ...context, shards: { index: shardIndex, total: shardTotal } },
      environment,
      thresholds: this.options.qualityGate,
      knownIssues: this.options.knownIssues,
      customCategories: this.customCategories,
      options: {
        showFailedTests: this.options.showFailedTests,
        showFlakyTests: this.options.showFlakyTests,
        showSlowestTests: this.options.showSlowestTests,
        includeProjectBreakdown: this.options.includeProjectBreakdown,
        includeShardSummary: this.options.includeShardSummary,
        includeSeveritySummary: this.options.includeSeveritySummary,
        groupFailuresByError: this.options.groupFailuresByError,
        includeAiPrompt: this.options.includeAiPrompt,
        includeRerunCommand: this.options.includeRerunCommand,
        includeChart: this.options.includeChart,
        collapsibleDetails: this.options.collapsibleDetails,
        qualityGate: this.options.qualityGate,
        failureCategories: this.customCategories.map((category) => ({
          name: category.name,
          pattern: category.match.source,
        })),
        knownIssues: serializeKnownIssues(this.options.knownIssues),
        theme: this.options.theme,
      },
      shards,
      merged: false,
      globalErrors: this.globalErrors,
      notRunTests,
    });

    // The v3 Markdown is an additive second document; the v2 document above is
    // written verbatim so existing consumers see no change at all.
    const v3Markdown = formatV3Summary(report);
    this.writeV3Markdown(v3Markdown);

    this.writeShard(report, timestamp, duration);
    this.writeExtras(report);

    this.persistHistory(report, history, runNumber, timestamp, context);
    this.emitHtml(report);

    if (this.wroteMarkdown) {
      console.log(`✅ Summary written to ${path.resolve(this.options.outputFile)}`);
    }

    this.enforceQualityGate(report);
  }

  /* ------------------------------------------------------------------ */

  /** Whether the v2 Markdown actually reached disk. */
  private wroteMarkdown = false;

  /**
   * Tests Playwright planned but never produced a result for.
   *
   * An interrupted run, a `--max-failures` bail-out or a global error leaves
   * these stranded. They are reported rather than dropped: a run that quietly
   * shrank from 400 tests to 12 must not read as a clean 12/12.
   */
  private collectNotRunTests(): NotRunTest[] {
    const notRun: NotRunTest[] = [];

    for (const [id, test] of this.planned) {
      if (this.records.has(id)) {
        continue;
      }

      const file = relativePosix(test.location?.file ?? test.titlePath()[0] ?? '');
      const line = test.location?.line ?? 0;
      const project = resolveProject(test);
      const title = titleSegments(test).join(' › ');

      notRun.push({
        testId: `${project}::${title}`,
        title,
        project,
        file,
        line,
        interrupted: this.began.has(id),
        rerunCommand: rerunCommandFor(file, line, project),
      });
    }

    return notRun.sort((a, b) => a.testId.localeCompare(b.testId));
  }

  /** A budget for tests that end before `onBegin` ever ran. */
  private fallbackBudget(): AttachmentBudget {
    return {
      perFile: this.options.html.embedAttachments ? this.options.html.maxEmbedBytes : 0,
      remainingTotal: this.options.html.embedAttachments ? this.options.maxTotalInlineBytes : 0,
      htmlDir: process.cwd(),
    };
  }

  /** Maps a Playwright test/result pair onto one of our outcome buckets. */
  private resolveOutcome(test: TestCase, result: TestResult): TestOutcome {
    if (result.status === 'skipped') {
      return 'skipped';
    }

    if (result.status === 'timedOut') {
      return 'timedOut';
    }

    if (result.status === 'interrupted') {
      return 'interrupted';
    }

    // `test.outcome()` is the authoritative final verdict: it accounts for
    // retries and for tests that were expected to fail.
    switch (test.outcome()) {
      case 'skipped':
        return 'skipped';
      case 'flaky':
        return 'flaky';
      case 'expected':
        return 'passed';
      case 'unexpected':
        return result.status === 'passed' ? 'passed' : 'failed';
      default:
        return result.status === 'passed' ? 'passed' : 'failed';
    }
  }

  /** Aggregates the recorded tests into the data the v2 formatter needs. */
  private buildSummary(result: FullResult, duration: number): SummaryData {
    const tests = [...this.records.values()];

    const passed = tests.filter((t) => t.outcome === 'passed').length;
    const flaky = tests.filter((t) => t.outcome === 'flaky').length;
    const skipped = tests.filter((t) => t.outcome === 'skipped').length;

    // A timeout or an interruption is a *kind of* failure, not a separate
    // bucket. Folding them into `failed` is what guarantees the core invariant:
    //   total === passed + failed + flaky + skipped
    const failed = tests.filter((t) => isFailureOutcome(t.outcome)).length;

    // Sub-count of `failed` — used for the timeout badge, never added to totals.
    const timedOut = tests.filter((t) => t.outcome === 'timedOut').length;

    const total = tests.length;

    if (passed + failed + flaky + skipped !== total) {
      throw new Error(
        `[playwright-summary-reporter] Inconsistent test counts: ` +
          `passed(${passed}) + failed(${failed}) + flaky(${flaky}) + skipped(${skipped}) ` +
          `= ${passed + failed + flaky + skipped}, but total is ${total}.`,
      );
    }

    return {
      title: this.options.title,
      status: this.resolveStatus(result, failed),
      total,
      passed,
      failed,
      flaky,
      skipped,
      timedOut,
      duration,
      // v2 keeps its own pass-rate denominator; v3 uses `computePassRate`.
      passRate: total - skipped > 0 ? (passed / (total - skipped)) * 100 : 0,
      tests,
      projects: this.buildProjectStats(tests),
    };
  }

  /** Overall run status. */
  private resolveStatus(result: FullResult, failures: number): RunStatus {
    if (result.status === 'timedout') {
      return 'TIMEDOUT';
    }

    if (result.status === 'interrupted') {
      return 'INTERRUPTED';
    }

    return failures > 0 ? 'FAILED' : 'PASSED';
  }

  /** Per-project aggregates, sorted by project name. */
  private buildProjectStats(tests: TestRecord[]): SummaryData['projects'] {
    const byProject = new Map<string, SummaryData['projects'][number]>();

    for (const test of tests) {
      const stats = byProject.get(test.project) ?? {
        project: test.project,
        total: 0,
        passed: 0,
        failed: 0,
        flaky: 0,
        skipped: 0,
        duration: 0,
      };

      stats.total += 1;
      stats.duration += test.totalDurationMs;

      switch (test.outcome) {
        case 'passed':
          stats.passed += 1;
          break;
        case 'failed':
        case 'timedOut':
        case 'interrupted':
          stats.failed += 1;
          break;
        case 'flaky':
          stats.flaky += 1;
          break;
        case 'skipped':
          stats.skipped += 1;
          break;
      }

      byProject.set(test.project, stats);
    }

    return [...byProject.values()].sort((a, b) => a.project.localeCompare(b.project));
  }

  /**
   * Writes the v2 report to disk.
   *
   * A read-only output directory must never take the run down: the Markdown
   * file is one of five outputs, and the GitHub job summary, the HTML report
   * and the history file are all still worth producing without it.
   */
  private writeFile(markdown: string): void {
    const target = path.resolve(this.options.outputFile);

    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, markdown, 'utf8');
      this.wroteMarkdown = true;
    } catch (error) {
      this.wroteMarkdown = false;
      console.warn(
        `⚠️  Could not write ${target}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Writes the v3 Markdown beside the v2 document. */
  private writeV3Markdown(markdown: string): void {
    const v2 = path.resolve(this.options.outputFile);
    const target = v2.replace(/\.md$/i, '') + '.v3.md';

    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, markdown, 'utf8');
    } catch {
      // A secondary document is never worth failing a run over.
    }
  }

  /**
   * Appends the report to the GitHub Actions job summary when available.
   *
   * GitHub silently discards anything past 1 MiB, so a long run would lose its
   * summary with no signal at all. Truncating here — with a notice naming the
   * full report — is strictly better than a summary that looks complete and
   * is not.
   */
  private appendToGitHubSummary(markdown: string): void {
    if (!this.options.writeToGitHubSummary) {
      return;
    }

    const summaryPath = process.env.GITHUB_STEP_SUMMARY;

    if (!summaryPath) {
      return;
    }

    try {
      fs.mkdirSync(path.dirname(summaryPath), { recursive: true });

      const existing = fs.existsSync(summaryPath) ? fs.statSync(summaryPath).size : 0;
      const budget = Math.max(0, GITHUB_STEP_SUMMARY_LIMIT - existing);
      const notice =
        `\n\n> [!NOTE]\n> Summary truncated — GitHub caps a job summary at 1 MiB. ` +
        `Read the full report in \`${this.options.outputFile}\`.\n`;

      const body = markdown.length <= budget
        ? markdown
        : `${markdown.slice(0, Math.max(0, budget - notice.length))}${notice}`;

      if (body.length === 0) {
        return;
      }

      fs.appendFileSync(summaryPath, body, 'utf8');
    } catch (error) {
      console.warn(
        `⚠️  Could not write to GITHUB_STEP_SUMMARY: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Writes the PR comment body and the Slack payload when configured. */
  private writeExtras(report: Parameters<typeof buildPrComment>[0]): void {
    if (this.options.prCommentFile) {
      try {
        const target = path.resolve(this.options.prCommentFile);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, buildPrComment(report), 'utf8');
      } catch {
        // Optional output — never fail the run.
      }
    }

    if (this.options.slackPayloadFile) {
      try {
        const target = path.resolve(this.options.slackPayloadFile);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, `${JSON.stringify(buildSlackPayload(report), null, 2)}\n`, 'utf8');
      } catch {
        // Optional output — never fail the run.
      }
    }
  }

  /** Emits the shard fragment for a matrix job, when configured. */
  private writeShard(
    report: Parameters<typeof buildPrComment>[0],
    timestamp: string,
    duration: number,
  ): void {
    const dir = this.options.shardOutputDir || process.env.PLAYWRIGHT_SUMMARY_SHARD_DIR;

    if (!dir || !this.config?.shard) {
      return;
    }

    writeShardFragment(dir, {
      version: 3,
      shardIndex: this.config.shard.current,
      shardTotal: this.config.shard.total,
      startedAt: new Date(this.startTime || Date.now()).toISOString(),
      finishedAt: timestamp,
      durationMs: duration,
      workers: this.config.workers,
      report,
    });
  }

  /** Appends this run to the persistent history file. */
  private persistHistory(
    report: Parameters<typeof buildPrComment>[0],
    history: HistoryFile,
    runNumber: number,
    timestamp: string,
    context: { branch?: string; commit?: string },
  ): void {
    const file = this.resolveHistoryFile();

    if (!file) {
      return;
    }

    const run = buildHistoryRun({
      runNumber,
      timestamp,
      ...(context.branch ? { branch: context.branch } : {}),
      ...(context.commit ? { commit: context.commit } : {}),
      passRate: report.stats.passRate,
      passed: report.stats.passed,
      failed: report.stats.failed,
      flaky: report.stats.flaky,
      skipped: report.stats.skipped,
      total: report.stats.total,
      durationMs: report.stats.wallTimeMs,
      tests: report.tests,
    });

    writeHistory(file, appendRun(history, run, this.options.historyLimit));
  }

  /**
   * The history file this run should read and write.
   *
   * `historyDir` is the v3 form; `historyFile` still wins when both are given
   * so an existing configuration keeps pointing at exactly the same file.
   */
  private resolveHistoryFile(): string | false {
    if (this.options.historyFile === false) {
      return false;
    }

    if (this.options.historyDir) {
      return path.join(this.options.historyDir, '.playwright-history.json');
    }

    return this.options.historyFile;
  }

  /** Renders and writes the single-file HTML report. */
  private emitHtml(report: Parameters<typeof buildPrComment>[0]): void {
    const target = this.options.htmlOutputFile;

    if (!target) {
      return;
    }

    const template = readTemplate();

    if (!template) {
      console.warn(
        '⚠️  HTML template not found — run `npm run build:viewer` in the reporter package. Skipping the HTML report.',
      );

      return;
    }

    const html = renderHtml(template, report);

    if (!writeHtml(target, html)) {
      console.warn(`⚠️  Could not write the HTML report to ${path.resolve(target)}.`);

      return;
    }

    console.log(`✅ HTML report written to ${path.resolve(target)}`);

    this.openHtmlIfRequested(target, report);
  }

  /** Opens the HTML report, honouring `openHtmlReport` and the CI env. */
  private openHtmlIfRequested(target: string, report: Parameters<typeof buildPrComment>[0]): void {
    const mode = this.options.openHtmlReport;

    if (mode === 'never') {
      return;
    }

    if (mode === 'on-failure' && report.stats.failed === 0) {
      return;
    }

    if (process.env.CI) {
      return;
    }

    try {
      const command = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start' : 'xdg-open';
      execFileSync(command, [`file://${path.resolve(target)}`], { stdio: 'ignore' });
    } catch {
      // Opening a browser is a convenience, never a requirement.
    }
  }

  /** Fails the build when the quality gate is breached and configured to. */
  private enforceQualityGate(report: Parameters<typeof buildPrComment>[0]): void {
    const { qualityGate, verdict, readiness, stats } = report;

    const summary =
      `${verdict.verdict} · Quality Gate ${qualityGate.passed ? 'PASS' : 'FAIL'} · ` +
      `Readiness Score ${readiness.score}/100 · Pass Rate ${formatPassRate1(stats.passRate)}`;

    if (qualityGate.passed) {
      console.log(summary);

      return;
    }

    console.error(summary);

    if (qualityGate.thresholds.failBuildOnBreach) {
      process.exitCode = 1;
    }
  }

  /** Builds the run context from the environment. */
  private buildContext(): { branch?: string; commit?: string; shortCommit?: string; ci?: string } {
    const branch = process.env.GITHUB_REF_NAME
      ?? process.env.CI_COMMIT_REF_NAME
      ?? process.env.BUILD_SOURCEBRANCHNAME
      ?? safeGit(['rev-parse', '--abbrev-ref', 'HEAD']);

    const commit = process.env.GITHUB_SHA
      ?? process.env.CI_COMMIT_SHA
      ?? process.env.BUILD_SOURCEVERSION
      ?? safeGit(['rev-parse', 'HEAD']);

    const ci = process.env.GITHUB_ACTIONS
      ? 'GitHub Actions'
      : process.env.GITLAB_CI
        ? 'GitLab CI'
        : process.env.CI
          ? 'CI'
          : undefined;

    return {
      ...(branch ? { branch } : {}),
      ...(commit ? { commit, shortCommit: commit.slice(0, 7) } : {}),
      ...(ci ? { ci } : {}),
    };
  }

  /** Builds the environment strip. */
  private buildEnvironment(): RunEnvironment {
    return {
      node: process.version,
      platform: process.platform,
      osRelease: os.release(),
      playwright: this.config?.playwrightVersion ?? 'unknown',
      ...(process.env.GITHUB_ACTIONS ? { ci: 'GitHub Actions' } : process.env.CI ? { ci: 'CI' } : {}),
      ...(this.config?.baseUrl ? { baseUrl: this.config.baseUrl } : {}),
      workers: this.config?.workers ?? 1,
      projects: this.config?.projects ?? [],
    };
  }
}

/**
 * Runs a git command, returning `undefined` on any failure.
 *
 * Git is frequently absent in CI containers, and a missing commit hash must
 * never take a test run down with it.
 */
export function safeGit(args: string[]): string | undefined {
  try {
    const output = execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
    const trimmed = output.trim();

    return trimmed.length > 0 ? trimmed : undefined;
  } catch {
    return undefined;
  }
}

export { buildAiPrompt, buildRerunCommand, formatSummary, formatV3Summary } from './formatter';
export {
  buildDurationBar,
  buildHealthBar,
  cleanErrorMessage,
  classifyFailure,
  collapseWhitespace,
  compileFailureCategories,
  escapeMarkdown,
  failureCategoryMeta,
  formatDuration,
  formatPassRate,
  resolveOptions,
  stripAnsi,
  FAILURE_CATEGORIES,
} from './utils';
export {
  buildReleaseVerdict,
  computePassRate,
  computeReadinessScore,
  computeReleaseState,
  computeShardSpeedup,
  evaluateQualityGate,
  failureFingerprint,
  fnv1a16,
  formatPassRate1,
  formatPassRateDelta,
  isFailureOutcome,
  normalizeErrorMessage,
  readinessGrade,
  roundHalfUp,
} from './shared/metrics';
export { redactDeep, redactSecrets, redactUrl } from './shared/redact';
export { normalizeSeverity, resolveTaxonomy } from './shared/taxonomy';
export { quoteShellArg, rerunCommandFor, testTarget, toPosix } from './shared/paths';
export { compactReport, expandReport, MAX_PREVIEW_CHARS } from './shared/compact';
export { buildReport, buildClusters, buildTimeline, enrichTests } from './report';
export { readHistory, writeHistory, mergeHistories, buildTestHistorySignal } from './history';
export { readShardFragments, writeShardFragment, shardFileName } from './shards';
export type { ReadShardOptions, ShardFragment } from './shards';
export { readBlobFragment, readBlobFragments } from './blob';
export type { ReadBlobOptions } from './blob';
export { readEmbeddedPayload, readTemplate, renderHtml, serializeForScript, writeHtml } from './html';
export { buildPrComment } from './outputs/pr-comment';
export { buildSlackPayload } from './outputs/slack';
export type {
  FailureCategory,
  FailureCategoryMeta,
  FormatOptions,
  MarkdownSummaryOptions,
  ProjectStats,
  ResolvedOptions,
  ResultBucket,
  RunStatus,
  SummaryData,
  SummaryReporterOptions,
  TestOutcome,
  TestRecord,
} from './types';
export type { SummaryReport, FailureCluster, HistoryFile, HistoryRun } from './types';
