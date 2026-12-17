import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { DurationHistogram } from './charts';
import { Chip, CopyButton, Empty, SectionHeader, TableWrap } from './ui';
import {
  cx,
  formatDuration,
  formatPassRate1,
  groupTests,
  outcomeChip,
  outcomeColor,
  outcomeLabel,
  severityChip,
  sortTests,
  titleCase,
  type GroupBy,
  type SortBy,
} from './lib';
import {
  computeLoadSpread,
  computePassRate,
  computeShardSpeedup,
  formatPixelMismatch,
  roundHalfUp,
} from './metrics';
import {
  initialWindow,
  TABLE_MIN_WIDTH,
  TESTS_VIEWPORT_PX,
  ROW_HEIGHT,
  windowFor,
} from '../../src/shared/virtual-window';
import type { FailureCluster, SummaryReport, TestRecord } from './data';

/* -------------------------------------------------------------------------- */
/* Behaviors & Severity                                                        */
/* -------------------------------------------------------------------------- */

/** The severity risk cards. */
export function SeverityCards({
  report,
  onFilterSeverity,
}: {
  report: SummaryReport;
  onFilterSeverity: (severity: string) => void;
}): React.ReactElement {
  return (
    <section className="card">
      <SectionHeader title="Severity risk" subtitle="Open means unmuted failures at that severity." />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 12 }}>
        {report.severities.map((severity) => (
          <button
            key={severity.severity}
            type="button"
            className="card-2"
            onClick={() => onFilterSeverity(severity.severity)}
            style={{ padding: 14, textAlign: 'left', cursor: 'pointer', border: '1px solid var(--border)' }}
            data-testid={`severity-${severity.severity}`}
          >
            <span className={severityChip(severity.severity)}>{titleCase(severity.severity)}</span>
            <div className="num t-card" style={{ marginTop: 8 }}>
              {severity.open} open
            </div>
            <div className="t-meta num">
              {severity.total} test(s) · {severity.failed} failed · {severity.flaky} flaky
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}

/** The collapsible Epic → Feature → Story tree. */
export function EpicTree({
  report,
  ownerFilter,
  search,
}: {
  report: SummaryReport;
  ownerFilter: string;
  search: string;
}): React.ReactElement {
  const [open, setOpen] = useState<Record<string, boolean>>({});

  const epics = useMemo(() => {
    if (!ownerFilter && !search) {
      return report.epics;
    }

    const needle = search.trim().toLowerCase();

    return report.epics
      .map((epic) => ({
        ...epic,
        features: epic.features
          .map((feature) => ({
            ...feature,
            stories: feature.stories.filter((story) => {
              if (ownerFilter) {
                return report.tests.some(
                  (test) =>
                    test.taxonomy.story === story.name &&
                    test.taxonomy.feature === feature.name &&
                    test.owner === ownerFilter,
                );
              }

              if (needle) {
                return story.name.toLowerCase().includes(needle) || feature.name.toLowerCase().includes(needle);
              }

              return true;
            }),
          }))
          .filter((feature) => feature.stories.length > 0),
      }))
      .filter((epic) => epic.features.length > 0);
  }, [report.epics, report.tests, ownerFilter, search]);

  if (epics.length === 0) {
    return (
      <section className="card">
        <SectionHeader title="Behaviors" />
        <Empty title="No matching behaviors" detail="Clear the owner or search filter." />
      </section>
    );
  }

  return (
    <section className="card">
      <SectionHeader
        title="Behaviors"
        subtitle="Epic › Feature › Story, with health computed from executed tests only."
      />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {epics.map((epic) => {
          const key = `epic:${epic.name}`;
          const expanded = open[key] ?? true;

          return (
            <div key={epic.name} className="card-2" style={{ padding: 14 }}>
              <button
                type="button"
                className="btn btn-ghost"
                aria-expanded={expanded}
                onClick={() => setOpen((state) => ({ ...state, [key]: !expanded }))}
                style={{ width: '100%', justifyContent: 'space-between' }}
              >
                <span className="t-card">{epic.name}</span>
                <span className="num t-meta">
                  {formatPassRate1(computePassRate(epic.passed, epic.failed, epic.flaky))} · {epic.total} test(s)
                </span>
              </button>

              {expanded ? (
                <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {epic.features.map((feature) => {
                    const featureKey = `feature:${epic.name}/${feature.name}`;
                    const featureOpen = open[featureKey] ?? true;

                    return (
                      <div key={feature.name} style={{ paddingLeft: 16 }}>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          aria-expanded={featureOpen}
                          onClick={() => setOpen((state) => ({ ...state, [featureKey]: !featureOpen }))}
                          style={{ width: '100%', justifyContent: 'space-between' }}
                        >
                          <span className="t-body">{feature.name}</span>
                          <span className="num t-meta">
                            {formatPassRate1(computePassRate(feature.passed, feature.failed, feature.flaky))}
                          </span>
                        </button>

                        {featureOpen ? (
                          <div style={{ paddingLeft: 16, marginTop: 4 }}>
                            {feature.stories.map((story) => (
                              <div
                                key={story.name}
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  gap: 8,
                                  padding: '4px 0',
                                }}
                              >
                                <span className="t-body">{story.name}</span>
                                <span className="num t-meta">
                                  {formatPassRate1(computePassRate(story.passed, story.failed, story.flaky))} ·{' '}
                                  {story.total} test(s)
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                <CopyButton
                  value={`npx playwright test --grep "@epic:${epic.name}"`}
                  label={`Rerun ${epic.name}`}
                />
                <CopyButton
                  value={`test('name', { tag: ['@epic:${epic.name}', '@feature:<feature>', '@story:<story>', '@severity:normal', '@owner:<team>'] }, async ({ page }) => {});`}
                  label="Copy tagging snippet"
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Tests                                                                       */
/* -------------------------------------------------------------------------- */

/** The fixed column widths, in pixels — the first column takes the rest. */
const COLUMN_WIDTHS = {
  status: 170,
  project: 110,
  owner: 150,
  duration: 160,
  history: 104,
  actions: 168,
} as const;

/** The Tests explorer. */
export function TestsView({
  tests,
  totalCount,
  density,
  statusFilter,
  onStatusFilter,
  projectFilter,
  onProjectFilter,
  ownerFilter,
  onOwnerFilter,
  preset,
  onPreset,
  search,
  onSearch,
  groupBy,
  onGroupBy,
  sortBy,
  onSortBy,
  projects,
  owners,
  onOpenTest,
  savedViews,
  onSaveView,
  onApplyView,
  onDeleteView,
  searchInputRef,
}: {
  tests: TestRecord[];
  totalCount: number;
  /** The active density, as the app stores it — `comfortable` or `compact`. */
  density: string;
  statusFilter: string;
  onStatusFilter: (value: string) => void;
  projectFilter: string;
  onProjectFilter: (value: string) => void;
  ownerFilter: string;
  onOwnerFilter: (value: string) => void;
  preset: string;
  onPreset: (value: string) => void;
  search: string;
  onSearch: (value: string) => void;
  groupBy: GroupBy;
  onGroupBy: (value: GroupBy) => void;
  sortBy: SortBy;
  onSortBy: (value: SortBy) => void;
  projects: string[];
  owners: string[];
  onOpenTest: (testId: string) => void;
  savedViews: { name: string; status: string; project: string; owner: string; preset: string; search: string }[];
  onSaveView: (name: string) => void;
  onApplyView: (index: number) => void;
  onDeleteView: (index: number) => void;
  searchInputRef?: React.RefObject<HTMLInputElement | null>;
}): React.ReactElement {
  const rowHeight = density === 'compact' ? ROW_HEIGHT.compact : ROW_HEIGHT.comfortable;

  const grouped = useMemo(() => groupTests(sortTests(tests, sortBy, 1), groupBy), [tests, sortBy, groupBy]);
  const flat = useMemo(() => grouped.flatMap(([, rows]) => rows), [grouped]);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [range, setRange] = useState(() => initialWindow(rowHeight, flat.length));

  /**
   * A new result set starts at the top.
   *
   * Filters, search, sort and grouping all produce a different `flat` array, and
   * leaving the scroller parked at, say, row 9,000 of a result set that now has
   * 12 rows would paint an empty table until the user scrolls back up.
   */
  useEffect(() => {
    const scroller = scrollerRef.current;

    if (scroller) {
      scroller.scrollTop = 0;
    }

    setRange(initialWindow(rowHeight, flat.length));
  }, [flat, rowHeight]);

  const onScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const { start, end } = windowFor(event.currentTarget.scrollTop, rowHeight, flat.length);

      // Returning the identical object bails out of the re-render, so a scroll
      // that stays inside one row costs nothing — only crossing a row boundary
      // produces a new window.
      setRange((current) => (current.start === start && current.end === end ? current : { start, end }));
    },
    [flat.length, rowHeight],
  );

  const start = Math.min(range.start, Math.max(0, flat.length - 1));
  const end = Math.min(Math.max(start, range.end), flat.length);
  const rows = flat.slice(start, end);
  const topPad = start * rowHeight;
  const bottomPad = Math.max(0, (flat.length - end) * rowHeight);

  return (
    <section className="card">
      <SectionHeader
        title="Tests"
        subtitle={`${flat.length} of ${totalCount} test(s) matching the current filters.`}
        actions={
          <button type="button" className="btn" onClick={() => onSaveView(`View ${savedViews.length + 1}`)}>
            Save view
          </button>
        }
      />

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <input
          className="input"
          type="search"
          placeholder="Search tests, files, errors…"
          value={search}
          onChange={(event) => onSearch(event.target.value)}
          aria-label="Search tests"
          style={{ minWidth: 220, flex: '1 1 220px' }}
          data-testid="tests-search"
          ref={searchInputRef}
        />

        <select className="input" value={statusFilter} onChange={(event) => onStatusFilter(event.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          <option value="failed">Failed</option>
          <option value="timedOut">Timed out</option>
          <option value="flaky">Flaky</option>
          <option value="passed">Passed</option>
          <option value="skipped">Skipped</option>
        </select>

        <select className="input" value={projectFilter} onChange={(event) => onProjectFilter(event.target.value)} aria-label="Project">
          <option value="">All projects</option>
          {projects.map((project) => (
            <option key={project} value={project}>
              {project}
            </option>
          ))}
        </select>

        <select className="input" value={ownerFilter} onChange={(event) => onOwnerFilter(event.target.value)} aria-label="Owner">
          <option value="">All owners</option>
          {owners.map((owner) => (
            <option key={owner} value={owner}>
              {owner}
            </option>
          ))}
        </select>

        <select className="input" value={preset} onChange={(event) => onPreset(event.target.value)} aria-label="Preset">
          <option value="">No preset</option>
          <option value="new">New failures</option>
          <option value="fixed">Newly fixed</option>
          <option value="still">Still failing</option>
          <option value="slower">Slower</option>
          <option value="flaky">Flaky</option>
        </select>

        <select className="input" value={groupBy} onChange={(event) => onGroupBy(event.target.value as GroupBy)} aria-label="Group by">
          <option value="none">No grouping</option>
          <option value="file">Group by file</option>
          <option value="project">Group by project</option>
          <option value="owner">Group by owner</option>
          <option value="epic">Group by epic</option>
        </select>

        <select className="input" value={sortBy} onChange={(event) => onSortBy(event.target.value as SortBy)} aria-label="Sort by">
          <option value="status">Sort by status</option>
          <option value="duration">Sort by duration</option>
          <option value="title">Sort by title</option>
          <option value="owner">Sort by owner</option>
          <option value="project">Sort by project</option>
        </select>
      </div>

      {savedViews.length > 0 ? (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {savedViews.map((view, index) => (
            <span key={`${view.name}-${index}`} className="chip">
              <button type="button" className="btn-ghost" onClick={() => onApplyView(index)} style={{ border: 'none', background: 'none', color: 'inherit', cursor: 'pointer', fontSize: 12 }}>
                {view.name}
              </button>
              <button
                type="button"
                onClick={() => onDeleteView(index)}
                aria-label={`Delete ${view.name}`}
                style={{ border: 'none', background: 'none', color: 'var(--muted)', cursor: 'pointer' }}
              >
                ✕
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {flat.length === 0 ? (
        <Empty title="No tests match" detail="Loosen a filter or clear the search box." />
      ) : (
        <>
          <div
            className="table-wrap"
            ref={scrollerRef}
            onScroll={onScroll}
            style={{ height: TESTS_VIEWPORT_PX, overflow: 'auto' }}
            data-testid="tests-scroller"
          >
            <table
              className="data vtable"
              style={{ tableLayout: 'fixed', minWidth: TABLE_MIN_WIDTH }}
              aria-rowcount={flat.length + 1}
            >
              <colgroup>
                <col />
                <col style={{ width: COLUMN_WIDTHS.status }} />
                <col style={{ width: COLUMN_WIDTHS.project }} />
                <col style={{ width: COLUMN_WIDTHS.owner }} />
                <col style={{ width: COLUMN_WIDTHS.duration }} />
                <col style={{ width: COLUMN_WIDTHS.history }} />
                <col style={{ width: COLUMN_WIDTHS.actions }} />
              </colgroup>
              <thead>
                <tr>
                  <th className="sticky-col">Test</th>
                  <th>Status</th>
                  <th>Project</th>
                  <th>Owner</th>
                  <th>Duration</th>
                  <th>History</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {/*
                  The two spacer rows are what make the scrollbar describe the
                  whole result set while only `rows.length` `<tr>`s exist. They
                  are decorative, so they are hidden from assistive tech — the
                  real row count is already on the table as `aria-rowcount`.
                */}
                {topPad > 0 ? (
                  <tr aria-hidden="true" style={{ height: topPad }}>
                    <td colSpan={7} className="vtable-spacer" />
                  </tr>
                ) : null}

                {rows.map((test, offset) => {
                  const index = start + offset;
                  const slower = test.history?.isSlower === true;

                  return (
                    <tr
                      key={test.testId}
                      style={{ height: rowHeight }}
                      aria-rowindex={index + 2}
                      data-testid={`test-row-${test.testId}`}
                    >
                      <td className="sticky-col">
                        <div className="vtable-test">
                          <button
                            type="button"
                            className="btn-ghost vtable-title"
                            onClick={() => onOpenTest(test.testId)}
                            title={test.title}
                          >
                            {test.title}
                          </button>
                          <span className="t-meta mono vtable-loc">
                            {test.file}:{test.line}
                          </span>
                        </div>
                      </td>
                      <td>
                        <span className={outcomeChip(test.outcome)}>{outcomeLabel(test.outcome)}</span>
                        {test.fingerprint ? <span className="t-meta mono vtable-fp">{test.fingerprint}</span> : null}
                      </td>
                      <td>{test.project}</td>
                      <td className="vtable-owner">{test.owner}</td>
                      <td className="num">
                        <span>{formatDuration(test.totalDurationMs)}</span>
                        {slower && test.history ? (
                          <span
                            className="chip chip-timeout vtable-slow"
                            title={`Slower than its 5-run median of ${formatDuration(test.history.medianDurationMs)}`}
                          >
                            +{roundHalfUp(test.history.durationDeltaPct, 1).toFixed(1)}%
                          </span>
                        ) : null}
                      </td>
                      <td>
                        {test.history ? (
                          <span
                            className="dots"
                            role="img"
                            aria-label={`Last ${test.history.last7Outcomes.length} runs: ${test.history.last7Outcomes.join(', ')}`}
                            title={test.history.last7Outcomes.join(' → ')}
                          >
                            {[...Array<string>(Math.max(0, 7 - test.history.last7Outcomes.length)).fill('none'), ...test.history.last7Outcomes].map(
                              (outcome, dotIndex) => (
                                <i
                                  key={dotIndex}
                                  style={{
                                    background: outcome === 'none' ? 'var(--surface-3)' : outcomeColor(outcome as never),
                                  }}
                                />
                              ),
                            )}
                          </span>
                        ) : (
                          <span className="t-meta">—</span>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <CopyButton value={test.rerunCommand} label="Rerun" />
                          <CopyButton
                            value={`${window.location.origin}${window.location.pathname}#/tests?test=${encodeURIComponent(test.testId)}`}
                            label="Link"
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}

                {bottomPad > 0 ? (
                  <tr aria-hidden="true" style={{ height: bottomPad }}>
                    <td colSpan={7} className="vtable-spacer" />
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>

          <div className="t-meta num" style={{ marginTop: 8 }} data-testid="tests-window">
            Rows {start + 1}–{end} of {flat.length} rendered
          </div>
        </>
      )}
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Failures & Flaky                                                            */
/* -------------------------------------------------------------------------- */

/** The Root-Cause Failure Clusters section with a live mute toggle. */
export function FailureClusters({
  clusters,
  mutedOverrides,
  onToggleMute,
  onOpenTest,
  report,
}: {
  clusters: FailureCluster[];
  mutedOverrides: Record<string, boolean>;
  onToggleMute: (fingerprint: string) => void;
  onOpenTest: (testId: string) => void;
  report: SummaryReport;
}): React.ReactElement {
  if (clusters.length === 0) {
    return (
      <section className="card">
        <SectionHeader title="Root-Cause Failure Clusters" />
        <Empty title="No failures" detail="Every executed test passed." />
      </section>
    );
  }

  return (
    <section className="card">
      <SectionHeader
        title="Root-Cause Failure Clusters"
        subtitle="Muting a cluster recalculates the Verdict, Quality Gate and Readiness Score live."
      />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {clusters.map((cluster) => {
          const muted = mutedOverrides[cluster.fingerprint] ?? cluster.knownIssue?.muted === true;
          const members = report.tests.filter((test) => cluster.tests.includes(test.testId));

          return (
            <article key={cluster.fingerprint} className="card-2" style={{ padding: 14 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="chip chip-accent mono">{cluster.fingerprint}</span>
                <span className={severityChip(cluster.severity)}>{titleCase(cluster.severity)}</span>
                <Chip>{cluster.category}</Chip>
                <Chip tone={cluster.isNew ? 'failed' : 'skipped'}>{cluster.isNew ? 'NEW' : 'KNOWN'}</Chip>
                {muted ? <Chip tone="skipped">Muted</Chip> : null}
                <span className="t-meta num">{cluster.count} execution(s)</span>
              </div>

              <p className="t-body mono" style={{ margin: '10px 0 0', wordBreak: 'break-word' }}>
                {cluster.signature}
              </p>

              {cluster.pixelMismatch ? (
                <p
                  className="t-meta num"
                  style={{ margin: '6px 0 0' }}
                  data-testid={`cluster-pixel-${cluster.fingerprint}`}
                >
                  {formatPixelMismatch(cluster.pixelMismatch)}
                  {cluster.pixelMismatchVaries ? ' · varies across members' : ''}
                </p>
              ) : null}

              <div className="table-wrap" style={{ marginTop: 12 }}>
                <table className="data">
                  <thead>
                    <tr>
                      <th>Test</th>
                      <th>Project</th>
                      <th>Owner</th>
                      <th>Severity</th>
                    </tr>
                  </thead>
                  <tbody>
                    {members.map((test) => (
                      <tr key={test.testId}>
                        <td>
                          <button
                            type="button"
                            className="btn-ghost"
                            onClick={() => onOpenTest(test.testId)}
                            style={{ border: 'none', background: 'none', color: 'inherit', cursor: 'pointer', padding: 0, textAlign: 'left' }}
                          >
                            {test.title}
                          </button>
                        </td>
                        <td>{test.project}</td>
                        <td>{test.owner}</td>
                        <td>
                          <span className={severityChip(test.severity)}>{titleCase(test.severity)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={cx('btn', muted && 'btn-primary')}
                  onClick={() => onToggleMute(cluster.fingerprint)}
                  data-testid={`cluster-mute-${cluster.fingerprint}`}
                >
                  {muted ? 'Unmute' : 'Mute'}
                </button>
                <CopyButton value={cluster.rerunCommand} label="Copy exact rerun" />
                <CopyButton
                  value={`${window.location.origin}${window.location.pathname}${cluster.deepLink}`}
                  label="Copy deep-link"
                />
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

/** The live custom failure-category regex tester. */
export function CategoryRules({ report }: { report: SummaryReport }): React.ReactElement {
  const [sample, setSample] = useState('');
  const rules = report.options.failureCategories;

  const results = useMemo(() => {
    if (!sample) {
      return [];
    }

    return rules.map((rule) => {
      try {
        return { name: rule.name, matched: new RegExp(rule.pattern, 'i').test(sample) };
      } catch {
        return { name: rule.name, matched: false, invalid: true };
      }
    });
  }, [rules, sample]);

  return (
    <section className="card">
      <SectionHeader
        title="Custom failure category rules"
        subtitle="Test a message against the configured `failureCategories` patterns."
      />
      {rules.length === 0 ? (
        <Empty
          title="No custom categories"
          detail="Add `failureCategories: [{ name, match }]` to the reporter options."
        />
      ) : (
        <>
          <input
            className="input"
            style={{ width: '100%' }}
            placeholder="Paste an error message to test…"
            value={sample}
            onChange={(event) => setSample(event.target.value)}
            aria-label="Sample error message"
            data-testid="rule-tester-input"
          />
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data">
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Pattern</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {rules.map((rule, index) => (
                  <tr key={rule.name}>
                    <td>{rule.name}</td>
                    <td className="mono t-meta">{rule.pattern}</td>
                    <td>
                      {results.length === 0 ? (
                        <span className="t-meta">—</span>
                      ) : (
                        <span className={results[index]?.matched ? 'chip chip-passed' : 'chip chip-skipped'}>
                          {results[index]?.invalid ? 'Invalid pattern' : results[index]?.matched ? 'Match' : 'No match'}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

/** The Flaky Tests table. */
export function FlakyTable({
  report,
  onOpenTest,
}: {
  report: SummaryReport;
  onOpenTest: (testId: string) => void;
}): React.ReactElement {
  const flaky = report.tests.filter((test) => test.outcome === 'flaky');

  if (flaky.length === 0) {
    return (
      <section className="card">
        <SectionHeader title="Flaky Tests" />
        <Empty title="No flaky tests" detail="Nothing needed a retry to pass." />
      </section>
    );
  }

  return (
    <section className="card">
      <SectionHeader title="Flaky Tests" subtitle="Passed only after at least one retry." />
      <TableWrap>
        <table className="data">
          <thead>
            <tr>
              <th>Test</th>
              <th>Project</th>
              <th>Owner</th>
              <th>Retries</th>
              <th>Duration</th>
              <th>Last 7</th>
            </tr>
          </thead>
          <tbody>
            {flaky.map((test) => (
              <tr key={test.testId}>
                <td>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => onOpenTest(test.testId)}
                    style={{ border: 'none', background: 'none', color: 'inherit', cursor: 'pointer', padding: 0, textAlign: 'left' }}
                  >
                    {test.title}
                  </button>
                </td>
                <td>{test.project}</td>
                <td>{test.owner}</td>
                <td className="num">{test.retries}</td>
                <td className="num">{formatDuration(test.totalDurationMs)}</td>
                <td>
                  {test.history ? (
                    <span className="spark">
                      {[...Array<string>(Math.max(0, 7 - test.history.last7Outcomes.length)).fill('none'), ...test.history.last7Outcomes].map(
                        (outcome, index) => (
                          <i
                            key={index}
                            style={{ background: outcome === 'none' ? 'var(--surface-3)' : outcomeColor(outcome as never) }}
                          />
                        ),
                      )}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </section>
  );
}

/* -------------------------------------------------------------------------- */
/* Shards & Timeline                                                           */
/* -------------------------------------------------------------------------- */

/** The merged shard summary cards plus the exact speedup. */
export function ShardCards({ report }: { report: SummaryReport }): React.ReactElement {
  const { shards, stats } = report;
  const maxShardMs = shards.reduce((highest, shard) => Math.max(highest, shard.durationMs), 0);
  const speedup = computeShardSpeedup(stats.totalCpuMs, stats.wallTimeMs, maxShardMs);
  const loadSpread = computeLoadSpread(shards.map((shard) => shard.totalTests));

  return (
    <section className="card">
      <SectionHeader
        title="Shards"
        subtitle={`${shards.length} shard(s) · total CPU ${formatDuration(stats.totalCpuMs)} · wall ${formatDuration(speedup.safeWallMs)}`}
      />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 12 }}>
        {shards.map((shard) => (
          <div key={`${shard.index}-${shard.total}`} className="card-2" style={{ padding: 14 }} data-testid={`shard-card-${shard.index}`}>
            <div className="t-meta">
              Shard {shard.index}/{shard.total}
            </div>
            <div className="num t-card" style={{ marginTop: 4 }} data-testid={`shard-duration-${shard.index}`}>
              {formatDuration(shard.durationMs)}
            </div>
            <div className="t-meta num">
              {shard.totalTests} test(s) · {shard.passed} passed · {shard.failed} failed
            </div>
          </div>
        ))}

        <div className="card-2" style={{ padding: 14 }}>
          <div className="t-meta">Speedup</div>
          <div className="num t-card" style={{ marginTop: 4 }} data-testid="speedup">
            {speedup.speedup}
          </div>
          <div className="t-meta num">
            {formatDuration(stats.totalCpuMs)} CPU ÷ {formatDuration(speedup.safeWallMs)} wall
          </div>
        </div>

        <div className="card-2" style={{ padding: 14 }}>
          <div className="t-meta">Load spread</div>
          <div className="num t-card" style={{ marginTop: 4 }} data-testid="load-spread">
            {loadSpread.toFixed(1)}%
          </div>
          <div className="t-meta num">
            {shards.length > 1
              ? 'gap between the busiest and idlest shard, by test count'
              : 'a single shard has nothing to spread'}
          </div>
        </div>
      </div>
    </section>
  );
}

/** The Worker Execution Gantt. */
export function WorkerGantt({
  report,
  onOpenTest,
}: {
  report: SummaryReport;
  onOpenTest: (testId: string) => void;
}): React.ReactElement {
  const { timeline } = report;

  if (timeline.length === 0) {
    return (
      <section className="card">
        <SectionHeader title="Worker Execution" />
        <Empty title="No worker data" detail="This run recorded no timeline segments." />
      </section>
    );
  }

  const maxEnd = Math.max(
    ...timeline.map((lane) => lane.startOffsetMs + lane.durationMs),
    1,
  );

  return (
    <section className="card">
      <SectionHeader
        title="Worker Execution"
        subtitle="The hatched segment is worker setup and teardown — tests + setup/teardown + idle always equals the lane duration."
      />

      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {timeline.map((lane) => (
          <div key={`${lane.shardIndex}-${lane.workerIndex}`} data-testid={`gantt-lane-${lane.shardIndex}-${lane.workerIndex}`}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
              <span className="t-meta num">
                Worker {lane.workerIndex} · shard {lane.shardIndex}
                {lane.restarts > 1 ? ` · ${lane.restarts} worker processes` : ''}
              </span>
              <span className="t-meta num">
                {formatDuration(lane.testsMs)} tests + {formatDuration(lane.setupTeardownMs)} setup/teardown
                {lane.idleMs > 0 ? ` + ${formatDuration(lane.idleMs)} idle` : ''} ={' '}
                {formatDuration(lane.durationMs)}
              </span>
            </div>
            <div className="gantt-lane">
              {lane.segments.map((segment, index) => {
                const left = (segment.startOffsetMs / maxEnd) * 100;
                const width = Math.max(0.4, (segment.durationMs / maxEnd) * 100);

                if (segment.kind === 'setup-teardown') {
                  return (
                    <div
                      key={`setup-${index}`}
                      className="gantt-seg gantt-seg-setup"
                      style={{ left: `${left}%`, width: `${width}%` }}
                      title={`${segment.label} · ${formatDuration(segment.durationMs)}`}
                      data-testid="gantt-setup"
                    />
                  );
                }

                if (segment.kind === 'idle') {
                  return (
                    <div
                      key={`idle-${index}`}
                      className="gantt-seg gantt-seg-idle"
                      style={{ left: `${left}%`, width: `${width}%` }}
                      title={`${segment.label} · ${formatDuration(segment.durationMs)}`}
                      data-testid="gantt-idle"
                    />
                  );
                }

                return (
                  <button
                    key={`${segment.testId}-${index}`}
                    type="button"
                    className="gantt-seg"
                    onClick={() => segment.testId && onOpenTest(segment.testId)}
                    style={{
                      left: `${left}%`,
                      width: `${width}%`,
                      background: outcomeColor(segment.outcome ?? 'passed'),
                      border: 'none',
                      cursor: segment.testId ? 'pointer' : 'default',
                      padding: 0,
                    }}
                    title={`${segment.label} · ${formatDuration(segment.durationMs)}`}
                    aria-label={`${segment.label} — ${formatDuration(segment.durationMs)}`}
                  />
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 16, marginTop: 16, flexWrap: 'wrap' }}>
        <span className="t-meta" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="swatch-setup" style={{ width: 16, height: 10, borderRadius: 2, display: 'inline-block' }} />
          setup / teardown
        </span>
        <span className="t-meta" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="swatch-idle" style={{ width: 16, height: 10, borderRadius: 2, display: 'inline-block' }} />
          idle
        </span>
        {(['passed', 'failed', 'flaky', 'skipped'] as const).map((outcome) => (
          <span key={outcome} className="t-meta" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span
              style={{
                width: 10,
                height: 10,
                borderRadius: 2,
                background: outcomeColor(outcome),
                display: 'inline-block',
              }}
            />
            {outcomeLabel(outcome)}
          </span>
        ))}
      </div>
    </section>
  );
}

/** The Slowest Specifications table. */
export function SlowestSpecs({
  report,
  onOpenTest,
}: {
  report: SummaryReport;
  onOpenTest: (testId: string) => void;
}): React.ReactElement {
  const slowest = useMemo(
    () =>
      [...report.tests]
        .filter((test) => test.outcome !== 'skipped')
        .sort((a, b) => b.totalDurationMs - a.totalDurationMs)
        .slice(0, 10),
    [report.tests],
  );

  if (slowest.length === 0) {
    return (
      <section className="card">
        <SectionHeader title="Slowest Specifications" />
        <Empty title="No tests" />
      </section>
    );
  }

  const max = slowest[0]?.totalDurationMs ?? 1;

  return (
    <section className="card">
      <SectionHeader title="Slowest Specifications" />
      <TableWrap>
        <table className="data">
          <thead>
            <tr>
              <th>Test</th>
              <th>Project</th>
              <th>Duration</th>
              <th>Relative</th>
            </tr>
          </thead>
          <tbody>
            {slowest.map((test) => (
              <tr key={test.testId}>
                <td>
                  <button
                    type="button"
                    className="btn-ghost"
                    onClick={() => onOpenTest(test.testId)}
                    style={{ border: 'none', background: 'none', color: 'inherit', cursor: 'pointer', padding: 0, textAlign: 'left' }}
                  >
                    {test.title}
                  </button>
                </td>
                <td>{test.project}</td>
                <td className="num">{formatDuration(test.totalDurationMs)}</td>
                <td style={{ width: 160 }}>
                  <div style={{ height: 8, background: 'var(--surface-3)', borderRadius: 4 }}>
                    <div
                      style={{
                        height: '100%',
                        width: `${(test.totalDurationMs / max) * 100}%`,
                        background: 'var(--accent)',
                        borderRadius: 4,
                      }}
                    />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </section>
  );
}

/** The Raw Shard Metadata table. */
export function ShardMetadata({ report }: { report: SummaryReport }): React.ReactElement {
  return (
    <section className="card">
      <SectionHeader title="Raw Shard Metadata" />
      <TableWrap>
        <table className="data">
          <thead>
            <tr>
              <th className="sticky-col">Shard</th>
              <th>Branch</th>
              <th>Commit</th>
              <th>CI</th>
              <th>Workers</th>
              <th>Started</th>
              <th>Duration</th>
            </tr>
          </thead>
          <tbody>
            {report.shards.map((shard) => (
              <tr key={`${shard.index}-${shard.total}`}>
                <td className="sticky-col num">
                  {shard.index}/{shard.total}
                </td>
                <td>{shard.meta.branch ?? '—'}</td>
                <td className="mono">{shard.meta.commit ? shard.meta.commit.slice(0, 7) : '—'}</td>
                <td>{shard.meta.ci ?? '—'}</td>
                <td className="num">{shard.meta.workers}</td>
                <td className="t-meta">{shard.meta.startedAt}</td>
                <td className="num">{formatDuration(shard.durationMs)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableWrap>
    </section>
  );
}

/** The duration distribution histogram. */
export function DurationDistribution({ report }: { report: SummaryReport }): React.ReactElement {
  const durations = useMemo(
    () => report.tests.filter((test) => test.outcome !== 'skipped').map((test) => test.totalDurationMs),
    [report.tests],
  );

  return (
    <section className="card">
      <SectionHeader title="Duration Distribution" />
      <DurationHistogram durations={durations} />
    </section>
  );
}
