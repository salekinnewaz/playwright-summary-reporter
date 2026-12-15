import React, { useMemo, useState } from 'react';

import { CopyButton, Empty, Modal, SectionHeader } from './ui';
import { cx, formatDuration, formatPassRate1, outcomeChip, outcomeLabel } from './lib';
import { buildReportFromJson, ImportError, parsePlaywrightJson } from './importer';
import type { SummaryReport } from './data';

/** A keyboard shortcut row. */
interface Shortcut {
  keys: string[];
  label: string;
}

/** The grouped shortcut list shown by the `?` modal. */
const SHORTCUT_GROUPS: { title: string; items: Shortcut[] }[] = [
  {
    title: 'Navigation',
    items: [
      { keys: ['g', 'o'], label: 'Overview' },
      { keys: ['g', 'b'], label: 'Behaviors & Severity' },
      { keys: ['g', 't'], label: 'Tests' },
      { keys: ['g', 'f'], label: 'Failures & Flaky' },
      { keys: ['g', 's'], label: 'Shards & Timeline' },
      { keys: ['g', 'm'], label: 'Markdown & CI' },
    ],
  },
  {
    title: 'Actions',
    items: [
      { keys: ['⌘/Ctrl', 'K'], label: 'Command palette' },
      { keys: ['/'], label: 'Focus the test search' },
      { keys: ['c'], label: 'Compare runs' },
      { keys: ['i'], label: 'Import a Playwright JSON report' },
      { keys: ['e'], label: 'Export a clean standalone HTML file' },
      { keys: ['?'], label: 'This dialog' },
      { keys: ['Esc'], label: 'Close the drawer, modal or palette' },
    ],
  },
  {
    title: 'View',
    items: [
      { keys: ['d'], label: 'Toggle compact density' },
      { keys: ['r'], label: 'Collapse or expand the sidebar rail' },
      { keys: ['t'], label: 'Toggle the theme' },
    ],
  },
];

