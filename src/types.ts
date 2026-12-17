import type { PixelMismatch } from './shared/pixel-diff';

export type { PixelMismatch };

/**
 * Options accepted by the `playwright-summary-reporter` reporter.
 *
 * Every option is optional; defaults are resolved in `resolveOptions()`.
 */
export interface SummaryReporterOptions {
  /** Path of the Markdown file to write. Default: `'playwright-summary.md'`. */
  outputFile?: string;
  /** Heading used at the top of the report. Default: `'Playwright Test Summary'`. */
  title?: string;
  /** Append the report to `GITHUB_STEP_SUMMARY` when the env var is set. Default: `true`. */
  writeToGitHubSummary?: boolean;
  /** Render the "Failed Tests" section. Default: `true`. */
  showFailedTests?: boolean;
  /** Render the "Flaky Tests" section. Default: `true`. */
  showFlakyTests?: boolean;
  /** Number of slowest tests to list; `0` disables the section. Default: `5`. */
  showSlowestTests?: number;
  /** Maximum length of an error message before truncation. Default: `250`. */
  maxErrorLength?: number;
  /** Render the per-project breakdown table. Default: `true`. */
  includeProjectBreakdown?: boolean;
  /** Render the Mermaid pie chart of the result distribution. Default: `true`. */
  includeChart?: boolean;
  /** Render the copy-ready "re-run only failed tests" command block. Default: `true`. */
  includeRerunCommand?: boolean;
  /** Render the collapsible AI debugging prompt accordion. Default: `true`. */
  includeAiPrompt?: boolean;
  /** Wrap long sections in collapsible `<details>` accordions. Default: `false`. */
  collapsibleDetails?: boolean;

  /* ---------------------------------------------------------------- v3 ---- */

  /**
   * Path of the single-file interactive HTML report.
   * `false` disables the HTML output. Default: `'playwright-summary.html'`.
   */
  htmlOutputFile?: string | false;
  /**
   * Path of the persistent run-history file powering the History Diff,
   * regression detection, 7-run sparks and quarantine candidates.
   * `false` disables history. Default: `'.playwright-history.json'`.
   */
  historyFile?: string | false;
  /**
   * Directory to emit `shard-<current>-of-<total>.json` into for CI matrix
   * runs. Falls back to `PLAYWRIGHT_SUMMARY_SHARD_DIR`.
   */
  shardOutputDir?: string;
  /** Directory to read previously emitted shard files from when merging. */
  shardInputDir?: string;
  /** Render the Failure Clusters section. Default: `true`. */
  groupFailuresByError?: boolean;
  /** Render the per-shard summary. Default: `true`. */
  includeShardSummary?: boolean;
  /** Render the severity summary. Default: `true`. */
  includeSeveritySummary?: boolean;
  /** Open the HTML report in a browser after the run. Default: `'never'`. */
  openHtmlReport?: 'never' | 'on-failure' | 'always';
  /** Per-attachment inline cap. Default: 2 MiB. */
  maxInlineAttachmentBytes?: number;
  /** Total inline base64 budget across the whole report. Default: 15 MiB. */
  maxTotalInlineBytes?: number;
  /** Quality-gate thresholds. */
  qualityGate?: {
    /**
     * Maximum tolerated *unmuted blocker root causes*, counted by cluster.
     * Default `0`.
     */
    maxBlockerClusters?: number;
    /** Pre-v3 spelling of `maxBlockerClusters`. Still accepted; the new name wins. */
    maxBlockerFailures?: number;
    minPassRate?: number;
    maxFlakyTests?: number;
    maxFlakyRate?: number;
    /** v3 name for a cap on failed executions. */
    maxFailed?: number;
    /** Pre-v3 name for the same cap. Still accepted. */
    maxFailedTests?: number;
    /** Optional cap on the wall time of the whole run, in milliseconds. */
    maxDurationMs?: number;
    /**
     * Optional severity at which an unmuted root cause fails the gate on its
     * own, regardless of `maxBlockerClusters`.
     */
    failOnBlockerSeverity?: Severity;
    failBuildOnBreach?: boolean;
  };
  /**
   * Extra failure categories matched against the error message before the
   * built-in classifier runs. First match wins.
   */
  failureCategories?: { name: string; match: RegExp | string }[];
  /** Path to write the PR-comment Markdown body. Disabled when unset. */
  prCommentFile?: string;
  /** Path to write the Slack Block Kit JSON payload. Disabled when unset. */
  slackPayloadFile?: string;
  /**
   * Known issues, either keyed by failure fingerprint or as a list that can
   * match on a `pattern` instead. `muted: true` keeps a cluster out of the
   * release verdict and the quality gate while still surfacing it.
   */
  knownIssues?: KnownIssuesInput;
  /** Owner fallback patterns: owner name -> case-insensitive title substrings. */
  owners?: Record<string, string[]>;
  /** Number of runs retained in the history file. Default: `20`. */
  historyLimit?: number;
  /**
   * Directory the run history lives in, used when `historyFile` is not set
   * explicitly. The file is named `.playwright-history.json` inside it.
   */
  historyDir?: string;
  /**
   * Object form of the HTML options. When present it wins over the flat
   * `htmlOutputFile` / `maxInlineAttachmentBytes` / `maxTotalInlineBytes`
   * options, which remain supported for backward compatibility.
   */
  html?: {
    /** Path of the single-file HTML report. `false` disables it. */
    outputFile?: string | false;
    /** Whether to inline attachments as data URLs. Default: `true`. */
    embedAttachments?: boolean;
    /** Per-attachment inline cap, in bytes. Default: 2 MiB. */
    maxEmbedBytes?: number;
    /** Initial theme of the report. Default: `'dark'`. */
    theme?: 'dark' | 'light' | 'auto';
  };
  /** Initial theme of the HTML report. Default: `'dark'`. */
  theme?: 'dark' | 'light' | 'auto';
}

