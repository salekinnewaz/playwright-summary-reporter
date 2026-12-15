import * as fs from 'fs';
import * as path from 'path';

import type { FullConfig, Suite, TestCase, TestResult } from '@playwright/test/reporter';

import { redactSecrets } from './shared/redact';
import { quoteShellArg, testTarget, toPosix } from './shared/paths';
import { resolveTaxonomy } from './shared/taxonomy';
import type {
  Attachment,
  NetworkEntry,
  SourceSnippet,
  TestAttempt,
  TestOutcome,
  TestRecord,
  TestStep,
} from './types';
import { classifyFailure, cleanErrorMessage, collapseWhitespace, stripAnsi } from './utils';

/** Console output is capped per attempt, keeping the head and the tail. */
export const MAX_CONSOLE_BYTES = 50 * 1024;

/** How many source lines to show on either side of an error location. */
const SNIPPET_RADIUS = 3;

/** A path relative to the working directory, POSIX-normalised. */
export function relativePosix(target: string, from = process.cwd()): string {
  const relative = path.relative(from, target);

  return toPosix(relative && !relative.startsWith('..') ? relative : target);
}

/** Human readable byte size, e.g. `1.4 MB`. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }

  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;

  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }

  const rounded = unit === 0 ? Math.round(value) : Math.round(value * 10) / 10;

  return `${rounded} ${units[unit]}`;
}

/** Truncates console output to `MAX_CONSOLE_BYTES`, keeping head and tail. */
export function truncateConsole(raw: string): string {
  const cleaned = stripAnsi(raw);

  if (cleaned.length <= MAX_CONSOLE_BYTES) {
    return cleaned;
  }

  const half = Math.floor(MAX_CONSOLE_BYTES / 2);
  const head = cleaned.slice(0, half);
  const tail = cleaned.slice(cleaned.length - half);
  const omitted = cleaned.length - MAX_CONSOLE_BYTES;

  return `${head}\n… [${omitted} characters truncated] …\n${tail}`;
}

/** Concatenates a Playwright `stdout`/`stderr` chunk list into one string. */
function joinChunks(chunks: (string | Buffer)[] | undefined): string {
  if (!chunks || chunks.length === 0) {
    return '';
  }

  return chunks.map((chunk) => (typeof chunk === 'string' ? chunk : chunk.toString('utf8'))).join('');
}

/** Maps a Playwright step onto our own status vocabulary. */
function stepStatus(status: string | undefined, hasError: boolean): TestStep['status'] {
  if (hasError) return 'failed';
  if (status === 'passed') return 'passed';
  if (status === 'failed') return 'failed';
  if (status === 'skipped') return 'skipped';
  if (status === 'timedOut') return 'timedOut';

  return 'passed';
}

/**
 * Converts Playwright's recursive step tree into our own step tree.
 *
 * `offsetMs` is threaded down so each step knows where it sat inside the
 * attempt — the Step Waterfall needs a start offset, not just a duration.
 */
export function collectSteps(
  steps: TestResult['steps'] | undefined,
  depth = 0,
  offsetMs = 0,
): TestStep[] {
  if (!steps || steps.length === 0) {
    return [];
  }

  let cursor = offsetMs;

  return steps.map((step) => {
    const durationMs = typeof step.duration === 'number' ? step.duration : 0;
    const error = step.error?.message ?? step.error?.stack;
    const startOffset = cursor;

    cursor += durationMs;

    return {
      title: step.title,
      category: step.category,
      durationMs,
      offsetMs: startOffset,
      status: stepStatus(undefined, Boolean(error)),
      ...(error ? { error: redactSecrets(cleanErrorMessage(error, 500)) } : {}),
      depth,
      steps: collectSteps(step.steps, depth + 1, startOffset),
    };
  });
}

/** Flattens a step tree into render order, preserving depth. */
export function flattenSteps(steps: TestStep[]): TestStep[] {
  return steps.flatMap((step) => [step, ...flattenSteps(step.steps)]);
}

