import React, { useMemo } from 'react';

import { PassRateDonut, TrendChart } from './charts';
import { Chip, CopyButton, Empty, Metric, SectionHeader } from './ui';
import {
  formatDuration,
  formatFailedCount,
  formatPassRate1,
  formatPassRateDelta,
  outcomeChip,
  outcomeLabel,
  severityChip,
  titleCase,
} from './lib';
import { buildAiPrompt } from './exports';
import { formatPixelMismatch } from './metrics';
import type { FailureCluster, SummaryReport, TestRecord } from './data';

/**
 * Run-level errors and the never-ran list.
 *
 * These are the two things an interrupted run produces that the per-test views
 * cannot show: an `onError` outside any test, and tests Playwright planned but
 * never reached. Without this panel a run that died halfway looks like a clean
 * run with a low test count, which is the one misreading the report exists to
 * prevent. The v3 Markdown already renders both; this is the HTML catching up.
 */
export function RunIntegrityCard({ report }: { report: SummaryReport }): React.ReactElement | null {
  const { globalErrors, notRunTests } = report;

  if (globalErrors.length === 0 && notRunTests.length === 0) {
    return null;
  }

  return (
    <section className="card" data-testid="run-integrity">
      <SectionHeader
        title="Run integrity"
        subtitle={
          globalErrors.length > 0
            ? `${globalErrors.length} error(s) were raised outside any test.`
            : `${notRunTests.length} test(s) were planned but never ran.`
        }
      />

      {globalErrors.length > 0 ? (
        <div>
          <div className="t-meta" style={{ marginBottom: 6 }}>
            Run-level errors
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {globalErrors.map((error, index) => (
              <pre
                key={index}
                className="mono t-body"
                style={{
                  margin: 0,
                  background: 'var(--surface-2)',
                  border: '1px solid var(--border)',
                  borderRadius: 12,
                  padding: 12,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                }}
                data-testid="global-error"
              >
                {error}
              </pre>
            ))}
          </div>
        </div>
      ) : null}

      {notRunTests.length > 0 ? (
        <div style={{ marginTop: globalErrors.length > 0 ? 16 : 0 }}>
          <div className="t-meta" style={{ marginBottom: 6 }}>
            Not run ({notRunTests.length})
          </div>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Test</th>
                  <th>Project</th>
                  <th>Location</th>
                  <th>State</th>
                  <th>Rerun</th>
                </tr>
              </thead>
              <tbody>
                {notRunTests.map((test) => (
                  <tr key={test.testId}>
                    <td>{test.title}</td>
                    <td>{test.project}</td>
                    <td className="mono">
                      {test.file}:{test.line}
                    </td>
                    <td>
                      {/* The two states need different triage: an interrupted
                          test was executing when the run died, so re-running it
                          alone usually reproduces the failure; one that never
                          started proves nothing about why the run stopped. */}
                      <Chip tone={test.interrupted ? 'timeout' : 'skipped'}>
                        {test.interrupted ? 'Interrupted' : 'Never started'}
                      </Chip>
                    </td>
                    <td>
                      <CopyButton value={test.rerunCommand} label="Copy rerun" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** The Release Verdict banner with the gate, readiness and view toggles. */
export function VerdictBanner({
  report,
  clusters,
  readinessOpen,
  onToggleReadiness,
  view,
  onChangeView,
  onOpenAiPrompt,
  onCopyBrief,
  onPrint,
}: {
  report: SummaryReport;
  clusters: FailureCluster[];
  readinessOpen: boolean;
  onToggleReadiness: () => void;
  view: 'engineer' | 'brief';
  onChangeView: (next: 'engineer' | 'brief') => void;
  onOpenAiPrompt: () => void;
  onCopyBrief: () => void;
  onPrint: () => void;
}): React.ReactElement {
  const { verdict, readiness, qualityGate, stats } = report;
  const safe = verdict.verdict === 'SHIP IT';
  const unmutedClusterCount = clusters.filter((cluster) => !cluster.knownIssue?.muted).length;
  const mutedClusterCount = clusters.length - unmutedClusterCount;

  return (
    <section
      className="card"
      style={{
        borderColor: safe
          ? 'color-mix(in srgb, var(--passed) 35%, var(--border))'
          : 'color-mix(in srgb, var(--failed) 35%, var(--border))',
      }}
      data-testid="verdict-banner"
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span
              className={safe ? 'chip chip-passed' : 'chip chip-failed'}
              style={{ fontSize: 14, padding: '4px 12px', fontWeight: 600 }}
              data-testid="verdict-chip"
            >
              {verdict.verdict}
            </span>
            <span
              className={qualityGate.passed ? 'chip chip-passed' : 'chip chip-failed'}
              data-testid="gate-chip"
            >
              Quality Gate {qualityGate.passed ? 'PASS' : 'FAIL'}
            </span>
            <span className="chip chip-accent" data-testid="readiness-chip">
              Readiness Score {readiness.score}/100 · {readiness.grade}
            </span>
          </div>

          <h1 className="t-display" style={{ margin: '12px 0 0' }} data-testid="verdict-headline">
            {verdict.headline}
          </h1>

          {verdict.subline ? (
            <p className="t-body" style={{ margin: '8px 0 0', color: 'var(--text-2)' }} data-testid="verdict-subline">
              {verdict.subline}
            </p>
          ) : null}

          <p className="t-meta num" style={{ margin: '12px 0 0' }}>
            Pass rate {formatPassRate1(stats.passRate)} · {stats.passed} passed ·{' '}
            {formatFailedCount(stats.failed, stats.timedOut)} · {stats.flaky} flaky · {stats.skipped} skipped ·{' '}
            {formatDuration(stats.durationMs)}
          </p>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'stretch' }}>
          <div
            role="group"
            aria-label="View mode"
            style={{
              display: 'inline-flex',
              border: '1px solid var(--border-strong)',
              borderRadius: 8,
              overflow: 'hidden',
            }}
          >
            <button
              type="button"
              onClick={() => onChangeView('engineer')}
              aria-pressed={view === 'engineer'}
              style={{
                minHeight: 32,
                padding: '0 12px',
                border: 'none',
                background: view === 'engineer' ? 'var(--accent-fill)' : 'var(--surface-2)',
                color: view === 'engineer' ? '#fff' : 'var(--text-2)',
                fontSize: 14,
                cursor: 'pointer',
              }}
            >
              Engineer View
            </button>
            <button
              type="button"
              onClick={() => onChangeView('brief')}
              aria-pressed={view === 'brief'}
              data-testid="toggle-brief"
              style={{
                minHeight: 32,
                padding: '0 12px',
                border: 'none',
                background: view === 'brief' ? 'var(--accent-fill)' : 'var(--surface-2)',
                color: view === 'brief' ? '#fff' : 'var(--text-2)',
                fontSize: 14,
                cursor: 'pointer',
              }}
            >
              Executive Brief
            </button>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn" onClick={onOpenAiPrompt} data-testid="open-ai-prompt">
              AI Triage Prompt
            </button>
            <button type="button" className="btn" onClick={onCopyBrief}>
              Copy Brief
            </button>
            <button type="button" className="btn" onClick={onPrint}>
              Print / PDF
            </button>
          </div>

          <button
            type="button"
            className="btn btn-ghost"
            onClick={onToggleReadiness}
            aria-expanded={readinessOpen}
            data-testid="toggle-readiness"
          >
            {readinessOpen ? 'Hide' : 'Show'} Readiness Score formula
          </button>
        </div>
      </div>

      {readinessOpen ? (
        <div className="card-2" style={{ marginTop: 16, padding: 14 }} data-testid="readiness-breakdown">
          <div className="t-meta" style={{ marginBottom: 8 }}>
            Readiness Score starts at 100 and only ever loses points. Every factor is capped so no single signal
            can zero the score on its own.
          </div>
          <div className="table-wrap">
            <table className="data">
              <thead>
                <tr>
                  <th>Factor</th>
                  <th>Impact</th>
                  <th>Formula</th>
                </tr>
              </thead>
              <tbody>
                {readiness.factors.map((factor) => (
                  <tr key={factor.id}>
                    <td>{factor.label}</td>
                    <td className="num" style={{ color: factor.impact < 0 ? 'var(--failed-text)' : 'var(--text-2)' }}>
                      {factor.impact}
                    </td>
                    <td className="mono t-meta">{factor.detail}</td>
                  </tr>
                ))}
                <tr>
                  <td>
                    <strong>Total</strong>
                  </td>
                  <td className="num">
                    <strong>{readiness.score}/100</strong>
                  </td>
                  <td className="t-meta">Grade: {readiness.grade}</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="data">
              <thead>
                <tr>
                  <th>Quality Gate check</th>
                  <th>Expectation</th>
                  <th>Actual</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {qualityGate.checks.map((check) => (
                  <tr key={check.id}>
                    <td>{check.label}</td>
                    <td className="num">{check.expectation}</td>
                    <td className="num">{check.actual}</td>
                    <td>
                      <span className={check.passed ? 'chip chip-passed' : 'chip chip-failed'}>
                        {check.passed ? 'PASS' : 'FAIL'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="t-meta" style={{ margin: '12px 0 0' }}>
            Both counts above are root causes, never executions: one fingerprint that broke twenty tests is one
            deduction. {unmutedClusterCount} unmuted root cause
            {unmutedClusterCount === 1 ? '' : 's'} in this run
            {mutedClusterCount > 0
              ? `, plus ${mutedClusterCount} muted known issue${mutedClusterCount === 1 ? '' : 's'} excluded from every deduction`
              : ''}
            .
          </p>
        </div>
      ) : null}
    </section>
  );
}

/** The hero Root-Cause Fingerprint cards. */
export function FingerprintCards({
  clusters,
  onOpenFailures,
  onToggleMute,
  mutedOverrides,
  onCopyPrompt,
}: {
  clusters: FailureCluster[];
  onOpenFailures: (fingerprint: string) => void;
  onToggleMute: (fingerprint: string) => void;
  mutedOverrides: Record<string, boolean>;
  onCopyPrompt: (fingerprint: string) => string;
}): React.ReactElement {
  if (clusters.length === 0) {
    return (
      <section className="card">
        <SectionHeader title="Root-Cause Fingerprints" subtitle="No failures were recorded in this run." />
        <Empty title="No root causes" detail="Every executed test passed." />
      </section>
    );
  }

  return (
    <section className="card">
      <SectionHeader
        title="Root-Cause Fingerprints"
        subtitle={`${clusters.length} distinct root cause(s) across ${clusters.reduce((sum, cluster) => sum + cluster.count, 0)} failing execution(s).`}
      />
      <div className="bento-2">
        {clusters.map((cluster) => {
          const muted = mutedOverrides[cluster.fingerprint] ?? cluster.knownIssue?.muted === true;

          return (
            <article
              key={cluster.fingerprint}
              className="card-2"
              style={{ padding: 14, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 12 }}
              data-testid={`cluster-${cluster.fingerprint}`}
            >
              <div>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="chip chip-accent mono" data-testid="cluster-fingerprint">
                    {cluster.fingerprint}
                  </span>
                  <span className={severityChip(cluster.severity)}>{titleCase(cluster.severity)}</span>
                  <Chip>{cluster.category}</Chip>
                  <Chip tone={cluster.isNew ? 'failed' : 'skipped'}>{cluster.isNew ? 'NEW' : 'KNOWN'}</Chip>
                  {muted ? <Chip tone="skipped">Muted</Chip> : null}
                </div>

                <p
                  className="t-body mono"
                  style={{ margin: '10px 0 0', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}
                  title={cluster.signature}
                >
                  {cluster.signature}
                </p>

                <p className="t-meta" style={{ margin: '8px 0 0' }}>
                  {cluster.count} execution(s) · {cluster.projects.join(', ')} · owner {cluster.owner}
                  {cluster.firstSeenRun ? ` · first seen run #${cluster.firstSeenRun}` : ''}
                </p>

                <p className="t-meta mono" style={{ margin: '4px 0 0', wordBreak: 'break-all' }}>
                  {cluster.files.join(', ')}
                </p>

                {cluster.pixelMismatch ? (
                  <p
                    className="t-meta num"
                    style={{ margin: '4px 0 0' }}
                    data-testid={`cluster-pixel-${cluster.fingerprint}`}
                  >
                    {formatPixelMismatch(cluster.pixelMismatch)}
                    {cluster.pixelMismatchVaries ? ' · varies across members' : ''}
                  </p>
                ) : null}
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button type="button" className="btn" onClick={() => onOpenFailures(cluster.fingerprint)}>
                  Open failures
                </button>
                <CopyButton value={cluster.rerunCommand} label="Copy rerun" />
                <CopyButton value={onCopyPrompt(cluster.fingerprint)} label="AI Prompt" />
                <button
                  type="button"
                  className="btn"
                  onClick={() => onToggleMute(cluster.fingerprint)}
                  data-testid={`mute-${cluster.fingerprint}`}
                >
                  {muted ? 'Unmute' : 'Mute'}
                </button>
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

/** The clickable History Diff strip. */
export function HistoryDiffStrip({
  report,
  onFilter,
}: {
  report: SummaryReport;
  onFilter: (preset: string) => void;
}): React.ReactElement {
  const { diff, stats } = report;

  if (!diff.available) {
    return (
      <section className="card">
        <SectionHeader title="History Diff" subtitle="This is the first recorded run." />
        <Empty title="Nothing to diff" detail="Run the suite again to see what changed." />
      </section>
    );
  }

  /*
   * Each tile names the transition it counts, not just the noun. A run where
   * `New Failures` and `Newly Fixed` are both large is a churn run, and a strip
   * that said only "Failures" would leave a reader unable to tell whether the
   * suite got better or worse. `Slower` states its own threshold for the same
   * reason — "slower" against what, by how much?
   */
  const tiles = [
    {
      key: 'new',
      label: `New failures vs #${diff.previousRunNumber ?? '—'}`,
      hint: 'Tests that passed in the previous run and fail in this one.',
      value: diff.newFailures.length,
      tone: 'failed' as const,
    },
    {
      key: 'fixed',
      label: `Newly fixed vs #${diff.previousRunNumber ?? '—'}`,
      hint: 'Tests that failed in the previous run and pass in this one.',
      value: diff.newlyFixed.length,
      tone: 'passed' as const,
    },
    {
      key: 'still',
      label: 'Still failing in both runs',
      hint: 'Tests that failed in the previous run and fail again in this one.',
      value: diff.stillFailing.length,
      tone: 'timeout' as const,
    },
    {
      key: 'slower',
      label: 'Slower than 5-run median',
      hint: 'At least 20% and at least 1s above the median duration of the last 5 runs.',
      value: diff.slower.length,
      tone: 'flaky' as const,
    },
  ];

  return (
    <section className="card" data-testid="history-diff">
      <SectionHeader
        title="History Diff"
        subtitle={
          typeof diff.passRateDelta === 'number' && typeof diff.previousPassRate === 'number'
            ? `Run #${report.context.runNumber} vs #${diff.previousRunNumber} · ${formatPassRateDelta(stats.passRate, diff.previousPassRate)} pass rate`
            : `Run #${report.context.runNumber}`
        }
      />
      <div className="bento-strip">
        {tiles.map((tile) => (
          <button
            key={tile.key}
            type="button"
            onClick={() => onFilter(tile.key)}
            style={{ cursor: 'pointer' }}
            title={tile.hint}
            data-testid={`diff-${tile.key}`}
          >
            <div className="t-meta">{tile.label}</div>
            <div className="num t-card" style={{ marginTop: 4, color: `var(--${tile.tone}-text)` }}>
              {tile.value}
            </div>
          </button>
        ))}

        {diff.flakier ? (
          <button
            type="button"
            onClick={() => onFilter('flaky')}
            style={{ cursor: 'pointer' }}
            title={`${diff.flakier.previous} flaky in run #${diff.flakier.previousRunNumber}, ${diff.flakier.current} flaky now.`}
            data-testid="diff-flakier"
          >
            <div className="t-meta">More flaky than #{diff.flakier.previousRunNumber}</div>
            <div className="num t-card" style={{ marginTop: 4, color: 'var(--flaky-text)' }}>
              +{diff.flakier.delta} ({diff.flakier.previous} → {diff.flakier.current})
            </div>
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** The KPI row, donut and trend chart. */
export function KpiRow({ report }: { report: SummaryReport }): React.ReactElement {
  const { stats } = report;

  return (
    <section className="card">
      <SectionHeader title="Run at a glance" subtitle="Every metric is computed once and shared across every view." />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))', gap: 12 }}>
        <Metric label="Pass rate" value={formatPassRate1(stats.passRate)} tone="accent" />
        <Metric label="Total" value={stats.total} />
        <Metric label="Passed" value={stats.passed} tone="passed" />
        {/*
          One tile, not two. A timeout is a kind of failure, so `stats.failed`
          already includes it — a separate "Timed out" tile beside "Failed"
          invites a reader to add them and double-count every timeout. The
          sub-count is stated inside the same value instead.
        */}
        <Metric
          label="Failed"
          value={formatFailedCount(stats.failed, stats.timedOut)}
          tone="failed"
          hint="Every failing execution. Timed-out tests are a sub-count of this total, never an extra bucket."
        />
        <Metric label="Flaky" value={stats.flaky} tone="flaky" />
        <Metric label="Skipped" value={stats.skipped} tone="skipped" />
        {/*
          Wall time and P95 share one cell because they answer one question —
          "how long does this suite cost?" — and reading them apart invites the
          wrong conclusion. A wall time far above P95 means the suite is slow
          because of *count* and setup, not because any single test is slow.
        */}
        <Metric
          label="Wall / P95"
          value={`${formatDuration(stats.durationMs)} / ${formatDuration(stats.p95DurationMs)}`}
          hint="Wall time of the whole run, and the duration 95% of tests finish under."
        />
      </div>

      <div className="bento-5-7" style={{ marginTop: 24 }}>
        <div>
          <div className="t-meta" style={{ marginBottom: 8 }}>
            Result distribution
          </div>
          <PassRateDonut
            passed={stats.passed}
            failed={stats.failed}
            flaky={stats.flaky}
            skipped={stats.skipped}
            timedOut={stats.timedOut}
          />
        </div>
        <div>
          <div className="t-meta" style={{ marginBottom: 8 }}>
            Pass rate trend
          </div>
          <TrendChart runs={report.history} />
        </div>
      </div>
    </section>
  );
}

/** The Owner Load card. */
export function OwnerLoadCard({
  report,
  onFilterOwner,
}: {
  report: SummaryReport;
  onFilterOwner: (owner: string) => void;
}): React.ReactElement {
  if (report.owners.length === 0) {
    return (
      <section className="card">
        <SectionHeader title="Owner Load" subtitle="Who needs to act." />
        <Empty title="No owners" detail="Tag tests with @owner:<name> to populate this view." />
      </section>
    );
  }

  return (
    <section className="card">
      <SectionHeader title="Owner Load" subtitle="Who needs to act." />
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Owner</th>
              <th>Total</th>
              <th>Failed</th>
              <th>Flaky</th>
              <th>Open clusters</th>
              <th>Blockers</th>
            </tr>
          </thead>
          <tbody>
            {report.owners.map((owner) => (
              <tr key={owner.owner}>
                <td>
                  <button type="button" className="btn btn-ghost" onClick={() => onFilterOwner(owner.owner)}>
                    {owner.owner}
                  </button>
                </td>
                <td className="num">{owner.total}</td>
                <td className="num" style={{ color: owner.failed > 0 ? 'var(--failed-text)' : undefined }}>
                  {owner.failed}
                </td>
                <td className="num" style={{ color: owner.flaky > 0 ? 'var(--flaky-text)' : undefined }}>
                  {owner.flaky}
                </td>
                <td className="num">{owner.openClusters}</td>
                <td className="num" style={{ color: owner.blockers > 0 ? 'var(--failed-text)' : undefined }}>
                  {owner.blockers}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The Cross-Browser Matrix. */
export function CrossBrowserMatrix({
  report,
  onOpenTest,
}: {
  report: SummaryReport;
  onOpenTest: (testId: string) => void;
}): React.ReactElement {
  const projects = useMemo(() => report.projects.map((project) => project.project), [report.projects]);

  const rows = useMemo(() => {
    const byTitle = new Map<string, Record<string, TestRecord>>();

    for (const test of report.tests) {
      const bucket = byTitle.get(test.title) ?? {};

      bucket[test.project] = test;
      byTitle.set(test.title, bucket);
    }

    return [...byTitle.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [report.tests]);

  if (rows.length === 0) {
    return (
      <section className="card">
        <SectionHeader title="Cross-Browser Matrix" />
        <Empty title="No tests" />
      </section>
    );
  }

  return (
    <section className="card">
      <SectionHeader
        title="Cross-Browser Matrix"
        subtitle="Click any cell to open the test in the inspector."
      />
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th className="sticky-col">Test</th>
              {projects.map((project) => (
                <th key={project}>{project}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(([title, byProject]) => (
              <tr key={title}>
                <td className="sticky-col" style={{ maxWidth: 320 }}>
                  <span className="t-body" style={{ wordBreak: 'break-word' }}>
                    {title}
                  </span>
                </td>
                {projects.map((project) => {
                  const test = byProject[project];

                  if (!test) {
                    return (
                      <td key={project} className="t-meta">
                        —
                      </td>
                    );
                  }

                  return (
                    <td key={project}>
                      <button
                        type="button"
                        className={outcomeChip(test.outcome)}
                        onClick={() => onOpenTest(test.testId)}
                        style={{ cursor: 'pointer' }}
                      >
                        {outcomeLabel(test.outcome)}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The Execution Environment strip. */
export function EnvironmentStrip({ report }: { report: SummaryReport }): React.ReactElement {
  const { environment, context } = report;

  const items = [
    { label: 'Node', value: environment.node },
    { label: 'Platform', value: `${environment.platform} ${environment.osRelease}`.trim() },
    { label: 'Playwright', value: environment.playwright },
    { label: 'Workers', value: String(environment.workers) },
    { label: 'Projects', value: environment.projects.join(', ') || '—' },
    ...(environment.ci ? [{ label: 'CI', value: environment.ci }] : []),
    ...(environment.baseUrl ? [{ label: 'Base URL', value: environment.baseUrl }] : []),
    { label: 'Shards', value: `${context.shards.index}/${context.shards.total}` },
  ];

  return (
    <section className="card">
      <SectionHeader title="Execution Environment" />
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        {items.map((item) => (
          <div key={item.label}>
            <div className="t-meta">{item.label}</div>
            <div className="t-body mono">{item.value}</div>
          </div>
        ))}
      </div>
    </section>
  );
}

/** The Quarantine Candidates card. */
export function QuarantineCard({ report }: { report: SummaryReport }): React.ReactElement {
  if (report.quarantine.length === 0) {
    return (
      <section className="card">
        <SectionHeader title="Quarantine Candidates" subtitle="Flaky in 3 or more of the last 7 runs." />
        <Empty title="Nothing to quarantine" detail="No test has been flaky often enough to warrant it." />
      </section>
    );
  }

  return (
    <section className="card">
      <SectionHeader title="Quarantine Candidates" subtitle="Flaky in 3 or more of the last 7 runs." />
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th>Test</th>
              <th>Project</th>
              <th>Flaky runs</th>
              <th>Snippet</th>
            </tr>
          </thead>
          <tbody>
            {report.quarantine.map((candidate) => (
              <tr key={candidate.testId}>
                <td>{candidate.title}</td>
                <td>{candidate.project}</td>
                <td className="num">
                  {candidate.flakyRuns}/{candidate.windowRuns}
                </td>
                <td>
                  <CopyButton value={candidate.fixmeSnippet} label="Copy test.fixme" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Builds the AI prompt for one cluster. */
export function clusterPrompt(report: SummaryReport, cluster: FailureCluster): string {
  const tests = report.tests.filter((test) => cluster.tests.includes(test.testId));

  return buildAiPrompt(tests, `${report.title} — ${cluster.fingerprint}`);
}

/** A tiny helper used by the Overview to resolve a test by id. */
export function findTest(report: SummaryReport, testId: string): TestRecord | undefined {
  return report.tests.find((test) => test.testId === testId);
}