/**
 * Backwards-compatible alias for {@link SummaryReporterOptions}.
 *
 * @deprecated Use {@link SummaryReporterOptions} instead.
 */
export type MarkdownSummaryOptions = SummaryReporterOptions;

/** Fully resolved options — every field has a concrete value. */
export type ResolvedOptions = Omit<
  Required<SummaryReporterOptions>,
  'prCommentFile' | 'slackPayloadFile' | 'qualityGate' | 'historyDir' | 'html' | 'theme' | 'knownIssues'
> & {
  prCommentFile?: string;
  slackPayloadFile?: string;
  /** Resolved gate thresholds — `maxBlockerClusters` and `minPassRate` always set. */
  qualityGate: {
    maxBlockerClusters: number;
    minPassRate: number;
    maxFlakyTests?: number;
    maxFlakyRate?: number;
    /** v3 name for `maxFailedTests`. Only one of the two is ever set. */
    maxFailed?: number;
    maxFailedTests?: number;
    maxDurationMs?: number;
    failOnBlockerSeverity?: Severity;
    failBuildOnBreach?: boolean;
  };
  /** Resolved known issues, normalised to the list form. */
  knownIssues: KnownIssueEntry[];
  /** Resolved history directory, or `''` when none was configured. */
  historyDir: string;
  /** Resolved HTML options. */
  html: {
    outputFile: string | false;
    embedAttachments: boolean;
    maxEmbedBytes: number;
    theme: 'dark' | 'light' | 'auto';
  };
  /** Initial theme of the HTML report. */
  theme: 'dark' | 'light' | 'auto';
};

/** The outcome of a single test, after all retries are accounted for. */
export type TestOutcome = 'passed' | 'failed' | 'flaky' | 'skipped' | 'timedOut' | 'interrupted';

/** Overall status of the test run. */
export type RunStatus = 'PASSED' | 'FAILED' | 'TIMEDOUT' | 'INTERRUPTED';

/**
 * The four mutually exclusive result buckets used for all aggregate maths.
 *
 * `timedOut` is deliberately *not* a bucket of its own — a timeout is a kind of
 * failure. This guarantees the invariant:
 *
 * ```text
 * total === passed + failed + flaky + skipped
 * ```
 *
 * where `failed` already includes every timed-out test.
 */
export type ResultBucket = 'passed' | 'failed' | 'flaky' | 'skipped';

/** Per-project aggregate counts. */
export interface ProjectStats {
  project: string;
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  duration: number;
}

/**
 * A deterministic classification of *why* a test failed, derived from its
 * error message. Used for the badge column in the Failed Tests table.
 */
export type FailureCategory = 'assertion' | 'timeout' | 'locator' | 'runtime';

