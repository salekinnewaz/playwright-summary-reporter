import { describe, expect, it } from 'vitest';

import {
  buildReleaseVerdict,
  computePassRate,
  computeReadinessScore,
  computeReleaseState,
  computeShardSpeedup,
  evaluateQualityGate,
  failureFingerprint,
  fnv1a16,
  formatDuration,
  formatPassRate1,
  formatPassRateDelta,
  median,
  normalizeErrorMessage,
  readinessGrade,
  roundHalfUp,
  severityRank,
} from '../src/shared/metrics';

describe('computePassRate', () => {
  it('excludes skipped tests from the denominator by construction', () => {
    // 6 passed of 8 executed (1 failed, 1 flaky) => 75%.
    expect(computePassRate(6, 1, 1)).toBe(75);
  });

  it('treats an empty run as 100%', () => {
    expect(computePassRate(0, 0, 0)).toBe(100);
  });

  it('returns an unrounded float so deltas stay honest', () => {
    // 13 of 16 executed => 81.25, not 81.3.
    expect(computePassRate(13, 2, 1)).toBe(81.25);
  });
});

describe('formatPassRate1', () => {
  it('always renders exactly one decimal', () => {
    expect(formatPassRate1(100)).toBe('100.0%');
    expect(formatPassRate1(81.25)).toBe('81.3%');
    expect(formatPassRate1(0)).toBe('0.0%');
  });

  it('degrades safely for a non-finite rate', () => {
    expect(formatPassRate1(Number.NaN)).toBe('0.0%');
  });
});

describe('formatPassRateDelta', () => {
  it('subtracts unrounded floats, not the rounded display values', () => {
    // 100 - 81.25 = 18.75 => +18.8pp. Subtracting 81.3 would have given +18.7pp.
    expect(formatPassRateDelta(100, 81.25)).toBe('+18.8pp');
  });

  it('renders a negative delta without a sign', () => {
    expect(formatPassRateDelta(75, 100)).toBe('-25.0pp');
  });

  it('renders a zero delta without a sign', () => {
    expect(formatPassRateDelta(90, 90)).toBe('0.0pp');
  });
});

describe('normalizeErrorMessage', () => {
  it('masks durations', () => {
    expect(normalizeErrorMessage('Timeout 5000ms exceeded')).toBe('Timeout <N>ms exceeded');
  });

  it('masks plain and grouped numbers', () => {
    expect(normalizeErrorMessage('expected 1234 got 1,234')).toBe('expected <N> got <N>');
  });

  it('masks element ids', () => {
    // The rules run in a fixed order — durations, numbers, ids — so the digits
    // inside an id are already `<N>` by the time the id rule sees them.
    expect(normalizeErrorMessage('no element #order-8812')).toBe('no element #<id><N>');
  });

  it('collapses two ids that differ only by their digits', () => {
    expect(normalizeErrorMessage('no element #order-8812')).toBe(normalizeErrorMessage('no element #order-9917'));
  });

  it('trims the result', () => {
    expect(normalizeErrorMessage('  boom  ')).toBe('boom');
  });
});

describe('fnv1a16', () => {
  it('is deterministic', () => {
    expect(fnv1a16('assertion::boom')).toBe(fnv1a16('assertion::boom'));
  });

  it('stays inside 16 bits', () => {
    for (const input of ['', 'a', 'assertion::boom', 'x'.repeat(500)]) {
      const hash = fnv1a16(input);

      expect(Number.isInteger(hash)).toBe(true);
      expect(hash).toBeGreaterThanOrEqual(0);
      expect(hash).toBeLessThanOrEqual(0xffff);
    }
  });

  it('separates different inputs', () => {
    expect(fnv1a16('assertion::boom')).not.toBe(fnv1a16('timeout::boom'));
  });
});

describe('failureFingerprint', () => {
  it('renders FP-XXXX with a zero-padded uppercase hex', () => {
    expect(failureFingerprint('assertion', 'boom')).toMatch(/^FP-[0-9A-F]{4}$/);
  });

  it('collapses two occurrences of the same root cause', () => {
    const first = failureFingerprint('timeout', 'Timeout 5000ms exceeded waiting for #submit');
    const second = failureFingerprint('timeout', 'Timeout 9000ms exceeded waiting for #cancel');

    expect(first).toBe(second);
  });

  it('keeps an assertion and a runtime error apart even with identical wording', () => {
    expect(failureFingerprint('assertion', 'boom')).not.toBe(failureFingerprint('runtime', 'boom'));
  });
});

