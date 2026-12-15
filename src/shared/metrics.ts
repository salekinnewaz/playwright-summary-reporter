/**
 * Single source of truth for every number the reporter emits.
 *
 * This module is imported by the Node reporters/generators *and* by the React
 * HTML viewer (via `viewer/src/metrics.ts`, a re-export), so a metric rendered
 * in the UI, in Markdown, in a PR comment, in the Slack payload and in the
 * Executive Brief is computed by exactly the same code and therefore matches
 * to the same decimal.
 *
 * Nothing in here may touch Node built-ins — it has to run in a browser.
 */

/* -------------------------------------------------------------------------- */
/* Outcome vocabulary                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Whether an outcome counts as a failure.
 *
 * A timeout and an interruption are *kinds* of failure, not separate buckets:
 * folding them into `failed` is what keeps the core invariant
 * `total === passed + failed + flaky + skipped` true everywhere.
 *
 * Takes a plain `string` rather than `TestOutcome` so this module stays
 * importable from the browser viewer without dragging the Node type graph in.
 */
export function isFailureOutcome(outcome: string): boolean {
  return outcome === 'failed' || outcome === 'timedOut' || outcome === 'interrupted';
}

/* -------------------------------------------------------------------------- */
/* Pass rate                                                                   */
/* -------------------------------------------------------------------------- */

/** The inputs to a pass-rate computation. */
export interface PassRateInput {
  passed: number;
  failed: number;
  flaky: number;
}

/**
 * Pass rate over *executed* tests only.
 *
 * Skipped tests never reach this function because they are not part of the
 * denominator: `executed = passed + failed + flaky`, and a flaky test is a
 * distinct bucket rather than a pass. An empty run is 100% by definition —
 * nothing executed, nothing broke.
 *
 * The result is **unrounded** so callers can compute deltas from true floats
 * and format once, at the edge.
 */
export function computePassRate(passed: number, failed: number, flaky: number): number {
  const executed = passed + failed + flaky;

  return executed > 0 ? (passed / executed) * 100 : 100;
}

/**
 * The one rounding rule in this package: round half **away from zero** to
 * `decimals` places.
 *
 * Every percentage, every delta and the speedup ratio go through this function,
 * so two surfaces can never disagree about the last digit. `Math.round` alone
 * rounds halves towards `+Infinity`, which would make `-18.75` and `+18.75`
 * round to different magnitudes (`-18.7` vs `+18.8`); a delta is symmetric, so
 * the sign is restored after rounding the magnitude. A half that lands exactly
 * on a boundary in binary — `1.005` is really `1.00499999…` — still rounds
 * down, which is why no epsilon is added here: nudging would make `2.675`
 * round *up* to `2.68` on every call, not just the intended one.
 */
export function roundHalfUp(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const magnitude = Math.round(Math.abs(value) * factor) / factor;

  return value < 0 ? -magnitude : magnitude;
}

/** Formats a pass rate to exactly one decimal, e.g. `81.3%`. */
export function formatPassRate1(value: number): string {
  if (!Number.isFinite(value)) {
    return '0.0%';
  }

  return `${roundHalfUp(value, 1).toFixed(1)}%`;
}

/**
 * Formats a pass-rate delta in percentage points.
 *
 * Always computed from unrounded floats, so `100 - 81.25 = +18.75` renders as
 * `+18.8pp` rather than `+18.7pp` (which is what subtracting the *rounded*
 * values would produce).
 */
export function formatPassRateDelta(current: number, previous: number): string {
  const rounded = roundHalfUp(current - previous, 1);
  const sign = rounded > 0 ? '+' : '';

  return `${sign}${rounded.toFixed(1)}pp`;
}

/** Formats a plain percentage-point delta with an explicit sign, e.g. `+3`. */
export function formatSignedCount(delta: number): string {
  return delta > 0 ? `+${delta}` : `${delta}`;
}

/* -------------------------------------------------------------------------- */
/* Failure fingerprinting                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Normalises an error message so that two occurrences of the *same* root cause
 * produce the same string even when their incidental values differ.
 *
 * - `5000ms` -> `<N>ms`
 * - `1,234` and `1234` -> `<N>`
 * - `#order-8812` -> `#<id>`
 */
