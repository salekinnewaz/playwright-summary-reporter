/**
 * Rebuilds a full `SummaryReport` from a Playwright JSON report.
 *
 * Everything is derived in the browser by the *reporter's own* modules — the
 * classifier, the fingerprint hasher, the history signals and the report
 * builder — so an imported run is indistinguishable from one the reporter
 * produced. Nothing is approximated and nothing is fetched.
 */

import { buildReport, enrichTests, type BuildReportInput } from './report';
import {
  compileFailureCategories,
  failureCategoryName,
  isFailureOutcome,
  normalizeSeverity,
  quoteShellArg,
  redactDeep,
  resolveTaxonomy,
  testTarget,
  toPosix,
} from './metrics';
import type {
  HistoryFile,
  RunEnvironment,
  ShardSummary,
  SummaryReport,
  TestAttempt,
  TestOutcome,
  TestRecord,
} from './data';

/** A JSON report produced by Playwright's built-in `json` reporter. */
export interface PlaywrightJsonReport {
  config?: {
    version?: string;
    workers?: number;
    projects?: { name?: string; use?: { baseURL?: string } }[];
  };
  suites?: JsonSuite[];
  stats?: {
    startTime?: string;
    duration?: number;
    expected?: number;
    unexpected?: number;
    flaky?: number;
    skipped?: number;
  };
}

/** A suite node in the Playwright JSON report. */
export interface JsonSuite {
  title?: string;
  file?: string;
  line?: number;
  column?: number;
  specId?: string;
  suites?: JsonSuite[];
  specs?: JsonSpec[];
}

/** A spec node in the Playwright JSON report. */
export interface JsonSpec {
  title?: string;
  tags?: string[];
  ok?: boolean;
  file?: string;
  line?: number;
  column?: number;
  tests?: JsonTest[];
}

/** A test node — one per project — in the Playwright JSON report. */
export interface JsonTest {
  testId?: string;
  projectName?: string;
  projectId?: string;
  timeout?: number;
  results?: JsonResult[];
  status?: string;
}

/** One attempt in the Playwright JSON report. */
export interface JsonResult {
  retry?: number;
  status?: string;
  duration?: number;
  startTime?: string;
  workerIndex?: number;
  error?: { message?: string; stack?: string };
  errors?: { message?: string; stack?: string }[];
  stdout?: { text?: string }[];
  stderr?: { text?: string }[];
  attachments?: { name?: string; contentType?: string; path?: string; body?: string }[];
  steps?: JsonStep[];
}

/** A step node in the Playwright JSON report. */
export interface JsonStep {
  title?: string;
  category?: string;
  duration?: number;
  error?: { message?: string };
  steps?: JsonStep[];
}

/** Raised when a file is not a Playwright JSON report this importer understands. */
export class ImportError extends Error {}

/** Reads a string field, returning `undefined` for anything else. */
function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Reads a number field, returning `undefined` for anything else. */
function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Joins a Playwright JSON stdout/stderr chunk list. */
function joinChunks(chunks: { text?: string }[] | undefined): string {
  if (!Array.isArray(chunks)) {
    return '';
  }

  return chunks.map((chunk) => chunk?.text ?? '').join('');
}

/** Converts a Playwright JSON step tree into our own. */
function convertSteps(steps: JsonStep[] | undefined, depth = 0): TestRecord['attempts'][number]['steps'] {
  if (!Array.isArray(steps)) {
    return [];
  }

  return steps.map((step) => ({
    title: step.title ?? '(untitled step)',
    category: step.category ?? 'test.step',
    durationMs: num(step.duration) ?? 0,
    offsetMs: 0,
    status: step.error ? ('failed' as const) : ('passed' as const),
    ...(step.error?.message ? { error: step.error.message } : {}),
    depth,
    steps: convertSteps(step.steps, depth + 1),
  }));
}

