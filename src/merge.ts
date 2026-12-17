#!/usr/bin/env node
/**
 * `playwright-summary-reporter merge` — merges the inputs written by parallel
 * CI matrix jobs into one unified report.
 *
 * ```bash
 * npx playwright-summary-reporter merge <input-dir> \
 *   [--html playwright-summary.html] \
 *   [--md playwright-summary.md] \
 *   [--history .playwright-history] \
 *   [--title "Nightly Regression"]
 * ```
 *
 * The input directory may hold this reporter's `shard-<n>-of-<m>.json`
 * fragments, Playwright blob reports (`*.zip`), or a mix of both.
 */

import * as fs from 'fs';
import * as path from 'path';

import { formatSummary, formatV3Summary } from './formatter';
import { readTemplate, renderHtml, writeHtml } from './html';
import { mergeHistories, readHistory, writeHistory } from './history';
import { buildPrComment } from './outputs/pr-comment';
import { buildSlackPayload } from './outputs/slack';
import { buildReport, enrichTests } from './report';
import { readShardFragments, type ShardFragment } from './shards';
import { computePassRate, isFailureOutcome } from './shared/metrics';
import type { AttachmentBudget } from './collector';
import type {
  HistoryFile,
  ShardSummary,
  SummaryData,
  SummaryReport,
  TestRecord,
} from './types';
import { compileFailureCategories, DEFAULT_OPTIONS, reviveKnownIssues } from './utils';

/** Parsed CLI arguments. */
export interface MergeOptions {
  shardDir: string;
  html: string | false;
  md: string;
  history: string | false;
  title?: string;
  prComment?: string;
  slack?: string;
}

/** The `--help` text. */
const USAGE = `playwright-summary-reporter merge <input-dir> [options]

  <input-dir> holds the shard fragments this reporter writes
  (shard-<n>-of-<m>.json), Playwright blob reports (*.zip), or both.

Options:
  --html <file>      Path of the merged HTML report (default: playwright-summary.html)
  --no-html          Skip the HTML report
  --md <file>        Path of the merged Markdown summary (default: playwright-summary.md)
  --history <path>   History directory, or a .json file (default: .playwright-history.json)
  --no-history       Skip reading and writing history
  --title <text>     Override the report title
  --pr <file>        Write the PR comment body to <file>
  --slack <file>     Write the Slack Block Kit payload to <file>
  --help             Show this message
`;

/**
 * Parses `process.argv`-style arguments.
 *
 * A leading `merge` token is dropped so the CLI works both as
 * `playwright-summary-reporter merge <dir>` and as the standalone
 * `playwright-summary-merge <dir>` bin. A directory literally named `merge`
 * therefore has to be written `./merge`.
 */
export function parseArgs(argv: string[]): MergeOptions {
  const options: MergeOptions = {
    shardDir: '',
    html: 'playwright-summary.html',
    md: 'playwright-summary.md',
    history: '.playwright-history.json',
  };

  const args = argv[0] === 'merge' ? argv.slice(1) : argv;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];

    switch (arg) {
      case '--help':
      case '-h':
        process.stdout.write(USAGE);
        process.exit(0);
        break;
      case '--html':
        options.html = args[++index] ?? options.html;
        break;
      case '--no-html':
        options.html = false;
        break;
      case '--md':
        options.md = args[++index] ?? options.md;
        break;
      case '--history':
        options.history = args[++index] ?? options.history;
        break;
      case '--no-history':
        options.history = false;
        break;
      case '--title':
        options.title = args[++index];
        break;
      case '--pr':
        options.prComment = args[++index];
        break;
      case '--slack':
        options.slack = args[++index];
        break;
      default:
        if (arg && !arg.startsWith('-') && !options.shardDir) {
          options.shardDir = arg;
        }
        break;
    }
  }

  return options;
}

