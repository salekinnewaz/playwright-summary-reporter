/**
 * Payload compaction and expansion.
 *
 * A 10,000-test run serialises to roughly 21MB of JSON. A file that size is
 * one nobody opens, and the cost is paid twice: once on disk and once in the
 * browser, which has to parse every byte before it can draw the first row.
 *
 * So the HTML file carries a *transport* of the report rather than the report
 * itself. Three things happen on the way out, and every one of them is
 * reversible or provably unreachable:
 *
 *   1. A passing or skipped test keeps its identity, its timing and its
 *      history signal, and drops the detail a reader can only reach by opening
 *      a test that has nothing to triage: steps, console output, network,
 *      attachments, source snippets and error stacks.
 *   2. Attachments are interned. A screenshot Playwright re-attaches on every
 *      retry is stored once and referenced by index from every attempt — the
 *      same bytes never appear twice.
 *   3. Text previews are capped, with an explicit `truncated` marker so the UI
 *      can say the text was cut rather than silently showing half a log.
 *
 * {@link expandReport} is the inverse and runs in the browser before anything
 * renders, so no component ever sees a compacted shape. Anything that would be
 * lost rather than moved — a failing test's detail, a cluster's membership, a
 * diff's membership — is kept intact.
 *
 * Nothing here may touch Node built-ins: the viewer imports it.
 */

import { rerunCommandFor } from './paths';
import type {
  Attachment,
  FailureCluster,
  SummaryReport,
  TestAttempt,
  TestRecord,
  WireReport,
  WireTestRecord,
} from '../types';

/**
 * The title path a test is displayed under.
 *
 * Shared with the collector for the same reason {@link rerunCommandFor} is:
 * the wire format carries neither, so the reporter and the viewer have to build
 * the identical string or a table cell and its drawer would disagree.
 */
export function fullTitleFor(project: string, title: string): string {
  return `${project} › ${title}`;
}

/**
 * The most text a single attachment preview carries on the wire.
 *
 * Playwright's `error-context` attachment is a full DOM snapshot and runs to
 * megabytes on a large page. The report needs enough of it to recognise the
 * failure, not the whole document, and a cap is what stops one attachment from
 * dominating a report whose budget is 3MB.
 */
export const MAX_PREVIEW_CHARS = 2_048;

/** Appended to a preview cut at {@link MAX_PREVIEW_CHARS}. */
export const TRUNCATION_MARKER = '… truncated';

/**
 * Fields a passing or skipped test does not carry on the wire.
 *
 * Every one of them is detail reachable only from the test drawer, and the
 * drawer for a test that passed has nothing to triage. The outcome, the title,
 * the location, the timing, the owner, the severity and the history signal are
 * all kept — those drive the table, the filters, the sorts and every aggregate
 * the report computes.
 */
const DETAIL_FIELDS = [
  'stdout',
  'stderr',
  'network',
  'tags',
  'annotations',
  'errors',
  'errorStack',
  'snippet',
  'visualDiff',
  'pixelMismatch',
  'errorExpected',
  'errorReceived',
] as const;

/**
 * Fields dropped from *every* test, whatever its outcome.
 *
 * Both are pure functions of fields that survive compaction, so the wire never
 * carries them and the viewer never trusts a stale copy: {@link expandReport}
 * rebuilds each one through the same helper the reporter used.
 */
const DERIVED_FIELDS = ['fullTitle', 'rerunCommand'] as const;

/** Whether a test's detail can be dropped without changing what triage can see. */
function isDetailFree(outcome: TestRecord['outcome']): boolean {
  return outcome === 'passed' || outcome === 'skipped';
}

/** Caps a text preview, marking it when the cap actually bit. */
function capPreview(attachment: Attachment): Attachment {
  if (attachment.kind !== 'text' || typeof attachment.preview !== 'string') {
    return attachment;
  }

  if (attachment.preview.length <= MAX_PREVIEW_CHARS) {
    return attachment;
  }

  return {
    ...attachment,
    preview: `${attachment.preview.slice(0, MAX_PREVIEW_CHARS)}\n${TRUNCATION_MARKER}`,
    truncated: true,
  };
}

/**
 * Compacts a report for embedding in the HTML file.
 *
 * The input is never mutated: the reporter still writes the full report to its
 * shard fragment, to the Markdown and to every other output, all of which keep
 * their existing shape. Only the HTML pays the compaction.
 */
