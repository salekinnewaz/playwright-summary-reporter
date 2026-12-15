import React, { useMemo, useState } from 'react';

import { CopyButton, SectionHeader } from './ui';
import { downloadText } from './lib';
import {
  defaultRenderOptions,
  renderExecutiveBrief,
  renderMarkdown,
  renderPlaywrightConfig,
  renderPrComment,
  renderQualityGateConfig,
  renderSlackPayload,
  type RenderOptions,
} from './exports';
import type { FailureCluster, SummaryReport } from './data';

/** The tabbed Markdown & CI export surface. */
export function MarkdownView({
  report,
  clusters,
  options,
  onChangeOptions,
}: {
  report: SummaryReport;
  clusters: FailureCluster[];
  options: RenderOptions;
  onChangeOptions: (next: RenderOptions) => void;
}): React.ReactElement {
  const [tab, setTab] = useState<
    'rendered' | 'raw' | 'pr' | 'slack' | 'config' | 'gate' | 'brief'
  >('rendered');

  const documents = useMemo(
    () => ({
      rendered: renderMarkdown(report, options, clusters),
      raw: renderMarkdown(report, options, clusters),
      pr: renderPrComment(report, clusters),
      slack: renderSlackPayload(report, clusters),
      config: renderPlaywrightConfig(report, options),
      gate: renderQualityGateConfig(report),
      brief: renderExecutiveBrief(report, clusters),
    }),
    [report, clusters, options],
  );

  const active = documents[tab];
  const filename = {
    rendered: 'playwright-summary.md',
    raw: 'playwright-summary.md',
    pr: 'pr-comment.md',
    slack: 'slack-payload.json',
    config: 'playwright.config.ts',
    gate: 'quality-gate.json',
    brief: 'executive-brief.md',
  }[tab];

  const toggles: { key: keyof RenderOptions; label: string }[] = [
    { key: 'showFailedTests', label: 'Failed tests' },
    { key: 'showFlakyTests', label: 'Flaky tests' },
    { key: 'includeProjectBreakdown', label: 'Project breakdown' },
    { key: 'includeChart', label: 'Mermaid chart' },
    { key: 'includeRerunCommand', label: 'Rerun command' },
    { key: 'includeAiPrompt', label: 'AI prompt' },
    { key: 'includeSeveritySummary', label: 'Severity summary' },
    { key: 'includeShardSummary', label: 'Shard summary' },
  ];

  return (
    <section className="card">
      <SectionHeader
        title="Markdown & CI"
        subtitle="Every export is generated from the same payload the UI renders."
        actions={
          <>
            <CopyButton value={active} label="Copy" />
            <button type="button" className="btn" onClick={() => downloadText(filename, active)}>
              Download
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => onChangeOptions(defaultRenderOptions(report))}
            >
              Reset options
            </button>
          </>
        }
      />

      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
        {toggles.map((toggle) => (
          <label
            key={toggle.key}
            className="t-meta"
            style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
          >
            <input
              type="checkbox"
              checked={Boolean(options[toggle.key])}
              onChange={(event) =>
                onChangeOptions({ ...options, [toggle.key]: event.target.checked } as RenderOptions)
              }
            />
            {toggle.label}
          </label>
        ))}

        <label className="t-meta" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          Slowest tests
          <input
            className="input"
            type="number"
            min={0}
            max={50}
            value={options.showSlowestTests}
            onChange={(event) =>
              onChangeOptions({ ...options, showSlowestTests: Number(event.target.value) || 0 })
            }
            style={{ width: 72 }}
            aria-label="Slowest tests count"
          />
        </label>
      </div>

      <div role="tablist" aria-label="Export formats" style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginBottom: 12 }}>
        {(
          [
            ['rendered', 'Rendered Summary'],
            ['raw', 'Raw Markdown'],
            ['pr', 'PR Sticky Comment'],
            ['slack', 'Slack Block Kit JSON'],
            ['config', 'playwright.config.ts'],
            ['gate', 'Quality Gate config'],
            ['brief', 'Executive Brief'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            className={tab === key ? 'btn btn-primary' : 'btn'}
            onClick={() => setTab(key)}
            data-testid={`export-tab-${key}`}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === 'rendered' ? (
        <div className="card-2" style={{ padding: 16 }} data-testid="rendered-markdown">
          <MarkdownPreview source={active} />
        </div>
      ) : (
        <pre
          className="mono t-meta"
          data-testid="raw-export"
          style={{
            background: 'var(--surface-2)',
            border: '1px solid var(--border)',
            borderRadius: 12,
            padding: 16,
            maxHeight: 560,
            overflow: 'auto',
            whiteSpace: 'pre-wrap',
            margin: 0,
          }}
        >
          {active}
        </pre>
      )}
    </section>
  );
}

/** A very small GitHub-Flavored Markdown renderer. */
function MarkdownPreview({ source }: { source: string }): React.ReactElement {
  const blocks = useMemo(() => parseMarkdown(source), [source]);

  return (
    <div className="t-body">
      {blocks.map((block, index) => {
        switch (block.kind) {
          case 'heading':
            return (
              <p
                key={index}
                style={{
                  fontSize: block.level === 1 ? 20 : block.level === 2 ? 16 : 14,
                  fontWeight: 600,
                  margin: index === 0 ? '0 0 8px' : '16px 0 8px',
                }}
              >
                {block.text}
              </p>
            );
          case 'quote':
            return (
              <blockquote
                key={index}
                style={{
                  margin: '8px 0',
                  padding: '8px 12px',
                  borderLeft: '3px solid var(--accent)',
                  background: 'var(--surface-3)',
                  borderRadius: '0 8px 8px 0',
                }}
              >
                {block.text}
              </blockquote>
            );
          case 'code':
            return (
              <pre
                key={index}
                className="mono t-meta"
                style={{
                  background: 'var(--surface-3)',
                  borderRadius: 8,
                  padding: 12,
                  overflow: 'auto',
                  whiteSpace: 'pre-wrap',
                  margin: '8px 0',
                }}
              >
                {block.text}
              </pre>
            );
          case 'table':
            return (
              <div className="table-wrap" key={index} style={{ margin: '8px 0' }}>
                <table className="data">
                  <thead>
                    <tr>
                      {block.headers.map((header, headerIndex) => (
                        <th key={headerIndex}>{header}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {block.rows.map((row, rowIndex) => (
                      <tr key={rowIndex}>
                        {row.map((value, valueIndex) => (
                          <td key={valueIndex}>{value}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case 'list':
            return (
              <ul key={index} style={{ margin: '8px 0', paddingLeft: 20 }}>
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>{item}</li>
                ))}
              </ul>
            );
          default:
            return (
              <p key={index} style={{ margin: '8px 0' }}>
                {block.text}
              </p>
            );
        }
      })}
    </div>
  );
}

type MarkdownBlock =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'quote'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'table'; headers: string[]; rows: string[][] }
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; text: string };

/** A deliberately small Markdown parser — enough for our own exports. */
function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.split('\n');
  const blocks: MarkdownBlock[] = [];

  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';

    if (line.trim() === '') {
      index += 1;
      continue;
    }

    if (line.startsWith('```')) {
      const body: string[] = [];

      index += 1;

      while (index < lines.length && !(lines[index] ?? '').startsWith('```')) {
        body.push(lines[index] ?? '');
        index += 1;
      }

      index += 1;
      blocks.push({ kind: 'code', text: body.join('\n') });
      continue;
    }

    if (line.startsWith('|') && (lines[index + 1] ?? '').startsWith('|')) {
      const headers = splitRow(line);
      const rows: string[][] = [];

      index += 2;

      while (index < lines.length && (lines[index] ?? '').startsWith('|')) {
        rows.push(splitRow(lines[index] ?? ''));
        index += 1;
      }

      blocks.push({ kind: 'table', headers, rows });
      continue;
    }

    if (line.startsWith('#')) {
      const level = line.match(/^#+/)?.[0].length ?? 1;

      blocks.push({ kind: 'heading', level, text: line.replace(/^#+\s*/, '') });
      index += 1;
      continue;
    }

    if (line.startsWith('>')) {
      const body: string[] = [];

      while (index < lines.length && (lines[index] ?? '').startsWith('>')) {
        body.push((lines[index] ?? '').replace(/^>\s?/, ''));
        index += 1;
      }

      blocks.push({ kind: 'quote', text: body.join(' ') });
      continue;
    }

    if (line.startsWith('- ') || line.startsWith('* ')) {
      const items: string[] = [];

      while (index < lines.length && /^[-*]\s/.test(lines[index] ?? '')) {
        items.push((lines[index] ?? '').replace(/^[-*]\s+/, ''));
        index += 1;
      }

      blocks.push({ kind: 'list', items });
      continue;
    }

    const paragraph: string[] = [];

    while (index < lines.length && (lines[index] ?? '').trim() !== '' && !(lines[index] ?? '').startsWith('|')) {
      paragraph.push(lines[index] ?? '');
      index += 1;
    }

    blocks.push({ kind: 'paragraph', text: paragraph.join(' ') });
  }

  return blocks;
}

/** Splits a Markdown table row into cells. */
function splitRow(line: string): string[] {
  return line
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split(/(?<!\\)\|/)
    .map((cell) => cell.replace(/\\\|/g, '|').replace(/\*\*/g, '').trim());
}
