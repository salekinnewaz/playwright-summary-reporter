import type {
  FailureCategory,
  FailureCategoryMeta,
  KnownIssueEntry,
  KnownIssuesInput,
  ResolvedOptions,
  SerializedKnownIssue,
  SummaryReporterOptions,
  TestOutcome,
} from './types';
import { formatDuration, isFailureOutcome } from './shared/metrics';

/**
 * Matches ANSI escape sequences (SGR colours, cursor movement, OSC sequences…)
 * so they can be stripped from captured Playwright output.
 *
 * The introducers are written as unicode escapes rather than literal control
 * characters so the source file stays printable ASCII — a literal ESC in a
 * regex is invisible in review and easy to lose in an edit.
 */
// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /[\u001b\u009b][[\]()#;?]*(?:\d{1,4}(?:;\d{0,4})*)?[\dA-PR-TZcf-ntqry=><~]/g;

/** Removes ANSI colour/escape codes from a string. */
export function stripAnsi(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(ANSI_PATTERN, '');
}

/**
 * How many characters of a run-level error (`onError`) are retained.
 *
 * Shared so the blob importer truncates a run-level error exactly the way the
 * live reporter does.
 */
export const MAX_GLOBAL_ERROR_LENGTH = 4_000;

/**
 * Escapes characters that would break a GitHub-Flavored Markdown table cell.
 * Pipes are the important one; backslashes are escaped first so we do not
 * double-escape our own escape characters.
 */
export function escapeMarkdown(input: string): string {
  return input.replace(/\\/g, '\\\\').replace(/\|/g, '\\|');
}

/**
 * Collapses all whitespace (including newlines) into single spaces so an error
 * message stays on one line inside a table cell.
 */
export function collapseWhitespace(input: string): string {
  return input.replace(/\s+/g, ' ').trim();
}

/**
 * Cleans a raw error message: strips ANSI codes, collapses whitespace and
 * truncates to `maxLength` characters.
 *
 * Markdown pipe escaping is deliberately *not* applied here — the formatter
 * escapes pipes when it renders a table cell, so escaping here too would
 * produce a double backslash in the output.
 */
export function cleanErrorMessage(raw: string, maxLength: number): string {
  const cleaned = collapseWhitespace(stripAnsi(raw));

  if (maxLength <= 0 || cleaned.length <= maxLength) {
    return cleaned;
  }

  const truncated = cleaned.slice(0, maxLength);
  // Prefer cutting at the last word boundary so we don't cut mid-word.
  const lastSpace = truncated.lastIndexOf(' ');
  const body = lastSpace > maxLength * 0.6 ? truncated.slice(0, lastSpace) : truncated;

  return `${body.trimEnd()}…`;
}

/**
 * Formats a duration in milliseconds as a human readable string.
 *
 * Re-exported from the shared metrics module so the Node reporter and the
 * browser viewer can never drift apart.
 */
export { formatDuration };

/**
 * Formats a pass rate percentage, e.g. `92.5%`.
 *
 * @deprecated v2 formatting. v3 surfaces render one decimal unconditionally —
 * use `formatPassRate1` from `./shared/metrics`.
 */
export function formatPassRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) {
    return '0%';
  }

  const rounded = Math.round(rate * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}

/**
 * Visual metadata for each deterministic failure classification.
 *
 * The order here is the order in which the classifier tests its patterns, so
 * the most specific signal (a timeout) always wins over a generic one.
 */
export const FAILURE_CATEGORIES: Record<FailureCategory, FailureCategoryMeta> = {
  timeout: { id: 'timeout', badge: '⏱️', label: 'Timeout' },
  locator: { id: 'locator', badge: '🔍', label: 'Locator' },
  assertion: { id: 'assertion', badge: '🎯', label: 'Assertion' },
  runtime: { id: 'runtime', badge: '💥', label: 'Runtime' },
};

/** A user supplied failure category, compiled to a matcher. */
export interface CustomFailureCategory {
  name: string;
  match: RegExp;
}

/** Compiles `failureCategories` option entries into testable matchers. */
export function compileFailureCategories(
  categories: { name: string; match: RegExp | string }[] | undefined,
): CustomFailureCategory[] {
  if (!categories || categories.length === 0) {
    return [];
  }

  return categories.map((category) => ({
    name: category.name,
    match: typeof category.match === 'string' ? new RegExp(category.match, 'i') : category.match,
  }));
}