export function normalizeErrorMessage(message: string): string {
  return message
    .replace(/\d+ms/g, '<N>ms')
    .replace(/\d+,\d+|\d+/g, '<N>')
    .replace(/#[a-zA-Z0-9_-]+/g, '#<id>')
    .trim();
}

/**
 * 16-bit FNV-1a over the supplied string, returned as a number in `[0, 65535]`.
 *
 * Deterministic across processes and platforms — no `Math.random`, no crypto,
 * no locale dependence — so the same failure always gets the same fingerprint.
 */
export function fnv1a16(input: string): number {
  let hash = 0x811c9dc5;

  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    // `hash * 16777619` overflows 32 bits, so use Math.imul to stay exact.
    hash = Math.imul(hash, 0x01000193);
  }

  return hash >>> 0 & 0xffff;
}

/**
 * Builds the stable `FP-XXXX` root-cause fingerprint for a failure.
 *
 * The category is part of the hash input so an assertion failure and a runtime
 * error that happen to share wording never collapse into one cluster.
 */
export function failureFingerprint(category: string, errorMessage: string): string {
  const normalized = normalizeErrorMessage(errorMessage);
  const hex = fnv1a16(`${category}::${normalized}`).toString(16).toUpperCase().padStart(4, '0');

  return `FP-${hex}`;
}

/* -------------------------------------------------------------------------- */
/* Quality gate                                                                */
/* -------------------------------------------------------------------------- */

/** The configurable quality-gate thresholds. */
export interface QualityGateThresholds {
  /** Maximum tolerated *unmuted* blocker failures. Default `0`. */
  maxBlockerFailures: number;
  /** Minimum pass rate, in percent. Default `90`. */
  minPassRate: number;
  /** Optional cap on flaky tests, as an absolute count. */
  maxFlakyTests?: number;
  /** Optional cap on the flaky rate, in percent of executed tests. */
  maxFlakyRate?: number;
  /** Optional cap on failed tests, as an absolute count. */
  maxFailedTests?: number;
  /** Whether breaching the gate should fail the build. Default `false`. */
  failBuildOnBreach?: boolean;
}

/** A single evaluated quality-gate rule. */
export interface QualityGateCheck {
  id: 'blockers' | 'passRate' | 'flaky' | 'flakyRate' | 'failed' | 'globalError';
  label: string;
  passed: boolean;
  /** Human readable expectation, e.g. `>= 90.0%`. */
  expectation: string;
  /** Human readable observation, e.g. `81.3%`. */
  actual: string;
}

/** The evaluated quality gate. */
export interface QualityGate {
  passed: boolean;
  checks: QualityGateCheck[];
  thresholds: QualityGateThresholds;
}

/** The inputs the gate evaluates. */
export interface QualityGateInput {
  /** Unmuted failures whose severity is `blocker`. */
  unmutedBlockers: number;
  /** Unrounded pass rate. */
  passRate: number;
  flaky: number;
  /** Unrounded flaky rate, in percent of executed tests. */
  flakyRatePct?: number;
  /** Failed tests that are not covered by a muted known issue. */
  failed?: number;
  /** Whether Playwright raised an error outside any test (`onError`). */
  globalError?: boolean;
}

/**
 * Evaluates the quality gate.
 *
 * Only *unmuted* failures count — a known issue that has been muted is an
 * accepted risk, not a gate breach, so both the blocker check and the optional
 * `maxFailedTests` check receive the unmuted remainder. A global error is an
 * unconditional breach: a run that blew up outside a test has not proved
 * anything.
 */