/** The visual badge + label for each failure category. */
export interface FailureCategoryMeta {
  /** Stable machine-readable identifier. */
  id: FailureCategory;
  /** Emoji badge rendered in the table cell. */
  badge: string;
  /** Human readable label, e.g. `'Assertion'`. */
  label: string;
}

/**
 * One known issue, as declared in the `knownIssues` option.
 *
 * A cluster is matched by `fingerprint` when one is given, and otherwise by
 * `pattern` against the cluster's signature and its raw error. `pattern` is what
 * lets a team declare a known issue *before* the fingerprint exists — the
 * fingerprint is a hash of the normalised error, which nobody can predict.
 */
export interface KnownIssueEntry {
  /** Exact `FP-XXXX` fingerprint to match. Wins over `pattern`. */
  fingerprint?: string;
  /** Pattern matched against the cluster signature and its raw error. */
  pattern?: RegExp | string;
  issueId?: string;
  issueUrl?: string;
  /** Human readable summary, shown beside the fingerprint. */
  title?: string;
  /** Keeps the cluster out of the release verdict, the gate and the readiness score. */
  muted?: boolean;
  owner?: string;
}

/**
 * The `knownIssues` option.
 *
 * The record form is keyed by fingerprint and predates pattern matching; it is
 * still supported so an existing v2.1.2 configuration keeps working unchanged.
 */
export type KnownIssuesInput = Record<string, KnownIssueEntry> | KnownIssueEntry[];

/**
 * A known issue as it survives `JSON.stringify`.
 *
 * A `RegExp` serialises to `{}`, so a shard fragment has to carry the pattern's
 * `source` and `flags` rather than the compiled object. The merge recompiles it
 * with `normalizeKnownIssues`, which is the same path a live reporter takes.
 */
export type SerializedKnownIssue = Omit<KnownIssueEntry, 'pattern'> & {
  pattern?: { source: string; flags: string };
};

/** How seriously a failure should be treated. */
export type Severity = 'blocker' | 'critical' | 'normal' | 'minor' | 'trivial';

/** The native Playwright taxonomy resolved for a test. */
export interface TestTaxonomy {
  epic: string;
  feature: string;
  story: string;
  severity: Severity;
  owner: string;
  issue?: string;
  /** Annotation of type `known-issue`, when present. */
  knownIssue?: string;
}

/** One step inside a test attempt. */
export interface TestStep {
  title: string;
  category: string;
  durationMs: number;
  /** Milliseconds from the start of the attempt. */
  offsetMs: number;
  status: 'passed' | 'failed' | 'skipped' | 'timedOut';
  error?: string;
  /** Nesting depth, `0` for a top-level step. */
  depth: number;
  steps: TestStep[];
}

/** Source lines around an error location. */
export interface SourceSnippet {
  file: string;
  /** The line the error points at. */
  line: number;
  lines: { number: number; text: string; isError: boolean }[];
}

/**
 * A single recorded test result.
 *
 * The first eight fields are the v2 shape and are always present. Everything
 * after them is v3 enrichment collected from the real Playwright result.
 */
export interface TestRecord {
  title: string;
  project: string;
  file: string;
  line: number;
  duration: number;
  retries: number;
  outcome: TestOutcome;
  error?: string;
  /** Deterministically derived failure classification. Only set for failures. */
  category?: FailureCategory;

  /* ---------------------------------------------------------------- v3 ---- */

