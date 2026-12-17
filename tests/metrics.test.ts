import { describe, expect, it } from 'vitest';

import {
  buildReleaseVerdict,
  computeLoadSpread,
  computePassRate,
  computeReadinessScore,
  computeReleaseState,
  computeShardSpeedup,
  evaluateQualityGate,
  failureFingerprint,
  fnv1a16,
  formatDuration,
  formatFailedCount,
  formatPassRate1,
  formatPassRateDelta,
  median,
  normalizeErrorMessage,
  p95,
  percentile,
  readinessGrade,
  roundHalfUp,
  severityRank,
} from '../src/shared/metrics';

describe('computePassRate', () => {
  it('excludes skipped tests from the denominator by construction', () => {
    // 6 passed of 8 executed (1 failed, 1 flaky) => 75%.
    expect(computePassRate(6, 1, 1)).toBe(75);
  });

  it('subtracts skipped from the total rather than summing the buckets', () => {
    // 10 passed, 2 failed, 1 flaky, 7 skipped => 10 / (20 - 7) = 76.923…
    expect(computePassRate(10, 2, 1, 7)).toBeCloseTo((10 / 13) * 100, 10);
  });

  it('treats an empty run as 100%', () => {
    expect(computePassRate(0, 0, 0)).toBe(100);
  });

  it('treats an all-skipped run as 100% — nothing executed, nothing broke', () => {
    expect(computePassRate(0, 0, 0, 5)).toBe(100);
  });

  it('returns an unrounded float so deltas stay honest', () => {
    // 13 of 16 executed => 81.25, not 81.3.
    expect(computePassRate(13, 2, 1)).toBe(81.25);
  });
});