export function evaluateQualityGate(
  thresholds: QualityGateThresholds,
  input: QualityGateInput,
): QualityGate {
  const checks: QualityGateCheck[] = [
    {
      id: 'blockers',
      label: 'Unmuted blocker failures',
      passed: input.unmutedBlockers <= thresholds.maxBlockerFailures,
      expectation: `<= ${thresholds.maxBlockerFailures}`,
      actual: String(input.unmutedBlockers),
    },
    {
      id: 'passRate',
      label: 'Pass rate',
      passed: input.passRate >= thresholds.minPassRate,
      expectation: `>= ${formatPassRate1(thresholds.minPassRate)}`,
      actual: formatPassRate1(input.passRate),
    },
  ];

  if (typeof thresholds.maxFlakyTests === 'number') {
    checks.push({
      id: 'flaky',
      label: 'Flaky tests',
      passed: input.flaky <= thresholds.maxFlakyTests,
      expectation: `<= ${thresholds.maxFlakyTests}`,
      actual: String(input.flaky),
    });
  }

  if (typeof thresholds.maxFlakyRate === 'number') {
    const flakyRatePct = input.flakyRatePct ?? 0;

    checks.push({
      id: 'flakyRate',
      label: 'Flaky rate',
      passed: flakyRatePct <= thresholds.maxFlakyRate,
      expectation: `<= ${formatPassRate1(thresholds.maxFlakyRate)}`,
      actual: formatPassRate1(flakyRatePct),
    });
  }

  if (typeof thresholds.maxFailedTests === 'number') {
    const failed = input.failed ?? 0;

    checks.push({
      id: 'failed',
      label: 'Failed tests',
      passed: failed <= thresholds.maxFailedTests,
      expectation: `<= ${thresholds.maxFailedTests}`,
      actual: String(failed),
    });
  }

  if (input.globalError) {
    checks.push({
      id: 'globalError',
      label: 'No run-level error',
      passed: false,
      expectation: '0',
      actual: '1',
    });
  }

  return {
    passed: checks.every((check) => check.passed),
    checks,
    thresholds,
  };
}

/* -------------------------------------------------------------------------- */
/* Readiness score                                                             */
/* -------------------------------------------------------------------------- */

/** A single line of the transparent readiness-score breakdown. */
export interface ReadinessFactor {
  id: 'blockers' | 'regressions' | 'passRateGap' | 'flaky' | 'globalError';
  label: string;
  /** Always zero or negative — the score starts at 100 and only ever drops. */
  impact: number;
  /** The arithmetic that produced `impact`, shown verbatim in the UI. */
  detail: string;
}

/** The readiness grade. */
export type ReadinessGrade = 'Ready' | 'Caution' | 'Hold';

/** The transparent 0–100 readiness score and its full breakdown. */
export interface ReadinessScore {
  score: number;
  grade: ReadinessGrade;
  factors: ReadinessFactor[];
}

/** The inputs to the readiness score. */
export interface ReadinessInput {
  unmutedBlockers: number;
  unmutedNewFailures: number;
  /** Unrounded pass rate. */
  passRate: number;
  /** Unrounded flaky rate, in percent. */
  flakyRatePct: number;
  /** Whether Playwright raised an error outside any test (`onError`). */
  hasGlobalError?: boolean;
}

/**
 * Computes the readiness score.
 *
 * Every deduction is capped so that no single signal can zero the score on its
 * own, and every factor is returned with the arithmetic that produced it so
 * the UI can show its work.
 */