  /** Stable identity used for history diffing. */
  testId: string;
  /** Project-qualified title, unique within a run. */
  fullTitle: string;
  /**
   * Zero-based worker **slot** this test ran in — Playwright's
   * `parallelIndex`, not its `workerIndex`.
   *
   * The slot is what identifies a Gantt lane: it is bounded by `workers` and
   * reused when a slot's process is replaced. `workerIndex` counts every worker
   * process ever created, so a run that restarted its workers would otherwise
   * draw one lane per restart and report a parallelism the run never had.
   */
  workerIndex: number;
  /**
   * The worker process that ran this test — Playwright's `workerIndex`.
   *
   * Kept because it is the only way to tell that one slot ran several worker
   * lifetimes: two tests sharing a slot with different process indices are a
   * restarted worker, which is one lane, not two.
   */
  workerProcessIndex?: number;
  /** `Date.now()` when the first attempt started. */
  startTime: number;
  /** Milliseconds from the start of the run to this test's first attempt. */
  startTimeOffsetMs?: number;
  /** Wall-clock duration of every attempt, summed. */
  totalDurationMs: number;
  /** Per-attempt detail, oldest first. */
  attempts: TestAttempt[];
  /** Raw error stack, ANSI-stripped and redacted. */
  errorStack?: string;
  /**
   * Every error Playwright raised for this test, not just the first.
   *
   * A test can fail twice in one run — a `beforeEach` hook and the body, or a
   * soft assertion that collected several problems — and showing only
   * `result.error` hides the second half of the diagnosis.
   */
  errors?: TestErrorDetail[];
  /** 1-based shard index this test ran in. Only set on a sharded run. */
  shardIndex?: number;
  /** How many shards the run was split into. Only set on a sharded run. */
  shardTotal?: number;
  /** CI runner the shard executed on, when it could be resolved. */
  runner?: string;
  /** Column of the test declaration, beside `line`. */
  column?: number;
  /** The `expected` half of an assertion diff, when parseable. */
  errorExpected?: string;
  /** The `received` half of an assertion diff, when parseable. */
  errorReceived?: string;
  /** ±3 source lines around `error.location`. */
  snippet?: SourceSnippet;
  /** Console output captured from the final attempt, redacted. */
  stdout: string;
  stderr: string;
  /** Attachments, inlined up to the configured byte budgets. */
  attachments: Attachment[];
  /** Expected/actual/diff triple, when the test attached one. */
  visualDiff?: { expected?: Attachment; actual?: Attachment; diff?: Attachment };
  /**
   * The pixel mismatch `toHaveScreenshot` reported, parsed once at collection.
   *
   * Every surface — the drawer, the attachments tab, the cluster card and the
   * Markdown — renders this value through `formatPixelMismatch`, so a reviewer
   * comparing the cluster table to the drawer is reading one number rather than
   * two regexes' opinions of one.
   */
  pixelMismatch?: PixelMismatch;
  /** Network requests observed during the test. */
  network: NetworkEntry[];
  /** Playwright tags (`@smoke`, `@severity:blocker`, …). */
  tags: string[];
  /** User annotations (`test.info().annotations`). */
  annotations: { type: string; description?: string }[];
  /** Native taxonomy resolved from tags + annotations. */
  taxonomy: TestTaxonomy;
  /** Derived severity — a shortcut for `taxonomy.severity`. */
  severity: Severity;
  /** Owner — a shortcut for `taxonomy.owner`. */
  owner: string;
  /** `FP-XXXX` root-cause fingerprint. Only set for failures. */
  fingerprint?: string;
  /** The category name that fed the fingerprint (built-in or custom). */
  categoryName?: string;
  /** Copy-ready `npx playwright test <file>:<line> --project=<p>` command. */
  rerunCommand: string;
  /** Per-test history signal derived from `.playwright-history.json`. */
  history?: TestHistorySignal;
  /**
   * True when this record's detail was dropped by the payload compactor.
   *
   * The compactor removes steps, console output, network and attachments from a
   * test that passed or was skipped, because nothing in triage can reach them.
   * Without this marker the drawer would read an empty array as "this test
   * attached no files" — a claim about the run that is simply false. The marker
   * is what lets the UI say "not carried in this report" instead.
   */
  detailTrimmed?: boolean;
}

/** One error Playwright reported for a test, normalised for display. */
export interface TestErrorDetail {
  /** ANSI-stripped, redacted and whitespace-collapsed message. */
  message: string;
  /** ANSI-stripped and redacted stack, when Playwright supplied one. */
  stack?: string;
  /** The `expected` half of an assertion diff, when parseable. */
  expected?: string;
  /** The `received` half of an assertion diff, when parseable. */
  received?: string;
  /** Where the error points, when Playwright supplied a location. */
  location?: { file: string; line: number; column?: number };
  /** ±3 source lines around `location`. */
  snippet?: SourceSnippet;
}

/** One execution attempt of a test. */
export interface TestAttempt {
  retry: number;
  status: string;
  durationMs: number;
  startTime: number;
  error?: string;
  /** Every error this attempt produced, oldest first. */
  errors?: TestErrorDetail[];
  steps: TestStep[];
  /** Attachments produced by this attempt only. */
  attachments: Attachment[];
}