describe('evaluateQualityGate', () => {
  const thresholds = { maxBlockerFailures: 0, minPassRate: 90 };

  it('passes a clean run', () => {
    const gate = evaluateQualityGate(thresholds, { unmutedBlockers: 0, passRate: 100, flaky: 0 });

    expect(gate.passed).toBe(true);
    expect(gate.checks).toHaveLength(2);
  });

  it('fails on an unmuted blocker', () => {
    const gate = evaluateQualityGate(thresholds, { unmutedBlockers: 1, passRate: 100, flaky: 0 });

    expect(gate.passed).toBe(false);
    expect(gate.checks.find((check) => check.id === 'blockers')?.passed).toBe(false);
  });

  it('fails below the minimum pass rate', () => {
    const gate = evaluateQualityGate(thresholds, { unmutedBlockers: 0, passRate: 89.99, flaky: 0 });

    expect(gate.passed).toBe(false);
    expect(gate.checks.find((check) => check.id === 'passRate')?.actual).toBe('90.0%');
  });

  it('only adds a flaky check when a threshold was configured', () => {
    const without = evaluateQualityGate(thresholds, { unmutedBlockers: 0, passRate: 100, flaky: 9 });
    const with_ = evaluateQualityGate(
      { ...thresholds, maxFlakyTests: 2 },
      { unmutedBlockers: 0, passRate: 100, flaky: 9 },
    );

    expect(without.checks).toHaveLength(2);
    expect(with_.checks).toHaveLength(3);
    expect(with_.passed).toBe(false);
  });
});

describe('computeReadinessScore', () => {
  it('is a perfect 100 for a clean run', () => {
    const score = computeReadinessScore({
      unmutedBlockers: 0,
      unmutedNewFailures: 0,
      passRate: 100,
      flakyRatePct: 0,
    });

    expect(score.score).toBe(100);
    expect(score.grade).toBe('Ready');
  });

  it('caps every factor so no single signal can zero the score alone', () => {
    const score = computeReadinessScore({
      unmutedBlockers: 50,
      unmutedNewFailures: 50,
      passRate: 0,
      flakyRatePct: 100,
    });

    const impact = (id: string): number => score.factors.find((factor) => factor.id === id)?.impact ?? 0;

    expect(impact('blockers')).toBe(-40);
    expect(impact('regressions')).toBe(-24);
    expect(impact('passRateGap')).toBe(-80);
    expect(impact('flaky')).toBe(-15);
    expect(score.score).toBe(0);
  });

  it('publishes the arithmetic behind every factor', () => {
    const score = computeReadinessScore({
      unmutedBlockers: 1,
      unmutedNewFailures: 2,
      passRate: 80,
      flakyRatePct: 10,
    });

    expect(score.factors).toHaveLength(4);

    for (const factor of score.factors) {
      expect(factor.impact).toBeLessThanOrEqual(0);
      expect(factor.detail.length).toBeGreaterThan(0);
    }
  });
});

describe('readinessGrade', () => {
  it('never grades a run with an unmuted blocker above Hold', () => {
    expect(readinessGrade(100, 1)).toBe('Hold');
  });

  it('grades by score when there are no blockers', () => {
    expect(readinessGrade(95, 0)).toBe('Ready');
    expect(readinessGrade(75, 0)).toBe('Caution');
    expect(readinessGrade(40, 0)).toBe('Hold');
  });
});