export function computeReadinessScore(input: ReadinessInput): ReadinessScore {
  // Negating a zero yields `-0`, which `JSON.stringify` writes as `0`. A report
  // that is built in memory would then differ from the same report read back
  // off disk, so every deduction is normalised to positive zero.
  const deduction = (value: number): number => (value === 0 ? 0 : -value);

  const blockerImpact = deduction(Math.min(40, input.unmutedBlockers * 20));
  const regressionImpact = deduction(Math.min(24, input.unmutedNewFailures * 8));
  const passRateImpact = deduction(roundHalfUp((100 - input.passRate) * 0.8, 0));
  const flakyImpact = deduction(Math.min(15, roundHalfUp(input.flakyRatePct * 1.5, 0)));

  const factors: ReadinessFactor[] = [
    {
      id: 'blockers',
      label: 'Unmuted blocker failures',
      impact: blockerImpact,
      detail: `-min(40, ${input.unmutedBlockers} × 20) = ${blockerImpact}`,
    },
    {
      id: 'regressions',
      label: 'New regressions',
      impact: regressionImpact,
      detail: `-min(24, ${input.unmutedNewFailures} × 8) = ${regressionImpact}`,
    },
    {
      id: 'passRateGap',
      label: 'Pass-rate gap',
      impact: passRateImpact,
      detail: `-round((100 - ${input.passRate.toFixed(2)}) × 0.8) = ${passRateImpact}`,
    },
    {
      id: 'flaky',
      label: 'Flaky instability',
      impact: flakyImpact,
      detail: `-min(15, round(${input.flakyRatePct.toFixed(2)} × 1.5)) = ${flakyImpact}`,
    },
  ];

  // A run-level error is not a scored signal — it is an unverified run. The
  // factor is published so the arithmetic still closes, and the grade is capped
  // at `Hold` by `readinessGrade` regardless of how high the score lands.
  if (input.hasGlobalError) {
    factors.push({
      id: 'globalError',
      label: 'Run-level error',
      impact: 0,
      detail: '0 (caps the grade at Hold — the run did not complete)',
    });
  }

  const raw = 100 + factors.reduce((sum, factor) => sum + factor.impact, 0);
  const score = Math.max(0, Math.min(100, raw));

  return {
    score,
    grade: readinessGrade(score, input.unmutedBlockers, input.hasGlobalError === true),
    factors,
  };
}

/**
 * A single unmuted blocker caps the grade at `Hold` no matter how high the
 * score is — a blocker is a release decision, not an arithmetic one. A
 * run-level error caps it too, for the same reason.
 */
export function readinessGrade(
  score: number,
  unmutedBlockers: number,
  hasGlobalError = false,
): ReadinessGrade {
  if (hasGlobalError) {
    return 'Hold';
  }

  if (unmutedBlockers === 0 && score >= 90) {
    return 'Ready';
  }

  if (score >= 70 && unmutedBlockers === 0) {
    return 'Caution';
  }

  return 'Hold';
}

/* -------------------------------------------------------------------------- */
/* Release verdict                                                             */
/* -------------------------------------------------------------------------- */

/** The two possible release verdicts. */
export type ReleaseVerdictKind = 'SHIP IT' | 'HOLD RELEASE';

/** The release verdict, its headline and its muted-issue sub-line. */
export interface ReleaseVerdict {
  verdict: ReleaseVerdictKind;
  isReleaseSafe: boolean;
  /** e.g. `3 unmuted root cause(s) blocking release`. */
  headline: string;
  /** e.g. `+1 muted known issue (FP-1A2B, ISSUE-123)`. Omitted when none. */
  subline?: string;
  unmutedClusters: number;
  mutedClusters: number;
}

/** The minimal cluster shape the verdict needs. */
export interface VerdictClusterLike {
  fingerprint: string;
  knownIssue?: { muted?: boolean; issueId?: string };
}

/**
 * Builds the release verdict.
 *
 * The headline and sub-line are generated here — and only here — so the
 * Verdict card, the Executive Brief, the Failures view, the Markdown, the PR
 * comment and the Slack payload all carry byte-identical text.
 *
 * `hasGlobalError` is an unconditional hold: a run that raised an error outside
 * any test has not verified the suite, however green its test table looks.
 *
 * `mutedFailures` is the number of failures covered by a muted cluster. The
 * caller subtracts it so that muting a known issue releases the verdict exactly
 * as it releases the gate and the readiness score — a muted issue is an accepted
 * risk, not a blocker.
 */
