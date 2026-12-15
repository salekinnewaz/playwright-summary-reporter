import {
  buildReleaseVerdict,
  computePassRate,
  computeReleaseState,
  computeShardSpeedup,
  formatPassRate1,
  isFailureOutcome,
  median,
} from './shared/metrics';
import { failureFingerprint, normalizeErrorMessage } from './shared/metrics';
import { quoteShellArg, testTarget } from './shared/paths';
import { rankSeverity } from './shared/severity';
import { buildTestHistorySignal, findQuarantineCandidates } from './shared/history-signals';
import type {
  EpicHealth,
  FailureCluster,
  FeatureHealth,
  HistoryDiff,
  HistoryFile,
  HistoryRun,
  NotRunTest,
  OwnerLoad,
  ProjectStats,
  QualityGateThresholdsData,
  QuarantineCandidate,
  RunContext,
  RunEnvironment,
  Severity,
  SeverityRisk,
  ShardSummary,
  StoryHealth,
  SummaryReport,
  TestRecord,
  TimelineLane,
  TimelineSegment,
} from './types';
import type { CustomFailureCategory } from './utils';
import { failureCategoryName } from './utils';

/** Inputs to {@link buildReport}. */
export interface BuildReportInput {
  title: string;
  status: SummaryReport['status'];
  tests: TestRecord[];
  /** Wall-clock duration of the whole run. */
  wallTimeMs: number;
  /** Sum of every attempt's duration — the CPU time the shards bought. */
  totalCpuMs: number;
  history: HistoryFile;
  previous: HistoryRun | undefined;
  runNumber: number;
  timestamp: string;
  context: Omit<RunContext, 'runNumber' | 'timestamp' | 'merged'>;
  environment: RunEnvironment;
  thresholds: QualityGateThresholdsData;
  knownIssues: Record<string, { issueId?: string; issueUrl?: string; muted?: boolean; owner?: string }>;
  customCategories: CustomFailureCategory[];
  options: SummaryReport['options'];
  shards: ShardSummary[];
  merged: boolean;
  /**
   * Errors Playwright raised outside any test (`onError`). A non-empty list
   * forces the verdict to HOLD regardless of how the test table looks.
   */
  globalErrors?: string[];
  /**
   * Tests Playwright planned to run but never produced a result for. Counted
   * and shown so an interrupted run cannot masquerade as a smaller green one.
   */
  notRunTests?: NotRunTest[];
}

/** The longest duration the report will show in the timeline, in ms. */
const TIMELINE_SETUP_LABEL = 'setup / teardown';

/** Builds the project breakdown, sorted by project name. */
export function buildProjectStats(tests: TestRecord[]): ProjectStats[] {
  const byProject = new Map<string, ProjectStats>();

  for (const test of tests) {
    const stats = byProject.get(test.project) ?? {
      project: test.project,
      total: 0,
      passed: 0,
      failed: 0,
      flaky: 0,
      skipped: 0,
      duration: 0,
    };

    stats.total += 1;
    stats.duration += test.totalDurationMs;

    switch (test.outcome) {
      case 'passed':
        stats.passed += 1;
        break;
      case 'failed':
      case 'timedOut':
      case 'interrupted':
        stats.failed += 1;
        break;
      case 'flaky':
        stats.flaky += 1;
        break;
      case 'skipped':
        stats.skipped += 1;
        break;
    }

    byProject.set(test.project, stats);
  }

  return [...byProject.values()].sort((a, b) => a.project.localeCompare(b.project));
}

