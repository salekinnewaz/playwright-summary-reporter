import React, { useId, useMemo, useState } from 'react';

import { computePassRate, formatDuration, formatFailedCount, formatPassRate1 } from './lib';
import type { HistoryRun } from './data';

/** A donut chart of the four result buckets. */
export function PassRateDonut({
  passed,
  failed,
  flaky,
  skipped,
  timedOut = 0,
  size = 132,
}: {
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  /**
   * How many of `failed` were timeouts. Drawn *inside* the failed slice rather
   * than as a fifth one: a timeout is a kind of failure, and a separate slice
   * would make the ring sum to more than the run's test count.
   */
  timedOut?: number;
  size?: number;
}): React.ReactElement {
  const total = passed + failed + flaky + skipped;
  const radius = size / 2 - 10;
  const circumference = 2 * Math.PI * radius;

  const slices = useMemo(() => {
    if (total <= 0) {
      return [];
    }

    const buckets = [
      { label: 'Passed', value: passed, color: 'var(--passed)' },
      { label: 'Failed', value: failed, color: 'var(--failed)' },
      { label: 'Flaky', value: flaky, color: 'var(--flaky)' },
      { label: 'Skipped', value: skipped, color: 'var(--skipped)' },
    ].filter((bucket) => bucket.value > 0);

    let offset = 0;

    return buckets.map((bucket) => {
      const length = (bucket.value / total) * circumference;
      const slice = { ...bucket, length, offset };

      offset += length;

      return slice;
    });
  }, [passed, failed, flaky, skipped, total, circumference]);

  // The reporter's own formula, not a second one — a donut whose centre number
  // disagreed with the KPI tile beside it would be worse than no centre number.
  const rate = computePassRate(passed, failed, flaky, skipped);

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
      <svg width={size} height={size} role="img" aria-label={`Pass rate ${formatPassRate1(rate)}`}>
        <g transform={`rotate(-90 ${size / 2} ${size / 2})`}>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--surface-3)"
            strokeWidth={10}
          />
          {slices.map((slice) => (
            <circle
              key={slice.label}
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={slice.color}
              strokeWidth={10}
              strokeDasharray={`${slice.length} ${circumference - slice.length}`}
              strokeDashoffset={-slice.offset}
            >
              <title>{`${slice.label}: ${slice.value}`}</title>
            </circle>
          ))}
        </g>
        <text
          x="50%"
          y="50%"
          textAnchor="middle"
          dominantBaseline="central"
          className="num"
          style={{ fill: 'var(--text)', fontSize: 18, fontWeight: 600 }}
        >
          {formatPassRate1(rate)}
        </text>
      </svg>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {[
          { label: 'Passed', value: `${passed}`, color: 'var(--passed)' },
          { label: 'Failed', value: formatFailedCount(failed, timedOut), color: 'var(--failed)' },
          { label: 'Flaky', value: `${flaky}`, color: 'var(--flaky)' },
          { label: 'Skipped', value: `${skipped}`, color: 'var(--skipped)' },
        ].map((row) => (
          <div key={row.label} style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span
              aria-hidden="true"
              style={{ width: 10, height: 10, borderRadius: 999, background: row.color }}
            />
            <span className="t-meta" style={{ minWidth: 56 }}>
              {row.label}
            </span>
            <span className="num t-body">{row.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * A 7-run pass-rate and duration trend.
 *
 * Every point is a focusable button with a full-column hover target, so the
 * chart is usable with a keyboard and not only with a mouse.
 */
export function TrendChart({
  runs,
  height = 160,
}: {
  runs: HistoryRun[];
  height?: number;
}): React.ReactElement {
  const [active, setActive] = useState<number | null>(null);
  const recent = useMemo(() => runs.slice(-7), [runs]);
  const gradientId = useId();

  if (recent.length === 0) {
    return (
      <p className="t-meta" style={{ margin: 0 }}>
        No history yet — this is the first recorded run.
      </p>
    );
  }

  const width = 100;
  const padTop = 12;
  const padBottom = 20;
  const innerHeight = height - padTop - padBottom;
  const maxDuration = Math.max(...recent.map((run) => run.durationMs), 1);

  const x = (index: number): number =>
    recent.length === 1 ? width / 2 : (index / (recent.length - 1)) * width;

  const y = (rate: number): number => padTop + innerHeight - (rate / 100) * innerHeight;

  const line = recent.map((run, index) => `${x(index)},${y(run.passRate)}`).join(' ');

  const activeRun = active === null ? undefined : recent[active];

  return (
    <div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        style={{ width: '100%', height, display: 'block', overflow: 'visible' }}
        role="img"
        aria-label="Pass rate across the last runs"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>

        {[0, 50, 100].map((value) => (
          <line
            key={value}
            x1={0}
            x2={width}
            y1={y(value)}
            y2={y(value)}
            stroke="var(--border)"
            strokeWidth={0.4}
            vectorEffect="non-scaling-stroke"
          />
        ))}

        <polygon
          points={`0,${padTop + innerHeight} ${line} ${width},${padTop + innerHeight}`}
          fill={`url(#${gradientId})`}
        />
        <polyline
          points={line}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={1.5}
          vectorEffect="non-scaling-stroke"
        />

        {recent.map((run, index) => (
          <circle
            key={run.runNumber}
            cx={x(index)}
            cy={y(run.passRate)}
            r={active === index ? 3 : 2}
            fill={run.failed > 0 ? 'var(--failed)' : 'var(--passed)'}
            stroke="var(--surface)"
            strokeWidth={0.8}
            vectorEffect="non-scaling-stroke"
          />
        ))}
      </svg>

      <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
        {recent.map((run, index) => (
          <button
            key={run.runNumber}
            type="button"
            onMouseEnter={() => setActive(index)}
            onMouseLeave={() => setActive(null)}
            onFocus={() => setActive(index)}
            onBlur={() => setActive(null)}
            aria-label={`Run ${run.runNumber}: pass rate ${formatPassRate1(run.passRate)}, ${formatDuration(run.durationMs)}`}
            style={{
              flex: 1,
              minHeight: 40,
              border: 'none',
              borderRadius: 8,
              background: active === index ? 'var(--surface-3)' : 'transparent',
              color: 'var(--muted)',
              fontSize: 12,
              cursor: 'pointer',
            }}
          >
            <span className="num">#{run.runNumber}</span>
          </button>
        ))}
      </div>

      <p className="t-meta num" style={{ margin: '8px 0 0', minHeight: 18 }}>
        {activeRun
          ? `Run #${activeRun.runNumber} · ${formatPassRate1(activeRun.passRate)} pass rate · ` +
            `${formatDuration(activeRun.durationMs)} · ${activeRun.failed} failed · ${activeRun.flaky} flaky`
          : 'Hover or focus a run to inspect it.'}
      </p>

      <p className="t-meta num" style={{ margin: '4px 0 0' }}>
        Longest run in window: {formatDuration(maxDuration)}
      </p>
    </div>
  );
}

/** A duration distribution histogram. */
export function DurationHistogram({
  durations,
  buckets = 8,
}: {
  durations: number[];
  buckets?: number;
}): React.ReactElement {
  const [hovered, setHovered] = useState<number | null>(null);

  const model = useMemo(() => {
    if (durations.length === 0) {
      return { counts: [] as number[], edges: [] as number[], max: 0 };
    }

    const min = Math.min(...durations);
    const max = Math.max(...durations);
    const span = Math.max(max - min, 1);
    const width = span / buckets;
    const counts = new Array<number>(buckets).fill(0);

    for (const duration of durations) {
      const index = Math.min(buckets - 1, Math.floor((duration - min) / width));

      counts[index] = (counts[index] ?? 0) + 1;
    }

    const edges = counts.map((_, index) => min + index * width);

    return { counts, edges, max: Math.max(...counts, 1) };
  }, [durations, buckets]);

  if (model.counts.length === 0) {
    return (
      <p className="t-meta" style={{ margin: 0 }}>
        No durations to plot.
      </p>
    );
  }

  return (
    <div>
      {/*
        Each bar is a real button. The chart used to be a `role="img"` with
        hover-only bars, which is the worst of both: a screen reader announced
        one opaque image and a keyboard user could not reach a single bucket.
        `role="group"` plus focusable bars is the only shape that gives both
        audiences the per-bucket numbers.
      */}
      <div
        style={{ display: 'flex', alignItems: 'flex-end', gap: 4, height: 120 }}
        role="group"
        aria-label="Test duration distribution"
      >
        {model.counts.map((count, index) => (
          <button
            key={index}
            type="button"
            onMouseEnter={() => setHovered(index)}
            onMouseLeave={() => setHovered(null)}
            onFocus={() => setHovered(index)}
            onBlur={() => setHovered(null)}
            aria-label={`${formatDuration(model.edges[index] ?? 0)} and up: ${count} test(s)`}
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'flex-end',
              height: '100%',
              padding: 0,
              border: 'none',
              background: 'transparent',
              cursor: 'default',
            }}
          >
            <span
              aria-hidden="true"
              style={{
                display: 'block',
                width: '100%',
                height: `${(count / model.max) * 100}%`,
                minHeight: 2,
                borderRadius: '4px 4px 0 0',
                background: hovered === index ? 'var(--accent)' : 'var(--surface-3)',
              }}
            />
          </button>
        ))}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4 }}>
        <span className="t-meta num">{formatDuration(model.edges[0] ?? 0)}</span>
        <span className="t-meta num">
          {formatDuration((model.edges[model.edges.length - 1] ?? 0) * 1.15)}
        </span>
      </div>
      <p className="t-meta num" aria-live="polite" style={{ margin: '8px 0 0', minHeight: 18 }}>
        {hovered === null
          ? `${durations.length} test(s) across ${buckets} buckets`
          : `${model.counts[hovered] ?? 0} test(s) from ${formatDuration(model.edges[hovered] ?? 0)}`}
      </p>
    </div>
  );
}