/**
 * Reads ±3 source lines around an error location.
 *
 * Best-effort by design: the file may have been moved, deleted, or may live on
 * a different machine than the reporter (a merged shard). A missing snippet
 * costs a nice-to-have panel, never the run.
 *
 * The path stored on the snippet is made relative to the working directory for
 * the same reason `TestRecord.file` is: the report travels further than the
 * machine that produced it, and a payload that names `/Users/<someone>/…` leaks
 * the runner's layout to everyone who opens it. `relativePosix` falls back to
 * the absolute path only for a file outside the working directory, which is the
 * one case where the relative form would not resolve at all.
 */
export function readSourceSnippet(file: string, line: number): SourceSnippet | undefined {
  if (!file || !Number.isFinite(line) || line <= 0) {
    return undefined;
  }

  try {
    const contents = fs.readFileSync(file, 'utf8');
    const allLines = contents.split(/\r?\n/);
    const start = Math.max(1, line - SNIPPET_RADIUS);
    const end = Math.min(allLines.length, line + SNIPPET_RADIUS);

    const lines = [];

    for (let current = start; current <= end; current += 1) {
      lines.push({
        number: current,
        text: allLines[current - 1] ?? '',
        isError: current === line,
      });
    }

    return { file: relativePosix(file), line, lines };
  } catch {
    return undefined;
  }
}

/**
 * Parses the `expected` / `received` halves out of a Playwright assertion diff.
 *
 * Playwright renders these as `Expected: <x>` / `Received: <y>` blocks, which
 * is enough structure to split without depending on any private field.
 */
export function parseExpectedReceived(message: string): { expected?: string; received?: string } {
  const expected = /^\s*Expected:\s*(.+)$/m.exec(message)?.[1]?.trim();
  const received = /^\s*Received:\s*(.+)$/m.exec(message)?.[1]?.trim();

  return {
    ...(expected ? { expected } : {}),
    ...(received ? { received } : {}),
  };
}

/** Whether an attachment name looks like one half of a visual-diff triple. */
export function visualDiffRole(name: string): 'expected' | 'actual' | 'diff' | undefined {
  const lower = name.toLowerCase();

  if (lower.includes('expected')) return 'expected';
  if (lower.includes('actual')) return 'actual';
  if (lower.includes('diff')) return 'diff';

  return undefined;
}

/** Byte budgets governing attachment inlining. */
export interface AttachmentBudget {
  /** Per-attachment cap. */
  perFile: number;
  /** Remaining bytes in the whole-report inline budget. Mutated as it is spent. */
  remainingTotal: number;
  /** Directory the HTML report will be written to, for relative paths. */
  htmlDir: string;
}

/** Content types we treat as images. */
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TRACE_TYPES = new Set(['application/zip', 'application/x-zip-compressed']);
const VIDEO_TYPES = new Set(['video/webm', 'video/mp4']);

/** Text-ish attachments we inline as a preview. */
function isTextLike(contentType: string, name: string): boolean {
  if (contentType.startsWith('text/')) return true;
  if (contentType === 'application/json' || contentType === 'application/xml') return true;

  return /\.(txt|log|json|xml|md|csv|yml|yaml)$/i.test(name);
}

/**
 * Reads an attachment, inlining it when it fits both byte budgets.
 *
 * The order matters: the *remaining total* budget is checked before the file is
 * read into memory, so a 400MB trace in a large suite never allocates.
 */