/** A file attached to a test result. */
export interface Attachment {
  name: string;
  contentType: string;
  /** `omitted` when over the inline budget, `absent` when unreadable. */
  kind: 'text' | 'image' | 'video' | 'trace' | 'binary' | 'omitted' | 'absent';
  /** Bytes on disk, when known. */
  sizeBytes?: number;
  /**
   * UTF-8 preview for text, a data URL for an inlined image, video or trace.
   *
   * Redacted, and capped by the wire format with an explicit `truncated` marker
   * so a cut log is never mistaken for a complete one.
   */
  preview?: string;
  /** POSIX path relative to the HTML output directory. */
  path?: string;
  /** Human readable size label, e.g. `1.4 MB`. */
  sizeLabel: string;
  /** Why the content is missing. */
  note?: string;
  /** True when `preview` was cut at the wire-format text cap. */
  truncated?: boolean;
  /**
   * The attempt whose steps order a video's chapters.
   *
   * A video is a recording of one attempt, so its chapters are that attempt's
   * steps and nobody else's. Storing the index rather than a copy of the step
   * tree keeps the wire format from carrying the same steps twice, and keeps
   * the viewer reading one source of truth.
   */
  attemptIndex?: number;
}

/**
 * The report as it travels inside the HTML file.
 *
 * A 10,000-test run is 21MB of JSON, which is a file nobody opens. The wire
 * format is therefore a lossy *transport* of {@link SummaryReport}, never a
 * second source of truth: everything dropped here is either recomputed from
 * what survives or is detail no reader can reach on a passing test. The viewer
 * expands it back into a `SummaryReport` before anything renders, so no
 * component ever sees this shape.
 */
export interface WireReport extends Omit<SummaryReport, 'tests' | 'diff' | 'clusters' | 'timeline'> {
  /** Marks the payload as compacted. Absent on a plain v3 payload. */
  compact: 1;
  /** Every distinct attachment, referenced by index from every attempt. */
  attachments: Attachment[];
  tests: WireTestRecord[];
  diff: Omit<HistoryDiff, 'newFailures' | 'stillFailing' | 'newlyFixed' | 'slower'> & {
    newFailures: string[];
    stillFailing: string[];
    newlyFixed: string[];
    slower: string[];
  };
  clusters: Omit<FailureCluster, 'titles'>[];
  timeline: WireTimelineLane[];
}

/**
 * A test record on the wire.
 *
 * `fullTitle` and `rerunCommand` are omitted because both are pure functions of
 * `project`, `title`, `file` and `line`, which survive. The viewer rebuilds
 * them through the same helpers the reporter used, so there is no second
 * definition to drift and no transport cost — they were 657KB of a 10,000-test
 * payload.
 */
export type WireTestRecord = Omit<
  TestRecord,
  'attachments' | 'attempts' | 'fullTitle' | 'rerunCommand'
> & {
  /** Indices into {@link WireReport.attachments}. */
  attachments: number[];
  attempts: (Omit<TestAttempt, 'attachments'> & { attachments: number[] })[];
};

/** A timeline lane whose test segments carry no duplicated title. */
export interface WireTimelineLane extends Omit<TimelineLane, 'segments'> {
  segments: TimelineSegment[];
}

/** A network request recorded for a test. */
export interface NetworkEntry {
  method: string;
  url: string;
  status?: number;
  durationMs?: number;
  failure?: string;
}

/** The compact per-test outcome stored in history. */
export type HistoryOutcome = 'passed' | 'failed' | 'flaky' | 'skipped';

/** A single test's entry in the persistent history file. */
export interface HistoryTestEntry {
  outcome: HistoryOutcome;
  durationMs: number;
  fingerprint?: string;
}

/** One historical run. */
export interface HistoryRun {
  /** Monotonic run number within this history file. */
  runNumber: number;
  /** ISO timestamp of the run. */
  timestamp: string;
  branch?: string;
  commit?: string;
  /** Pass rate as an unrounded float, so deltas can be computed honestly. */
  passRate: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  total: number;
  durationMs: number;
  tests: Record<string, HistoryTestEntry>;
}

/** The persistent history file shape. */
export interface HistoryFile {
  version: 1;
  runs: HistoryRun[];
}