export function buildReleaseVerdict(
  clusters: VerdictClusterLike[],
  qualityGatePassed: boolean,
  failedCount: number,
  hasGlobalError = false,
  mutedFailures = 0,
): ReleaseVerdict {
  const unmuted = clusters.filter((cluster) => !cluster.knownIssue?.muted);
  const muted = clusters.filter((cluster) => cluster.knownIssue?.muted);

  // `failedCount` is `stats.failed` — every failure, muted or not — so holding
  // on it verbatim would keep the verdict at HOLD after a cluster was muted,
  // while the gate and the readiness score had both already moved. What blocks
  // a release is the *unmuted* remainder, which is what the caller subtracts.
  const unmutedFailures = Math.max(0, failedCount - mutedFailures);

  const isReleaseSafe = qualityGatePassed && unmutedFailures === 0 && !hasGlobalError;

  const headline = isReleaseSafe
    ? '0 unmuted root cause(s) blocking release'
    : hasGlobalError && unmuted.length === 0
      ? 'Run-level error blocked the run before the suite completed'
      : unmuted.length > 0 || unmutedFailures === 0
        ? `${unmuted.length} unmuted root cause(s) blocking release`
        // Failures exist that no cluster covers — a test whose fingerprint is
        // absent from the cluster list. Counting root causes would understate
        // them as zero, so the failures themselves are counted instead.
        : `${unmutedFailures} unmuted failure(s) blocking release`;

  const mutedDescriptors = muted.map((cluster) => {
    const issueId = cluster.knownIssue?.issueId;

    return issueId ? `${cluster.fingerprint}, ${issueId}` : cluster.fingerprint;
  });

  const subline = muted.length > 0
    ? `+${muted.length} muted known issue (${mutedDescriptors.join('; ')})`
    : undefined;

  return {
    verdict: isReleaseSafe ? 'SHIP IT' : 'HOLD RELEASE',
    isReleaseSafe,
    headline,
    ...(subline ? { subline } : {}),
    unmutedClusters: unmuted.length,
    mutedClusters: muted.length,
  };
}

/* -------------------------------------------------------------------------- */
/* Release state (verdict + gate + readiness, computed together)               */
/* -------------------------------------------------------------------------- */

/** The severity vocabulary, in descending order of risk. */
export const SEVERITY_ORDER = ['blocker', 'critical', 'normal', 'minor', 'trivial'] as const;

/** One of the five supported severities. */
export type SeverityName = (typeof SEVERITY_ORDER)[number];

/** Ranks a severity so clusters and risk cards can be sorted worst-first. */
export function severityRank(severity: string): number {
  const index = SEVERITY_ORDER.indexOf(severity as SeverityName);

  return index === -1 ? SEVERITY_ORDER.length : index;
}

/** The minimal failed-test shape the release state needs. */
export interface ReleaseStateTest {
  fingerprint?: string;
  severity: string;
  regressionStatus?: string;
}

/** Everything needed to derive the verdict, gate and readiness together. */
export interface ReleaseStateInput {
  clusters: VerdictClusterLike[];
  failedTests: ReleaseStateTest[];
  /** Unrounded pass rate. */
  passRate: number;
  flaky: number;
  /** Unrounded flaky rate, in percent. */
  flakyRatePct: number;
  /** Total failed tests, muted or not — `stats.failed`. */
  failedCount: number;
  thresholds: QualityGateThresholds;
  /** Whether Playwright raised an error outside any test (`onError`). */
  hasGlobalError?: boolean;
}

/** The combined release state. */
export interface ReleaseState {
  verdict: ReleaseVerdict;
  qualityGate: QualityGate;
  readiness: ReadinessScore;
  unmutedBlockers: number;
  unmutedNewFailures: number;
}

/**
 * Derives the verdict, the quality gate and the readiness score in one pass.
 *
 * They are computed together because they share the *muted* set: muting a
 * cluster must simultaneously remove it from the blocker count, from the
 * regression count, from the gate and from the verdict headline. Computing
 * them separately is how a report ends up claiming a gate passed while the
 * verdict still holds the release.
 *
 * The browser viewer calls this with a locally toggled mute set so the
 * interactive Mute button updates every number live.
 */