/** Merges every shard fragment into a single report payload. */
export function mergeFragments(
  fragments: ShardFragment[],
  history: HistoryFile,
  options: MergeOptions,
): SummaryReport {
  const tests: TestRecord[] = [];
  const shards: ShardSummary[] = [];
  const seen = new Set<string>();
  const notRunSeen = new Set<string>();
  const notRunTests: SummaryReport['notRunTests'] = [];
  const globalErrors: string[] = [];

  for (const fragment of fragments) {
    for (const test of fragment.report.tests) {
      // Two shards must never own the same test, but a defensive guard keeps a
      // duplicated upload from double-counting a failure.
      if (seen.has(test.testId)) {
        continue;
      }

      seen.add(test.testId);
      tests.push(test);
    }

    // A shard that was interrupted leaves stranded tests behind. They are
    // unioned here so the merged report still shows them — a run that lost a
    // whole shard must not read as a smaller clean one.
    for (const notRun of fragment.report.notRunTests ?? []) {
      if (notRunSeen.has(notRun.testId)) {
        continue;
      }

      notRunSeen.add(notRun.testId);
      notRunTests.push(notRun);
    }

    for (const error of fragment.report.globalErrors ?? []) {
      if (!globalErrors.includes(error)) {
        globalErrors.push(error);
      }
    }

    shards.push({
      index: fragment.shardIndex,
      total: fragment.shardTotal,
      durationMs: fragment.durationMs,
      passed: fragment.report.stats.passed,
      failed: fragment.report.stats.failed,
      flaky: fragment.report.stats.flaky,
      skipped: fragment.report.stats.skipped,
      totalTests: fragment.report.stats.total,
      meta: {
        ...(fragment.report.context.branch ? { branch: fragment.report.context.branch } : {}),
        ...(fragment.report.context.commit ? { commit: fragment.report.context.commit } : {}),
        ...(fragment.report.context.ci ? { ci: fragment.report.context.ci } : {}),
        workers: fragment.workers,
        startedAt: fragment.startedAt,
      },
    });
  }

  const first = fragments[0];
  const previous = history.runs[history.runs.length - 1];

  // The shards were written with the reporter's own `failureCategories`, so the
  // merge has to recompile them from the fragment. Re-deriving them from the
  // error text instead would re-fingerprint every failure and split one root
  // cause across two clusters.
  const customCategories = compileFailureCategories(
    first?.report.options.failureCategories.map((category) => ({
      name: category.name,
      match: category.pattern,
    })),
  );

  enrichTests(tests, history, previous, customCategories);

  // Only the failure count is needed here; the full bucket breakdown is
  // recomputed from the merged tests by `buildReport`.
  const failed = tests.filter((test) => isFailureOutcome(test.outcome)).length;

  // The merged wall time is the longest shard — the parallel jobs overlapped,
  // so summing them would overstate the run by a factor of the shard count.
  const wallTimeMs = fragments.reduce((longest, fragment) => Math.max(longest, fragment.durationMs), 0);
  const totalCpuMs = tests.reduce((sum, test) => sum + test.totalDurationMs, 0);

  const base = first?.report;

  // Shards are split by project, so no single fragment knows the whole run's
  // project list — shard 1 saw only chromium and shard 2 only firefox. Taking
  // the first fragment's environment verbatim would under-report the merged
  // run's projects and workers, so both are unioned across every fragment.
  const mergedProjects = [
    ...new Set([
      ...fragments.flatMap((fragment) => fragment.report.environment.projects),
      ...tests.map((test) => test.project),
    ]),
  ];
  const mergedWorkers = fragments.reduce((sum, fragment) => sum + fragment.workers, 0);

  const environment = base?.environment
    ? { ...base.environment, projects: mergedProjects, workers: mergedWorkers }
    : {
        node: process.version,
        platform: process.platform,
        osRelease: '',
        playwright: 'unknown',
        workers: mergedWorkers,
        projects: mergedProjects,
      };

  return buildReport({
    title: options.title ?? base?.title ?? 'Playwright Test Summary',
    status: failed > 0 ? 'FAILED' : 'PASSED',
    tests,
    wallTimeMs,
    totalCpuMs,
    history,
    previous,
    runNumber: history.runs.reduce((highest, run) => Math.max(highest, run.runNumber), 0) + 1,
    timestamp: new Date().toISOString(),
    context: {
      ...(base?.context.branch ? { branch: base.context.branch } : {}),
      ...(base?.context.commit ? { commit: base.context.commit } : {}),
      ...(base?.context.shortCommit ? { shortCommit: base.context.shortCommit } : {}),
      ...(base?.context.ci ? { ci: base.context.ci } : {}),
      shards: {
        index: 1,
        total: fragments.length > 0 ? (fragments[0]?.shardTotal ?? fragments.length) : 1,
      },
    },
    environment,
    thresholds: base?.options.qualityGate ?? {
      maxBlockerClusters: 0,
      minPassRate: 90,
    },
    // The fragments were written by the live reporter, which already resolved
    // the option into its normalised form. Reviving them here keeps a pattern
    // match working across the merge instead of only inside one shard.
    knownIssues: reviveKnownIssues(base?.options.knownIssues),
    customCategories,
    options: base?.options ?? DEFAULT_REPORT_OPTIONS,
    shards,
    merged: true,
    globalErrors,
    notRunTests,
  });
}

/** Fallback render options for a merge whose fragments predate them. */
const DEFAULT_REPORT_OPTIONS: SummaryReport['options'] = {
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
};

/**
 * Resolves `--history` into a file path.
 *
 * The v3 CLI documents a *directory* — the history file is
 * `.playwright-history.json` inside it — while a `.json` path keeps working for
 * anyone who configured the pre-v3 form.
 */