/** How a test's status changed relative to the previous run. */
export type RegressionStatus = 'new-failure' | 'known-failure' | 'newly-fixed' | 'stable';

/** Everything the reporter derives about one test from the history file. */
export interface TestHistorySignal {
  testId: string;
  /** Outcomes of the last 7 runs, oldest first. */
  last7Outcomes: HistoryOutcome[];
  /** The last 10 runs, oldest first. */
  last10Runs: { runNumber: number; outcome: HistoryOutcome; durationMs: number }[];
  /** Median duration across the last 5 runs. `0` when unknown. */
  medianDurationMs: number;
  regressionStatus: RegressionStatus;
  /** The first run number in which this test failed. */
  firstFailingRun?: number;
  /** Percentage change against the 5-run median. */
  durationDeltaPct: number;
  /** True when `durationDeltaPct >= 20` and the absolute delta is `>= 1000ms`. */
  isSlower: boolean;
  /** How many of the last 7 runs this test was flaky in. */
  flakyRuns: number;
}

/** A cluster of failures sharing one root-cause fingerprint. */
export interface FailureCluster {
  fingerprint: string;
  category: string;
  /** Normalised error message — the cluster's canonical signature. */
  signature: string;
  /** A representative raw error, redacted. */
  sampleError: string;
  count: number;
  /** Test ids in this cluster. */
  tests: string[];
  /** Human readable test titles. */
  titles: string[];
  projects: string[];
  files: string[];
  severity: Severity;
  owner: string;
  knownIssue?: ClusterKnownIssue;
  /** True when no previous run contained this fingerprint. */
  isNew: boolean;
  /** The first run number this fingerprint was seen in. */
  firstSeenRun?: number;
  /** Exact per-project rerun command for every test in the cluster. */
  rerunCommand: string;
  /**
   * The pixel mismatch behind a visual root cause, taken from the same member
   * whose error is the cluster's sample — so the number on the card is the
   * number beside the error it is displayed with.
   *
   * `undefined` for a cluster that is not a visual regression, and for a visual
   * cluster whose members disagreed: a root cause that produced two different
   * pixel counts is two regressions wearing one fingerprint, and averaging them
   * would print a count no test ever reported.
   */
  pixelMismatch?: PixelMismatch;
  /** True when the members disagreed on the pixel count, so the card can say so. */
  pixelMismatchVaries?: boolean;
  /** Stable deep link into the HTML report. */
  deepLink: string;
}

/** A single bar inside a worker lane. */
export interface TimelineSegment {
  kind: 'test' | 'setup-teardown' | 'idle';
  testId?: string;
  label: string;
  startOffsetMs: number;
  durationMs: number;
  outcome?: TestOutcome;
}

/** One worker's lane in the Worker Timeline Gantt. */
export interface TimelineLane {
  /**
   * The worker **slot** this lane is — `result.parallelIndex`, not
   * `result.workerIndex`.
   *
   * Playwright's `workerIndex` is a process counter that increments for every
   * worker process ever created, so a two-worker run that restarted its workers
   * twelve times reports fourteen distinct indices and would draw fourteen
   * lanes for two workers. `parallelIndex` is the slot in the pool: it is
   * bounded by `workers`, reused when a slot's process is replaced, and
   * guaranteed unique among workers running at the same time. It is the only
   * field that identifies a lane.
   */
  workerIndex: number;
  /** 1-based shard this lane ran in. */
  shardIndex: number;
  /**
   * How many worker processes this slot ran over the run.
   *
   * `1` for a slot whose process was never replaced. A higher count means the
   * lane is several worker lifetimes drawn on one row — a restarted worker, not
   * a second lane.
   */
  restarts: number;
  /** Milliseconds from the start of the run. */
  startOffsetMs: number;
  durationMs: number;
  testsMs: number;
  /** Hatched segment: worker boot + teardown, capped so it never dominates a lane. */
  setupTeardownMs: number;
  /** Unaccounted time between tests and at the tail of the lane. */
  idleMs: number;
  segments: TimelineSegment[];
}

/** One CI shard of a matrix run. */
export interface ShardSummary {
  index: number;
  total: number;
  durationMs: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  totalTests: number;
  /** Raw metadata surfaced in the Raw Shard Metadata table. */
  meta: {
    branch?: string;
    commit?: string;
    ci?: string;
    /** The CI runner the shard executed on, e.g. `GitHub Actions`. */
    runner?: string;
    workers: number;
    startedAt: string;
  };
}