describe('formatFailedCount', () => {
  it('names the timeout sub-count inside the failed total', () => {
    expect(formatFailedCount(200, 100)).toBe('200 failed (100 timed out)');
  });

  it('drops the parenthetical when nothing timed out', () => {
    expect(formatFailedCount(3, 0)).toBe('3 failed');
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

  it('masks an ISO timestamp before the number sweep can shred it', () => {
    expect(normalizeErrorMessage('failed at 2026-12-16T09:31:04.512Z')).toBe('failed at <ts>');
  });

  it('masks a bare clock time', () => {
    expect(normalizeErrorMessage('retried at 09:31:04')).toBe('retried at <ts>');
  });

  it('masks a UUID', () => {
    expect(normalizeErrorMessage('session 3f1a2b4c-1d2e-4f5a-8b9c-0d1e2f3a4b5c expired')).toBe(
      'session <uuid> expired',
    );
  });

  it('masks a per-run temp directory', () => {
    expect(normalizeErrorMessage('ENOENT /tmp/playwright-artifacts-a1b2c3/trace.zip')).toBe('ENOENT <path>');
  });

  it('collapses two runs that differ only by their temp directory and uuid', () => {
    const first = 'ENOENT /tmp/playwright-artifacts-a1b2c3/3f1a2b4c-1d2e-4f5a-8b9c-0d1e2f3a4b5c';
    const second = 'ENOENT /tmp/playwright-artifacts-f9e8d7/99a8b7c6-5d4e-3f2a-1b0c-9d8e7f6a5b4c';

    expect(normalizeErrorMessage(first)).toBe(normalizeErrorMessage(second));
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
  const thresholds = { maxBlockerClusters: 0, minPassRate: 90 };

  it('passes a clean run', () => {
    const gate = evaluateQualityGate(thresholds, {
      unmutedBlockerClusters: 0,
      passRate: 100,
      flaky: 0,
    });

    expect(gate.passed).toBe(true);
    expect(gate.checks).toHaveLength(2);
  });

  it('fails on an unmuted blocker', () => {
    const gate = evaluateQualityGate(thresholds, {
      unmutedBlockerClusters: 1,
      passRate: 100,
      flaky: 0,
    });

    expect(gate.passed).toBe(false);
    expect(gate.checks.find((check) => check.id === 'blockers')?.passed).toBe(false);
  });

  it('counts blockers by root cause, never by execution', () => {
    // One root cause that broke twenty tests is one blocker. A gate row that
    // read `20 (max 0)` would send a reviewer hunting for twenty causes.
    const gate = evaluateQualityGate(thresholds, {
      unmutedBlockerClusters: 1,
      passRate: 100,
      flaky: 0,
      failed: 20,
    });

    const blockers = gate.checks.find((check) => check.id === 'blockers');

    expect(blockers?.label).toBe('Unmuted blocker root causes');
    expect(blockers?.actual).toBe('1');
    expect(blockers?.expectation).toBe('<= 0');
  });

  it('accepts the pre-v3 `maxBlockerFailures` spelling as an alias', () => {
    const gate = evaluateQualityGate(
      { maxBlockerFailures: 2, minPassRate: 90 },
      { unmutedBlockerClusters: 2, passRate: 100, flaky: 0 },
    );

    expect(gate.checks.find((check) => check.id === 'blockers')?.expectation).toBe('<= 2');
    expect(gate.passed).toBe(true);
  });

  it('lets the v3 `maxBlockerClusters` win when both spellings are set', () => {
    const gate = evaluateQualityGate(
      { maxBlockerClusters: 0, maxBlockerFailures: 5, minPassRate: 90 },
      { unmutedBlockerClusters: 1, passRate: 100, flaky: 0 },
    );

    expect(gate.checks.find((check) => check.id === 'blockers')?.expectation).toBe('<= 0');
    expect(gate.passed).toBe(false);
  });

  it('fails below the minimum pass rate', () => {
    const gate = evaluateQualityGate(thresholds, {
      unmutedBlockerClusters: 0,
      passRate: 89.99,
      flaky: 0,
    });

    expect(gate.passed).toBe(false);
    expect(gate.checks.find((check) => check.id === 'passRate')?.actual).toBe('90.0%');
  });

  it('only adds a flaky check when a threshold was configured', () => {
    const without = evaluateQualityGate(thresholds, {
      unmutedBlockerClusters: 0,
      passRate: 100,
      flaky: 9,
    });
    const with_ = evaluateQualityGate(
      { ...thresholds, maxFlakyTests: 2 },
      { unmutedBlockerClusters: 0, passRate: 100, flaky: 9 },
    );

    expect(without.checks).toHaveLength(2);
    expect(with_.checks).toHaveLength(3);
    expect(with_.passed).toBe(false);
  });

  it('accepts the v3 `maxFailed` spelling', () => {
    const gate = evaluateQualityGate(
      { ...thresholds, maxFailed: 1 },
      { unmutedBlockerClusters: 0, passRate: 100, flaky: 0, failed: 2 },
    );

    expect(gate.checks.find((check) => check.id === 'failed')).toMatchObject({
      passed: false,
      expectation: '<= 1',
      actual: '2',
    });
  });

  it('lets the pre-v3 `maxFailedTests` win when both spellings are set', () => {
    const gate = evaluateQualityGate(
      { ...thresholds, maxFailed: 10, maxFailedTests: 0 },
      { unmutedBlockerClusters: 0, passRate: 100, flaky: 0, failed: 1 },
    );

    expect(gate.checks.find((check) => check.id === 'failed')?.expectation).toBe('<= 0');
    expect(gate.passed).toBe(false);
  });

  it('renders a row for every configured rule and nothing more', () => {
    const gate = evaluateQualityGate(
      {
        maxBlockerClusters: 0,
        minPassRate: 90,
        maxFlakyTests: 5,
        maxFlakyRate: 4,
        maxFailed: 3,
        maxDurationMs: 60_000,
        failOnBlockerSeverity: 'critical',
      },
      {
        unmutedBlockerClusters: 0,
        unmutedClustersAtOrAbove: 0,
        passRate: 100,
        flaky: 0,
        flakyRatePct: 0,
        failed: 0,
        durationMs: 1_000,
      },
    );

    expect(gate.checks.map((check) => check.id)).toEqual([
      'blockers',
      'passRate',
      'flaky',
      'flakyRate',
      'failed',
      'duration',
      'blockerSeverity',
    ]);
    expect(gate.passed).toBe(true);
  });

  it('labels the execution-counted rules as executions', () => {
    const gate = evaluateQualityGate(
      { maxBlockerClusters: 0, minPassRate: 90, maxFailed: 0 },
      { unmutedBlockerClusters: 0, passRate: 100, flaky: 0, failed: 4 },
    );

    expect(gate.checks.find((check) => check.id === 'failed')?.label).toBe('Unmuted failed executions');
  });

  it('labels the duration rule in human units', () => {
    const gate = evaluateQualityGate(
      { maxBlockerClusters: 0, minPassRate: 90, maxDurationMs: 60_000 },
      { unmutedBlockerClusters: 0, passRate: 100, flaky: 0, durationMs: 75_000 },
    );

    expect(gate.checks.find((check) => check.id === 'duration')).toMatchObject({
      passed: false,
      expectation: '<= 1m',
      actual: '1m 15s',
    });
  });

  it('fails on a run-level error regardless of the test table', () => {
    const gate = evaluateQualityGate(thresholds, {
      unmutedBlockerClusters: 0,
      passRate: 100,
      flaky: 0,
      globalError: true,
    });

    expect(gate.passed).toBe(false);
    expect(gate.checks.find((check) => check.id === 'globalError')?.passed).toBe(false);
  });
});

describe('computeReadinessScore', () => {
  it('is a perfect 100 for a clean run', () => {
    const score = computeReadinessScore({
      unmutedBlockerClusters: 0,
      newRegressionClusters: 0,
      passRate: 100,
      flakyRatePct: 0,
    });

    expect(score.score).toBe(100);
    expect(score.grade).toBe('Ready');
  });

  /*
   * The three named fixtures. They exist because the formula is the contract:
   * the UI, the Markdown, the docs and the Executive Brief all render the same
   * arithmetic, so a change here has to fail loudly rather than drift.
   */
  it('matches the canonical formula for 2 clusters / 0 regressions / 71.43% / 7.14%', () => {
    const score = computeReadinessScore({
      unmutedBlockerClusters: 2,
      newRegressionClusters: 0,
      passRate: 71.43,
      flakyRatePct: 7.14,
    });

    // 100 - min(40, 2*20) - min(24, 0*8) - round(28.57*0.8) - min(15, round(7.14*1.5))
    //   = 100 - 40 - 0 - 23 - 11 = 26
    expect(score.score).toBe(26);
    expect(score.grade).toBe('Hold');

    const impact = (id: string): number => score.factors.find((factor) => factor.id === id)?.impact ?? 0;

    expect(impact('blockers')).toBe(-40);
    expect(impact('regressions')).toBe(0);
    expect(impact('passRateGap')).toBe(-23);
    expect(impact('flaky')).toBe(-11);
  });

  it('scores 100 and grades Ready for 0 clusters / 100% pass', () => {
    const score = computeReadinessScore({
      unmutedBlockerClusters: 0,
      newRegressionClusters: 0,
      passRate: 100,
      flakyRatePct: 0,
    });

    expect(score.score).toBe(100);
    expect(score.grade).toBe('Ready');
    expect(score.factors.every((factor) => factor.impact === 0)).toBe(true);
  });

  it('charges no blocker penalty when every failure is muted', () => {
    // The muted set is excluded *before* the counts are taken, so a run whose
    // only failures are accepted known issues keeps a perfect blocker term.
    const state = computeReleaseState({
      clusters: [
        { fingerprint: 'FP-0001', severity: 'blocker', knownIssue: { muted: true } },
        { fingerprint: 'FP-0002', severity: 'blocker', knownIssue: { muted: true } },
      ],
      failedTests: [
        { fingerprint: 'FP-0001', severity: 'blocker' },
        { fingerprint: 'FP-0002', severity: 'blocker' },
      ],
      passRate: 100,
      flaky: 0,
      flakyRatePct: 0,
      failedCount: 2,
      thresholds: { maxBlockerClusters: 0, minPassRate: 90 },
    });

    expect(state.unmutedBlockerClusters).toBe(0);
    expect(state.newRegressionClusters).toBe(0);
    expect(state.readiness.factors.find((factor) => factor.id === 'blockers')?.impact).toBe(0);
    expect(state.readiness.score).toBe(100);
    expect(state.qualityGate.passed).toBe(true);
    expect(state.verdict.verdict).toBe('SHIP IT');
  });

  it('caps every factor so no single signal can zero the score alone', () => {
    const score = computeReadinessScore({
      unmutedBlockerClusters: 50,
      newRegressionClusters: 50,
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

  it('publishes the arithmetic behind every factor, with its inputs', () => {
    const score = computeReadinessScore({
      unmutedBlockerClusters: 2,
      newRegressionClusters: 1,
      passRate: 80,
      flakyRatePct: 10,
    });

    expect(score.factors).toHaveLength(4);

    for (const factor of score.factors) {
      expect(factor.impact).toBeLessThanOrEqual(0);
      expect(factor.detail.length).toBeGreaterThan(0);
    }

    expect(score.factors.find((factor) => factor.id === 'blockers')?.detail).toBe(
      '-min(40, 2 clusters x 20) = -40',
    );
    expect(score.factors.find((factor) => factor.id === 'regressions')?.detail).toBe(
      '-min(24, 1 cluster x 8) = -8',
    );
  });

  it('reconciles the published arithmetic with the published score', () => {
    const score = computeReadinessScore({
      unmutedBlockerClusters: 3,
      newRegressionClusters: 2,
      passRate: 62.5,
      flakyRatePct: 4.4,
    });

    const total = 100 + score.factors.reduce((sum, factor) => sum + factor.impact, 0);

    expect(Math.max(0, Math.min(100, total))).toBe(score.score);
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
    expect(verdict.headline).toBe('0 unmuted root causes blocking release');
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
    expect(verdict.headline).toBe('0 unmuted root causes blocking release');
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
    // while two failures remain — the headline counts the failures instead, and
    // says "executions" so the unit is never in doubt.
    expect(verdict.headline).toBe('2 unmuted failing executions blocking release');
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
    expect(verdict.headline).toBe('0 unmuted root causes blocking release');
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
    expect(verdict.headline).toBe('1 unmuted root cause blocking release');
    expect(verdict.subline).toBe('+1 muted known issue (FP-0002, ISSUE-9)');
  });

  it('pluralises every count in the headline and the sub-line', () => {
    const verdict = buildReleaseVerdict(
      [
        { fingerprint: 'FP-0001' },
        { fingerprint: 'FP-0002' },
        { fingerprint: 'FP-0003', knownIssue: { muted: true } },
        { fingerprint: 'FP-0004', knownIssue: { muted: true } },
      ],
      false,
      4,
    );

    expect(verdict.headline).toBe('2 unmuted root causes blocking release');
    expect(verdict.subline).toBe('+2 muted known issues (FP-0003; FP-0004)');
  });
});

describe('computeReleaseState', () => {
  const thresholds = { maxBlockerClusters: 0, minPassRate: 90 };

  it('derives verdict, gate and readiness from the same muted set', () => {
    const input = {
      clusters: [{ fingerprint: 'FP-0001', severity: 'blocker', isNew: true }],
      failedTests: [{ fingerprint: 'FP-0001', severity: 'blocker', regressionStatus: 'new-failure' }],
      passRate: 95,
      flaky: 0,
      flakyRatePct: 0,
      failedCount: 1,
      thresholds,
    };

    const unmuted = computeReleaseState(input);

    expect(unmuted.unmutedBlockerClusters).toBe(1);
    expect(unmuted.newRegressionClusters).toBe(1);
    expect(unmuted.qualityGate.passed).toBe(false);
    expect(unmuted.readiness.grade).toBe('Hold');

    const muted = computeReleaseState({
      ...input,
      clusters: [{ fingerprint: 'FP-0001', severity: 'blocker', knownIssue: { muted: true } }],
    });

    expect(muted.unmutedBlockerClusters).toBe(0);
    expect(muted.newRegressionClusters).toBe(0);
    expect(muted.qualityGate.passed).toBe(true);
    expect(muted.verdict.unmutedClusters).toBe(0);
    expect(muted.verdict.mutedClusters).toBe(1);
    // The whole point of muting: the verdict releases alongside the gate.
    expect(muted.verdict.verdict).toBe('SHIP IT');
    expect(muted.verdict.isReleaseSafe).toBe(true);
  });

  it('counts one root cause once, however many executions it broke', () => {
    const state = computeReleaseState({
      clusters: [{ fingerprint: 'FP-0001', severity: 'blocker' }],
      failedTests: Array.from({ length: 20 }, () => ({
        fingerprint: 'FP-0001',
        severity: 'blocker',
      })),
      passRate: 80,
      flaky: 0,
      flakyRatePct: 0,
      failedCount: 20,
      thresholds,
    });

    expect(state.unmutedBlockerClusters).toBe(1);
    expect(state.qualityGate.checks.find((check) => check.id === 'blockers')?.actual).toBe('1');
    expect(state.verdict.headline).toBe('1 unmuted root cause blocking release');
  });

  it('keeps a muted failure out of the maxFailedTests gate check', () => {
    const state = computeReleaseState({
      clusters: [{ fingerprint: 'FP-0001', knownIssue: { muted: true } }],
      failedTests: [{ fingerprint: 'FP-0001', severity: 'normal' }],
      passRate: 100,
      flaky: 0,
      flakyRatePct: 0,
      failedCount: 1,
      thresholds: { maxBlockerClusters: 0, minPassRate: 90, maxFailedTests: 0 },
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

    // No cluster claims the fingerprint, so the blocker count stays at zero —
    // the cluster list is the authoritative set of root causes — and the
    // verdict falls back to counting executions, labelled as such.
    expect(state.unmutedBlockerClusters).toBe(0);
    expect(state.verdict.headline).toBe('1 unmuted failing execution blocking release');
  });

  it('passes the run duration through to the maxDurationMs rule', () => {
    const state = computeReleaseState({
      clusters: [],
      failedTests: [],
      passRate: 100,
      flaky: 0,
      flakyRatePct: 0,
      failedCount: 0,
      durationMs: 90_000,
      thresholds: { maxBlockerClusters: 0, minPassRate: 90, maxDurationMs: 60_000 },
    });

    expect(state.qualityGate.checks.find((check) => check.id === 'duration')?.passed).toBe(false);
    expect(state.qualityGate.passed).toBe(false);
  });

  it('counts a critical root cause against failOnBlockerSeverity', () => {
    const state = computeReleaseState({
      clusters: [{ fingerprint: 'FP-0001', severity: 'critical' }],
      failedTests: [{ fingerprint: 'FP-0001', severity: 'critical' }],
      passRate: 100,
      flaky: 0,
      flakyRatePct: 0,
      failedCount: 1,
      thresholds: { maxBlockerClusters: 1, minPassRate: 90, failOnBlockerSeverity: 'critical' },
    });

    const severityCheck = state.qualityGate.checks.find((check) => check.id === 'blockerSeverity');

    expect(severityCheck?.label).toBe('Unmuted root causes at critical or worse');
    expect(severityCheck?.actual).toBe('1');
    expect(state.qualityGate.passed).toBe(false);
  });

  it('holds the release on a run-level error even when every test passed', () => {
    const state = computeReleaseState({
      clusters: [],
      failedTests: [],
      passRate: 100,
      flaky: 0,
      flakyRatePct: 0,
      failedCount: 0,
      thresholds,
      hasGlobalError: true,
    });

    expect(state.verdict.verdict).toBe('HOLD RELEASE');
    expect(state.qualityGate.passed).toBe(false);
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

describe('computeLoadSpread', () => {
  it('reports zero for a perfectly even split', () => {
    expect(computeLoadSpread([10, 10, 10, 10])).toBe(0);
  });

  it('reports the gap between the busiest and idlest shard, as a share of the busiest', () => {
    // 12 vs 8 => 4/12 => 33.3%.
    expect(computeLoadSpread([12, 8])).toBe(33.3);
  });

  it('reports 100% when one shard got everything', () => {
    expect(computeLoadSpread([15, 0])).toBe(100);
  });

  it('reports zero for a single shard — there is nothing to spread', () => {
    expect(computeLoadSpread([42])).toBe(0);
    expect(computeLoadSpread([])).toBe(0);
  });

  it('reports zero rather than dividing by zero when no shard ran a test', () => {
    expect(computeLoadSpread([0, 0])).toBe(0);
  });

  it('uses test counts, so a slow shard is not an unbalanced one', () => {
    expect(computeLoadSpread([3, 3])).toBe(0);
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

describe('percentile', () => {
  it('uses nearest-rank so the answer is always a value from the list', () => {
    // ceil(0.95 × 5) - 1 === 4 — the largest element.
    expect(percentile([100, 200, 300, 400, 1_000], 0.95)).toBe(1_000);
    // ceil(0.5 × 5) - 1 === 2 — the median, without interpolating.
    expect(percentile([100, 200, 300, 400, 1_000], 0.5)).toBe(300);
  });

  it('clamps a fraction of 0 to the smallest value', () => {
    expect(percentile([3, 1, 2], 0)).toBe(1);
  });

  it('returns 0 for an empty list', () => {
    expect(percentile([], 0.95)).toBe(0);
  });

  it('does not mutate the input', () => {
    const values = [3, 1, 2];

    percentile(values, 0.95);
    expect(values).toEqual([3, 1, 2]);
  });
});

describe('p95', () => {
  it('is the 95th percentile', () => {
    const values = Array.from({ length: 100 }, (_, index) => index + 1);

    expect(p95(values)).toBe(95);
  });

  it('returns the only value for a single-element list', () => {
    expect(p95([42])).toBe(42);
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