/**
 * Deterministically classifies *why* a test failed from its error message.
 *
 * The classification is purely a function of the message text, so the same
 * failure always produces the same badge. Timeouts are recognised first,
 * because a timeout message usually also contains assertion-like wording.
 *
 * User supplied `custom` categories are tested before the built-ins so a team
 * can override the classifier for their own error shapes.
 */
export function classifyFailure(
  error: string | undefined,
  outcome: TestOutcome,
  custom: CustomFailureCategory[] = [],
): FailureCategory {
  if (!isFailureOutcome(outcome)) {
    return 'runtime';
  }

  const message = (error ?? '').toLowerCase();

  if (message.length === 0) {
    return 'runtime';
  }

  for (const category of custom) {
    if (category.match.test(error ?? '')) {
      // Custom categories collapse onto the closest built-in bucket so the
      // badge vocabulary stays stable, while `failureCategoryName` keeps the
      // user's own label for clustering.
      return 'runtime';
    }
  }

  // Timeouts: Playwright's own wording plus the generic variants.
  if (
    outcome === 'timedOut' ||
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('exceeded') ||
    message.includes('test timeout')
  ) {
    return 'timeout';
  }

  // Locator problems: element not found / not visible / strict mode.
  if (
    message.includes('locator') ||
    message.includes('element is not') ||
    message.includes('not visible') ||
    message.includes('waiting for') ||
    message.includes('strict mode violation') ||
    message.includes('resolved to')
  ) {
    return 'locator';
  }

  // Assertion failures: the expectation itself did not hold.
  if (
    message.includes('expect(') ||
    message.includes('expected') ||
    message.includes('received') ||
    message.includes('assertionerror') ||
    message.includes('tobe') ||
    message.includes('toequal')
  ) {
    return 'assertion';
  }

  return 'runtime';
}

/**
 * The user facing category *name* for a failure — the first matching custom
 * category, otherwise the built-in one. This is the string that feeds the
 * `FP-XXXX` fingerprint, so custom categories get their own clusters.
 */
export function failureCategoryName(
  error: string | undefined,
  outcome: TestOutcome,
  custom: CustomFailureCategory[] = [],
): string {
  if (isFailureOutcome(outcome)) {
    for (const category of custom) {
      if (category.match.test(error ?? '')) {
        return category.name;
      }
    }
  }

  return classifyFailure(error, outcome);
}

/** The badge + label pair for a failure category. */
export function failureCategoryMeta(category: FailureCategory): FailureCategoryMeta {
  return FAILURE_CATEGORIES[category];
}

/**
 * Builds a proportional Unicode health bar from the result distribution.
 *
 * The bar is always exactly `segments` characters wide so that two bars are
 * directly comparable. Segments are allocated by largest-remainder rounding
 * so the counts always sum back to the total.
 */
export function buildHealthBar(
  counts: { passed: number; failed: number; flaky: number; skipped: number },
  segments = 12,
): string {
  const total = counts.passed + counts.failed + counts.flaky + counts.skipped;

  if (total <= 0 || segments <= 0) {
    return '⬜'.repeat(Math.max(0, segments));
  }

  const weighted = [
    { char: '🟩', value: counts.passed },
    { char: '🟥', value: counts.failed },
    { char: '🟨', value: counts.flaky },
    { char: '⬜', value: counts.skipped },
  ];

  const exact = weighted.map((entry) => (entry.value / total) * segments);
  const allocated = exact.map((value) => Math.floor(value));
  let remainder = segments - allocated.reduce((sum, value) => sum + value, 0);

  // Hand out the leftover segments to the largest fractional parts first.
  const order = exact
    .map((value, index) => ({ index, fraction: value - Math.floor(value) }))
    .sort((a, b) => b.fraction - a.fraction);

  for (let i = 0; remainder > 0 && order.length > 0; i += 1) {
    const entry = order[i % order.length];

    if (!entry) {
      break;
    }

    allocated[entry.index] = (allocated[entry.index] ?? 0) + 1;
    remainder -= 1;
  }

  let bar = '';

  weighted.forEach((entry, index) => {
    bar += entry.char.repeat(allocated[index] ?? 0);
  });

  return bar;
}

/**
 * Builds a relative 10-segment duration bar for the Slowest Tests table.
 *
 * `max` is the longest duration in the set, so the slowest test always renders
 * a full bar and relative speed is immediately readable.
 */