export function compactReport(report: SummaryReport): WireReport {
  const table: Attachment[] = [];
  const interned = new Map<string, number>();

  /** Returns the index of `attachment`, adding it to the table on first sight. */
  const intern = (attachment: Attachment): number => {
    const capped = capPreview(attachment);
    const key = JSON.stringify(capped);
    const existing = interned.get(key);

    if (existing !== undefined) {
      return existing;
    }

    interned.set(key, table.length);
    table.push(capped);

    return table.length - 1;
  };

  const tests: WireTestRecord[] = report.tests.map((test) => {
    // Derived fields go from every test; detail fields only from the ones whose
    // drawer has nothing to triage.
    const base: Record<string, unknown> = { ...test };

    for (const field of DERIVED_FIELDS) {
      delete base[field];
    }

    if (isDetailFree(test.outcome)) {
      for (const field of DETAIL_FIELDS) {
        delete base[field];
      }

      // Empty rather than absent: the drawer reads `test.attempts.length` and
      // `test.attachments.length` without a guard, and an absent array would
      // turn every passing row into a render error the moment it is opened.
      const attempts: WireTestRecord['attempts'] = test.attempts.map((attempt) => ({
        retry: attempt.retry,
        status: attempt.status,
        durationMs: attempt.durationMs,
        startTime: attempt.startTime,
        steps: [],
        attachments: [],
      }));

      return {
        ...(base as WireTestRecord),
        stdout: '',
        stderr: '',
        network: [],
        tags: [],
        annotations: [],
        attachments: [],
        attempts,
        // Says "the report does not carry this", which is true, rather than
        // leaving the drawer to read an empty array as "the test had none".
        detailTrimmed: true,
      };
    }

    return {
      ...(base as WireTestRecord),
      attachments: test.attachments.map(intern),
      attempts: test.attempts.map((attempt) => ({
        ...attempt,
        attachments: attempt.attachments.map(intern),
      })),
    };
  });

  return {
    ...report,
    compact: 1,
    attachments: table,
    tests,
    diff: {
      ...report.diff,
      // Test ids, not whole records. The UI only ever renders these as counts
      // and as filter presets over `report.tests`, both of which the expanded
      // report rebuilds from the ids.
      newFailures: report.diff.newFailures.map((test) => test.testId),
      stillFailing: report.diff.stillFailing.map((test) => test.testId),
      newlyFixed: report.diff.newlyFixed.map((test) => test.testId),
      slower: report.diff.slower.map((test) => test.testId),
    },
    clusters: report.clusters.map((cluster) => {
      const { titles: _titles, ...rest } = cluster;

      return rest;
    }),
    timeline: report.timeline.map((lane) => ({
      ...lane,
      segments: lane.segments.map((segment) =>
        // The label duplicates the test's own title, which the segment already
        // reaches through `testId`. Kept for the two synthetic segments, which
        // have no test behind them.
        segment.kind === 'test' ? { ...segment, label: '' } : segment,
      ),
    })),
  };
}

/**
 * Expands a wire payload back into a full report.
 *
 * Runs once, in the browser, before the first render. It accepts both shapes —
 * a compacted payload and a plain v3 one — because an imported JSON report and
 * a hand-built payload never go through {@link compactReport}.
 */
export function expandReport(payload: SummaryReport | WireReport): SummaryReport {
  const wire = payload as WireReport;

  if (wire.compact !== 1) {
    return payload as SummaryReport;
  }

  const table = wire.attachments ?? [];

  /** Resolves attachment indices, dropping any that point outside the table. */
  const resolveAttachments = (indices: number[]): Attachment[] =>
    indices
      .map((index) => table[index])
      .filter((attachment): attachment is Attachment => attachment !== undefined);

  const tests: TestRecord[] = wire.tests.map((test) => {
    const attachments = resolveAttachments(test.attachments);
    const attempts: TestAttempt[] = test.attempts.map((attempt) => ({
      ...attempt,
      attachments: resolveAttachments(attempt.attachments),
    }));

    return {
      ...test,
      // Derived rather than transported. Both are pure functions of fields that
      // survive compaction, so the reporter and the viewer build the same string
      // from the same inputs — there is no second definition to drift.
      fullTitle: fullTitleFor(test.project, test.title),
      rerunCommand: rerunCommandFor(test.file, test.line, test.project),
      attachments,
      attempts,
    };
  });

  const byId = new Map(tests.map((test) => [test.testId, test]));

  /** Rebuilds a diff bucket from its ids, dropping any id with no record. */
  const resolve = (ids: string[]): TestRecord[] =>
    ids.map((id) => byId.get(id)).filter((test): test is TestRecord => test !== undefined);

  const clusters: FailureCluster[] = wire.clusters.map((cluster) => ({
    ...cluster,
    titles: cluster.tests.map((id) => byId.get(id)?.title ?? id),
  }));

  return {
    ...(wire as unknown as SummaryReport),
    tests,
    clusters,
    diff: {
      ...wire.diff,
      newFailures: resolve(wire.diff.newFailures),
      stillFailing: resolve(wire.diff.stillFailing),
      newlyFixed: resolve(wire.diff.newlyFixed),
      slower: resolve(wire.diff.slower),
    },
    timeline: wire.timeline.map((lane) => ({
      ...lane,
      segments: lane.segments.map((segment) => {
        if (segment.kind !== 'test' || segment.label !== '') {
          return segment;
        }

        const test = segment.testId ? byId.get(segment.testId) : undefined;

        return test ? { ...segment, label: test.title } : segment;
      }),
    })),
  };
}