export function resolveHistoryPath(history: string | false): string | false {
  if (!history) {
    return false;
  }

  if (/\.json$/i.test(history)) {
    return history;
  }

  return path.join(history, '.playwright-history.json');
}

/**
 * Where blob attachments are extracted, and the budget that governs inlining.
 *
 * Without an HTML report there is nothing for a relative link to resolve
 * against, so nothing is extracted and nothing is inlined.
 */
function buildReadOptions(options: MergeOptions): { assetsDir?: string; budget?: AttachmentBudget } {
  if (!options.html) {
    return {};
  }

  const htmlPath = path.resolve(options.html);
  const htmlDir = path.dirname(htmlPath);
  const assetsDir = path.join(htmlDir, `${path.basename(htmlPath, path.extname(htmlPath))}-assets`);

  return {
    assetsDir,
    budget: {
      perFile: DEFAULT_OPTIONS.maxInlineAttachmentBytes,
      remainingTotal: DEFAULT_OPTIONS.maxTotalInlineBytes,
      htmlDir,
    },
  };
}

/** Builds the v2-shaped summary data for the merged run. */
function toSummaryData(report: SummaryReport): SummaryData {
  return {
    title: report.title,
    status: report.status,
    total: report.stats.total,
    passed: report.stats.passed,
    failed: report.stats.failed,
    flaky: report.stats.flaky,
    skipped: report.stats.skipped,
    timedOut: report.stats.timedOut,
    duration: report.stats.durationMs,
    passRate: report.stats.passRate,
    tests: report.tests,
    projects: report.projects,
  };
}

/** Runs the merge and writes every configured output. */
export function runMerge(argv: string[]): number {
  const options = parseArgs(argv);

  if (!options.shardDir) {
    process.stderr.write(`Missing <input-dir>.\n\n${USAGE}`);

    return 1;
  }

  const fragments = readShardFragments(options.shardDir, buildReadOptions(options));

  if (fragments.length === 0) {
    process.stderr.write(
      `No shard-*.json fragments or *.zip blob reports found in ${path.resolve(options.shardDir)}\n`,
    );

    return 1;
  }

  const historyPath = resolveHistoryPath(options.history);
  const history = readHistory(historyPath);
  const report = mergeFragments(fragments, history, options);

  const markdown = formatSummary(toSummaryData(report));

  try {
    const target = path.resolve(options.md);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, markdown, 'utf8');
    process.stdout.write(`✅ Merged Markdown written to ${target}\n`);
  } catch (error) {
    process.stderr.write(`⚠️  Could not write ${options.md}: ${String(error)}\n`);
  }

  const v3Target = path.resolve(options.md).replace(/\.md$/i, '') + '.v3.md';

  try {
    fs.writeFileSync(v3Target, formatV3Summary(report), 'utf8');
  } catch {
    // Secondary document — never fail the merge over it.
  }

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;

  if (summaryPath) {
    try {
      fs.appendFileSync(summaryPath, markdown, 'utf8');
    } catch {
      // A missing step summary is not a merge failure.
    }
  }

  if (options.html) {
    const template = readTemplate();

    if (!template) {
      process.stderr.write('⚠️  HTML template not found — skipping the merged HTML report.\n');
    } else if (writeHtml(options.html, renderHtml(template, report))) {
      process.stdout.write(`✅ Merged HTML report written to ${path.resolve(options.html)}\n`);
    }
  }

  if (options.prComment) {
    fs.writeFileSync(path.resolve(options.prComment), buildPrComment(report), 'utf8');
  }

  if (options.slack) {
    fs.writeFileSync(
      path.resolve(options.slack),
      `${JSON.stringify(buildSlackPayload(report), null, 2)}\n`,
      'utf8',
    );
  }

  if (historyPath) {
    const merged = mergeHistories([
      history,
      ...fragments.map((fragment) => ({ version: 1 as const, runs: fragment.report.history })),
    ]);

    writeHistory(historyPath, merged);
  }

  process.stdout.write(
    `${report.verdict.verdict} · Quality Gate ${report.qualityGate.passed ? 'PASS' : 'FAIL'} · ` +
      `Readiness Score ${report.readiness.score}/100 · ` +
      `Pass Rate ${computePassRate(report.stats.passed, report.stats.failed, report.stats.flaky, report.stats.skipped).toFixed(1)}% · ` +
      `${fragments.length} shard(s) merged\n`,
  );

  return report.qualityGate.thresholds.failBuildOnBreach && !report.qualityGate.passed ? 1 : 0;
}

/* istanbul ignore next -- CLI entry point */
if (require.main === module) {
  process.exitCode = runMerge(process.argv.slice(2));
}