/** Per-epic health. */
export interface EpicHealth {
  name: string;
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  /** Unrounded pass rate, formatted to one decimal at the edge. */
  passRate: number;
  features: FeatureHealth[];
}

/** Per-feature health, nested under an epic. */
export interface FeatureHealth {
  name: string;
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  passRate: number;
  stories: StoryHealth[];
}

/** Per-story health, nested under a feature. */
export interface StoryHealth {
  name: string;
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  passRate: number;
}

/** Per-severity risk card. */
export interface SeverityRisk {
  severity: Severity;
  total: number;
  failed: number;
  flaky: number;
  /** Unmuted failures at this severity. */
  open: number;
}

/** Per-owner workload. */
export interface OwnerLoad {
  owner: string;
  total: number;
  failed: number;
  flaky: number;
  /** Unmuted clusters attributed to this owner. */
  openClusters: number;
  blockers: number;
}

/** A test that should probably be quarantined. */
export interface QuarantineCandidate {
  testId: string;
  title: string;
  project: string;
  file: string;
  line: number;
  /** How many of the last 7 runs this test was flaky in. */
  flakyRuns: number;
  /** How many runs the window contained. */
  windowRuns: number;
  /** Copy-ready `test.fixme(...)` snippet. */
  fixmeSnippet: string;
}

/** The History Diff section. */
export interface HistoryDiff {
  /** Whether a previous run was available to diff against. */
  available: boolean;
  previousRunNumber?: number;
  previousPassRate?: number;
  /** Unrounded `current - previous`, in percentage points. */
  passRateDelta?: number;
  newFailures: TestRecord[];
  stillFailing: TestRecord[];
  newlyFixed: TestRecord[];
  slower: TestRecord[];
  /** Present only when flaky tests grew — always a delta, never an absolute. */
  flakier?: { delta: number; previous: number; current: number; previousRunNumber: number };
}

/** Where the run happened. */
export interface RunContext {
  runNumber: number;
  branch?: string;
  commit?: string;
  /** Short commit, for the copyable chip. */
  shortCommit?: string;
  ci?: string;
  shards: { index: number; total: number };
  timestamp: string;
  /** Whether the run was merged from parallel CI shards. */
  merged: boolean;
}

/** Environment metadata shown in the report header. */
export interface RunEnvironment {
  node: string;
  platform: string;
  osRelease: string;
  playwright: string;
  ci?: string;
  baseUrl?: string;
  workers: number;
  projects: string[];
}

/** The complete payload handed to the HTML viewer. */
export interface SummaryReport {
  /** Schema version of this payload. */
  version: 3;
  title: string;
  status: RunStatus;
  stats: {
    total: number;
    passed: number;
    failed: number;
    flaky: number;
    skipped: number;
    timedOut: number;
    /** Sub-count of `failed`: tests Playwright interrupted mid-flight. */
    interrupted: number;
    /**
     * Tests Playwright planned to run but never produced a result for — an
     * interrupted run, or a `maxFailures` bail-out. Shown, never silently
     * dropped, and never part of the pass-rate denominator.
     */
    notRun: number;
    /** Unrounded pass rate. */
    passRate: number;
    /** Unrounded flaky rate, in percent. */
    flakyRatePct: number;
    /**
     * Wall time of the run, clamped so it is never shorter than the slowest
     * shard. Every surface renders this value — there is deliberately no
     * second, unclamped duration for a reader to trip over.
     */
    durationMs: number;
    /** Alias of {@link durationMs}, kept for payload compatibility. */
    wallTimeMs: number;
    /** Sum of every attempt's duration — the CPU time the shards bought. */
    totalCpuMs: number;
    /** 95th-percentile test duration, in milliseconds. `0` when unknown. */
    p95DurationMs: number;
  };
  tests: TestRecord[];
  projects: ProjectStats[];
  clusters: FailureCluster[];
  verdict: ReleaseVerdictData;
  readiness: ReadinessScoreData;
  qualityGate: QualityGateData;
  diff: HistoryDiff;
  quarantine: QuarantineCandidate[];
  timeline: TimelineLane[];
  shards: ShardSummary[];
  epics: EpicHealth[];
  severities: SeverityRisk[];
  owners: OwnerLoad[];
  /** Errors Playwright raised outside any test (`onError`), redacted. */
  globalErrors: string[];
  /** Tests that were planned but never ran, so they can be listed. */
  notRunTests: NotRunTest[];
  context: RunContext;
  environment: RunEnvironment;
  /** Retained history runs, oldest first. */
  history: HistoryRun[];
  options: {
    showFailedTests: boolean;
    showFlakyTests: boolean;
    showSlowestTests: number;
    includeProjectBreakdown: boolean;
    includeShardSummary: boolean;
    includeSeveritySummary: boolean;
    groupFailuresByError: boolean;
    includeAiPrompt: boolean;
    includeRerunCommand: boolean;
    includeChart: boolean;
    collapsibleDetails: boolean;
    qualityGate: QualityGateThresholdsData;
    failureCategories: { name: string; pattern: string }[];
    /** The resolved known issues, so a merged shard can re-apply them. */
    knownIssues: SerializedKnownIssue[];
    theme: 'dark' | 'light' | 'auto';
  };
}

