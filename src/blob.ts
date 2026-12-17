/**
 * Reads a Playwright **blob report** into the same shard fragment the live
 * reporter writes, so `playwright-summary-merge` can consume either input.
 *
 * A blob report is a `.zip` holding one `report.jsonl` event per line plus a
 * `resources/` directory of attachments:
 *
 * ```text
 * report.jsonl
 * resources/082318c533067a440eb0c7beaf3c3e282251c10b.md
 * ```
 *
 * Playwright's own merge machinery lives behind an `exports` map this package
 * cannot reach, so the archive is read with a small zero-dependency ZIP reader
 * and the events are replayed into the reporter's own record builder. Nothing
 * is approximated: a blob-imported record goes through `buildAttempt`,
 * `buildRecord` and `buildReport` exactly like a live one.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as zlib from 'zlib';

import type { Suite, TestCase, TestResult } from '@playwright/test/reporter';

import {
  buildAttempt,
  buildRecord,
  relativePosix,
  type AttachmentBudget,
  type RawTestError,
} from './collector';
import { buildReport, enrichTests } from './report';
import { redactSecrets } from './shared/redact';
import { resolveTaxonomy } from './shared/taxonomy';
import { rerunCommandFor, toPosix } from './shared/paths';
import { isFailureOutcome } from './shared/metrics';
import type { ShardFragment } from './shards';
import type {
  HistoryFile,
  NotRunTest,
  RunStatus,
  SummaryReport,
  TestAttempt,
  TestOutcome,
  TestRecord,
} from './types';
import {
  cleanErrorMessage,
  compileFailureCategories,
  DEFAULT_OPTIONS,
  MAX_GLOBAL_ERROR_LENGTH,
  stripAnsi,
} from './utils';

/* -------------------------------------------------------------------------- */
/* ZIP                                                                         */
/* -------------------------------------------------------------------------- */

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const ZIP64_EOCD_SIGNATURE = 0x06064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

/** Extra-field id carrying the 64-bit sizes and offsets. */
const ZIP64_EXTRA_ID = 0x0001;

/** End-of-central-directory record is 22 bytes plus a comment of at most 64 KiB. */
const EOCD_MIN_SIZE = 22;
const MAX_COMMENT_LENGTH = 0xffff;

/** Sentinel meaning "the real value lives in the ZIP64 extra field". */
const UINT32_MAX = 0xffffffff;

/** One entry of the central directory. */
interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

/**
 * A read-only ZIP reader scoped to what a blob report needs.
 *
 * Reads through a file descriptor rather than slurping the archive, so a blob
 * carrying a few hundred megabytes of screenshots never allocates that much.
 * Every failure degrades to `undefined`: a corrupt or unsupported archive
 * costs one shard's data, never the merge.
 */
class ZipArchive {
  private readonly fd: number;
  private readonly size: number;
  private readonly entries = new Map<string, ZipEntry>();

  constructor(file: string) {
    this.fd = fs.openSync(file, 'r');

    try {
      this.size = fs.fstatSync(this.fd).size;
      this.readCentralDirectory();
    } catch (error) {
      fs.closeSync(this.fd);

      throw error;
    }
  }

  /** Every entry name in the archive. */
  names(): string[] {
    return [...this.entries.keys()];
  }

  /** Whether an entry exists. */
  has(name: string): boolean {
    return this.entries.has(name);
  }

  /** The decompressed bytes of an entry, or `undefined` when it cannot be read. */
  read(name: string): Buffer | undefined {
    const entry = this.entries.get(name);

    if (!entry) {
      return undefined;
    }

    try {
      const header = this.readAt(entry.localHeaderOffset, 30);

      if (!header || header.readUInt32LE(0) !== LOCAL_SIGNATURE) {
        return undefined;
      }

      const nameLength = header.readUInt16LE(26);
      const extraLength = header.readUInt16LE(28);
      const dataOffset = entry.localHeaderOffset + 30 + nameLength + extraLength;
      const raw = this.readAt(dataOffset, entry.compressedSize);

      if (!raw) {
        return undefined;
      }

      if (entry.method === 0) {
        return raw;
      }

      if (entry.method === 8) {
        return zlib.inflateRawSync(raw);
      }

      // Stored and deflate are the only methods a blob report uses; anything
      // else is an archive we cannot honour.
      return undefined;
    } catch {
      return undefined;
    }
  }

  /** Releases the file descriptor. */
  close(): void {
    try {
      fs.closeSync(this.fd);
    } catch {
      // Closing twice must never mask the caller's own error.
    }
  }

  /** Reads `length` bytes at `offset`, or `undefined` when out of bounds. */
  private readAt(offset: number, length: number): Buffer | undefined {
    if (!Number.isFinite(offset) || !Number.isFinite(length) || offset < 0 || length < 0) {
      return undefined;
    }

    if (offset + length > this.size) {
      return undefined;
    }

    const buffer = Buffer.alloc(length);
    const read = fs.readSync(this.fd, buffer, 0, length, offset);

    return read === length ? buffer : undefined;
  }