/** Groups failures into root-cause clusters by `FP-XXXX` fingerprint. */
export function buildClusters(
  tests: TestRecord[],
  history: HistoryFile,
  knownIssues: BuildReportInput['knownIssues'],
  customCategories: CustomFailureCategory[],
): FailureCluster[] {
  const failures = tests.filter((t) => isFailureOutcome(t.outcome));
  const byFingerprint = new Map<string, TestRecord[]>();

  for (const test of failures) {
    const category = failureCategoryName(test.error, test.outcome, customCategories);
    const fingerprint = failureFingerprint(category, test.error ?? '');
    const bucket = byFingerprint.get(fingerprint) ?? [];

    bucket.push(test);
    byFingerprint.set(fingerprint, bucket);
  }

  const clusters: FailureCluster[] = [];

  for (const [fingerprint, members] of byFingerprint) {
    const sample = members[0];
    const category = failureCategoryName(sample?.error, sample?.outcome ?? 'failed', customCategories);
    const signature = normalizeErrorMessage(sample?.error ?? '');

    const firstSeenRun = findFirstSeenRun(history, fingerprint);
    const isNew = firstSeenRun === undefined;

    const worstSeverity = members
      .map((test) => test.severity)
      .sort((a, b) => rankSeverity(a) - rankSeverity(b))[0] ?? 'normal';

    const owner = members.find((test) => test.owner !== 'unassigned')?.owner ?? 'unassigned';

    const knownIssue = knownIssues[fingerprint];
    const muted = knownIssue?.muted === true;

    const rerunTargets = members.map(
      (test) => `${testTarget(test.file, test.line)} --project=${quoteShellArg(test.project)}`,
    );

    clusters.push({
      fingerprint,
      category,
      signature,
      sampleError: sample?.error ?? '',
      count: members.length,
      tests: members.map((test) => test.testId),
      titles: members.map((test) => test.title),
      projects: [...new Set(members.map((test) => test.project))].sort(),
      files: [...new Set(members.map((test) => test.file))].sort(),
      severity: worstSeverity,
      owner: knownIssue?.owner ?? owner,
      ...(knownIssue ? { knownIssue: { ...knownIssue, muted } } : {}),
      isNew,
      ...(firstSeenRun !== undefined ? { firstSeenRun } : {}),
      rerunCommand: `npx playwright test ${rerunTargets.join(' ')}`,
      deepLink: `#/failures?cluster=${fingerprint}`,
    });
  }

  return clusters.sort((a, b) => {
    const bySeverity = rankSeverity(a.severity) - rankSeverity(b.severity);

    return bySeverity !== 0 ? bySeverity : b.count - a.count;
  });
}

/** Finds the earliest run in which a fingerprint appeared. */
function findFirstSeenRun(history: HistoryFile, fingerprint: string): number | undefined {
  for (const run of history.runs) {
    for (const entry of Object.values(run.tests)) {
      if (entry.fingerprint === fingerprint) {
        return run.runNumber;
      }
    }
  }

  return undefined;
}

/** Builds the History Diff section. */
export function buildDiff(
  tests: TestRecord[],
  previous: HistoryRun | undefined,
  currentPassRate: number,
  currentFlaky: number,
): HistoryDiff {
  if (!previous) {
    return {
      available: false,
      newFailures: [],
      stillFailing: [],
      newlyFixed: [],
      slower: [],
    };
  }

  const newFailures = tests.filter((t) => t.history?.regressionStatus === 'new-failure');
  const stillFailing = tests.filter((t) => t.history?.regressionStatus === 'known-failure');
  const newlyFixed = tests.filter((t) => t.history?.regressionStatus === 'newly-fixed');
  const slower = tests.filter((t) => t.history?.isSlower);

  const flakierDelta = currentFlaky - previous.flaky;

  return {
    available: true,
    previousRunNumber: previous.runNumber,
    previousPassRate: previous.passRate,
    passRateDelta: currentPassRate - previous.passRate,
    newFailures,
    stillFailing,
    newlyFixed,
    slower,
    // Only ever shown as a delta, and only when flaky tests actually grew.
    ...(currentFlaky > 0 && flakierDelta > 0
      ? {
          flakier: {
            delta: flakierDelta,
            previous: previous.flaky,
            current: currentFlaky,
            previousRunNumber: previous.runNumber,
          },
        }
      : {}),
  };
}