export function readAttachment(
  raw: { name: string; contentType: string; path?: string; body?: Buffer },
  budget: AttachmentBudget,
): Attachment {
  const contentType = raw.contentType || 'application/octet-stream';
  const isImage = IMAGE_TYPES.has(contentType);
  const isTrace = TRACE_TYPES.has(contentType) || /\.zip$/i.test(raw.name);
  const isVideo = VIDEO_TYPES.has(contentType) || /\.(webm|mp4)$/i.test(raw.name);

  const base: Attachment = {
    name: raw.name,
    contentType,
    kind: isImage ? 'image' : isTrace ? 'trace' : isVideo ? 'video' : 'binary',
    sizeLabel: '',
  };

  // A body-only attachment has no path on disk.
  if (raw.body) {
    const size = raw.body.byteLength;

    base.sizeBytes = size;
    base.sizeLabel = formatBytes(size);

    if (isImage && size <= budget.perFile && size <= budget.remainingTotal) {
      base.preview = `data:${contentType};base64,${raw.body.toString('base64')}`;
      budget.remainingTotal -= size;

      return base;
    }

    if (!isImage && !isTrace && !isVideo && isTextLike(contentType, raw.name) && size <= budget.perFile) {
      base.kind = 'text';
      base.preview = redactSecrets(raw.body.toString('utf8').slice(0, 20_000));

      return base;
    }

    return { ...base, kind: 'omitted', note: 'Not inlined — over the inline byte budget.' };
  }

  if (!raw.path) {
    return { ...base, kind: 'absent', note: 'Attachment has no path or body.' };
  }

  const absolute = path.resolve(raw.path);
  const relative = toPosix(path.relative(budget.htmlDir, absolute));

  base.path = relative.startsWith('..') ? toPosix(absolute) : relative;

  let size: number;

  try {
    size = fs.statSync(absolute).size;
  } catch {
    return { ...base, kind: 'absent', note: 'Attachment file is no longer on disk.' };
  }

  base.sizeBytes = size;
  base.sizeLabel = formatBytes(size);

  if (isImage && size <= budget.perFile && size <= budget.remainingTotal) {
    try {
      base.preview = `data:${contentType};base64,${fs.readFileSync(absolute).toString('base64')}`;
      budget.remainingTotal -= size;

      return base;
    } catch {
      return { ...base, kind: 'absent', note: 'Attachment file could not be read.' };
    }
  }

  if (!isImage && !isTrace && !isVideo && isTextLike(contentType, raw.name) && size <= budget.perFile) {
    try {
      base.kind = 'text';
      base.preview = redactSecrets(fs.readFileSync(absolute, 'utf8').slice(0, 20_000));

      return base;
    } catch {
      return { ...base, kind: 'absent', note: 'Attachment file could not be read.' };
    }
  }

  return {
    ...base,
    kind: isTrace ? 'trace' : isVideo ? 'video' : 'omitted',
    note: isTrace || isVideo
      ? 'Linked, not inlined — open the file to inspect it.'
      : 'Not inlined — over the inline byte budget.',
  };
}

/** Reads every attachment on a result, respecting the shared byte budget. */
export function collectAttachments(result: TestResult, budget: AttachmentBudget): Attachment[] {
  if (!result.attachments || result.attachments.length === 0) {
    return [];
  }

  return result.attachments.map((attachment) =>
    readAttachment(
      {
        name: attachment.name,
        contentType: attachment.contentType,
        ...(attachment.path ? { path: attachment.path } : {}),
        ...('body' in attachment && attachment.body
          ? { body: attachment.body as Buffer }
          : {}),
      },
      budget,
    ),
  );
}

/** Groups attachments into an expected/actual/diff triple, when present. */
export function extractVisualDiff(
  attachments: Attachment[],
): { expected?: Attachment; actual?: Attachment; diff?: Attachment } | undefined {
  const triple: { expected?: Attachment; actual?: Attachment; diff?: Attachment } = {};
  let found = false;

  for (const attachment of attachments) {
    if (attachment.kind !== 'image') {
      continue;
    }

    const role = visualDiffRole(attachment.name);

    if (role && !triple[role]) {
      triple[role] = attachment;
      found = true;
    }
  }

  return found && triple.expected && triple.actual ? triple : undefined;
}

/** The reporter's view of a Playwright worker index. */
export function resolveWorkerIndex(result: TestResult): number {
  const worker = (result as unknown as { workerIndex?: number }).workerIndex;

  return typeof worker === 'number' ? worker : 0;
}

