import * as fs from 'fs';
import * as path from 'path';

import {
  buildTestHistorySignal,
  findQuarantineCandidates,
} from './shared/history-signals';
import { computePassRate } from './shared/metrics';
import type {
  HistoryFile,
  HistoryOutcome,
  HistoryRun,
  HistoryTestEntry,
  TestRecord,
} from './types';

export { buildTestHistorySignal, findQuarantineCandidates };

/** How many runs are kept in the file, unless the caller overrides it. */
const DEFAULT_LIMIT = 20;

/**
 * Reads the history file, degrading to an empty history on every failure mode.
 *
 * A corrupt file, a file from a future schema version, or a file that is not
 * JSON at all must never crash a test run — a report is worth less than the
 * run that produced it.
 */
export function readHistory(file: string | false): HistoryFile {
  if (!file) {
    return { version: 1, runs: [] };
  }

  try {
    const raw = fs.readFileSync(path.resolve(file), 'utf8');
    const parsed: unknown = JSON.parse(raw);

    if (!parsed || typeof parsed !== 'object') {
      return { version: 1, runs: [] };
    }

    const runs = (parsed as { runs?: unknown }).runs;

    if (!Array.isArray(runs)) {
      return { version: 1, runs: [] };
    }

    return { version: 1, runs: runs.filter(isHistoryRun) };
  } catch {
    return { version: 1, runs: [] };
  }
}

/** Structural guard for a run read off disk. */
function isHistoryRun(value: unknown): value is HistoryRun {
  if (!value || typeof value !== 'object') {
    return false;
  }

  const run = value as Partial<HistoryRun>;

  return typeof run.runNumber === 'number' && typeof run.tests === 'object' && run.tests !== null;
}

/** The most recent run in the file, or `undefined` for a first run. */
export function previousRun(history: HistoryFile): HistoryRun | undefined {
  return history.runs[history.runs.length - 1];
}

/** The next run number, continuing from whatever is already in the file. */
export function nextRunNumber(history: HistoryFile): number {
  return history.runs.reduce((highest, run) => Math.max(highest, run.runNumber), 0) + 1;
}

/** Maps a reporter outcome onto the compact outcome stored in history. */
export function toHistoryOutcome(outcome: TestRecord['outcome']): HistoryOutcome {
  // A timeout and an interruption are both failures; history keeps the four
  // compact buckets so a diff never has to reason about sub-kinds.
  if (outcome === 'timedOut' || outcome === 'interrupted') {
    return 'failed';
  }

  return outcome;
}

/** Builds the history entry for one test. */
function toHistoryEntry(test: TestRecord): HistoryTestEntry {
  return {
    outcome: toHistoryOutcome(test.outcome),
    durationMs: test.totalDurationMs,
    ...(test.fingerprint ? { fingerprint: test.fingerprint } : {}),
  };
}

/**
 * Builds the run record to append to the history file.
 *
 * The pass rate is stored **unrounded** so a later diff can subtract true
 * floats and format once — rounding at write time would make a `+18.8pp`
 * delta silently become `+18.7pp`.
 */
export function buildHistoryRun(input: {
  runNumber: number;
  timestamp: string;
  branch?: string;
  commit?: string;
  passRate: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  total: number;
  durationMs: number;
  tests: TestRecord[];
}): HistoryRun {
  const tests: Record<string, HistoryTestEntry> = {};

  for (const test of input.tests) {
    tests[test.testId] = toHistoryEntry(test);
  }

  return {
    runNumber: input.runNumber,
    timestamp: input.timestamp,
    ...(input.branch ? { branch: input.branch } : {}),
    ...(input.commit ? { commit: input.commit } : {}),
    passRate: input.passRate,
    passed: input.passed,
    failed: input.failed,
    flaky: input.flaky,
    skipped: input.skipped,
    total: input.total,
    durationMs: input.durationMs,
    tests,
  };
}

/**
 * Appends a run and prunes to `limit`, newest kept.
 *
 * Returns the updated file rather than mutating in place so the caller can
 * inspect it without re-reading from disk.
 */
export function appendRun(history: HistoryFile, run: HistoryRun, limit = DEFAULT_LIMIT): HistoryFile {
  const runs = [...history.runs, run];

  return { version: 1, runs: runs.slice(-Math.max(1, limit)) };
}

/** Writes the history file, creating parent directories. Never throws. */
export function writeHistory(file: string | false, history: HistoryFile): boolean {
  if (!file) {
    return false;
  }

  try {
    const target = path.resolve(file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `${JSON.stringify(history, null, 2)}\n`, 'utf8');

    return true;
  } catch {
    return false;
  }
}

/**
 * Merges several history files into one, keeping every run and de-duplicating
 * by run number. Used by the shard merger so parallel jobs do not clobber each
 * other's history.
 *
 * Every shard reads the *same* history file before it runs, so each fragment
 * carries a full copy of every earlier run. Summing the per-run counters would
 * therefore multiply a shared run by the shard count — which is exactly what
 * happens if two inputs contribute the same test id twice.
 *
 * Instead the merged run's counters are recomputed from the unioned test map,
 * which is the only source that cannot be double-counted: a test belongs to one
 * shard, so counting the union is always correct.
 */
export function mergeHistories(histories: HistoryFile[]): HistoryFile {
  const byRunNumber = new Map<number, HistoryRun>();

  for (const history of histories) {
    for (const run of history.runs) {
      const existing = byRunNumber.get(run.runNumber);

      if (!existing) {
        byRunNumber.set(run.runNumber, run);
        continue;
      }

      // Parallel shards share a run number but own disjoint tests — union them.
      const tests = { ...existing.tests, ...run.tests };
      const counts = countOutcomes(tests);

      byRunNumber.set(run.runNumber, {
        ...existing,
        ...run,
        tests,
        ...counts,
        // A shard only knows how long *it* took; the merged run is the longest.
        durationMs: Math.max(existing.durationMs, run.durationMs),
        passRate: computePassRate(counts.passed, counts.failed, counts.flaky, counts.skipped),
      });
    }
  }

  return {
    version: 1,
    runs: [...byRunNumber.values()].sort((a, b) => a.runNumber - b.runNumber),
  };
}

/** Recounts the result buckets from a unioned test map. */
function countOutcomes(tests: Record<string, HistoryTestEntry>): {
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  total: number;
} {
  const counts = { passed: 0, failed: 0, flaky: 0, skipped: 0, total: 0 };

  for (const entry of Object.values(tests)) {
    counts.total += 1;

    switch (entry.outcome) {
      case 'passed':
        counts.passed += 1;
        break;
      case 'failed':
        counts.failed += 1;
        break;
      case 'flaky':
        counts.flaky += 1;
        break;
      case 'skipped':
        counts.skipped += 1;
        break;
    }
  }

  return counts;
}