export function buildDurationBar(duration: number, max: number, segments = 10): string {
  if (segments <= 0) {
    return '';
  }

  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(max) || max <= 0) {
    return '░'.repeat(segments);
  }

  const filled = Math.max(1, Math.round((duration / max) * segments));
  const clamped = Math.min(segments, filled);

  return '█'.repeat(clamped) + '░'.repeat(segments - clamped);
}

/** Default values for every reporter option. */
export const DEFAULT_OPTIONS: ResolvedOptions = {
  outputFile: 'playwright-summary.md',
  title: 'Playwright Test Summary',
  writeToGitHubSummary: true,
  showFailedTests: true,
  showFlakyTests: true,
  showSlowestTests: 5,
  maxErrorLength: 250,
  includeProjectBreakdown: true,
  includeChart: true,
  includeRerunCommand: true,
  includeAiPrompt: true,
  collapsibleDetails: false,

  htmlOutputFile: 'playwright-summary.html',
  historyFile: '.playwright-history.json',
  shardOutputDir: '',
  shardInputDir: '',
  groupFailuresByError: true,
  includeShardSummary: true,
  includeSeveritySummary: true,
  openHtmlReport: 'never',
  maxInlineAttachmentBytes: 2 * 1024 * 1024,
  maxTotalInlineBytes: 15 * 1024 * 1024,
  qualityGate: { maxBlockerClusters: 0, minPassRate: 90, failBuildOnBreach: false },
  failureCategories: [],
  knownIssues: [],
  owners: {},
  historyLimit: 20,
  historyDir: '',
  html: {
    outputFile: 'playwright-summary.html',
    embedAttachments: true,
    maxEmbedBytes: 2 * 1024 * 1024,
    theme: 'dark',
  },
  theme: 'dark',
};

/** The prefix every validation error carries, so a failure is attributable. */
const OPTION_ERROR_PREFIX = '[playwright-summary-reporter] Invalid option';

/** Throws a namespaced, actionable option error. */
function optionError(name: string, expectation: string, received: unknown): never {
  throw new Error(
    `${OPTION_ERROR_PREFIX} \`${name}\`: expected ${expectation}, received ${JSON.stringify(received) ?? 'undefined'}.`,
  );
}

/** Asserts a finite number within an inclusive range. */
function assertNumberInRange(name: string, value: unknown, min: number, max: number): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    optionError(name, `a number between ${min} and ${max}`, value);
  }
}

/** Asserts a non-negative integer. */
function assertCount(name: string, value: unknown): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    optionError(name, 'a non-negative integer', value);
  }
}

/** Asserts a boolean. */
function assertBoolean(name: string, value: unknown): void {
  if (typeof value !== 'boolean') {
    optionError(name, 'a boolean', value);
  }
}

/** Asserts a non-empty string. */
function assertNonEmptyString(name: string, value: unknown): void {
  if (typeof value !== 'string' || value.trim().length === 0) {
    optionError(name, 'a non-empty string', value);
  }
}

/**
 * Validates the `knownIssues` option in either accepted shape.
 *
 * Both the record form (keyed by fingerprint) and the list form are checked
 * here, so a typo surfaces at construction rather than as a cluster that
 * silently never mutes.
 */
function validateKnownIssues(knownIssues: KnownIssuesInput | undefined): void {
  if (knownIssues === undefined) {
    return;
  }

  // In the record form the key *is* the fingerprint, so only the list form
  // needs an explicit `fingerprint` or `pattern` on the entry itself.
  const isRecord = !Array.isArray(knownIssues);
  const entries: [string, KnownIssueEntry | undefined][] = isRecord
    ? Object.entries(knownIssues)
    : knownIssues.map((entry, index) => [`knownIssues[${index}]`, entry]);

  for (const [name, entry] of entries) {
    if (!entry || typeof entry !== 'object') {
      optionError(name, 'an object', entry);
      continue;
    }

    const hasFingerprint = typeof entry.fingerprint === 'string' && entry.fingerprint.length > 0;
    const hasPattern = typeof entry.pattern === 'string' || entry.pattern instanceof RegExp;

    if (!isRecord && !hasFingerprint && !hasPattern) {
      optionError(name, 'either a `fingerprint` or a `pattern`', entry);
    }

    if (entry.pattern !== undefined && !hasPattern) {
      optionError(`${name}.pattern`, 'a RegExp or a pattern string', entry.pattern);
    }
  }
}