/** The start time of an attempt, derived from Playwright's own timestamps. */
export function resolveStartTime(result: TestResult): number {
  const raw = (result as unknown as { startTime?: Date | string | number }).startTime;

  if (raw instanceof Date) {
    return raw.getTime();
  }

  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);

    return Number.isFinite(parsed) ? parsed : Date.now();
  }

  if (typeof raw === 'number') {
    return raw;
  }

  return Date.now();
}

/** The primary error message for a result, ANSI-stripped and redacted. */
export function resolveErrorMessage(result: TestResult): string | undefined {
  const raw = result.error?.message ?? result.error?.stack;

  if (!raw) {
    return undefined;
  }

  return redactSecrets(stripAnsi(raw));
}

/** The full error stack for a result, ANSI-stripped and redacted. */
export function resolveErrorStack(result: TestResult): string | undefined {
  const raw = result.error?.stack;

  if (!raw) {
    return undefined;
  }

  return redactSecrets(stripAnsi(raw));
}

/** Console output for an attempt, truncated and redacted. */
export function resolveConsole(result: TestResult): { stdout: string; stderr: string } {
  return {
    stdout: redactSecrets(truncateConsole(joinChunks(result.stdout))),
    stderr: redactSecrets(truncateConsole(joinChunks(result.stderr))),
  };
}

/** Attachment names a test can use to hand the reporter its network log. */
const NETWORK_ATTACHMENT_NAMES = new Set(['network', 'network-log', 'network.json']);

/** The most network entries kept per test, so one chatty spec cannot bloat a report. */
const MAX_NETWORK_ENTRIES = 200;

