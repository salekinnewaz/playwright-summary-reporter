import { computePassRate, formatDuration, formatFailedCount, formatPassRate1, formatPassRateDelta } from './metrics';
import type { HistoryOutcome, Severity, TestOutcome, TestRecord } from './data';

export { computePassRate, formatDuration, formatFailedCount, formatPassRate1, formatPassRateDelta };

/** Joins class names, dropping falsy entries. */
export function cx(...values: (string | false | undefined | null)[]): string {
  return values.filter(Boolean).join(' ');
}

/** The status chip class for an outcome. */
export function outcomeChip(outcome: TestOutcome): string {
  switch (outcome) {
    case 'passed':
      return 'chip chip-passed';
    case 'failed':
      return 'chip chip-failed';
    case 'timedOut':
      return 'chip chip-timeout';
    case 'interrupted':
      return 'chip chip-failed';
    case 'flaky':
      return 'chip chip-flaky';
    case 'skipped':
      return 'chip chip-skipped';
    default:
      return 'chip';
  }
}

/** The label shown for an outcome. */
export function outcomeLabel(outcome: TestOutcome): string {
  switch (outcome) {
    case 'passed':
      return 'Passed';
    case 'failed':
      return 'Failed';
    case 'timedOut':
      return 'Timed out';
    case 'interrupted':
      return 'Interrupted';
    case 'flaky':
      return 'Flaky';
    case 'skipped':
      return 'Skipped';
    default:
      return outcome;
  }
}

/** The CSS colour variable for an outcome's *graphic* form. */
export function outcomeColor(outcome: TestOutcome | HistoryOutcome): string {
  switch (outcome) {
    case 'passed':
      return 'var(--passed)';
    case 'failed':
    case 'interrupted':
      return 'var(--failed)';
    case 'timedOut':
      return 'var(--timeout)';
    case 'flaky':
      return 'var(--flaky)';
    case 'skipped':
      return 'var(--skipped)';
    default:
      return 'var(--muted)';
  }
}

/**
 * The CSS colour variable for an outcome rendered as *text*.
 *
 * Deliberately not `outcomeColor`: the graphic token is tuned for 3:1 against a
 * surface, which is not enough for a number someone has to read. See the token
 * table in `styles.css`.
 */
export function outcomeTextColor(outcome: TestOutcome | HistoryOutcome): string {
  switch (outcome) {
    case 'passed':
      return 'var(--passed-text)';
    case 'failed':
    case 'interrupted':
      return 'var(--failed-text)';
    case 'timedOut':
      return 'var(--timeout-text)';
    case 'flaky':
      return 'var(--flaky-text)';
    case 'skipped':
      return 'var(--skipped-text)';
    default:
      return 'var(--muted)';
  }
}

/** The chip class for a severity. */
export function severityChip(severity: Severity): string {
  switch (severity) {
    case 'blocker':
      return 'chip chip-failed';
    case 'critical':
      return 'chip chip-timeout';
    case 'normal':
      return 'chip chip-flaky';
    case 'minor':
      return 'chip chip-info';
    case 'trivial':
      return 'chip chip-skipped';
    default:
      return 'chip';
  }
}

/** Capitalises the first character. */
export function titleCase(value: string): string {
  return value.length === 0 ? value : `${value[0]?.toUpperCase() ?? ''}${value.slice(1)}`;
}

/** Copies text to the clipboard, falling back to a hidden textarea. */
export async function copyText(value: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);

      return true;
    }
  } catch {
    // Fall through to the legacy path — `file://` often blocks the async API.
  }

  try {
    const area = document.createElement('textarea');

    area.value = value;
    area.setAttribute('readonly', 'true');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);

    return ok;
  } catch {
    return false;
  }
}

/** Downloads a string as a file. */
export function downloadText(filename: string, value: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([value], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');

  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

/** Sorts tests by a named criterion. */
export type SortBy = 'duration' | 'title' | 'status' | 'owner' | 'project';

const STATUS_RANK: Record<TestOutcome, number> = {
  failed: 0,
  timedOut: 1,
  interrupted: 2,
  flaky: 3,
  passed: 4,
  skipped: 5,
};

/** Applies the active sort. */
export function sortTests(tests: TestRecord[], sortBy: SortBy, direction: 1 | -1): TestRecord[] {
  const sorted = [...tests];

  sorted.sort((a, b) => {
    switch (sortBy) {
      case 'duration':
        return (b.totalDurationMs - a.totalDurationMs) * direction;
      case 'title':
        return a.title.localeCompare(b.title) * direction;
      case 'owner':
        return a.owner.localeCompare(b.owner) * direction;
      case 'project':
        return a.project.localeCompare(b.project) * direction;
      case 'status':
      default:
        return (STATUS_RANK[a.outcome] - STATUS_RANK[b.outcome]) * direction;
    }
  });

  return sorted;
}

/** Groups tests by a key for the Tests table. */
export type GroupBy = 'none' | 'file' | 'project' | 'owner' | 'epic';

/** Groups tests, preserving the current sort inside each group. */
export function groupTests(tests: TestRecord[], groupBy: GroupBy): [string, TestRecord[]][] {
  if (groupBy === 'none') {
    return [['', tests]];
  }

  const groups = new Map<string, TestRecord[]>();

  for (const test of tests) {
    const key =
      groupBy === 'file'
        ? test.file
        : groupBy === 'project'
          ? test.project
          : groupBy === 'owner'
            ? test.owner
            : test.taxonomy.epic;

    const bucket = groups.get(key) ?? [];

    bucket.push(test);
    groups.set(key, bucket);
  }

  return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

/** Escapes a value for use inside a Markdown table cell. */
export function escapeMarkdownCell(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
}

/** Formats a timestamp for the run-context bar. */
export function formatTimestamp(iso: string): string {
  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) {
    return iso;
  }

  return date.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

/** A stable deep link for a test row. */
export function testDeepLink(testId: string): string {
  return `#/tests?test=${encodeURIComponent(testId)}`;
}