/** The `?` keyboard shortcuts modal. */
export function ShortcutsModal({ onClose }: { onClose: () => void }): React.ReactElement {
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} width={560}>
      <div className="section-gap">
        {SHORTCUT_GROUPS.map((group) => (
          <div key={group.title}>
            <div className="t-meta" style={{ marginBottom: 8 }}>
              {group.title}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {group.items.map((item) => (
                <div
                  key={item.label}
                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
                >
                  <span className="t-body">{item.label}</span>
                  <span style={{ display: 'flex', gap: 4 }}>
                    {item.keys.map((key) => (
                      <kbd
                        key={key}
                        className="mono"
                        style={{
                          padding: '2px 8px',
                          borderRadius: 8,
                          border: '1px solid var(--border-strong)',
                          background: 'var(--surface-2)',
                          fontSize: 12,
                        }}
                      >
                        {key}
                      </kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}

/** The Compare Runs modal — run-over-run deltas from the embedded history. */
export function CompareModal({
  report,
  onClose,
}: {
  report: SummaryReport;
  onClose: () => void;
}): React.ReactElement {
  const runs = report.history;
  const latest = runs.length - 1;
  const [left, setLeft] = useState(Math.max(0, latest - 1));
  const [right, setRight] = useState(Math.max(0, latest));

  const leftRun = runs[left];
  const rightRun = runs[right];

  const rows = useMemo(() => {
    if (!leftRun || !rightRun) {
      return [];
    }

    const ids = new Set([...Object.keys(leftRun.tests), ...Object.keys(rightRun.tests)]);

    return [...ids]
      .map((testId) => {
        const before = leftRun.tests[testId];
        const after = rightRun.tests[testId];

        return {
          testId,
          before,
          after,
          deltaMs: (after?.durationMs ?? 0) - (before?.durationMs ?? 0),
          changed: before?.outcome !== after?.outcome,
        };
      })
      .sort((a, b) => Number(b.changed) - Number(a.changed) || Math.abs(b.deltaMs) - Math.abs(a.deltaMs));
  }, [leftRun, rightRun]);

  if (runs.length < 2) {
    return (
      <Modal title="Compare runs" onClose={onClose} width={640}>
        <Empty
          title="Not enough history"
          detail="At least two recorded runs are needed before they can be compared."
        />
      </Modal>
    );
  }

  return (
    <Modal title="Compare runs" onClose={onClose} width={820}>
      <div className="section-gap">
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label className="t-meta" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Baseline
            <select className="input" value={left} onChange={(event) => setLeft(Number(event.target.value))}>
              {runs.map((run, index) => (
                <option key={run.runNumber} value={index}>
                  Run #{run.runNumber} · {formatPassRate1(run.passRate)}
                </option>
              ))}
            </select>
          </label>

          <label className="t-meta" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            Candidate
            <select className="input" value={right} onChange={(event) => setRight(Number(event.target.value))}>
              {runs.map((run, index) => (
                <option key={run.runNumber} value={index}>
                  Run #{run.runNumber} · {formatPassRate1(run.passRate)}
                </option>
              ))}
            </select>
          </label>

          {leftRun && rightRun ? (
            <div className="num t-meta" style={{ marginLeft: 'auto' }}>
              {formatPassRate1(leftRun.passRate)} → {formatPassRate1(rightRun.passRate)} ·{' '}
              {formatDuration(leftRun.durationMs)} → {formatDuration(rightRun.durationMs)}
            </div>
          ) : null}
        </div>

        <div className="table-wrap" style={{ maxHeight: 420, overflow: 'auto' }}>
          <table className="data">
            <thead>
              <tr>
                <th className="sticky-col">Test</th>
                <th>Baseline</th>
                <th>Candidate</th>
                <th>Duration delta</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.testId}>
                  <td className="sticky-col" style={{ maxWidth: 320, wordBreak: 'break-word' }}>
                    {row.testId}
                  </td>
                  <td>
                    {row.before ? (
                      <span className={outcomeChip(row.before.outcome)}>{outcomeLabel(row.before.outcome)}</span>
                    ) : (
                      <span className="t-meta">not run</span>
                    )}
                  </td>
                  <td>
                    {row.after ? (
                      <span className={outcomeChip(row.after.outcome)}>{outcomeLabel(row.after.outcome)}</span>
                    ) : (
                      <span className="t-meta">not run</span>
                    )}
                  </td>
                  <td className="num" style={{ color: row.deltaMs > 0 ? 'var(--timeout-text)' : undefined }}>
                    {row.deltaMs > 0 ? '+' : ''}
                    {formatDuration(Math.abs(row.deltaMs))}
                    {row.deltaMs === 0 ? '' : row.deltaMs > 0 ? ' slower' : ' faster'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}

/** The Import Playwright JSON modal. */
export function ImportModal({
  onClose,
  onImport,
}: {
  onClose: () => void;
  onImport: (report: SummaryReport) => void;
}): React.ReactElement {
  const [error, setError] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState('');

  const handleFile = (file: File | undefined): void => {
    if (!file) {
      return;
    }

    const reader = new FileReader();

    reader.onerror = () => setError('That file could not be read.');
    reader.onload = () => {
      try {
        const parsed = parsePlaywrightJson(String(reader.result ?? ''));

        onImport(buildReportFromJson(parsed, title.trim() || undefined));
        onClose();
      } catch (caught) {
        setError(caught instanceof ImportError ? caught.message : 'That file could not be imported.');
      }
    };
    reader.readAsText(file);
  };

  return (
    <Modal title="Import Playwright JSON" onClose={onClose} width={560}>
      <div className="section-gap">
        <p className="t-body" style={{ margin: 0 }}>
          Import a report written by Playwright&apos;s built-in <code className="mono">json</code> reporter. It is
          parsed entirely in this page — nothing is uploaded — and the summary is rebuilt with the same
          fingerprints, clusters and readiness maths the reporter uses.
        </p>

        <label className="t-meta" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          Report title (optional)
          <input
            className="input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Imported Playwright Run"
            aria-label="Report title"
          />
        </label>

        <label className="t-meta" style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          JSON report file
          <input
            className="input"
            type="file"
            accept="application/json,.json"
            onChange={(event) => handleFile(event.target.files?.[0])}
            data-testid="import-file"
          />
        </label>

        {error ? (
          <p className="t-body" style={{ margin: 0, color: 'var(--failed-text)' }} role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </Modal>
  );
}

/** One command in the palette. */
export interface Command {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

/** The Cmd/Ctrl+K command palette. */
export function CommandPalette({
  commands,
  onClose,
}: {
  commands: Command[];
  onClose: () => void;
}): React.ReactElement {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();

    if (!needle) {
      return commands;
    }

    return commands.filter(
      (command) =>
        command.label.toLowerCase().includes(needle) || (command.hint ?? '').toLowerCase().includes(needle),
    );
  }, [commands, query]);

  const safeActive = Math.min(active, Math.max(0, filtered.length - 1));

  return (
    <Modal title="Command palette" onClose={onClose} width={560}>
      <div>
        <input
          className="input"
          data-autofocus
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setActive((value) => Math.min(filtered.length - 1, value + 1));
            } else if (event.key === 'ArrowUp') {
              event.preventDefault();
              setActive((value) => Math.max(0, value - 1));
            } else if (event.key === 'Enter') {
              event.preventDefault();
              const command = filtered[safeActive];

              if (command) {
                onClose();
                command.run();
              }
            }
          }}
          placeholder="Jump to a section, open a modal, toggle a view…"
          aria-label="Command palette search"
          style={{ width: '100%' }}
          data-testid="palette-input"
        />

        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 12, maxHeight: 360, overflow: 'auto' }}>
          {filtered.length === 0 ? (
            <Empty title="No matching command" detail="Try a different word." />
          ) : (
            filtered.map((command, index) => (
              <button
                key={command.id}
                type="button"
                className={cx('nav-item', index === safeActive && 'nav-item-active')}
                onClick={() => {
                  onClose();
                  command.run();
                }}
                onMouseEnter={() => setActive(index)}
                style={{
                  background: index === safeActive ? 'var(--surface-3)' : 'transparent',
                  color: index === safeActive ? 'var(--text)' : 'var(--text-2)',
                }}
              >
                <span className="t-body">{command.label}</span>
                {command.hint ? <span className="t-meta" style={{ marginLeft: 'auto' }}>{command.hint}</span> : null}
              </button>
            ))
          )}
        </div>
      </div>
    </Modal>
  );
}

/** The AI triage prompt modal. */
export function AiPromptModal({
  prompt,
  title,
  onClose,
}: {
  prompt: string;
  title: string;
  onClose: () => void;
}): React.ReactElement {
  return (
    <Modal title={title} onClose={onClose} width={760}>
      <SectionHeader
        title="AI Fix Prompt"
        subtitle="Every credential in this prompt was masked before the report was written."
        actions={<CopyButton value={prompt} label="Copy prompt" />}
      />
      <pre
        className="mono t-meta"
        style={{
          margin: 0,
          maxHeight: 420,
          overflow: 'auto',
          background: 'var(--surface-2)',
          border: '1px solid var(--border)',
          borderRadius: 12,
          padding: 12,
          whiteSpace: 'pre-wrap',
        }}
        data-testid="ai-prompt"
      >
        {prompt}
      </pre>
    </Modal>
  );
}