/**
 * Normalises `knownIssues` to the list form, compiling every `pattern`.
 *
 * The record form's key is folded into `fingerprint`, which is what makes the
 * two shapes interchangeable downstream: `buildClusters` only ever sees a list.
 */
export function normalizeKnownIssues(knownIssues: KnownIssuesInput | undefined): KnownIssueEntry[] {
  if (!knownIssues) {
    return [];
  }

  const entries: KnownIssueEntry[] = Array.isArray(knownIssues)
    ? knownIssues
    : Object.entries(knownIssues).map(([fingerprint, entry]) => ({ ...entry, fingerprint }));

  return entries
    .filter((entry): entry is KnownIssueEntry => Boolean(entry) && typeof entry === 'object')
    .map((entry) => ({
      ...entry,
      ...(typeof entry.pattern === 'string' ? { pattern: new RegExp(entry.pattern, 'i') } : {}),
    }));
}

/**
 * Rebuilds known issues from a payload that has been through `JSON.stringify`.
 *
 * A compiled `RegExp` serialises to `{}`, so a shard fragment carries the
 * pattern's `source` and `flags` instead. Recompiling them here means a merged
 * report applies exactly the same matching rules the live reporter did, rather
 * than silently dropping every pattern-based entry.
 */
export function reviveKnownIssues(serialized: SerializedKnownIssue[] | undefined): KnownIssueEntry[] {
  if (!Array.isArray(serialized)) {
    return [];
  }

  return serialized
    .filter((entry): entry is SerializedKnownIssue => Boolean(entry) && typeof entry === 'object')
    .map((entry) => {
      const { pattern, ...rest } = entry;

      return {
        ...rest,
        ...(pattern && typeof pattern.source === 'string'
          ? { pattern: new RegExp(pattern.source, pattern.flags) }
          : {}),
      };
    });
}

/** Serialises known issues into a `JSON.stringify`-safe shape. */
export function serializeKnownIssues(entries: KnownIssueEntry[]): SerializedKnownIssue[] {
  return entries.map((entry) => {
    const { pattern, ...rest } = entry;

    return {
      ...rest,
      ...(pattern instanceof RegExp ? { pattern: { source: pattern.source, flags: pattern.flags } } : {}),
    };
  });
}

/**
 * Validates the caller-supplied options.
 *
 * A misconfigured reporter must fail loudly at construction time, naming the
 * option and what was expected. Quietly falling back to a default produces a
 * report that looks plausible and is wrong, which is far more expensive to
 * debug than a constructor throw.
 */
