import * as fs from 'fs';
import * as path from 'path';

import { readBlobFragments } from './blob';
import type { AttachmentBudget } from './collector';
import type { SummaryReport } from './types';

/** A shard fragment written by one CI matrix job. */
export interface ShardFragment {
  /** Schema version of this fragment. */
  version: 3;
  /** 1-based shard index. */
  shardIndex: number;
  shardTotal: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  workers: number;
  report: SummaryReport;
}

/** How to read the inputs of a merge. */
export interface ReadShardOptions {
  /**
   * Directory to extract blob attachment resources into. When given, a large
   * attachment becomes a relative link in the report instead of being inlined.
   */
  assetsDir?: string;
  /** Byte budgets governing attachment inlining. */
  budget?: AttachmentBudget;
}

/** File name for a shard fragment, e.g. `shard-2-of-4.json`. */
export function shardFileName(index: number, total: number): string {
  return `shard-${index}-of-${total}.json`;
}

/**
 * Writes a shard fragment. Returns the absolute path, or `undefined` when the
 * directory could not be created or written — a shard that cannot report must
 * never fail the job that produced it.
 */
export function writeShardFragment(dir: string, fragment: ShardFragment): string | undefined {
  try {
    const target = path.resolve(dir);
    fs.mkdirSync(target, { recursive: true });

    const file = path.join(target, shardFileName(fragment.shardIndex, fragment.shardTotal));
    fs.writeFileSync(file, `${JSON.stringify(fragment)}\n`, 'utf8');

    return file;
  } catch {
    return undefined;
  }
}

/** Structural guard for a fragment read off disk. */
function isShardFragment(value: unknown): value is ShardFragment {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const fragment = value as Partial<ShardFragment>;

  return (
    typeof fragment.shardIndex === 'number' &&
    typeof fragment.shardTotal === 'number' &&
    typeof fragment.report === 'object' &&
    fragment.report !== null
  );
}

/**
 * Reads every merge input in `dir`, sorted by shard index.
 *
 * Both shapes a CI matrix produces are accepted and may be mixed in one
 * directory: the `shard-<n>-of-<m>.json` fragments this reporter writes, and
 * Playwright's own blob reports (`*.zip`).
 *
 * A shard present in *both* shapes is read once. A job that runs the blob
 * reporter and this reporter together is a perfectly ordinary setup, and
 * without the dedupe the merged report would carry two shard cards for one
 * shard — doubling that shard's share of the wall clock, the CPU total and the
 * test count the load spread is computed from. The JSON fragment wins: it is
 * the one written with the reporter's real options, so its failure categories,
 * owners and known issues survive the merge, which a blob cannot carry.
 *
 * Unparseable files are skipped rather than thrown — one bad upload in a
 * matrix run should cost you that shard's data, not the whole merged report.
 */
export function readShardFragments(dir: string, options: ReadShardOptions = {}): ShardFragment[] {
  let entries: string[];

  try {
    entries = fs.readdirSync(path.resolve(dir));
  } catch {
    return [];
  }

  /** One fragment per shard index, the JSON shape first so it wins a collision. */
  const byShard = new Map<number, ShardFragment>();

  for (const entry of entries) {
    if (!/^shard-\d+-of-\d+\.json$/.test(entry)) {
      continue;
    }

    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(path.resolve(dir, entry), 'utf8'));

      if (isShardFragment(parsed)) {
        byShard.set(parsed.shardIndex, parsed);
      }
    } catch {
      // Skip the unreadable fragment.
    }
  }

  // Blob reports carry no shard index in their file name — the index only
  // appears once the archive is opened — so every archive has to be read before
  // a collision can be known. Reading extracts `resources/*` to disk, so a
  // superseded blob leaves its own extracted attachments behind in the assets
  // directory: dead files the merged report never links to. A merge whose
  // directory holds both shapes therefore costs disk for the shape that lost,
  // and only that.
  for (const fragment of readBlobFragments(dir, options)) {
    if (!byShard.has(fragment.shardIndex)) {
      byShard.set(fragment.shardIndex, fragment);
    }
  }

  return [...byShard.values()].sort((a, b) => a.shardIndex - b.shardIndex);
}