/** Reads a network log attached by the test, if there is one. */
function readNetworkAttachment(result: TestResult): unknown {
  const attachment = result.attachments?.find(
    (candidate) => NETWORK_ATTACHMENT_NAMES.has(candidate.name.toLowerCase()),
  );

  if (!attachment) {
    return undefined;
  }

  if ('body' in attachment && attachment.body) {
    try {
      return JSON.parse((attachment.body as Buffer).toString('utf8'));
    } catch {
      return undefined;
    }
  }

  if (!attachment.path) {
    return undefined;
  }

  try {
    return JSON.parse(fs.readFileSync(path.resolve(attachment.path), 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * Network entries observed for a test, redacted.
 *
 * A reporter cannot see the wire from outside the browser, so the log comes
 * from the test itself: attach JSON named `network` (or `network-log`) and the
 * report renders it. Every URL goes through `redactSecrets` before it is
 * written, because a query string is the most common place a token leaks.
 */
export function resolveNetwork(result: TestResult): NetworkEntry[] {
  const raw =
    (result as unknown as { _network?: unknown })._network ?? readNetworkAttachment(result);

  if (!Array.isArray(raw)) {
    return [];
  }

  return raw
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
    .slice(0, MAX_NETWORK_ENTRIES)
    .map((entry) => ({
      method: typeof entry.method === 'string' ? entry.method : 'GET',
      url: redactSecrets(typeof entry.url === 'string' ? entry.url : ''),
      ...(typeof entry.status === 'number' ? { status: entry.status } : {}),
      ...(typeof entry.durationMs === 'number' ? { durationMs: entry.durationMs } : {}),
      ...(typeof entry.failure === 'string' ? { failure: redactSecrets(entry.failure) } : {}),
    }));
}

/** Builds the copy-ready rerun command for one test. */
export function buildTestRerunCommand(file: string, line: number, project: string): string {
  return `npx playwright test ${testTarget(file, line)} --project=${quoteShellArg(project)}`;
}

/**
 * The test's own title path, with the segments Playwright prepends for
 * bookkeeping removed.
 *
 * `titlePath()` returns `['', '<project>', '<file>', ...describe blocks, title]`.
 * The project and the file are already carried by `project` and `file` on the
 * record, so leaving them in the title would duplicate them in `testId` and in
 * every table cell.
 *
 * Only the *leading* segments are dropped. A describe block that happens to be
 * named after the project is a real title and has to survive.
 */
export function titleSegments(test: TestCase): string[] {
  const segments = test.titlePath().filter((segment) => segment.length > 0);
  const project = resolveProject(test);

  let start = 0;

  if (segments[start] === project) {
    start += 1;
  }

  if (isFileSegment(segments[start] ?? '', test)) {
    start += 1;
  }

  return segments.slice(start);
}

/** The fallback epic for a test: its top-level suite or directory name. */
export function fallbackEpic(test: TestCase): string {
  const segments = titleSegments(test);

  if (segments.length > 1) {
    return segments[0] ?? 'General';
  }

  const file = test.location?.file;

  if (file) {
    const dir = toPosix(path.dirname(relativePosix(file)));

    return dir && dir !== '.' ? (dir.split('/').pop() ?? 'General') : 'General';
  }

  return 'General';
}

/** The fallback feature for a test: its spec file basename. */
export function fallbackFeature(test: TestCase): string {
  const file = test.location?.file;

  if (!file) {
    return 'General';
  }

  return path.basename(file).replace(/\.(spec|test)\.[cm]?[jt]sx?$/, '');
}

/** Collects tags from every Playwright version that exposes them. */
export function resolveTags(test: TestCase): string[] {
  const tags = (test as unknown as { tags?: string[] }).tags;

  return Array.isArray(tags) ? tags : [];
}

/** Collects annotations as plain objects. */
export function resolveAnnotations(test: TestCase): { type: string; description?: string }[] {
  const annotations = (test as unknown as { annotations?: { type: string; description?: string }[] })
    .annotations;

  if (!Array.isArray(annotations)) {
    return [];
  }

  return annotations
    .filter((annotation) => Boolean(annotation) && typeof annotation.type === 'string')
    .map((annotation) => ({
      type: annotation.type,
      ...(annotation.description ? { description: annotation.description } : {}),
    }));
}

/** Everything the reporter needs from a `FullConfig`. */
export interface CollectedConfig {
  workers: number;
  playwrightVersion: string;
  /** Always present; `undefined` means the run was not sharded. */
  shard: { current: number; total: number } | undefined;
  projects: string[];
  baseUrl?: string;
}

/** Reads the config facts the report header displays. */
export function collectConfig(config: FullConfig, suite: Suite): CollectedConfig {
  const shard = config.shard
    ? { current: config.shard.current, total: config.shard.total }
    : undefined;

  const projects = suite.suites
    .filter((child): child is Suite => child.type === 'project')
    .map((child) => child.title || child.project()?.use?.browserName || 'default');

  const baseUrl = config.projects.find((project) => project.use?.baseURL)?.use?.baseURL;

  return {
    workers: typeof config.workers === 'number' ? config.workers : 1,
    playwrightVersion: config.version ?? 'unknown',
    shard,
    projects: projects.length > 0 ? projects : config.projects.map((project) => project.name),
    ...(typeof baseUrl === 'string' ? { baseUrl } : {}),
  };
}

/** Builds the per-attempt record for a Playwright result. */
export function buildAttempt(result: TestResult, budget: AttachmentBudget): TestAttempt {
  const error = resolveErrorMessage(result);

  return {
    retry: result.retry,
    status: result.status,
    durationMs: result.duration,
    startTime: resolveStartTime(result),
    ...(error ? { error: cleanErrorMessage(error, 2000) } : {}),
    steps: collectSteps(result.steps),
    attachments: collectAttachments(result, budget),
  };
}

/** Inputs to {@link buildRecord}. */
export interface BuildRecordInput {
  test: TestCase;
  outcome: TestOutcome;
  attempts: TestAttempt[];
  /** The Playwright result of the final attempt. */
  finalResult?: TestResult;
  maxErrorLength: number;
  customCategories: { name: string; match: RegExp }[];
  owners: Record<string, string[]>;
}

/** Whether a title path segment is the spec file name. */
function isFileSegment(segment: string, test: TestCase): boolean {
  const file = test.location?.file;

  if (!file) {
    return false;
  }

  return segment === file || segment === path.basename(file);
}

/** The project (browser) the test belongs to. */
export function resolveProject(test: TestCase): string {
  let suite: Suite | undefined = test.parent;

  while (suite) {
    if (suite.type === 'project') {
      const name = suite.title;

      if (name) {
        return name;
      }

      return suite.project()?.use?.browserName ?? 'default';
    }

    suite = suite.parent;
  }

  return 'default';
}

/** Resolves an owner from the `owners` option patterns. */
function resolveOwnerFromPatterns(
  test: TestCase,
  owners: Record<string, string[]>,
  error: string | undefined,
): string | undefined {
  if (Object.keys(owners).length === 0) {
    return undefined;
  }

  const haystack = `${test.titlePath().join(' ')} ${collapseWhitespace(error ?? '')}`.toLowerCase();

  for (const [owner, patterns] of Object.entries(owners)) {
    for (const pattern of patterns) {
      if (pattern && haystack.includes(pattern.toLowerCase())) {
        return owner;
      }
    }
  }

  return undefined;
}

/**
 * Assembles the enriched v3 record for a test.
 *
 * The v2 fields come first and are unchanged, so every existing consumer keeps
 * working; the enrichment after them is additive.
 */
export function buildRecord(input: BuildRecordInput): TestRecord {
  const { test, outcome, attempts, finalResult } = input;
  const last = attempts[attempts.length - 1];

  const file = relativePosix(test.location?.file ?? test.titlePath()[0] ?? '');
  const line = test.location?.line ?? 0;
  const project = resolveProject(test);
  const tags = resolveTags(test);
  const annotations = resolveAnnotations(test);
  const taxonomy = resolveTaxonomy(tags, annotations, fallbackEpic(test), fallbackFeature(test));

  const rawError = finalResult ? resolveErrorMessage(finalResult) : last?.error;
  const cleanedError = rawError ? cleanErrorMessage(rawError, input.maxErrorLength) : undefined;
  const isFailure = outcome === 'failed' || outcome === 'timedOut';
  const category = isFailure ? classifyFailure(cleanedError, outcome, input.customCategories) : undefined;

  const attachments = attempts.flatMap((attempt) => attempt.attachments);
  const visualDiff = extractVisualDiff(attachments);
  const console = finalResult ? resolveConsole(finalResult) : { stdout: '', stderr: '' };
  const network = finalResult ? resolveNetwork(finalResult) : [];

  const owner =
    taxonomy.owner !== 'unassigned'
      ? taxonomy.owner
      : (resolveOwnerFromPatterns(test, input.owners, cleanedError) ?? 'unassigned');

  const stack = finalResult ? resolveErrorStack(finalResult) : undefined;
  const parsed = rawError ? parseExpectedReceived(rawError) : {};
  const location = finalResult?.error?.location;
  const snippet =
    location?.file && location?.line ? readSourceSnippet(location.file, location.line) : undefined;

  const title = titleSegments(test).join(' › ');

  return {
    title,
    project,
    file,
    line,
    duration: last?.durationMs ?? 0,
    retries: Math.max(0, attempts.length - 1),
    outcome,
    ...(cleanedError ? { error: cleanedError } : {}),
    ...(category ? { category } : {}),

    testId: `${project}::${title}`,
    fullTitle: `${project} › ${title}`,
    workerIndex: finalResult ? resolveWorkerIndex(finalResult) : 0,
    startTime: attempts[0]?.startTime ?? Date.now(),
    totalDurationMs: attempts.reduce((sum, attempt) => sum + attempt.durationMs, 0),
    attempts,
    ...(stack ? { errorStack: stack } : {}),
    ...parsed,
    ...(snippet ? { snippet } : {}),
    stdout: console.stdout,
    stderr: console.stderr,
    attachments,
    ...(visualDiff ? { visualDiff } : {}),
    network,
    tags,
    annotations,
    taxonomy: { ...taxonomy, owner },
    severity: taxonomy.severity,
    owner,
    rerunCommand: buildTestRerunCommand(file, line, project),
  };
}