  /** Locates the central directory and indexes every entry. */
  private readCentralDirectory(): void {
    const located = this.locateCentralDirectory();

    if (!located) {
      throw new Error('End-of-central-directory record not found');
    }

    let cursor = located.offset;

    for (let index = 0; index < located.count; index += 1) {
      const header = this.readAt(cursor, 46);

      if (!header || header.readUInt32LE(0) !== CENTRAL_SIGNATURE) {
        throw new Error('Corrupt central directory entry');
      }

      const method = header.readUInt16LE(10);
      const compressedSize = header.readUInt32LE(20);
      const uncompressedSize = header.readUInt32LE(24);
      const nameLength = header.readUInt16LE(28);
      const extraLength = header.readUInt16LE(30);
      const commentLength = header.readUInt16LE(32);
      let localHeaderOffset = header.readUInt32LE(42);

      const nameBytes = this.readAt(cursor + 46, nameLength);

      if (!nameBytes) {
        throw new Error('Truncated central directory entry name');
      }

      const name = nameBytes.toString('utf8');
      const extra = extraLength > 0 ? this.readAt(cursor + 46 + nameLength, extraLength) : undefined;

      let resolvedCompressed = compressedSize;
      let resolvedUncompressed = uncompressedSize;

      if (extra && (compressedSize === UINT32_MAX || uncompressedSize === UINT32_MAX || localHeaderOffset === UINT32_MAX)) {
        const zip64 = readZip64Extra(extra, {
          uncompressedSize: uncompressedSize === UINT32_MAX,
          compressedSize: compressedSize === UINT32_MAX,
          localHeaderOffset: localHeaderOffset === UINT32_MAX,
        });

        if (zip64) {
          resolvedUncompressed = zip64.uncompressedSize ?? resolvedUncompressed;
          resolvedCompressed = zip64.compressedSize ?? resolvedCompressed;
          localHeaderOffset = zip64.localHeaderOffset ?? localHeaderOffset;
        }
      }

      this.entries.set(name, {
        name,
        method,
        compressedSize: resolvedCompressed,
        uncompressedSize: resolvedUncompressed,
        localHeaderOffset,
      });

      cursor += 46 + nameLength + extraLength + commentLength;
    }
  }

  /** Finds the central directory offset and entry count, ZIP64 aware. */
  private locateCentralDirectory(): { offset: number; count: number } | undefined {
    const floor = Math.max(0, this.size - EOCD_MIN_SIZE - MAX_COMMENT_LENGTH);

    for (let offset = this.size - EOCD_MIN_SIZE; offset >= floor; offset -= 1) {
      const record = this.readAt(offset, EOCD_MIN_SIZE);

      if (!record || record.readUInt32LE(0) !== EOCD_SIGNATURE) {
        continue;
      }

      const commentLength = record.readUInt16LE(20);

      // A signature inside a comment is not the record we are looking for.
      if (offset + EOCD_MIN_SIZE + commentLength !== this.size) {
        continue;
      }

      const count = record.readUInt16LE(10);
      const directoryOffset = record.readUInt32LE(16);
      const needsZip64 = count === 0xffff || directoryOffset === UINT32_MAX;

      if (!needsZip64) {
        return { offset: directoryOffset, count };
      }

      const locator = this.readAt(offset - 20, 20);

      if (!locator || locator.readUInt32LE(0) !== ZIP64_LOCATOR_SIGNATURE) {
        return { offset: directoryOffset, count };
      }

      const zip64Offset = toSafeNumber(locator.readBigUInt64LE(8));
      const zip64 = zip64Offset === undefined ? undefined : this.readAt(zip64Offset, 56);

      if (!zip64 || zip64.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
        return { offset: directoryOffset, count };
      }

      const zip64Count = toSafeNumber(zip64.readBigUInt64LE(32));
      const zip64DirectoryOffset = toSafeNumber(zip64.readBigUInt64LE(48));

      return {
        offset: zip64DirectoryOffset ?? directoryOffset,
        count: zip64Count ?? count,
      };
    }

    return undefined;
  }
}

/** Converts a 64-bit little-endian value to a safe JS number. */
function toSafeNumber(value: bigint): number | undefined {
  const numeric = Number(value);

  return Number.isSafeInteger(numeric) ? numeric : undefined;
}

/**
 * Reads the ZIP64 extra field.
 *
 * The field holds only the values whose 32-bit counterpart was saturated, and
 * always in the canonical order: uncompressed size, compressed size, local
 * header offset, disk number.
 */
function readZip64Extra(
  extra: Buffer,
  needed: { uncompressedSize: boolean; compressedSize: boolean; localHeaderOffset: boolean },
): { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } | undefined {
  let cursor = 0;

  while (cursor + 4 <= extra.length) {
    const id = extra.readUInt16LE(cursor);
    const size = extra.readUInt16LE(cursor + 2);
    const dataStart = cursor + 4;

    if (id === ZIP64_EXTRA_ID) {
      const out: { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } = {};
      let field = dataStart;

      for (const key of ['uncompressedSize', 'compressedSize', 'localHeaderOffset'] as const) {
        if (!needed[key]) {
          continue;
        }

        if (field + 8 > dataStart + size) {
          break;
        }

        const value = toSafeNumber(extra.readBigUInt64LE(field));

        if (value === undefined) {
          return undefined;
        }

        out[key] = value;
        field += 8;
      }

      return out;
    }

    cursor = dataStart + size;
  }

  return undefined;
}

