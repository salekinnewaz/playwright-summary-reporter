import { formatDuration, formatFailedCount, formatPassRate1, formatPassRateDelta } from '../shared/metrics';
import type { SummaryReport } from '../types';

/** A Slack Block Kit block. */
type Block = Record<string, unknown>;

/** A Slack Block Kit payload. */
export interface SlackPayload {
  text: string;
  blocks: Block[];
}

/**
 * Builds the Slack Block Kit payload.
 *
 * The verdict headline and sub-line are taken verbatim from the shared metrics
 * module, so the Slack message, the PR comment, the Markdown and the HTML all
 * say exactly the same thing.
 */
export function buildSlackPayload(report: SummaryReport): SlackPayload {
  const { stats, verdict, readiness, qualityGate, clusters, diff, context } = report;
  const unmuted = clusters.filter((cluster) => !cluster.knownIssue?.muted);

  const text = `${report.title}: ${verdict.verdict} — ${formatPassRate1(stats.passRate)} pass rate`;

  const blocks: Block[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: `${report.title} — ${verdict.verdict}` },
    },
    {
      type: 'section',
      text: { type: 'mrkdwn', text: `*${verdict.headline}*${verdict.subline ? `\n${verdict.subline}` : ''}` },
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Pass Rate*\n${formatPassRate1(stats.passRate)}` },
        { type: 'mrkdwn', text: `*Quality Gate*\n${qualityGate.passed ? 'PASS' : 'FAIL'}` },
        { type: 'mrkdwn', text: `*Readiness Score*\n${readiness.score}/100 (${readiness.grade})` },
        { type: 'mrkdwn', text: `*Duration*\n${formatDuration(stats.durationMs)}` },
      ],
    },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Passed*\n${stats.passed}` },
        { type: 'mrkdwn', text: `*Failed*\n${formatFailedCount(stats.failed, stats.timedOut)}` },
        { type: 'mrkdwn', text: `*Flaky*\n${stats.flaky}` },
        { type: 'mrkdwn', text: `*Skipped*\n${stats.skipped}` },
      ],
    },
  ];

  if (diff.available && typeof diff.passRateDelta === 'number' && typeof diff.previousPassRate === 'number') {
    blocks.push({
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text:
            `Run #${context.runNumber} vs #${diff.previousRunNumber}: ` +
            `${formatPassRateDelta(stats.passRate, diff.previousPassRate)} · ` +
            `${diff.newFailures.length} new · ${diff.newlyFixed.length} fixed · ` +
            `${diff.stillFailing.length} still failing`,
        },
      ],
    });
  }

  if (unmuted.length > 0) {
    const lines = unmuted
      .slice(0, 5)
      .map(
        (cluster) =>
          `• \`${cluster.fingerprint}\` *${cluster.severity}* — ${cluster.signature.slice(0, 90)} ` +
          `(${cluster.count} test${cluster.count === 1 ? '' : 's'}, ${cluster.owner})`,
      );

    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: `*Root-Cause Fingerprints*\n${lines.join('\n')}` },
    });
  }

  blocks.push({
    type: 'context',
    elements: [
      {
        type: 'mrkdwn',
        text:
          `Run #${context.runNumber}` +
          (context.branch ? ` · ${context.branch}` : '') +
          (context.shortCommit ? ` · ${context.shortCommit}` : '') +
          (context.ci ? ` · ${context.ci}` : ''),
      },
    ],
  });

  return { text, blocks };
}