/** Builds the quarantine candidate list with copy-ready `test.fixme` snippets. */
export function buildQuarantine(tests: TestRecord[], history: HistoryFile): QuarantineCandidate[] {
  const candidates = findQuarantineCandidates(tests, history);
  const byId = new Map(tests.map((test) => [test.testId, test]));

  return candidates
    .map((candidate) => {
      const test = byId.get(candidate.testId);

      if (!test) {
        return undefined;
      }

      return {
        testId: test.testId,
        title: test.title,
        project: test.project,
        file: test.file,
        line: test.line,
        flakyRuns: candidate.flakyRuns,
        windowRuns: candidate.windowRuns,
        fixmeSnippet: `test.fixme(true, 'Quarantined: flaky in ${candidate.flakyRuns} of the last ${candidate.windowRuns} runs');`,
      };
    })
    .filter((candidate): candidate is QuarantineCandidate => candidate !== undefined)
    .sort((a, b) => b.flakyRuns - a.flakyRuns);
}

/**
 * Builds the worker execution timeline.
 *
 * Each lane carries a hatched `setup / teardown` segment whose duration is
 * exactly `laneDuration - testsMs`, so the arithmetic a reader can do on the
 * Gantt always closes: tests + setup/teardown === lane duration.
 */
export function buildTimeline(tests: TestRecord[], shardIndex: number): TimelineLane[] {
  if (tests.length === 0) {
    return [];
  }

  const byWorker = new Map<number, TestRecord[]>();

  for (const test of tests) {
    // Playwright reports `workerIndex: -1` for a test that never actually ran —
    // an interrupted run, or a test that was skipped before it reached a
    // worker. Those have no lane of their own: an empty zero-length lane would
    // render as a real row on the Gantt and break the wall-clock arithmetic.
    if (test.workerIndex < 0) {
      continue;
    }

    const bucket = byWorker.get(test.workerIndex) ?? [];

    bucket.push(test);
    byWorker.set(test.workerIndex, bucket);
  }

  if (byWorker.size === 0) {
    return [];
  }

  const runStart = Math.min(...tests.map((test) => test.startTime));
  const lanes: TimelineLane[] = [];

  for (const [workerIndex, workerTests] of [...byWorker.entries()].sort((a, b) => a[0] - b[0])) {
    const ordered = [...workerTests].sort((a, b) => a.startTime - b.startTime);
    const firstStart = ordered[0]?.startTime ?? runStart;
    const laneStartOffset = Math.max(0, firstStart - runStart);

    const segments: TimelineSegment[] = ordered.map((test) => ({
      kind: 'test',
      testId: test.testId,
      label: test.title,
      startOffsetMs: Math.max(0, test.startTime - runStart),
      durationMs: test.totalDurationMs,
      outcome: test.outcome,
    }));

    const testsMs = ordered.reduce((sum, test) => sum + test.totalDurationMs, 0);
    const lastEnd = ordered.reduce(
      (latest, test) => Math.max(latest, test.startTime - runStart + test.totalDurationMs),
      laneStartOffset,
    );

    // The lane spans from its first test to its last test's end. Anything not
    // covered by a test is worker boot + teardown.
    const laneDuration = Math.max(lastEnd - laneStartOffset, testsMs);
    const setupTeardownMs = Math.max(0, laneDuration - testsMs);

    segments.push({
      kind: 'setup-teardown',
      label: TIMELINE_SETUP_LABEL,
      startOffsetMs: laneStartOffset,
      durationMs: setupTeardownMs,
    });

    lanes.push({
      workerIndex,
      shardIndex,
      startOffsetMs: laneStartOffset,
      durationMs: laneDuration,
      testsMs,
      setupTeardownMs,
      segments,
    });
  }

  return lanes;
}

