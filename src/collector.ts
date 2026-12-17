import * as fs from 'fs';
import * as path from 'path';

import type { FullConfig, Suite, TestCase, TestResult } from '@playwright/test/reporter';

import { redactSecrets } from './shared/redact';
import { parsePixelMismatch } from './shared/pixel-diff';
import { rerunCommandFor, toPosix } from './shared/paths';
import { fullTitleFor } from './shared/compact';
import { resolveTaxonomy } from './shared/taxonomy';
import type {
  Attachment,
  NetworkEntry,
  SourceSnippet,
  TestAttempt,
  TestErrorDetail,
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

/**
 * Rewrites every absolute path inside free text to a workspace-relative one.
 *
 * `TestRecord.file`, `error.location.file` and the source snippet are all
 * relativised at collection time, but a stack trace is one opaque string that
 * nobody decomposes — so it was the one place the producing machine's layout
 * survived into the payload. The report is emailed, archived and merged across
 * runners, so `/Users/<someone>/…` in it publishes a home directory to everyone
 * who opens it.
 *
 * Only paths under the working directory are rewritten; an out-of-tree path
 * keeps its absolute form because there is no relative form that still points at
 * the file. The base is matched with both separators so a Windows stack is
 * rewritten too.
 */
export function relativiseText(value: string, from = process.cwd()): string {
  const base = toPosix(from).replace(/\/+$/, '');

  if (base.length === 0) {
    return value;
  }

  return toPosix(value).split(`${base}/`).join('').split(base).join('');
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
 *
 * Playwright's `TestStep` carries no status of its own: a step that threw has an
 * `error`, and every other step is treated as having passed. `stepStatus` is
 * still given the raw field so a future Playwright that does publish one flows
 * straight through without another change here.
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
    const raw = (step as unknown as { status?: string }).status;

    cursor += durationMs;

    return {
      title: step.title,
      category: step.category,
      durationMs,
      offsetMs: startOffset,
      status: stepStatus(raw, Boolean(error)),
      ...(error ? { error: relativiseText(redactSecrets(cleanErrorMessage(error, 500))) } : {}),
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
 *
 * Video and trace are inlined on the same terms as an image. They used to be
 * refused outright, which made `maxEmbedBytes` mean "a cap on screenshots" and
 * left a 300KB video unplayable in a report with a 2MB budget to spare. The
 * budget is what governs inlining — not the media type.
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

    if ((isImage || isVideo || isTrace) && size <= budget.perFile && size <= budget.remainingTotal) {
      base.preview = `data:${contentType};base64,${raw.body.toString('base64')}`;
      budget.remainingTotal -= size;

      return base;
    }

    if (!isImage && !isTrace && !isVideo && isTextLike(contentType, raw.name) && size <= budget.perFile) {
      base.kind = 'text';
      base.preview = redactSecrets(raw.body.toString('utf8').slice(0, 20_000));

      return base;
    }

    return {
      ...base,
      kind: isTrace ? 'trace' : isVideo ? 'video' : 'omitted',
      note: isTrace || isVideo
        ? 'Linked, not inlined — over the inline byte budget.'
        : 'Not inlined — over the inline byte budget.',
    };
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

  if ((isImage || isVideo || isTrace) && size <= budget.perFile && size <= budget.remainingTotal) {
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
      ? 'Linked, not inlined — over the inline byte budget.'
      : 'Not inlined — over the inline byte budget.',
  };
}

/**
 * Reads every attachment on a result, respecting the shared byte budget.
 *
 * `attemptIndex` is stamped onto every attachment because a video's chapters
 * are the steps of the attempt that recorded it. `buildRecord` flattens every
 * attempt's attachments into one list, so by the time the drawer sees a video
 * the attempt it belongs to is no longer recoverable from its position — and
 * guessing would show a reader another attempt's steps as this video's
 * chapters.
 */
export function collectAttachments(
  result: TestResult,
  budget: AttachmentBudget,
  attemptIndex = 0,
): Attachment[] {
  if (!result.attachments || result.attachments.length === 0) {
    return [];
  }

  return result.attachments.map((attachment) => ({
    ...readAttachment(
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
    attemptIndex,
  }));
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

/**
 * The worker **slot** a result ran in — Playwright's `parallelIndex`.
 *
 * `parallelIndex` is the slot in the worker pool: bounded by `workers`, reused
 * when a slot's process is replaced, and unique among workers running at the
 * same time. `workerIndex` is a monotonic counter over worker *processes*, so a
 * two-worker run that restarted its workers a dozen times reports a dozen
 * distinct indices — one per restart, none of them a second lane. Lanes are
 * keyed by the slot, which is why this is the field the record carries.
 *
 * Playwright reports `-1` for a test that never reached a worker. That value is
 * passed through untouched: `buildTimeline` reads it as "this test has no lane".
 */
export function resolveWorkerIndex(result: TestResult): number {
  const slot = (result as unknown as { parallelIndex?: number }).parallelIndex;

  if (typeof slot === 'number') {
    return slot;
  }

  // A result shape without `parallelIndex` — a hand-built fixture, or a
  // Playwright old enough not to publish it. `workerIndex` is the closest thing
  // available, and is exactly right for a run that never restarted a worker.
  const worker = (result as unknown as { workerIndex?: number }).workerIndex;

  return typeof worker === 'number' ? worker : 0;
}

/**
 * The worker *process* that ran a result — Playwright's `workerIndex`.
 *
 * Only meaningful as a restart detector: two tests in the same slot carrying
 * different process indices mean the slot's worker was replaced mid-run.
 */
export function resolveWorkerProcessIndex(result: TestResult): number | undefined {
  const worker = (result as unknown as { workerIndex?: number }).workerIndex;

  return typeof worker === 'number' ? worker : undefined;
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

/**
 * Reads Playwright's `location` off a result, tolerating a version that omits it.
 *
 * Playwright only attaches a location to a result in some code paths, so the
 * field is probed rather than trusted. That keeps the reporter working against
 * the whole `>=1.40` peer range instead of only the version it was built on.
 */
function resultLocation(result: TestResult): { file: string; line: number; column?: number } | undefined {
  const raw = (result as unknown as {
    location?: { file?: string; line?: number; column?: number };
  }).location;

  if (!raw?.file || typeof raw.line !== 'number') {
    return undefined;
  }

  return {
    file: raw.file,
    line: raw.line,
    ...(typeof raw.column === 'number' ? { column: raw.column } : {}),
  };
}

/** The primary error message for a result, ANSI-stripped, redacted and relativised. */
export function resolveErrorMessage(result: TestResult): string | undefined {
  const raw = result.error?.message ?? result.error?.stack;

  if (!raw) {
    return undefined;
  }

  return relativiseText(redactSecrets(stripAnsi(raw)));
}

/** How many characters of an individual error are retained. */
const MAX_ERROR_MESSAGE_LENGTH = 4_000;

/**
 * The shape of a Playwright error this module can read.
 *
 * Both a live `TestResult.errors[]` entry and an `onTestEnd` event inside a blob
 * report satisfy it, which is what lets the blob importer reuse the reporter's
 * own error pipeline instead of approximating it.
 */
export interface RawTestError {
  message?: string;
  stack?: string;
  value?: string;
  /** The ANSI-coloured source excerpt Playwright rendered itself. */
  snippet?: string;
  location?: { file?: string; line?: number; column?: number };
}

/** Matches one numbered line of a Playwright source excerpt. */
const EXCERPT_LINE = /^\s*(>)?\s*(\d+)\s*\|(.*)$/;

/**
 * Parses the source excerpt Playwright renders into a failing test's error.
 *
 * Playwright ships the excerpt already coloured and pre-numbered:
 *
 * ```text
 *   52 |       if (testInfo.retry === 0) {
 * > 53 |         throw new Error('…');
 *      |               ^
 * ```
 *
 * The `>` marks the offending line; the unnumbered caret row carries no source
 * and is dropped. A blob report carries this excerpt even when the machine that
 * produced it can no longer read the file, so it is the only source snippet a
 * merged run gets.
 */
export function parseSourceExcerpt(raw: string): SourceSnippet['lines'] {
  const lines: SourceSnippet['lines'] = [];

  for (const line of stripAnsi(raw).split(/\r?\n/)) {
    const match = EXCERPT_LINE.exec(line);

    if (!match) {
      continue;
    }

    lines.push({
      number: Number(match[2]),
      // Playwright puts exactly one separator space after the `|`.
      text: (match[3] ?? '').replace(/^ /, ''),
      isError: match[1] === '>',
    });
  }

  return lines;
}

/**
 * The ±3 source lines around an error.
 *
 * Reading the file is preferred because it is exact. A merged blob was produced
 * on another machine, so the file is usually gone — Playwright's own rendered
 * excerpt is the fallback that keeps the drawer useful instead of empty.
 */
function resolveSnippet(
  location: { file?: string; line?: number } | undefined,
  excerpt: string | undefined,
): SourceSnippet | undefined {
  if (typeof location?.file !== 'string' || location.file.length === 0) {
    return undefined;
  }

  const declaredLine = typeof location.line === 'number' ? location.line : 0;

  if (declaredLine > 0) {
    const fromDisk = readSourceSnippet(location.file, declaredLine);

    if (fromDisk) {
      return fromDisk;
    }
  }

  const lines = excerpt ? parseSourceExcerpt(excerpt) : [];

  if (lines.length === 0) {
    return undefined;
  }

  return {
    file: relativePosix(location.file),
    line: declaredLine > 0 ? declaredLine : (lines.find((entry) => entry.isError)?.number ?? 0),
    lines,
  };
}

/**
 * Converts raw Playwright errors into redacted, structured details.
 *
 * Exported so the blob importer — which reconstructs errors from a
 * `report.jsonl` event stream rather than a live `TestResult` — produces
 * byte-identical details from one implementation.
 */
export function toErrorDetails(raw: RawTestError[]): TestErrorDetail[] {
  const details: TestErrorDetail[] = [];

  for (const error of raw) {
    const message = error?.message ?? error?.stack ?? error?.value;

    if (!message) {
      continue;
    }

    const cleaned = relativiseText(redactSecrets(stripAnsi(message)));
    const parsed = parseExpectedReceived(cleaned);
    const location = error?.location;
    const snippet = resolveSnippet(location, error?.snippet);

    details.push({
      message: cleanErrorMessage(cleaned, MAX_ERROR_MESSAGE_LENGTH),
      ...(error?.stack ? { stack: relativiseText(redactSecrets(stripAnsi(error.stack))) } : {}),
      ...parsed,
      ...(typeof location?.file === 'string' && location.file.length > 0
        ? {
            location: {
              file: relativePosix(location.file),
              line: typeof location.line === 'number' ? location.line : 0,
              ...(typeof location.column === 'number' ? { column: location.column } : {}),
            },
          }
        : {}),
      ...(snippet ? { snippet } : {}),
    });
  }

  return details;
}

/**
 * Every error Playwright reported for a result, oldest first.
 *
 * `result.error` is only `result.errors[0]`, so a test that failed in a
 * `beforeEach` hook *and* in its body, or one whose soft assertions collected
 * several problems, loses everything after the first. The full list is what
 * makes the drawer able to show the whole diagnosis.
 */
export function collectErrors(result: TestResult): TestErrorDetail[] {
  const raw = Array.isArray(result.errors) && result.errors.length > 0
    ? result.errors
    : result.error
      ? [result.error]
      : [];

  // `TestError.value` is `unknown` upstream, so the narrowing cast is the only
  // place the two shapes meet.
  return toErrorDetails(raw as RawTestError[]);
}

/** The full error stack for a result, ANSI-stripped, redacted and relativised. */
export function resolveErrorStack(result: TestResult): string | undefined {
  const raw = result.error?.stack;

  if (!raw) {
    return undefined;
  }

  return relativiseText(redactSecrets(stripAnsi(raw)));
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

/** Whether an attachment name carries the test's network log. */
export function isNetworkAttachment(name: string): boolean {
  return NETWORK_ATTACHMENT_NAMES.has(name.toLowerCase());
}

/** The most network entries kept per test, so one chatty spec cannot bloat a report. */
const MAX_NETWORK_ENTRIES = 200;

/** Reads a network log attached by the test, if there is one. */
function readNetworkAttachment(result: TestResult): unknown {
  const attachment = result.attachments?.find((candidate) => isNetworkAttachment(candidate.name));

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
 * Normalises an already-parsed network log into redacted entries.
 *
 * Split out of {@link resolveNetwork} so the blob importer — which reads the
 * same attachment out of a zip rather than off a `TestResult` — produces
 * byte-identical entries from one implementation.
 */
export function toNetworkEntries(raw: unknown): NetworkEntry[] {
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

  return toNetworkEntries(raw);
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
export function buildAttempt(result: TestResult, budget: AttachmentBudget, attemptIndex = 0): TestAttempt {
  const error = resolveErrorMessage(result);
  const errors = collectErrors(result);

  return {
    retry: result.retry,
    status: result.status,
    durationMs: result.duration,
    startTime: resolveStartTime(result),
    ...(error ? { error: cleanErrorMessage(error, 2000) } : {}),
    ...(errors.length > 0 ? { errors } : {}),
    steps: collectSteps(result.steps),
    attachments: collectAttachments(result, budget, attemptIndex),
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
  /** Milliseconds from the start of the run, when the reporter knows it. */
  runStartMs?: number;
  /** 1-based shard index, when the run was sharded. */
  shardIndex?: number;
  /** How many shards the run was split into. */
  shardTotal?: number;
  /** The CI runner the shard executed on. */
  runner?: string;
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
  const column = test.location?.column;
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
  // Parsed from the *raw* error, before `cleanErrorMessage` truncates it and
  // before `parseExpectedReceived` splits it — the mismatch sentence sits in the
  // middle of a `toHaveScreenshot` failure and a cap would cut the number a
  // reviewer is looking for.
  const pixelMismatch = parsePixelMismatch(rawError);
  const console = finalResult ? resolveConsole(finalResult) : { stdout: '', stderr: '' };
  const network = finalResult ? resolveNetwork(finalResult) : [];

  const owner =
    taxonomy.owner !== 'unassigned'
      ? taxonomy.owner
      : (resolveOwnerFromPatterns(test, input.owners, cleanedError) ?? 'unassigned');

  const stack = finalResult ? resolveErrorStack(finalResult) : undefined;
  const parsed = rawError ? parseExpectedReceived(rawError) : {};
  const primaryError = finalResult?.error as RawTestError | undefined;
  const location = primaryError?.location ?? (finalResult ? resultLocation(finalResult) : undefined);
  // Reading the file wins; Playwright's own rendered excerpt is the fallback
  // that keeps the panel populated when the file is not on this machine.
  const snippet = resolveSnippet(location, primaryError?.snippet);
  const errors = finalResult ? collectErrors(finalResult) : [];
  const startTime = attempts[0]?.startTime ?? Date.now();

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
    fullTitle: fullTitleFor(project, title),
    workerIndex: finalResult ? resolveWorkerIndex(finalResult) : 0,
    ...(finalResult && resolveWorkerProcessIndex(finalResult) !== undefined
      ? { workerProcessIndex: resolveWorkerProcessIndex(finalResult) as number }
      : {}),
    startTime,
    ...(typeof input.runStartMs === 'number'
      ? { startTimeOffsetMs: Math.max(0, startTime - input.runStartMs) }
      : {}),
    totalDurationMs: attempts.reduce((sum, attempt) => sum + attempt.durationMs, 0),
    attempts,
    ...(stack ? { errorStack: stack } : {}),
    ...(errors.length > 0 ? { errors } : {}),
    ...(typeof input.shardIndex === 'number' ? { shardIndex: input.shardIndex } : {}),
    ...(typeof input.shardTotal === 'number' ? { shardTotal: input.shardTotal } : {}),
    ...(input.runner ? { runner: input.runner } : {}),
    ...(typeof column === 'number' ? { column } : {}),
    ...parsed,
    ...(snippet ? { snippet } : {}),
    stdout: console.stdout,
    stderr: console.stderr,
    attachments,
    ...(visualDiff ? { visualDiff } : {}),
    ...(pixelMismatch ? { pixelMismatch } : {}),
    network,
    tags,
    annotations,
    taxonomy: { ...taxonomy, owner },
    severity: taxonomy.severity,
    owner,
    rerunCommand: rerunCommandFor(file, line, project),
  };
}
