import * as fs from 'fs';
import * as path from 'path';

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
 * Reads every `shard-*.json` fragment in `dir`, sorted by shard index.
 *
 * Unparseable files are skipped rather than thrown — one bad upload in a
 * matrix run should cost you that shard's data, not the whole merged report.
 */
export function readShardFragments(dir: string): ShardFragment[] {
  let entries: string[];

  try {
    entries = fs.readdirSync(path.resolve(dir));
  } catch {
    return [];
  }

  const fragments: ShardFragment[] = [];

  for (const entry of entries) {
    if (!/^shard-\d+-of-\d+\.json$/.test(entry)) {
      continue;
    }

    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(path.resolve(dir, entry), 'utf8'));

      if (isShardFragment(parsed)) {
        fragments.push(parsed);
      }
    } catch {
      // Skip the unreadable fragment.
    }
  }

  return fragments.sort((a, b) => a.shardIndex - b.shardIndex);
}