export function computeReleaseState(input: ReleaseStateInput): ReleaseState {
  const mutedFingerprints = new Set(
    input.clusters.filter((cluster) => cluster.knownIssue?.muted).map((cluster) => cluster.fingerprint),
  );

  const isMuted = (test: ReleaseStateTest): boolean =>
    Boolean(test.fingerprint && mutedFingerprints.has(test.fingerprint));

  const unmutedBlockers = input.failedTests.filter(
    (test) => test.severity === 'blocker' && !isMuted(test),
  ).length;

  const unmutedNewFailures = input.failedTests.filter(
    (test) => test.regressionStatus === 'new-failure' && !isMuted(test),
  ).length;

  const hasGlobalError = input.hasGlobalError === true;

  // Every failure the muted set covers, so the verdict and the `maxFailedTests`
  // gate check stop counting an accepted risk as a breach. Derived from the
  // failed tests rather than the clusters, because a test whose fingerprint is
  // absent from the cluster list is unmuted by definition.
  const mutedFailures = input.failedTests.filter(isMuted).length;
  const unmutedFailures = Math.max(0, input.failedCount - mutedFailures);

  const qualityGate = evaluateQualityGate(input.thresholds, {
    unmutedBlockers,
    passRate: input.passRate,
    flaky: input.flaky,
    flakyRatePct: input.flakyRatePct,
    failed: unmutedFailures,
    ...(hasGlobalError ? { globalError: true } : {}),
  });

  const readiness = computeReadinessScore({
    unmutedBlockers,
    unmutedNewFailures,
    passRate: input.passRate,
    flakyRatePct: input.flakyRatePct,
    ...(hasGlobalError ? { hasGlobalError: true } : {}),
  });

  return {
    verdict: buildReleaseVerdict(
      input.clusters,
      qualityGate.passed,
      input.failedCount,
      hasGlobalError,
      mutedFailures,
    ),
    qualityGate,
    readiness,
    unmutedBlockers,
    unmutedNewFailures,
  };
}

/* -------------------------------------------------------------------------- */
/* Shard speedup                                                               */
/* -------------------------------------------------------------------------- */

/** Reconciliation of CPU time against wall time. */
export interface ShardSpeedup {
  /** Total CPU time summed across every shard/worker. */
  totalCpuMs: number;
  /** Wall time of the run, floored at 1ms so the ratio is always finite. */
  safeWallMs: number;
  /** `totalCpuMs / safeWallMs`, formatted to 2 decimals, e.g. `2.06×`. */
  speedup: string;
  /** The raw ratio, for callers that need to compare rather than display. */
  speedupRatio: number;
}

/**
 * Computes the parallel speedup.
 *
 * `safeWallMs` takes the maximum of the measured wall time and the longest
 * shard, which keeps the ratio honest when the shards ran in parallel CI jobs
 * and the wall clock only saw the reporting process. This is the single place
 * the "wall is never less than the slowest shard" invariant is enforced, so
 * every surface that reads `stats.wallTimeMs` inherits it.
 *
 * `totalCpuMs` is passed through untouched: it is the sum of every test's
 * duration and must stay reconcilable with the per-test numbers in the report.
 */
export function computeShardSpeedup(totalCpuMs: number, wallTimeMs: number, maxShardMs: number): ShardSpeedup {
  const safeWallMs = Math.max(1, wallTimeMs, maxShardMs);
  const ratio = totalCpuMs / safeWallMs;

  return {
    totalCpuMs,
    safeWallMs,
    speedup: `${roundHalfUp(ratio, 2).toFixed(2)}×`,
    speedupRatio: ratio,
  };
}

/* -------------------------------------------------------------------------- */
/* Duration formatting                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Formats a duration in milliseconds as a human readable string.
 * - `450` -> `450ms`
 * - `12400` -> `12.4s`
 * - `75000` -> `1m 15s`
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) {
    return '0ms';
  }

  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }

  const totalSeconds = ms / 1000;

  if (totalSeconds < 60) {
    const rounded = Math.round(totalSeconds * 10) / 10;

    return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}s`;
  }

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = Math.round(totalSeconds % 60);

  if (minutes < 60) {
    return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  }

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;

  return remainingMinutes === 0 ? `${hours}h` : `${hours}h ${remainingMinutes}m`;
}

/* -------------------------------------------------------------------------- */
/* Statistical helpers                                                         */
/* -------------------------------------------------------------------------- */

/** The median of a list of numbers. Returns `0` for an empty list. */
export function median(values: number[]): number {
  if (values.length === 0) {
    return 0;
  }

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  if (sorted.length % 2 === 1) {
    return sorted[middle] ?? 0;
  }

  return ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}