export function validateOptions(options: SummaryReporterOptions): void {
  if (options.outputFile !== undefined) {
    assertNonEmptyString('outputFile', options.outputFile);
  }

  if (options.title !== undefined) {
    assertNonEmptyString('title', options.title);
  }

  if (options.showSlowestTests !== undefined) {
    assertCount('showSlowestTests', options.showSlowestTests);
  }

  if (options.maxErrorLength !== undefined) {
    assertCount('maxErrorLength', options.maxErrorLength);
  }

  if (options.historyLimit !== undefined) {
    assertCount('historyLimit', options.historyLimit);
  }

  if (options.writeToGitHubSummary !== undefined) {
    assertBoolean('writeToGitHubSummary', options.writeToGitHubSummary);
  }

  if (options.openHtmlReport !== undefined && !['never', 'on-failure', 'always'].includes(options.openHtmlReport)) {
    optionError('openHtmlReport', 'one of "never" | "on-failure" | "always"', options.openHtmlReport);
  }

  if (options.theme !== undefined && !['dark', 'light', 'auto'].includes(options.theme)) {
    optionError('theme', 'one of "dark" | "light" | "auto"', options.theme);
  }

  for (const [name, value] of [
    ['maxInlineAttachmentBytes', options.maxInlineAttachmentBytes],
    ['maxTotalInlineBytes', options.maxTotalInlineBytes],
  ] as const) {
    if (value !== undefined) {
      assertCount(name, value);
    }
  }

  if (options.htmlOutputFile !== undefined && options.htmlOutputFile !== false) {
    assertNonEmptyString('htmlOutputFile', options.htmlOutputFile);
  }

  if (options.historyFile !== undefined && options.historyFile !== false) {
    assertNonEmptyString('historyFile', options.historyFile);
  }

  const gate = options.qualityGate;

  if (gate) {
    if (gate.maxBlockerClusters !== undefined) {
      assertCount('qualityGate.maxBlockerClusters', gate.maxBlockerClusters);
    }

    if (gate.maxBlockerFailures !== undefined) {
      assertCount('qualityGate.maxBlockerFailures', gate.maxBlockerFailures);
    }

    if (gate.maxFlakyTests !== undefined) {
      assertCount('qualityGate.maxFlakyTests', gate.maxFlakyTests);
    }

    if (gate.maxFailedTests !== undefined) {
      assertCount('qualityGate.maxFailedTests', gate.maxFailedTests);
    }

    if (gate.maxFailed !== undefined) {
      assertCount('qualityGate.maxFailed', gate.maxFailed);
    }

    if (gate.maxDurationMs !== undefined) {
      assertCount('qualityGate.maxDurationMs', gate.maxDurationMs);
    }

    if (gate.minPassRate !== undefined) {
      assertNumberInRange('qualityGate.minPassRate', gate.minPassRate, 0, 100);
    }

    if (gate.maxFlakyRate !== undefined) {
      assertNumberInRange('qualityGate.maxFlakyRate', gate.maxFlakyRate, 0, 100);
    }

    if (gate.failOnBlockerSeverity !== undefined) {
      assertNonEmptyString('qualityGate.failOnBlockerSeverity', gate.failOnBlockerSeverity);
    }

    if (gate.failBuildOnBreach !== undefined) {
      assertBoolean('qualityGate.failBuildOnBreach', gate.failBuildOnBreach);
    }
  }

  for (const [index, category] of (options.failureCategories ?? []).entries()) {
    if (!category || typeof category.name !== 'string' || category.name.length === 0) {
      optionError(`failureCategories[${index}].name`, 'a non-empty string', category?.name);
    }

    if (typeof category?.match !== 'string' && !(category?.match instanceof RegExp)) {
      optionError(`failureCategories[${index}].match`, 'a RegExp or a pattern string', category?.match);
    }
  }

  validateKnownIssues(options.knownIssues);

  const html = options.html;

  if (html) {
    if (html.outputFile !== undefined && html.outputFile !== false) {
      assertNonEmptyString('html.outputFile', html.outputFile);
    }

    if (html.embedAttachments !== undefined) {
      assertBoolean('html.embedAttachments', html.embedAttachments);
    }

    if (html.maxEmbedBytes !== undefined) {
      assertCount('html.maxEmbedBytes', html.maxEmbedBytes);
    }

    if (html.theme !== undefined && !['dark', 'light', 'auto'].includes(html.theme)) {
      optionError('html.theme', 'one of "dark" | "light" | "auto"', html.theme);
    }
  }
}

/**
 * Merges user supplied options with the defaults. Unknown keys are ignored and
 * `undefined` values fall back to the default.
 *
 * The flat `htmlOutputFile` / `maxInlineAttachmentBytes` options stay
 * supported; the `html` object wins when both are supplied, because it is the
 * documented v3 form.
 */