/** Builds the epic → feature → story health tree. */
export function buildEpics(tests: TestRecord[]): EpicHealth[] {
  const byEpic = new Map<string, TestRecord[]>();

  for (const test of tests) {
    const bucket = byEpic.get(test.taxonomy.epic) ?? [];

    bucket.push(test);
    byEpic.set(test.taxonomy.epic, bucket);
  }

  return [...byEpic.entries()]
    .map(([name, epicTests]) => {
      const counts = countOutcomes(epicTests);
      const byFeature = new Map<string, TestRecord[]>();

      for (const test of epicTests) {
        const bucket = byFeature.get(test.taxonomy.feature) ?? [];

        bucket.push(test);
        byFeature.set(test.taxonomy.feature, bucket);
      }

      const features: FeatureHealth[] = [...byFeature.entries()]
        .map(([featureName, featureTests]) => {
          const featureCounts = countOutcomes(featureTests);
          const byStory = new Map<string, TestRecord[]>();

          for (const test of featureTests) {
            const bucket = byStory.get(test.taxonomy.story) ?? [];

            bucket.push(test);
            byStory.set(test.taxonomy.story, bucket);
          }

          const stories: StoryHealth[] = [...byStory.entries()]
            .map(([storyName, storyTests]) => {
              const storyCounts = countOutcomes(storyTests);

              return {
                name: storyName,
                ...storyCounts,
                passRate: computePassRate(storyCounts.passed, storyCounts.failed, storyCounts.flaky),
              };
            })
            .sort((a, b) => a.name.localeCompare(b.name));

          return {
            name: featureName,
            ...featureCounts,
            passRate: computePassRate(featureCounts.passed, featureCounts.failed, featureCounts.flaky),
            stories,
          };
        })
        .sort((a, b) => a.name.localeCompare(b.name));

      return {
        name,
        ...counts,
        passRate: computePassRate(counts.passed, counts.failed, counts.flaky),
        features,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Counts the four buckets for a slice of tests. */
function countOutcomes(tests: TestRecord[]): {
  total: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
} {
  let passed = 0;
  let failed = 0;
  let flaky = 0;
  let skipped = 0;

  for (const test of tests) {
    switch (test.outcome) {
      case 'passed':
        passed += 1;
        break;
      case 'failed':
      case 'timedOut':
      case 'interrupted':
        failed += 1;
        break;
      case 'flaky':
        flaky += 1;
        break;
      case 'skipped':
        skipped += 1;
        break;
    }
  }

  return { total: tests.length, passed, failed, flaky, skipped };
}

/** Builds the severity risk cards. */
export function buildSeverities(tests: TestRecord[], clusters: FailureCluster[]): SeverityRisk[] {
  const mutedFingerprints = new Set(
    clusters.filter((cluster) => cluster.knownIssue?.muted).map((cluster) => cluster.fingerprint),
  );

  const severities: Severity[] = ['blocker', 'critical', 'normal', 'minor', 'trivial'];

  return severities.map((severity) => {
    const slice = tests.filter((test) => test.severity === severity);
    const counts = countOutcomes(slice);

    const open = slice.filter((test) => {
      if (!isFailureOutcome(test.outcome)) {
        return false;
      }

      const fingerprint = test.fingerprint;

      return !fingerprint || !mutedFingerprints.has(fingerprint);
    }).length;

    return { severity, total: counts.total, failed: counts.failed, flaky: counts.flaky, open };
  });
}

/** Builds the Owner Load view. */
export function buildOwners(tests: TestRecord[], clusters: FailureCluster[]): OwnerLoad[] {
  const byOwner = new Map<string, TestRecord[]>();

  for (const test of tests) {
    const bucket = byOwner.get(test.owner) ?? [];

    bucket.push(test);
    byOwner.set(test.owner, bucket);
  }

  return [...byOwner.entries()]
    .map(([owner, ownerTests]) => {
      const counts = countOutcomes(ownerTests);

      return {
        owner,
        total: counts.total,
        failed: counts.failed,
        flaky: counts.flaky,
        openClusters: clusters.filter(
          (cluster) => cluster.owner === owner && !cluster.knownIssue?.muted,
        ).length,
        blockers: ownerTests.filter(
          (test) => isFailureOutcome(test.outcome) && test.severity === 'blocker',
        ).length,
      };
    })
    .sort((a, b) => b.failed - a.failed || a.owner.localeCompare(b.owner));
}

/** Attaches fingerprints and history signals to every test record. */
export function enrichTests(
  tests: TestRecord[],
  history: HistoryFile,
  previous: HistoryRun | undefined,
  customCategories: CustomFailureCategory[],
): void {
  for (const test of tests) {
    if (isFailureOutcome(test.outcome)) {
      const category = failureCategoryName(test.error, test.outcome, customCategories);

      test.categoryName = category;
      test.fingerprint = failureFingerprint(category, test.error ?? '');
    }
  }

  // Signals are built after fingerprinting so a first-seen lookup can use them.
  for (const test of tests) {
    test.history = buildTestHistorySignal(test, history, previous);
  }
}

/** Builds the complete report payload. */
export function buildReport(input: BuildReportInput): SummaryReport {
  const tests = input.tests;
  const counts = countOutcomes(tests);
  const timedOut = tests.filter((test) => test.outcome === 'timedOut').length;
  const interrupted = tests.filter((test) => test.outcome === 'interrupted').length;

  const globalErrors = input.globalErrors ?? [];
  const notRunTests = input.notRunTests ?? [];
  const hasGlobalError = globalErrors.length > 0;

  const passRate = computePassRate(counts.passed, counts.failed, counts.flaky);
  const executed = counts.passed + counts.failed + counts.flaky;
  const flakyRatePct = executed > 0 ? (counts.flaky / executed) * 100 : 0;

  const clusters = buildClusters(tests, input.history, input.knownIssues, input.customCategories);

  const releaseState = computeReleaseState({
    clusters,
    failedTests: tests
      .filter((test) => isFailureOutcome(test.outcome))
      .map((test) => ({
        ...(test.fingerprint ? { fingerprint: test.fingerprint } : {}),
        severity: test.severity,
        ...(test.history?.regressionStatus ? { regressionStatus: test.history.regressionStatus } : {}),
      })),
    passRate,
    flaky: counts.flaky,
    flakyRatePct,
    failedCount: counts.failed,
    thresholds: {
      maxBlockerFailures: input.thresholds.maxBlockerFailures,
      minPassRate: input.thresholds.minPassRate,
      ...(typeof input.thresholds.maxFlakyTests === 'number'
        ? { maxFlakyTests: input.thresholds.maxFlakyTests }
        : {}),
      ...(typeof input.thresholds.maxFlakyRate === 'number'
        ? { maxFlakyRate: input.thresholds.maxFlakyRate }
        : {}),
      ...(typeof input.thresholds.maxFailedTests === 'number'
        ? { maxFailedTests: input.thresholds.maxFailedTests }
        : {}),
      ...(typeof input.thresholds.failBuildOnBreach === 'boolean'
        ? { failBuildOnBreach: input.thresholds.failBuildOnBreach }
        : {}),
    },
    ...(hasGlobalError ? { hasGlobalError: true } : {}),
  });

  const maxShardMs = input.shards.reduce((highest, shard) => Math.max(highest, shard.durationMs), 0);
  const speedup = computeShardSpeedup(input.totalCpuMs, input.wallTimeMs, maxShardMs);

  return {
    version: 3,
    title: input.title,
    status: input.status,
    stats: {
      total: counts.total,
      passed: counts.passed,
      failed: counts.failed,
      flaky: counts.flaky,
      skipped: counts.skipped,
      timedOut,
      interrupted,
      notRun: notRunTests.length,
      passRate,
      flakyRatePct,
      // The clamped wall time is the only duration the payload exposes, so no
      // surface can display a wall clock shorter than the slowest shard. The
      // reporter and the merge both feed it a wall time that already equals the
      // longest shard, so the clamp only bites for a hand-built payload.
      durationMs: speedup.safeWallMs,
      wallTimeMs: speedup.safeWallMs,
      totalCpuMs: input.totalCpuMs,
    },
    tests,
    projects: buildProjectStats(tests),
    clusters,
    verdict: releaseState.verdict,
    readiness: releaseState.readiness,
    qualityGate: releaseState.qualityGate,
    diff: buildDiff(tests, input.previous, passRate, counts.flaky),
    quarantine: buildQuarantine(tests, input.history),
    timeline: buildTimeline(tests, input.context.shards.index),
    shards: input.shards,
    epics: buildEpics(tests),
    severities: buildSeverities(tests, clusters),
    owners: buildOwners(tests, clusters),
    globalErrors,
    notRunTests,
    context: {
      ...input.context,
      runNumber: input.runNumber,
      timestamp: input.timestamp,
      merged: input.merged,
    },
    environment: input.environment,
    history: input.history.runs,
    options: input.options,
  };
}

/** Re-exported so callers do not need to reach into the metrics module. */
export { buildReleaseVerdict, formatPassRate1, median };