/** Maps a Playwright JSON status onto our outcome vocabulary. */
function resolveOutcome(test: JsonTest, results: JsonResult[]): TestOutcome {
  const last = results[results.length - 1];

  if (last?.status === 'skipped' || test.status === 'skipped') {
    return 'skipped';
  }

  if (last?.status === 'timedOut') {
    return 'timedOut';
  }

  if (last?.status === 'interrupted') {
    return 'interrupted';
  }

  // A test that failed at least once and then passed is flaky, exactly as
  // `test.outcome()` would report it inside a real run.
  const statuses = results.map((result) => result.status);

  if (statuses.includes('failed') || statuses.includes('timedOut')) {
    return statuses[statuses.length - 1] === 'passed' ? 'flaky' : 'failed';
  }

  return 'passed';
}

/** Builds the rerun command for one test. */
function rerunCommand(file: string, line: number, project: string): string {
  return `npx playwright test ${testTarget(file, line)} --project=${quoteShellArg(project)}`;
}

/** Parses a Playwright JSON report file's contents. */
export function parsePlaywrightJson(source: string): PlaywrightJsonReport {
  let parsed: unknown;

  try {
    parsed = JSON.parse(source);
  } catch {
    throw new ImportError('That file is not valid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as PlaywrightJsonReport).suites)) {
    throw new ImportError('That JSON file has no `suites` array — it is not a Playwright JSON report.');
  }

  // Redacted here, on the raw file, rather than on the built report. The
  // reporter masks at collection time — before classifying and before
  // fingerprinting — so an imported run whose secret is masked *after*
  // fingerprinting would produce a different `FP-XXXX` than the same run
  // collected by the reporter. Redacting first also means nothing downstream
  // has to remember to do it.
  return redactDeep(parsed as PlaywrightJsonReport);
}

/** Flattens the suite tree into its specs, carrying the enclosing suite title. */
function collectSpecs(
  suites: JsonSuite[] | undefined,
  trail: string[] = [],
): { spec: JsonSpec; trail: string[] }[] {
  if (!Array.isArray(suites)) {
    return [];
  }

  const out: { spec: JsonSpec; trail: string[] }[] = [];

  for (const suite of suites) {
    const nextTrail = suite.title ? [...trail, suite.title] : trail;

    for (const spec of suite.specs ?? []) {
      out.push({ spec, trail: nextTrail });
    }

    out.push(...collectSpecs(suite.suites, nextTrail));
  }

  return out;
}

/** Builds the environment strip from whatever the JSON report carries. */
function buildEnvironment(json: PlaywrightJsonReport): RunEnvironment {
  const projects = (json.config?.projects ?? [])
    .map((project) => project.name)
    .filter((name): name is string => typeof name === 'string');
  const baseUrl = json.config?.projects?.find((project) => project.use?.baseURL)?.use?.baseURL;

  return {
    node: 'unknown',
    platform: 'unknown',
    osRelease: '',
    playwright: json.config?.version ?? 'unknown',
    ...(typeof baseUrl === 'string' ? { baseUrl } : {}),
    workers: num(json.config?.workers) ?? 1,
    projects,
  };
}

/** Converts a parsed Playwright JSON report into a full summary report. */
export function buildReportFromJson(json: PlaywrightJsonReport, title?: string): SummaryReport {
  const tests: TestRecord[] = [];
  const seen = new Set<string>();

  for (const { spec, trail } of collectSpecs(json.suites)) {
    const file = toPosix(spec.file ?? 'unknown.spec.ts');
    const line = num(spec.line) ?? 0;

    for (const test of spec.tests ?? []) {
      const project = test.projectName ?? 'default';
      const results = Array.isArray(test.results) ? test.results : [];
      const outcome = resolveOutcome(test, results);
      const last = results[results.length - 1];
      const testTitle = spec.title ?? '(untitled test)';
      const testId = `${project}::${testTitle}`;

      // Two projects can legitimately run the same spec; a genuine duplicate is
      // a malformed file and must not double-count a failure.
      if (seen.has(testId)) {
        continue;
      }

      seen.add(testId);

      const errorMessage = str(last?.error?.message) ?? str(last?.errors?.[0]?.message);
      const tags = Array.isArray(spec.tags) ? spec.tags : [];
      const fallbackEpic = trail[0] ?? 'General';
      const fallbackFeature = file.split('/').pop()?.replace(/\.(spec|test)\.[cm]?[jt]sx?$/, '') ?? 'General';
      const taxonomy = resolveTaxonomy(tags, [], fallbackEpic, fallbackFeature);

      const attempts: TestAttempt[] = results.map((result) => ({
        retry: num(result.retry) ?? 0,
        status: result.status ?? 'unknown',
        durationMs: num(result.duration) ?? 0,
        startTime: result.startTime ? Date.parse(result.startTime) || Date.now() : Date.now(),
        ...(str(result.error?.message) ? { error: result.error?.message } : {}),
        steps: convertSteps(result.steps),
        attachments: [],
      }));

      const isFailure = outcome === 'failed' || outcome === 'timedOut';
      const category = isFailure
        ? failureCategoryName(errorMessage, outcome, [])
        : undefined;
      const builtInCategory =
        category === 'assertion' || category === 'timeout' || category === 'locator' || category === 'runtime'
          ? category
          : undefined;

      tests.push({
        title: testTitle,
        project,
        file,
        line,
        duration: num(last?.duration) ?? 0,
        retries: Math.max(0, attempts.length - 1),
        outcome,
        ...(errorMessage ? { error: errorMessage } : {}),
        ...(builtInCategory ? { category: builtInCategory } : {}),

        testId,
        fullTitle: `${project} › ${testTitle}`,
        workerIndex: num(last?.workerIndex) ?? 0,
        startTime: attempts[0]?.startTime ?? Date.now(),
        totalDurationMs: attempts.reduce((sum, attempt) => sum + attempt.durationMs, 0),
        attempts,
        ...(str(last?.error?.stack) ? { errorStack: last?.error?.stack } : {}),
        stdout: joinChunks(last?.stdout),
        stderr: joinChunks(last?.stderr),
        attachments: [],
        network: [],
        tags,
        annotations: [],
        taxonomy,
        severity: normalizeSeverity(taxonomy.severity) ?? 'normal',
        owner: taxonomy.owner,
        rerunCommand: rerunCommand(file, line, project),
      });
    }
  }

  if (tests.length === 0) {
    throw new ImportError('That report contains no tests — there is nothing to summarise.');
  }

  const history: HistoryFile = { version: 1, runs: [] };
  const customCategories = compileFailureCategories(undefined);

  enrichTests(tests, history, undefined, customCategories);

  const wallTimeMs = num(json.stats?.duration) ?? tests.reduce((sum, test) => sum + test.totalDurationMs, 0);
  const totalCpuMs = tests.reduce((sum, test) => sum + test.totalDurationMs, 0);
  const timestamp = json.stats?.startTime ?? new Date().toISOString();

  const shards: ShardSummary[] = [
    {
      index: 1,
      total: 1,
      durationMs: wallTimeMs,
      passed: tests.filter((test) => test.outcome === 'passed').length,
      failed: tests.filter((test) => isFailureOutcome(test.outcome)).length,
      flaky: tests.filter((test) => test.outcome === 'flaky').length,
      skipped: tests.filter((test) => test.outcome === 'skipped').length,
      totalTests: tests.length,
      meta: { workers: num(json.config?.workers) ?? 1, startedAt: timestamp },
    },
  ];

  const input: BuildReportInput = {
    title: title ?? 'Imported Playwright Run',
    status: tests.some((test) => isFailureOutcome(test.outcome)) ? 'FAILED' : 'PASSED',
    tests,
    wallTimeMs,
    totalCpuMs,
    history,
    previous: undefined,
    runNumber: 1,
    timestamp,
    context: { shards: { index: 1, total: 1 } },
    environment: buildEnvironment(json),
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
    shards,
    merged: false,
  };

  return buildReport(input);
}