export function resolveOptions(options?: SummaryReporterOptions): ResolvedOptions {
  validateOptions(options ?? {});

  const merged = { ...DEFAULT_OPTIONS, ...(options ?? {}) };
  // Read off the *supplied* options rather than the merged object: the defaults
  // carry the resolved `maxBlockerClusters`, which would otherwise shadow the
  // pre-v3 alias a caller set and silently ignore their configuration.
  const gate = options?.qualityGate;

  const html = options?.html;
  const theme = html?.theme ?? options?.theme ?? DEFAULT_OPTIONS.theme;

  const htmlOutputFile = html?.outputFile ?? merged.htmlOutputFile ?? DEFAULT_OPTIONS.htmlOutputFile;
  const maxEmbedBytes = html?.maxEmbedBytes
    ?? options?.maxInlineAttachmentBytes
    ?? DEFAULT_OPTIONS.maxInlineAttachmentBytes;

  return {
    outputFile: merged.outputFile ?? DEFAULT_OPTIONS.outputFile,
    title: merged.title ?? DEFAULT_OPTIONS.title,
    writeToGitHubSummary: merged.writeToGitHubSummary ?? DEFAULT_OPTIONS.writeToGitHubSummary,
    showFailedTests: merged.showFailedTests ?? DEFAULT_OPTIONS.showFailedTests,
    showFlakyTests: merged.showFlakyTests ?? DEFAULT_OPTIONS.showFlakyTests,
    showSlowestTests: merged.showSlowestTests ?? DEFAULT_OPTIONS.showSlowestTests,
    maxErrorLength: merged.maxErrorLength ?? DEFAULT_OPTIONS.maxErrorLength,
    includeProjectBreakdown: merged.includeProjectBreakdown ?? DEFAULT_OPTIONS.includeProjectBreakdown,
    includeChart: merged.includeChart ?? DEFAULT_OPTIONS.includeChart,
    includeRerunCommand: merged.includeRerunCommand ?? DEFAULT_OPTIONS.includeRerunCommand,
    includeAiPrompt: merged.includeAiPrompt ?? DEFAULT_OPTIONS.includeAiPrompt,
    collapsibleDetails: merged.collapsibleDetails ?? DEFAULT_OPTIONS.collapsibleDetails,

    htmlOutputFile,
    historyFile: merged.historyFile ?? DEFAULT_OPTIONS.historyFile,
    shardOutputDir: merged.shardOutputDir ?? DEFAULT_OPTIONS.shardOutputDir,
    shardInputDir: merged.shardInputDir ?? DEFAULT_OPTIONS.shardInputDir,
    groupFailuresByError: merged.groupFailuresByError ?? DEFAULT_OPTIONS.groupFailuresByError,
    includeShardSummary: merged.includeShardSummary ?? DEFAULT_OPTIONS.includeShardSummary,
    includeSeveritySummary: merged.includeSeveritySummary ?? DEFAULT_OPTIONS.includeSeveritySummary,
    openHtmlReport: merged.openHtmlReport ?? DEFAULT_OPTIONS.openHtmlReport,
    maxInlineAttachmentBytes: options?.maxInlineAttachmentBytes ?? DEFAULT_OPTIONS.maxInlineAttachmentBytes,
    maxTotalInlineBytes: merged.maxTotalInlineBytes ?? DEFAULT_OPTIONS.maxTotalInlineBytes,
    qualityGate: {
      // The new cluster-counted name wins over the pre-v3 spelling, so a
      // configuration that sets both gets the one the docs describe.
      maxBlockerClusters:
        gate?.maxBlockerClusters
        ?? gate?.maxBlockerFailures
        ?? DEFAULT_OPTIONS.qualityGate.maxBlockerClusters,
      minPassRate: gate?.minPassRate ?? DEFAULT_OPTIONS.qualityGate.minPassRate,
      ...(typeof gate?.maxFlakyTests === 'number' ? { maxFlakyTests: gate.maxFlakyTests } : {}),
      ...(typeof gate?.maxFlakyRate === 'number' ? { maxFlakyRate: gate.maxFlakyRate } : {}),
      ...(typeof gate?.maxFailedTests === 'number'
        ? { maxFailedTests: gate.maxFailedTests }
        : typeof gate?.maxFailed === 'number'
          ? { maxFailed: gate.maxFailed }
          : {}),
      ...(typeof gate?.maxDurationMs === 'number' ? { maxDurationMs: gate.maxDurationMs } : {}),
      ...(typeof gate?.failOnBlockerSeverity === 'string'
        ? { failOnBlockerSeverity: gate.failOnBlockerSeverity }
        : {}),
      failBuildOnBreach: gate?.failBuildOnBreach ?? DEFAULT_OPTIONS.qualityGate.failBuildOnBreach,
    },
    failureCategories: merged.failureCategories ?? DEFAULT_OPTIONS.failureCategories,
    knownIssues: normalizeKnownIssues(options?.knownIssues),
    owners: merged.owners ?? DEFAULT_OPTIONS.owners,
    historyLimit: merged.historyLimit ?? DEFAULT_OPTIONS.historyLimit,
    historyDir: options?.historyDir ?? DEFAULT_OPTIONS.historyDir,
    html: {
      outputFile: htmlOutputFile,
      embedAttachments: html?.embedAttachments ?? DEFAULT_OPTIONS.html.embedAttachments,
      maxEmbedBytes,
      theme,
    },
    theme,
    ...(merged.prCommentFile ? { prCommentFile: merged.prCommentFile } : {}),
    ...(merged.slackPayloadFile ? { slackPayloadFile: merged.slackPayloadFile } : {}),
  };
}