/* -------------------------------------------------------------------------- */
/* Blob event shapes                                                           */
/* -------------------------------------------------------------------------- */

/** One line of `report.jsonl`. */
interface BlobEvent {
  method?: string;
  params?: unknown;
}

/** A source location as the blob serialises it. */
interface BlobLocation {
  file?: string;
  line?: number;
  column?: number;
}

/** A node in a project's suite tree — either a suite or a test. */
interface BlobSuiteNode {
  testId?: string;
  title?: string;
  location?: BlobLocation;
  tags?: string[];
  annotations?: { type?: string; description?: string; location?: BlobLocation }[];
  /** v2 shape. */
  entries?: BlobSuiteNode[];
  /** v1 shape, kept so an older blob still imports. */
  suites?: BlobSuiteNode[];
  tests?: BlobSuiteNode[];
}

/** A project as `onProject` publishes it. */
interface BlobProject {
  name?: string;
  suites?: BlobSuiteNode[];
  use?: { baseURL?: string };
}

/** A test the blob planned, flattened out of the suite tree. */
interface PlannedTest {
  /** The blob's own id — the join key for every later event. */
  blobTestId: string;
  project: string;
  /** The test's own title, without the describe trail. */
  entryTitle: string;
  /** Describe titles, outermost first. */
  trail: string[];
  /** The file suite's title, used as the file segment of `titlePath()`. */
  fileSuiteTitle: string;
  location: { file: string; line: number; column?: number };
  tags: string[];
  annotations: { type: string; description?: string }[];
}

/** A step node, in the shape `collectSteps` reads. */
interface BlobStepNode {
  title: string;
  category: string;
  duration: number;
  error?: { message?: string; stack?: string };
  steps: BlobStepNode[];
}

/** An attachment exactly as `onAttach` publishes it. */
interface BlobAttachment {
  name?: string;
  contentType?: string;
  /** A zip entry name, e.g. `resources/<sha1>.md`. */
  path?: string;
  base64?: string;
}

/** One attempt, accumulated from `onTestBegin` … `onTestEnd`. */
interface BlobResult {
  id: string;
  blobTestId: string;
  retry: number;
  workerIndex: number;
  parallelIndex: number;
  startTime: number;
  duration: number;
  status: string;
  errors: RawTestError[];
  annotations: { type: string; description?: string }[];
  steps: Map<string, { node: BlobStepNode; parentId?: string }>;
  stepOrder: string[];
  attachments: BlobAttachment[];
  stdout: string[];
  stderr: string[];
  /**
   * Whether `onTestEnd` closed this attempt.
   *
   * An attempt that began but never ended belongs to a run that was killed
   * mid-flight: Playwright still lists the test as planned, and the live
   * reporter records it as not-run rather than inventing a result for it.
   */
  ended: boolean;
}

/** Options for {@link readBlobFragment} and {@link readBlobFragments}. */
export interface ReadBlobOptions {
  /**
   * Directory to extract `resources/*` into. When given, large attachments
   * become relative links in the report instead of being inlined; when
   * omitted, every attachment is read straight out of the archive.
   */
  assetsDir?: string;
  /** Byte budgets governing attachment inlining. */
  budget?: AttachmentBudget;
}

/** The newest blob report version this importer understands. */
const MAX_BLOB_VERSION = 2;

/** Report options a blob import renders with — it has no reporter config. */
const BLOB_REPORT_OPTIONS: SummaryReport['options'] = {
  showFailedTests: true,
  showFlakyTests: true,
  showSlowestTests: DEFAULT_OPTIONS.showSlowestTests,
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
  theme: DEFAULT_OPTIONS.theme,
};

/**
 * The budget an import without an explicit one gets.
 *
 * A blob carries no reporter config, so the reporter's own defaults are the only
 * honest answer — an import that silently refused to inline a 700-byte screenshot
 * would render the same run differently depending on how it was collected.
 * The total is per-fragment: two blobs are two archives, not one 30MB report.
 */
function defaultBudget(): AttachmentBudget {
  return {
    perFile: DEFAULT_OPTIONS.html.maxEmbedBytes,
    remainingTotal: DEFAULT_OPTIONS.maxTotalInlineBytes,
    htmlDir: process.cwd(),
  };
}

/** Reads a property off an untyped params object. */
function field(source: unknown, key: string): unknown {
  return source && typeof source === 'object' ? (source as Record<string, unknown>)[key] : undefined;
}