describe('buildReleaseVerdict', () => {
  it('ships a clean run', () => {
    const verdict = buildReleaseVerdict([], true, 0);

    expect(verdict.verdict).toBe('SHIP IT');
    expect(verdict.isReleaseSafe).toBe(true);
    expect(verdict.headline).toBe('0 unmuted root cause(s) blocking release');
    expect(verdict.subline).toBeUndefined();
  });

  it('holds the release when an unmuted failure exists even if the gate passed', () => {
    const verdict = buildReleaseVerdict([], true, 1);

    expect(verdict.verdict).toBe('HOLD RELEASE');
    expect(verdict.isReleaseSafe).toBe(false);
  });

  it('ships when every failure is covered by a muted cluster', () => {
    const verdict = buildReleaseVerdict(
      [{ fingerprint: 'FP-0002', knownIssue: { muted: true, issueId: 'ISSUE-9' } }],
      true,
      1,
      false,
      1,
    );

    expect(verdict.verdict).toBe('SHIP IT');
    expect(verdict.isReleaseSafe).toBe(true);
    expect(verdict.headline).toBe('0 unmuted root cause(s) blocking release');
    expect(verdict.subline).toBe('+1 muted known issue (FP-0002, ISSUE-9)');
  });

  it('still holds when a muted cluster covers only some of the failures', () => {
    const verdict = buildReleaseVerdict(
      [{ fingerprint: 'FP-0002', knownIssue: { muted: true } }],
      true,
      3,
      false,
      1,
    );

    expect(verdict.verdict).toBe('HOLD RELEASE');
    // No unmuted cluster exists, so counting root causes would read as zero
    // while two failures remain — the headline counts the failures instead.
    expect(verdict.headline).toBe('2 unmuted failure(s) blocking release');
  });

  it('counts root causes when every failure is muted but the gate still failed', () => {
    const verdict = buildReleaseVerdict(
      [{ fingerprint: 'FP-0002', knownIssue: { muted: true } }],
      false,
      1,
      false,
      1,
    );

    expect(verdict.verdict).toBe('HOLD RELEASE');
    expect(verdict.headline).toBe('0 unmuted root cause(s) blocking release');
  });

  it('holds the release when the gate failed even with no failures', () => {
    expect(buildReleaseVerdict([], false, 0).verdict).toBe('HOLD RELEASE');
  });

  it('counts only unmuted clusters in the headline', () => {
    const verdict = buildReleaseVerdict(
      [
        { fingerprint: 'FP-0001' },
        { fingerprint: 'FP-0002', knownIssue: { muted: true, issueId: 'ISSUE-9' } },
      ],
      false,
      2,
    );

    expect(verdict.unmutedClusters).toBe(1);
    expect(verdict.mutedClusters).toBe(1);
    expect(verdict.headline).toBe('1 unmuted root cause(s) blocking release');
    expect(verdict.subline).toBe('+1 muted known issue (FP-0002, ISSUE-9)');
  });
});

describe('computeReleaseState', () => {
  const thresholds = { maxBlockerFailures: 0, minPassRate: 90 };

  it('derives verdict, gate and readiness from the same muted set', () => {
    const input = {
      clusters: [{ fingerprint: 'FP-0001' }],
      failedTests: [{ fingerprint: 'FP-0001', severity: 'blocker', regressionStatus: 'new-failure' }],
      passRate: 95,
      flaky: 0,
      flakyRatePct: 0,
      failedCount: 1,
      thresholds,
    };

    const unmuted = computeReleaseState(input);

    expect(unmuted.unmutedBlockers).toBe(1);
    expect(unmuted.unmutedNewFailures).toBe(1);
    expect(unmuted.qualityGate.passed).toBe(false);
    expect(unmuted.readiness.grade).toBe('Hold');

    const muted = computeReleaseState({
      ...input,
      clusters: [{ fingerprint: 'FP-0001', knownIssue: { muted: true } }],
    });

    expect(muted.unmutedBlockers).toBe(0);
    expect(muted.unmutedNewFailures).toBe(0);
    expect(muted.qualityGate.passed).toBe(true);
    expect(muted.verdict.unmutedClusters).toBe(0);
    expect(muted.verdict.mutedClusters).toBe(1);
    // The whole point of muting: the verdict releases alongside the gate.
    expect(muted.verdict.verdict).toBe('SHIP IT');
    expect(muted.verdict.isReleaseSafe).toBe(true);
  });

  it('keeps a muted failure out of the maxFailedTests gate check', () => {
    const state = computeReleaseState({
      clusters: [{ fingerprint: 'FP-0001', knownIssue: { muted: true } }],
      failedTests: [{ fingerprint: 'FP-0001', severity: 'normal' }],
      passRate: 100,
      flaky: 0,
      flakyRatePct: 0,
      failedCount: 1,
      thresholds: { maxBlockerFailures: 0, minPassRate: 90, maxFailedTests: 0 },
    });

    expect(state.qualityGate.passed).toBe(true);
    expect(state.verdict.verdict).toBe('SHIP IT');
  });

  it('does not count a failure whose fingerprint is absent from the cluster list', () => {
    const state = computeReleaseState({
      clusters: [],
      failedTests: [{ severity: 'blocker' }],
      passRate: 100,
      flaky: 0,
      flakyRatePct: 0,
      failedCount: 1,
      thresholds,
    });

    expect(state.unmutedBlockers).toBe(1);
  });
});