/** A test Playwright planned to run but never produced a result for. */
export interface NotRunTest {
  testId: string;
  title: string;
  project: string;
  file: string;
  line: number;
  /**
   * Whether the test reached a worker before the run stopped.
   *
   * The two cases need different triage. An `interrupted` test was executing
   * when the run died, so re-running it alone usually reproduces the failure. A
   * test that never started was simply never reached, so re-running it proves
   * nothing about why the run stopped.
   */
  interrupted: boolean;
  /** Copy-ready rerun command for this single test. */
  rerunCommand: string;
}

/** Serialisable verdict shape. */
export interface ReleaseVerdictData {
  verdict: 'SHIP IT' | 'HOLD RELEASE';
  isReleaseSafe: boolean;
  headline: string;
  subline?: string;
  unmutedClusters: number;
  mutedClusters: number;
}

/** Serialisable readiness shape. */
export interface ReadinessScoreData {
  score: number;
  grade: 'Ready' | 'Caution' | 'Hold';
  factors: { id: string; label: string; impact: number; detail: string }[];
}

/** Serialisable quality-gate shape. */
export interface QualityGateData {
  passed: boolean;
  checks: { id: string; label: string; passed: boolean; expectation: string; actual: string }[];
  thresholds: QualityGateThresholdsData;
}

/** Serialisable gate thresholds. */
export interface QualityGateThresholdsData {
  /** Maximum tolerated unmuted blocker root causes, counted by cluster. */
  maxBlockerClusters: number;
  /** Pre-v3 spelling of `maxBlockerClusters`. Kept so an old payload still loads. */
  maxBlockerFailures?: number;
  minPassRate: number;
  maxFlakyTests?: number;
  maxFlakyRate?: number;
  /** v3 name for `maxFailedTests`. `maxFailedTests` wins when both are set. */
  maxFailed?: number;
  maxFailedTests?: number;
  maxDurationMs?: number;
  failOnBlockerSeverity?: Severity;
  failBuildOnBreach?: boolean;
}

/** The resolved known-issue shape carried on a cluster. */
export interface ClusterKnownIssue {
  issueId?: string;
  issueUrl?: string;
  title?: string;
  muted?: boolean;
  owner?: string;
}

/** Everything the v2 Markdown formatter needs to render a report. */
export interface SummaryData {
  title: string;
  status: RunStatus;
  /** Total tests executed. Always equals `passed + failed + flaky + skipped`. */
  total: number;
  passed: number;
  /** Failed tests, *including* every timed-out test. */
  failed: number;
  flaky: number;
  skipped: number;
  /**
   * How many of the `failed` tests were timeouts. This is a sub-count of
   * `failed`, never an additional bucket.
   */
  timedOut: number;
  duration: number;
  passRate: number;
  tests: TestRecord[];
  projects: ProjectStats[];
}

/** The subset of reporter options that influence rendering. */
export interface FormatOptions {
  showSlowestTests?: number;
  includeProjectBreakdown?: boolean;
  showFailedTests?: boolean;
  showFlakyTests?: boolean;
  includeChart?: boolean;
  includeRerunCommand?: boolean;
  includeAiPrompt?: boolean;
  collapsibleDetails?: boolean;
}