/** Reads a non-empty string property. */
function str(source: unknown, key: string): string | undefined {
  const value = field(source, key);

  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Reads a finite number property. */
function num(source: unknown, key: string): number | undefined {
  const value = field(source, key);

  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Reads an array property. */
function arr(source: unknown, key: string): unknown[] {
  const value = field(source, key);

  return Array.isArray(value) ? value : [];
}

/** The suite nodes under a node, honouring both the v1 and v2 shapes. */
function entriesOf(node: BlobSuiteNode): BlobSuiteNode[] {
  if (Array.isArray(node.entries)) {
    return node.entries;
  }

  // v1 stored suites and tests as sibling arrays; Playwright's own moderniser
  // concatenates them in exactly this order.
  return [...(Array.isArray(node.suites) ? node.suites : []), ...(Array.isArray(node.tests) ? node.tests : [])];
}

/** Whether a suite-tree node is a test rather than a suite. */
function isTestNode(node: BlobSuiteNode): boolean {
  return typeof node.testId === 'string' && node.testId.length > 0;
}

/* -------------------------------------------------------------------------- */
/* Path scrubbing                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Rewrites a path produced on the machine that wrote the blob.
 *
 * A blob carries absolute paths from a runner that is not the machine doing the
 * merge. Publishing them would leak the producing runner's layout to everyone
 * who opens the report, so an absolute path under the run's `rootDir` becomes
 * relative to it and any other absolute path collapses to its basename.
 */
function scrubPath(value: string, rootDir: string | undefined): string {
  const posix = toPosix(value);

  if (!path.isAbsolute(value)) {
    return posix;
  }

  if (rootDir) {
    const root = toPosix(rootDir).replace(/\/+$/, '');

    if (posix.startsWith(`${root}/`)) {
      return posix.slice(root.length + 1);
    }
  }

  return posix.split('/').pop() ?? posix;
}

/** Removes the producing machine's absolute paths from free text. */
function scrubText(value: string, rootDir: string | undefined): string {
  if (!rootDir) {
    return value;
  }

  const root = toPosix(rootDir).replace(/\/+$/, '');

  return value.split(`${root}/`).join('').split(root).join('');
}

/** Rewrites every path inside a raw error so it names no foreign machine. */
function scrubError(error: RawTestError, rootDir: string | undefined): RawTestError {
  const location = error.location;

  return {
    ...error,
    ...(typeof error.message === 'string' ? { message: scrubText(error.message, rootDir) } : {}),
    ...(typeof error.stack === 'string' ? { stack: scrubText(error.stack, rootDir) } : {}),
    ...(typeof error.value === 'string' ? { value: scrubText(error.value, rootDir) } : {}),
    ...(location && typeof location.file === 'string'
      ? { location: { ...location, file: scrubPath(location.file, rootDir) } }
      : {}),
  };
}

/* -------------------------------------------------------------------------- */
/* Reconstruction                                                              */
/* -------------------------------------------------------------------------- */

/** Flattens every project's suite tree into planned tests. */
function collectPlanned(projects: BlobProject[]): PlannedTest[] {
  const planned: PlannedTest[] = [];

  for (const project of projects) {
    const projectName = project.name ?? 'default';

    for (const fileSuite of project.suites ?? []) {
      const fileSuiteTitle = fileSuite.title ?? fileSuite.location?.file ?? 'unknown.spec.ts';

      const visit = (node: BlobSuiteNode, trail: string[]): void => {
        for (const entry of entriesOf(node)) {
          if (isTestNode(entry)) {
            const location = entry.location ?? {};

            planned.push({
              blobTestId: entry.testId as string,
              project: projectName,
              entryTitle: entry.title ?? '(untitled test)',
              trail,
              fileSuiteTitle,
              location: {
                file: location.file ?? fileSuiteTitle,
                line: location.line ?? 0,
                ...(typeof location.column === 'number' ? { column: location.column } : {}),
              },
              tags: (entry.tags ?? []).filter((tag): tag is string => typeof tag === 'string'),
              annotations: (entry.annotations ?? [])
                .filter((annotation) => typeof annotation?.type === 'string')
                .map((annotation) => ({
                  type: annotation.type as string,
                  ...(annotation.description ? { description: annotation.description } : {}),
                })),
            });

            continue;
          }

          visit(entry, entry.title ? [...trail, entry.title] : trail);
        }
      };

      visit(fileSuite, []);
    }
  }

  return planned;
}

/**
 * Builds the `TestCase` stand-in `buildRecord` reads.
 *
 * `annotations` is deliberately left empty here and filled from the attempt's
 * `result.annotations` instead: a `test.info().annotations.push(...)` call lands
 * on the result, not on the test, and `buildRecord` only reads the test's.
 * Whatever the annotations contribute to the taxonomy is resolved separately by
 * {@link resolveBlobTaxonomy} so a blob-imported record matches a live one.
 */
function toTestCase(planned: PlannedTest): TestCase {
  const projectSuite = {
    type: 'project',
    title: planned.project,
    project: () => ({ use: {} }),
    parent: undefined,
  } as unknown as Suite;

  return {
    id: planned.blobTestId,
    title: planned.entryTitle,
    titlePath: () => ['', planned.project, planned.fileSuiteTitle, ...planned.trail, planned.entryTitle],
    location: planned.location,
    tags: planned.tags,
    annotations: [],
    parent: projectSuite,
  } as unknown as TestCase;
}

/**
 * Unions the static and runtime annotations, dropping a duplicate.
 *
 * Playwright carries a test's declared annotations on the suite-tree entry and
 * its runtime ones on every result, and a `test.skip()` lands on both — so a
 * blind concatenation would list the same `skip` twice.
 */
function mergeAnnotations(
  declared: { type: string; description?: string }[],
  runtime: { type: string; description?: string }[],
): { type: string; description?: string }[] {
  const seen = new Set<string>();
  const merged: { type: string; description?: string }[] = [];

  for (const annotation of [...declared, ...runtime]) {
    const key = `${annotation.type} ${annotation.description ?? ''}`;

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    merged.push(annotation);
  }

  return merged;
}

/**
 * The taxonomy for a blob-imported test.
 *
 * The live reporter resolves it from the test's static tags plus its runtime
 * annotations. A blob keeps those two apart — tags on the suite-tree entry,
 * annotations on the result — so they are recombined here rather than being
 * collapsed into one list, which would let a runtime annotation outrank a tag
 * the reporter would have preferred.
 */
function resolveBlobTaxonomy(
  planned: PlannedTest,
  annotations: { type: string; description?: string }[],
): TestRecord['taxonomy'] {
  const segments = [...planned.trail, planned.entryTitle];

  return resolveTaxonomy(
    planned.tags,
    annotations,
    segments.length > 1 ? (segments[0] as string) : 'General',
    path.basename(planned.location.file).replace(/\.(spec|test)\.[cm]?[jt]sx?$/, '') || 'General',
  );
}

/** Nests the flat step map into the recursive tree `collectSteps` expects. */
function toStepTree(result: BlobResult): BlobStepNode[] {
  const roots: BlobStepNode[] = [];

  for (const id of result.stepOrder) {
    const entry = result.steps.get(id);

    if (!entry) {
      continue;
    }

    const parent = entry.parentId ? result.steps.get(entry.parentId) : undefined;

    if (parent && parent.node !== entry.node) {
      parent.node.steps.push(entry.node);
      continue;
    }

    roots.push(entry.node);
  }

  return roots;
}

/** Materialises an attachment into the shape `readAttachment` consumes. */
function toAttachment(
  archive: ZipArchive,
  raw: BlobAttachment,
  options: ReadBlobOptions,
): { name: string; contentType: string; path?: string; body?: Buffer } | undefined {
  const name = raw.name;
  const contentType = raw.contentType ?? 'application/octet-stream';

  if (typeof name !== 'string' || name.length === 0) {
    return undefined;
  }

  if (raw.path) {
    const extracted = extractResource(archive, raw.path, options.assetsDir);

    if (extracted) {
      return { name, contentType, path: extracted };
    }

    const bytes = archive.read(raw.path);

    return bytes ? { name, contentType, body: bytes } : { name, contentType };
  }

  if (typeof raw.base64 === 'string') {
    return { name, contentType, body: Buffer.from(raw.base64, 'base64') };
  }

  return { name, contentType };
}

/** Writes a `resources/*` entry to the assets directory, returning its path. */
function extractResource(archive: ZipArchive, entryName: string, assetsDir: string | undefined): string | undefined {
  if (!assetsDir || !/^resources\/[^/\\]+$/.test(entryName)) {
    return undefined;
  }

  const bytes = archive.read(entryName);

  if (!bytes) {
    return undefined;
  }

  try {
    // `basename` is what neutralises a traversal attempt in the entry name.
    const target = path.resolve(assetsDir, path.basename(entryName));

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);

    return target;
  } catch {
    return undefined;
  }
}

/** Builds the `TestResult` stand-in `buildAttempt` and `buildRecord` read. */
function toTestResult(result: BlobResult, archive: ZipArchive, options: ReadBlobOptions): TestResult {
  const attachments = result.attachments
    .map((raw) => toAttachment(archive, raw, options))
    .filter((attachment): attachment is NonNullable<typeof attachment> => attachment !== undefined);

  const error = result.errors[0];

  return {
    retry: result.retry,
    status: result.status,
    duration: result.duration,
    startTime: new Date(result.startTime),
    errors: result.errors,
    ...(error ? { error } : {}),
    stdout: result.stdout,
    stderr: result.stderr,
    steps: toStepTree(result) as unknown as TestResult['steps'],
    attachments,
    annotations: result.annotations,
    workerIndex: result.workerIndex,
    parallelIndex: result.parallelIndex,
  } as unknown as TestResult;
}

/**
 * Playwright's own `computeTestCaseOutcome`, reimplemented over the statuses a
 * blob carries.
 *
 * `test.outcome()` is not available once the run is over, and approximating it
 * would silently reclassify a flaky test as failed — so the exact algorithm is
 * reproduced here.
 */
function computeBlobOutcome(expectedStatus: string, statuses: string[]): string {
  let skipped = 0;
  let expected = 0;
  let unexpected = 0;

  for (const status of statuses) {
    if (status === 'interrupted') {
      // Counted, but never read: an interrupted attempt makes the whole test
      // `skipped`, which the first branch below already produces.
      continue;
    }

    if (status === 'skipped' && expectedStatus === 'skipped') {
      skipped += 1;
    } else if (status === 'skipped') {
      // `didNotRun` in Playwright's own implementation — likewise never read.
      continue;
    } else if (status === expectedStatus) {
      expected += 1;
    } else {
      unexpected += 1;
    }
  }

  if (expected === 0 && unexpected === 0) return 'skipped';
  if (unexpected === 0) return 'expected';
  if (expected === 0 && skipped === 0) return 'unexpected';

  return 'flaky';
}

/** The reporter's own outcome mapping, applied to a reconstructed test. */
function resolveOutcome(expectedStatus: string, statuses: string[], finalStatus: string): TestOutcome {
  if (finalStatus === 'skipped') return 'skipped';
  if (finalStatus === 'timedOut') return 'timedOut';
  if (finalStatus === 'interrupted') return 'interrupted';

  switch (computeBlobOutcome(expectedStatus, statuses)) {
    case 'skipped':
      return 'skipped';
    case 'flaky':
      return 'flaky';
    case 'expected':
      return 'passed';
    case 'unexpected':
      return finalStatus === 'passed' ? 'passed' : 'failed';
    default:
      return finalStatus === 'passed' ? 'passed' : 'failed';
  }
}

/** Overall run status, mirroring the live reporter's `resolveStatus`. */
function resolveRunStatus(raw: string | undefined, failures: number): RunStatus {
  if (raw === 'timedout') return 'TIMEDOUT';
  if (raw === 'interrupted') return 'INTERRUPTED';

  return failures > 0 ? 'FAILED' : 'PASSED';
}

/* -------------------------------------------------------------------------- */
/* Entry points                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Reads one blob report into a shard fragment.
 *
 * Returns `undefined` — never throws — for anything that is not a blob report
 * this importer understands: a file that is not a zip, an archive without a
 * `report.jsonl`, a missing metadata event, or a newer blob version. One bad
 * upload in a matrix run must cost that shard's data, not the whole merge.
 */
export function readBlobFragment(file: string, options: ReadBlobOptions = {}): ShardFragment | undefined {
  let archive: ZipArchive;

  try {
    archive = new ZipArchive(file);
  } catch {
    return undefined;
  }

  try {
    return buildFragment(archive, options);
  } catch {
    return undefined;
  } finally {
    archive.close();
  }
}

/**
 * Reads every `*.zip` blob report in `dir`, sorted by shard index.
 *
 * Mirrors Playwright's own `sortedShardFiles`, which also filters on the `.zip`
 * suffix alone — a blob's name carries no shard information.
 */
export function readBlobFragments(dir: string, options: ReadBlobOptions = {}): ShardFragment[] {
  let entries: string[];

  try {
    entries = fs.readdirSync(path.resolve(dir));
  } catch {
    return [];
  }

  const fragments: ShardFragment[] = [];

  for (const entry of entries.filter((name) => name.endsWith('.zip')).sort()) {
    const fragment = readBlobFragment(path.resolve(dir, entry), options);

    if (fragment) {
      fragments.push(fragment);
    }
  }

  return fragments.sort((a, b) => a.shardIndex - b.shardIndex);
}

/** Replays a blob's event stream into a shard fragment. */
function buildFragment(archive: ZipArchive, options: ReadBlobOptions): ShardFragment | undefined {
  const jsonl = archive.read('report.jsonl');

  if (!jsonl) {
    return undefined;
  }

  const events: BlobEvent[] = [];

  for (const line of jsonl.toString('utf8').split('\n')) {
    const trimmed = line.trim();

    if (trimmed.length === 0) {
      continue;
    }

    const parsed: unknown = JSON.parse(trimmed);

    if (!parsed || typeof parsed !== 'object') {
      return undefined;
    }

    events.push(parsed as BlobEvent);
  }

  const metadata = events.find((event) => event.method === 'onBlobReportMetadata');
  const version = num(metadata?.params, 'version');

  if (version === undefined || version > MAX_BLOB_VERSION) {
    return undefined;
  }

  const config = field(events.find((event) => event.method === 'onConfigure')?.params, 'config');
  const rootDir = str(config, 'rootDir');
  const projects: BlobProject[] = events
    .filter((event) => event.method === 'onProject')
    .map((event) => field(event.params, 'project') as BlobProject)
    .filter((project): project is BlobProject => Boolean(project) && typeof project === 'object');

  const planned = collectPlanned(projects);
  const results = new Map<string, BlobResult>();
  const resultsByTest = new Map<string, string[]>();
  const expectedStatusByTest = new Map<string, string>();
  const globalErrors: string[] = [];

  const resultFor = (resultId: string, blobTestId: string): BlobResult => {
    const existing = results.get(resultId);

    if (existing) {
      return existing;
    }

    const created: BlobResult = {
      id: resultId,
      blobTestId,
      retry: 0,
      workerIndex: -1,
      parallelIndex: -1,
      startTime: Date.now(),
      duration: 0,
      status: 'unknown',
      errors: [],
      annotations: [],
      steps: new Map(),
      stepOrder: [],
      attachments: [],
      stdout: [],
      stderr: [],
      ended: false,
    };

    results.set(resultId, created);
    resultsByTest.set(blobTestId, [...(resultsByTest.get(blobTestId) ?? []), resultId]);

    return created;
  };

  for (const event of events) {
    const params = event.params;

    switch (event.method) {
      case 'onTestBegin': {
        const blobTestId = str(params, 'testId');
        const result = field(params, 'result');
        const resultId = str(result, 'id');

        if (!blobTestId || !resultId) {
          break;
        }

        const target = resultFor(resultId, blobTestId);

        target.retry = num(result, 'retry') ?? 0;
        target.workerIndex = num(result, 'workerIndex') ?? -1;
        target.parallelIndex = num(result, 'parallelIndex') ?? -1;
        target.startTime = num(result, 'startTime') ?? Date.now();
        break;
      }

      case 'onStepBegin': {
        const resultId = str(params, 'resultId');
        const blobTestId = str(params, 'testId');
        const step = field(params, 'step');
        const stepId = str(step, 'id');

        if (!resultId || !blobTestId || !stepId) {
          break;
        }

        const target = resultFor(resultId, blobTestId);

        target.steps.set(stepId, {
          node: {
            title: str(step, 'title') ?? '(untitled step)',
            category: str(step, 'category') ?? 'test.step',
            duration: 0,
            steps: [],
          },
          ...(str(step, 'parentStepId') ? { parentId: str(step, 'parentStepId') } : {}),
        });
        target.stepOrder.push(stepId);
        break;
      }

      case 'onStepEnd': {
        const resultId = str(params, 'resultId');
        const blobTestId = str(params, 'testId');
        const step = field(params, 'step');
        const stepId = str(step, 'id');

        if (!resultId || !blobTestId || !stepId) {
          break;
        }

        const entry = resultFor(resultId, blobTestId).steps.get(stepId);

        if (!entry) {
          break;
        }

        entry.node.duration = num(step, 'duration') ?? 0;

        const error = field(step, 'error');

        if (error && typeof error === 'object') {
          entry.node.error = {
            ...(str(error, 'message') ? { message: str(error, 'message') } : {}),
            ...(str(error, 'stack') ? { stack: str(error, 'stack') } : {}),
          };
        }
        break;
      }

      case 'onStdIO': {
        const resultId = str(params, 'resultId');
        const blobTestId = str(params, 'testId');
        const data = str(params, 'data');

        // Output with no result belongs to the worker, not to a test; the live
        // reporter never sees it either.
        if (!resultId || !blobTestId || data === undefined) {
          break;
        }

        const text = field(params, 'isBase64') === true ? Buffer.from(data, 'base64').toString('utf8') : data;
        const target = resultFor(resultId, blobTestId);

        (field(params, 'type') === 'stderr' ? target.stderr : target.stdout).push(text);
        break;
      }

      case 'onAttach': {
        const resultId = str(params, 'resultId');
        const blobTestId = str(params, 'testId');

        if (!resultId || !blobTestId) {
          break;
        }

        const target = resultFor(resultId, blobTestId);

        for (const attachment of arr(params, 'attachments')) {
          if (attachment && typeof attachment === 'object') {
            target.attachments.push(attachment as BlobAttachment);
          }
        }
        break;
      }

      case 'onTestEnd': {
        const test = field(params, 'test');
        const result = field(params, 'result');
        const blobTestId = str(test, 'testId');
        const resultId = str(result, 'id');

        if (!blobTestId || !resultId) {
          break;
        }

        const target = resultFor(resultId, blobTestId);

        target.ended = true;
        target.status = str(result, 'status') ?? 'unknown';
        target.duration = num(result, 'duration') ?? 0;
        target.errors = arr(result, 'errors')
          .filter((error): error is RawTestError => Boolean(error) && typeof error === 'object')
          .map((error) => scrubError(error, rootDir));
        target.annotations = arr(result, 'annotations')
          .filter((annotation) => typeof field(annotation, 'type') === 'string')
          .map((annotation) => ({
            type: str(annotation, 'type') as string,
            ...(str(annotation, 'description') ? { description: str(annotation, 'description') } : {}),
          }));

        const expectedStatus = str(test, 'expectedStatus');

        if (expectedStatus) {
          expectedStatusByTest.set(blobTestId, expectedStatus);
        }
        break;
      }

      case 'onError': {
        const error = field(params, 'error');
        const raw = str(error, 'message') ?? str(error, 'stack') ?? 'Unknown run-level error';
        const cleaned = cleanErrorMessage(
          redactSecrets(stripAnsi(scrubText(raw, rootDir))),
          MAX_GLOBAL_ERROR_LENGTH,
        );

        if (cleaned.length > 0 && !globalErrors.includes(cleaned)) {
          globalErrors.push(cleaned);
        }
        break;
      }

      default:
        break;
    }
  }

  const endParams = events.find((event) => event.method === 'onEnd')?.params;
  const endResult = field(endParams, 'result');
  const runStartMs = num(endResult, 'startTime') ?? Date.now();
  const durationMs = num(endResult, 'duration') ?? 0;

  const budget = options.budget ?? defaultBudget();
  const tests: TestRecord[] = [];
  const notRunTests: NotRunTest[] = [];

  for (const entry of planned) {
    // Only a result `onTestEnd` closed counts. An attempt that began and never
    // ended is a run that was killed mid-flight, and Playwright's own outcome
    // algorithm treats a `didNotRun` result as absent — so the test belongs in
    // `notRunTests`, not in the results with a fabricated `unknown` status.
    const allIds = resultsByTest.get(entry.blobTestId) ?? [];
    const resultIds = allIds.filter((id) => results.get(id)?.ended === true);
    const attempts: TestAttempt[] = resultIds
      .map((id) => results.get(id))
      .filter((result): result is BlobResult => result !== undefined)
      // The index is positional rather than `result.retry` for the same reason
      // the live path uses one: `buildRecord` flattens every attempt's
      // attachments, and a video's chapters need to find their way back to the
      // attempt that recorded it.
      .map((result, attemptIndex) => buildAttempt(toTestResult(result, archive, options), budget, attemptIndex));

    const title = [...entry.trail, entry.entryTitle].join(' › ');
    const file = relativePosix(entry.location.file);
    const line = entry.location.line;

    if (attempts.length === 0) {
      notRunTests.push({
        testId: `${entry.project}::${title}`,
        title,
        project: entry.project,
        file,
        line,
        // An attempt that began and never ended means the test was executing
        // when the run died; no attempt at all means it was never reached.
        interrupted: allIds.length > 0,
        rerunCommand: rerunCommandFor(file, line, entry.project),
      });

      continue;
    }

    const statuses = resultIds
      .map((id) => results.get(id)?.status)
      .filter((status): status is string => typeof status === 'string');
    const finalResult = results.get(resultIds[resultIds.length - 1] as string);
    const outcome = resolveOutcome(
      expectedStatusByTest.get(entry.blobTestId) ?? 'passed',
      statuses,
      finalResult?.status ?? 'unknown',
    );
    const shard = shardOf(metadata, config);
    const record = buildRecord({
      test: toTestCase(entry),
      outcome,
      attempts,
      ...(finalResult ? { finalResult: toTestResult(finalResult, archive, options) } : {}),
      maxErrorLength: DEFAULT_OPTIONS.maxErrorLength,
      customCategories: [],
      owners: {},
      runStartMs,
      shardIndex: shard.current,
      shardTotal: shard.total,
    });

    const annotations = mergeAnnotations(entry.annotations, finalResult?.annotations ?? []);
    const taxonomy = resolveBlobTaxonomy(entry, annotations);

    record.annotations = annotations;
    record.taxonomy = { ...taxonomy, owner: record.owner };
    record.severity = taxonomy.severity;

    tests.push(record);
  }

  if (tests.length === 0 && notRunTests.length === 0) {
    return undefined;
  }

  const history: HistoryFile = { version: 1, runs: [] };
  const customCategories = compileFailureCategories(undefined);

  enrichTests(tests, history, undefined, customCategories);

  const failures = tests.filter((test) => isFailureOutcome(test.outcome)).length;
  const shard = shardOf(metadata, config);
  const shardIndex = shard.current;
  const shardTotal = shard.total;
  const startedAt = new Date(runStartMs).toISOString();
  const finishedAt = new Date(runStartMs + durationMs).toISOString();
  const workers = num(config, 'workers') ?? 1;
  const projectNames = [...new Set(projects.map((project) => project.name).filter(Boolean) as string[])];
  const baseUrl = projects.find((project) => typeof project.use?.baseURL === 'string')?.use?.baseURL;

  const report = buildReport({
    title: DEFAULT_OPTIONS.title,
    status: resolveRunStatus(str(endResult, 'status'), failures),
    tests,
    wallTimeMs: durationMs,
    totalCpuMs: tests.reduce((sum, test) => sum + test.totalDurationMs, 0),
    history,
    previous: undefined,
    runNumber: 1,
    timestamp: finishedAt,
    context: { shards: { index: shardIndex, total: shardTotal } },
    environment: {
      // The blob names the machine that produced it, not the one merging it.
      // Reporting the merge host here would be a small lie in every report.
      node: 'unknown',
      platform: 'unknown',
      osRelease: '',
      playwright: str(config, 'version') ?? 'unknown',
      ...(typeof baseUrl === 'string' ? { baseUrl } : {}),
      workers,
      projects: projectNames,
    },
    thresholds: BLOB_REPORT_OPTIONS.qualityGate,
    knownIssues: [],
    customCategories,
    options: BLOB_REPORT_OPTIONS,
    shards: [
      {
        index: shardIndex,
        total: shardTotal,
        durationMs,
        passed: tests.filter((test) => test.outcome === 'passed').length,
        failed: failures,
        flaky: tests.filter((test) => test.outcome === 'flaky').length,
        skipped: tests.filter((test) => test.outcome === 'skipped').length,
        totalTests: tests.length,
        meta: { workers, startedAt },
      },
    ],
    merged: false,
    globalErrors,
    notRunTests: notRunTests.sort((a, b) => a.testId.localeCompare(b.testId)),
  });

  return {
    version: 3,
    shardIndex,
    shardTotal,
    startedAt,
    finishedAt,
    durationMs,
    workers,
    report,
  };
}

/** The shard this blob belongs to, preferring the metadata event. */
function shardOf(metadata: BlobEvent | undefined, config: unknown): { current: number; total: number } {
  const fromMetadata = field(metadata?.params, 'shard');
  const fromConfig = field(config, 'shard');
  const source = fromMetadata && typeof fromMetadata === 'object' ? fromMetadata : fromConfig;

  return {
    current: num(source, 'current') ?? 1,
    total: num(source, 'total') ?? 1,
  };
}