describe('computeShardSpeedup', () => {
  it('divides CPU time by the longest shard when it exceeds the measured wall time', () => {
    const result = computeShardSpeedup(10_000, 2_000, 5_000);

    expect(result.safeWallMs).toBe(5_000);
    expect(result.speedup).toBe('2.00×');
  });

  it('floors the wall time at 1ms so the ratio stays finite', () => {
    expect(computeShardSpeedup(0, 0, 0).safeWallMs).toBe(1);
    expect(Number.isFinite(computeShardSpeedup(0, 0, 0).speedupRatio)).toBe(true);
  });

  it('never returns a wall time shorter than the slowest shard', () => {
    for (const [cpu, wall, shard] of [
      [10_000, 2_000, 5_000],
      [0, 0, 0],
      [1, 0, 9_999],
      [50_000, 60_000, 30_000],
    ] as const) {
      const { safeWallMs } = computeShardSpeedup(cpu, wall, shard);

      expect(safeWallMs).toBeGreaterThanOrEqual(shard);
      expect(safeWallMs).toBeGreaterThanOrEqual(wall);
      expect(safeWallMs).toBeGreaterThanOrEqual(1);
    }
  });

  it('rounds the ratio to two decimals, half away from zero', () => {
    expect(computeShardSpeedup(2_050, 1_000, 0).speedup).toBe('2.05×');
    expect(computeShardSpeedup(2_005, 1_000, 0).speedup).toBe('2.01×');
    expect(computeShardSpeedup(1_000, 3_000, 0).speedup).toBe('0.33×');
  });
});

describe('roundHalfUp', () => {
  it('rounds a positive half away from zero', () => {
    expect(roundHalfUp(18.75, 1)).toBe(18.8);
    expect(roundHalfUp(2.345, 2)).toBe(2.35);
  });

  it('rounds a negative half away from zero, so a delta is symmetric', () => {
    expect(roundHalfUp(-18.75, 1)).toBe(-18.8);
    expect(roundHalfUp(-18.75, 1)).toBe(-roundHalfUp(18.75, 1));
  });

  it('is the rule every percentage and delta already used', () => {
    expect(roundHalfUp(81.25, 1)).toBe(81.3);
    expect(roundHalfUp(0, 1)).toBe(0);
  });

  it('leaves an already-rounded value alone', () => {
    expect(roundHalfUp(90, 1)).toBe(90);
    expect(roundHalfUp(1.5, 0)).toBe(2);
  });
});

describe('median', () => {
  it('returns the middle value of an odd list', () => {
    expect(median([5, 1, 3])).toBe(3);
  });

  it('averages the middle pair of an even list', () => {
    expect(median([1, 2, 3, 4])).toBe(2.5);
  });

  it('returns 0 for an empty list', () => {
    expect(median([])).toBe(0);
  });

  it('does not mutate the input', () => {
    const values = [3, 1, 2];

    median(values);
    expect(values).toEqual([3, 1, 2]);
  });
});

describe('formatDuration', () => {
  it('formats sub-second durations in milliseconds', () => {
    expect(formatDuration(450)).toBe('450ms');
  });

  it('formats seconds with at most one decimal', () => {
    expect(formatDuration(12_400)).toBe('12.4s');
    expect(formatDuration(12_000)).toBe('12s');
  });

  it('formats minutes and hours', () => {
    expect(formatDuration(75_000)).toBe('1m 15s');
    expect(formatDuration(60_000)).toBe('1m');
    expect(formatDuration(3_600_000)).toBe('1h');
    expect(formatDuration(5_400_000)).toBe('1h 30m');
  });

  it('clamps negative and non-finite input to 0ms', () => {
    expect(formatDuration(-1)).toBe('0ms');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('0ms');
  });
});

describe('severityRank', () => {
  it('orders the vocabulary worst-first', () => {
    expect(severityRank('blocker')).toBeLessThan(severityRank('critical'));
    expect(severityRank('critical')).toBeLessThan(severityRank('normal'));
    expect(severityRank('trivial')).toBe(4);
  });

  it('sorts an unknown severity last', () => {
    expect(severityRank('nonsense')).toBe(5);
  });
});
