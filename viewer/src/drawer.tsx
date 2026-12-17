import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { CopyButton, Chip, Empty } from './ui';
import {
  cx,
  formatDuration,
  outcomeChip,
  outcomeColor,
  outcomeLabel,
  severityChip,
  titleCase,
} from './lib';
import { formatPixelMismatch, quoteShellArg, redactCurl } from './metrics';
import { Lightbox, TracePanel, VideoPlayer } from './attachments';
import { useDialogFocus } from './hooks';
import type { Attachment, NetworkEntry, TestRecord, TestStep } from './data';

/** Flattens a step tree in render order. */
function flatten(steps: TestStep[]): TestStep[] {
  return steps.flatMap((step) => [step, ...flatten(step.steps)]);
}

/** The proportional step waterfall for one attempt. */
function StepWaterfall({
  steps,
  totalMs,
  trimmed,
}: {
  steps: TestStep[];
  totalMs: number;
  trimmed?: boolean;
}): React.ReactElement {
  const flat = useMemo(() => flatten(steps), [steps]);
  const max = Math.max(totalMs, ...flat.map((step) => step.durationMs), 1);

  if (flat.length === 0) {
    // "Recorded none" and "did not carry any" are different claims, and the
    // second is the true one for a test whose detail the report dropped.
    return (
      <p className="t-meta">
        {trimmed
          ? 'Step detail is not carried for tests that passed or were skipped.'
          : 'No steps were recorded for this attempt.'}
      </p>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      {flat.map((step, index) => {
        const width = Math.max(2, (step.durationMs / max) * 100);

        return (
          <div
            key={`${step.title}-${index}`}
            style={{ paddingLeft: step.depth * 16, display: 'flex', alignItems: 'center', gap: 8 }}
          >
            <div style={{ flex: '0 0 40%', minWidth: 0 }}>
              <div className="t-body" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} title={step.title}>
                {step.title}
              </div>
              <div className="t-meta">{step.category}</div>
            </div>
            <div style={{ flex: '1 1 auto', height: 12, background: 'var(--surface-3)', borderRadius: 4 }}>
              <div
                style={{
                  width: `${width}%`,
                  height: '100%',
                  borderRadius: 4,
                  background: step.status === 'failed' ? 'var(--failed)' : 'var(--accent)',
                }}
                title={`${step.durationMs}ms · ${((step.durationMs / max) * 100).toFixed(1)}%`}
              />
            </div>
            <div className="num t-meta" style={{ flex: '0 0 120px', textAlign: 'right' }}>
              {step.durationMs}ms · {((step.durationMs / max) * 100).toFixed(1)}%
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The Expected vs Actual visual diff slider.
 *
 * The slider position is held as a percentage in state and the overlay is
 * absolutely positioned, so dragging cannot change the layout — the container
 * keeps a fixed aspect ratio and nothing reflows.
 *
 * The two chips are derived from the position rather than fixed: at 100% the
 * Expected image covers the frame and a static "Actual" chip would label a side
 * that is not on screen. Each chip shows the share of the frame its side
 * actually occupies, and disappears when that share is zero.
 */
function VisualDiff({ test }: { test: TestRecord }): React.ReactElement {
  const expected = test.visualDiff?.expected;
  const actual = test.visualDiff?.actual;
  const diff = test.visualDiff?.diff;

  const [position, setPosition] = useState(50);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragging = useRef(false);

  const updateFromClientX = useCallback((clientX: number) => {
    const element = containerRef.current;

    if (!element) {
      return;
    }

    const rect = element.getBoundingClientRect();
    const next = ((clientX - rect.left) / rect.width) * 100;

    setPosition(Math.max(0, Math.min(100, next)));
  }, []);

  useEffect(() => {
    const onMove = (event: PointerEvent): void => {
      if (dragging.current) {
        updateFromClientX(event.clientX);
      }
    };
    const onUp = (): void => {
      dragging.current = false;
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);

    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [updateFromClientX]);

  if (!expected?.preview || !actual?.preview) {
    return (
      <Empty
        title="No visual diff for this test"
        detail="Attach expected.png and actual.png to enable the slider."
      />
    );
  }

  const split = Math.round(position);
  const expectedShare = split;
  const actualShare = 100 - split;

  return (
    <div>
      <div
        ref={containerRef}
        onPointerDown={(event) => {
          dragging.current = true;
          updateFromClientX(event.clientX);
        }}
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '16 / 10',
          borderRadius: 12,
          overflow: 'hidden',
          border: '1px solid var(--border)',
          background: 'var(--surface-3)',
          cursor: 'ew-resize',
          touchAction: 'none',
          userSelect: 'none',
        }}
      >
        <img
          src={actual.preview}
          alt="Actual"
          style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }}
        />
        <div
          style={{
            position: 'absolute',
            inset: 0,
            clipPath: `inset(0 ${100 - position}% 0 0)`,
          }}
        >
          <img
            src={expected.preview}
            alt="Expected"
            style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }}
          />
        </div>

        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: `${position}%`,
            width: 2,
            background: 'var(--accent)',
            transform: 'translateX(-1px)',
          }}
        />
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: '50%',
            left: `${position}%`,
            transform: 'translate(-50%, -50%)',
            width: 28,
            height: 28,
            borderRadius: 999,
            background: 'var(--accent-fill)',
            color: '#fff',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 12,
          }}
        >
          ↔
        </div>

        {expectedShare > 0 ? (
          <span
            className="chip chip-passed"
            style={{ position: 'absolute', top: 8, left: 8 }}
            data-testid="diff-expected-chip"
          >
            Expected {expectedShare}%
          </span>
        ) : null}
        {actualShare > 0 ? (
          <span
            className="chip chip-failed"
            style={{ position: 'absolute', top: 8, right: 8 }}
            data-testid="diff-actual-chip"
          >
            Actual {actualShare}%
          </span>
        ) : null}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 }}>
        <label className="t-meta" htmlFor="diff-slider">
          Split
        </label>
        <input
          id="diff-slider"
          type="range"
          min={0}
          max={100}
          value={split}
          onChange={(event) => setPosition(Number(event.target.value))}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') setPosition((value) => Math.max(0, value - 5));
            if (event.key === 'ArrowRight') setPosition((value) => Math.min(100, value + 5));
          }}
          aria-label="Expected and actual split"
          aria-valuetext={`Expected ${expectedShare}%, actual ${actualShare}%`}
          style={{ flex: 1 }}
        />
        <span className="num t-meta" style={{ minWidth: 48, textAlign: 'right' }}>
          {split}%
        </span>
      </div>

      {diff?.preview ? (
        <details style={{ marginTop: 12 }}>
          <summary className="t-meta" style={{ cursor: 'pointer' }}>
            Pixel diff
          </summary>
          <img
            src={diff.preview}
            alt="Pixel diff"
            style={{
              marginTop: 8,
              width: '100%',
              borderRadius: 12,
              border: '1px solid var(--border)',
            }}
          />
        </details>
      ) : null}
    </div>
  );
}

/** The 7-run outcome sparks. */
function OutcomeSparks({ outcomes }: { outcomes: string[] }): React.ReactElement {
  const padded = [...Array<string>(Math.max(0, 7 - outcomes.length)).fill('none'), ...outcomes];

  return (
    <span className="spark" role="img" aria-label={`Last ${outcomes.length} runs: ${outcomes.join(', ')}`}>
      {padded.map((outcome, index) => (
        <i
          key={index}
          style={{ background: outcome === 'none' ? 'var(--surface-3)' : outcomeColor(outcome as never) }}
          title={outcome === 'none' ? 'No run' : titleCase(outcome)}
        />
      ))}
    </span>
  );
}

/**
 * Whether a recorded path can be used as an `href`.
 *
 * The collector stores a POSIX path relative to the HTML output directory when
 * the attachment sits inside it, and falls back to the absolute path when it
 * does not — an out-of-tree file has no relative form a browser can resolve
 * from `file://`. Only the first shape is linkable; rendering an absolute path
 * as an `href` would produce a link that silently resolves against the report's
 * own directory and 404s, which is worse than showing the path as text.
 */
function linkablePath(value: string | undefined): string | undefined {
  if (!value || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/')) {
    return undefined;
  }

  return value;
}

/** The attachment card. */
function AttachmentCard({
  attachment,
  steps,
  durationMs,
  onZoom,
}: {
  attachment: Attachment;
  steps: TestStep[];
  durationMs: number;
  onZoom: (attachment: Attachment) => void;
}): React.ReactElement {
  // An absent attachment keeps its recorded path — the path is the evidence that
  // something *was* attached and where it used to live. It just cannot be a link:
  // the file is gone, so an `href` would 404 and read as a broken report rather
  // than as a cleaned-up artifact.
  const href = attachment.kind === 'absent' ? undefined : linkablePath(attachment.path);

  return (
    <div className="card-2" style={{ padding: 14 }} data-testid={`attachment-card-${attachment.name}`}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <span className="t-body" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {attachment.name}
        </span>
        <Chip>{attachment.sizeLabel || attachment.contentType}</Chip>
      </div>
      <div className="t-meta" style={{ marginTop: 4 }}>
        {attachment.contentType}
        {href ? (
          <>
            {' · '}
            <a href={href} target="_blank" rel="noreferrer">
              {attachment.path}
            </a>
          </>
        ) : attachment.path ? (
          ` · ${attachment.path}`
        ) : null}
      </div>

      {attachment.kind === 'image' && attachment.preview ? (
        <div style={{ marginTop: 8 }}>
          {/*
            A thumbnail is a button, not a picture: the only way to read a
            screenshot of a 1440×900 page is to enlarge it, and an inlined data
            URL cannot be opened in a new tab — it exists only inside this page.
          */}
          <button
            type="button"
            onClick={() => onZoom(attachment)}
            aria-label={`Enlarge ${attachment.name}`}
            data-testid={`attachment-zoom-${attachment.name}`}
            style={{
              display: 'block',
              width: '100%',
              padding: 0,
              border: 'none',
              background: 'none',
              cursor: 'zoom-in',
            }}
          >
            <img
              src={attachment.preview}
              alt={attachment.name}
              style={{
                display: 'block',
                width: '100%',
                borderRadius: 8,
                border: '1px solid var(--border)',
              }}
            />
          </button>
          <div className="t-meta" style={{ marginTop: 4 }}>
            Click to enlarge
          </div>
        </div>
      ) : null}

      {attachment.kind === 'video' ? (
        <div style={{ marginTop: 8 }}>
          <VideoPlayer attachment={attachment} steps={steps} durationMs={durationMs} />
        </div>
      ) : null}

      {attachment.kind === 'trace' ? <TracePanel attachment={attachment} /> : null}

      {attachment.kind === 'text' && attachment.preview ? (
        <pre
          className="mono t-meta"
          style={{
            marginTop: 8,
            maxHeight: 200,
            overflow: 'auto',
            background: 'var(--surface-3)',
            borderRadius: 8,
            padding: 12,
            whiteSpace: 'pre-wrap',
          }}
        >
          {attachment.preview}
        </pre>
      ) : null}

      {/*
        A missing file still occupies the space its screenshot would have.
        Without a placeholder the card collapses to a one-line note, so a run
        whose artifacts were cleaned up looks like a run that never attached
        anything — and the reader has no way to tell the two apart. The aspect
        ratio is fixed so an absent attachment cannot reflow the drawer.
      */}
      {attachment.kind === 'absent' ? (
        <div
          style={{
            marginTop: 8,
            aspectRatio: '16 / 10',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 4,
            border: '1px dashed var(--border-strong)',
            borderRadius: 8,
            background: 'var(--surface-3)',
            color: 'var(--muted)',
            textAlign: 'center',
            padding: 12,
          }}
          data-testid="attachment-absent"
        >
          <span className="t-body">File unavailable</span>
          <span className="t-meta">This attachment was not on disk when the report was written.</span>
        </div>
      ) : null}

      {attachment.truncated ? (
        <p className="t-meta" style={{ margin: '8px 0 0' }} data-testid="attachment-truncated">
          This preview was cut at the report's text cap — open the file for the whole content.
        </p>
      ) : null}

      {attachment.note ? (
        <p className="t-meta" style={{ margin: '8px 0 0' }}>
          {attachment.note}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The cURL a network row copies.
 *
 * A recorded request carries no headers and no body, so this is a *reproduction
 * sketch*, not a replay: method and URL, with no invented `Origin`, no invented
 * `Content-Type`, no invented credentials. Inventing them would make a copy
 * that looks authoritative and silently fails differently from the real request.
 *
 * The URL is redacted again here rather than trusted from the payload. The
 * reporter already masks it, but the viewer is a public artifact that also
 * renders imported JSON — and a second, free pass is cheaper than the one case
 * where a raw URL slips through and gets pasted into a bug tracker.
 */
function curlFor(entry: NetworkEntry): string {
  return redactCurl(`curl -X ${entry.method} ${quoteShellArg(entry.url)}`);
}

/** The Test Detail slide-over drawer. */
export function TestDrawer({
  test,
  onClose,
}: {
  test: TestRecord;
  onClose: () => void;
}): React.ReactElement {
  const [attemptIndex, setAttemptIndex] = useState(Math.max(0, test.attempts.length - 1));
  const [tab, setTab] = useState<'error' | 'console' | 'attachments' | 'history'>('error');
  const [zoomed, setZoomed] = useState<Attachment | undefined>(undefined);
  const drawerRef = useRef<HTMLElement | null>(null);

  useDialogFocus(drawerRef);

  useEffect(() => {
    setAttemptIndex(Math.max(0, test.attempts.length - 1));
    setTab('error');
    setZoomed(undefined);
  }, [test.testId, test.attempts.length]);

  const attempt = test.attempts[attemptIndex];
  const consoleHasOutput = test.stdout.trim().length > 0 || test.stderr.trim().length > 0;

  return (
    <>
      <div className="drawer-backdrop" onClick={onClose} />
      <aside className="drawer" ref={drawerRef} role="dialog" aria-modal="true" aria-label={test.title}>
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--border)',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'space-between',
            gap: 12,
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className={outcomeChip(test.outcome)}>{outcomeLabel(test.outcome)}</span>
              <span className={severityChip(test.severity)}>{titleCase(test.severity)}</span>
              {test.fingerprint ? <Chip tone="accent">{test.fingerprint}</Chip> : null}
              <Chip>{test.project}</Chip>
            </div>
            <h2 className="t-card" style={{ margin: '8px 0 0', wordBreak: 'break-word' }}>
              {test.title}
            </h2>
            <p className="t-meta mono" style={{ margin: '4px 0 0' }}>
              {test.file}:{test.line} · {test.taxonomy.epic} › {test.taxonomy.feature} › {test.taxonomy.story}
            </p>
          </div>
          <button type="button" className="btn btn-ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>

        <div
          style={{
            display: 'flex',
            gap: 8,
            padding: '12px 20px',
            borderBottom: '1px solid var(--border)',
            flexWrap: 'wrap',
          }}
        >
          <CopyButton value={test.rerunCommand} label="Copy rerun CLI" />
          <CopyButton
            value={`${window.location.origin}${window.location.pathname}#/tests?test=${encodeURIComponent(test.testId)}`}
            label="Copy deep link"
          />
          {test.history ? <OutcomeSparks outcomes={test.history.last7Outcomes} /> : null}
        </div>

        {test.attempts.length > 1 ? (
          <div
            role="tablist"
            aria-label="Retry attempts"
            style={{ display: 'flex', gap: 4, padding: '8px 20px', borderBottom: '1px solid var(--border)' }}
          >
            {test.attempts.map((item, index) => (
              <button
                key={item.retry}
                type="button"
                role="tab"
                aria-selected={index === attemptIndex}
                className={cx('btn', index === attemptIndex && 'btn-primary')}
                onClick={() => setAttemptIndex(index)}
              >
                Attempt {item.retry + 1} · {item.status}
              </button>
            ))}
          </div>
        ) : null}

        <div
          role="tablist"
          aria-label="Test detail sections"
          style={{ display: 'flex', gap: 4, padding: '8px 20px', borderBottom: '1px solid var(--border)' }}
        >
          {(
            [
              ['error', 'Error'],
              ['console', 'Console & Network'],
              ['attachments', 'Attachments'],
              ['history', 'History'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={cx('btn', tab === key && 'btn-primary')}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        <div style={{ padding: 20, overflow: 'auto', flex: '1 1 auto' }}>
          {tab === 'error' ? (
            <div className="section-gap">
              {test.error ? (
                <div>
                  <div className="t-meta">Error</div>
                  <pre
                    className="mono t-body"
                    style={{
                      marginTop: 6,
                      background: 'var(--surface-2)',
                      border: '1px solid var(--border)',
                      borderRadius: 12,
                      padding: 12,
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                    }}
                  >
                    {test.error}
                  </pre>
                </div>
              ) : (
                <Empty title="No error" detail="This test did not report an error message." />
              )}

              {test.pixelMismatch ? (
                <div>
                  <div className="t-meta">Pixel mismatch</div>
                  <div
                    className="num t-body"
                    style={{ marginTop: 6 }}
                    data-testid="error-pixel-mismatch"
                  >
                    {formatPixelMismatch(test.pixelMismatch)}
                  </div>
                </div>
              ) : null}

              {test.errorExpected || test.errorReceived ? (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <div className="t-meta">Expected</div>
                    <pre
                      className="mono t-body"
                      style={{
                        marginTop: 6,
                        background: 'var(--surface-2)',
                        border: '1px solid var(--border)',
                        borderRadius: 12,
                        padding: 12,
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      {test.errorExpected ?? '—'}
                    </pre>
                  </div>
                  <div>
                    <div className="t-meta">Received</div>
                    <pre
                      className="mono t-body"
                      style={{
                        marginTop: 6,
                        background: 'var(--surface-2)',
                        border: '1px solid var(--border)',
                        borderRadius: 12,
                        padding: 12,
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      {test.errorReceived ?? '—'}
                    </pre>
                  </div>
                </div>
              ) : null}

              {test.snippet ? (
                <div>
                  <div className="t-meta">
                    {test.snippet.file}:{test.snippet.line}
                  </div>
                  <pre
                    className="mono t-body"
                    style={{
                      marginTop: 6,
                      background: 'var(--surface-2)',
                      border: '1px solid var(--border)',
                      borderRadius: 12,
                      padding: 12,
                      overflow: 'auto',
                    }}
                  >
                    {test.snippet.lines.map((line) => (
                      <div
                        key={line.number}
                        style={{
                          background: line.isError ? 'color-mix(in srgb, var(--failed) 14%, transparent)' : 'transparent',
                          whiteSpace: 'pre',
                        }}
                      >
                        <span style={{ color: 'var(--muted)' }}>{String(line.number).padStart(4)} </span>
                        {line.text}
                      </div>
                    ))}
                  </pre>
                </div>
              ) : null}

              {attempt ? (
                <div>
                  <div className="t-meta">
                    Step waterfall · attempt {attempt.retry + 1} · {formatDuration(attempt.durationMs)}
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <StepWaterfall
                      steps={attempt.steps}
                      totalMs={attempt.durationMs}
                      trimmed={test.detailTrimmed}
                    />
                  </div>
                </div>
              ) : null}

              {test.visualDiff ? (
                <div>
                  <div className="t-meta">Expected vs actual</div>
                  <div style={{ marginTop: 8 }}>
                    <VisualDiff test={test} />
                  </div>
                </div>
              ) : null}

              {test.errorStack ? (
                <details>
                  <summary className="t-meta" style={{ cursor: 'pointer' }}>
                    Stack trace
                  </summary>
                  <pre
                    className="mono t-meta"
                    style={{
                      marginTop: 8,
                      background: 'var(--surface-2)',
                      border: '1px solid var(--border)',
                      borderRadius: 12,
                      padding: 12,
                      whiteSpace: 'pre-wrap',
                      maxHeight: 320,
                      overflow: 'auto',
                    }}
                  >
                    {test.errorStack}
                  </pre>
                </details>
              ) : null}
            </div>
          ) : null}

          {tab === 'console' ? (
            <div className="section-gap">
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Chip tone="info">Secrets auto-redacted</Chip>
                <span className="t-meta">
                  Credentials in stdout, stderr and network URLs are masked before the report is written.
                </span>
              </div>

              {consoleHasOutput ? (
                <>
                  <div>
                    <div className="t-meta">stdout</div>
                    <pre
                      className="mono t-meta"
                      data-testid="drawer-stdout"
                      style={{
                        marginTop: 6,
                        background: 'var(--surface-2)',
                        border: '1px solid var(--border)',
                        borderRadius: 12,
                        padding: 12,
                        whiteSpace: 'pre-wrap',
                        maxHeight: 320,
                        overflow: 'auto',
                      }}
                    >
                      {test.stdout || '(empty)'}
                    </pre>
                  </div>
                  <div>
                    <div className="t-meta">stderr</div>
                    <pre
                      className="mono t-meta"
                      style={{
                        marginTop: 6,
                        background: 'var(--surface-2)',
                        border: '1px solid var(--border)',
                        borderRadius: 12,
                        padding: 12,
                        whiteSpace: 'pre-wrap',
                        maxHeight: 320,
                        overflow: 'auto',
                      }}
                    >
                      {test.stderr || '(empty)'}
                    </pre>
                  </div>
                </>
              ) : test.detailTrimmed ? (
                <Empty
                  title="Console output not carried"
                  detail="This report omits console detail for tests that passed or were skipped, to keep the file openable at scale."
                />
              ) : (
                <Empty title="No console output" detail="This test wrote nothing to stdout or stderr." />
              )}

              <div>
                <div className="t-meta">Network</div>
                {test.network.length === 0 ? (
                  <p className="t-meta" style={{ marginTop: 6 }}>
                    {test.detailTrimmed
                      ? 'Network detail is not carried for tests that passed or were skipped.'
                      : 'No network requests were recorded for this test.'}
                  </p>
                ) : (
                  <div className="table-wrap" style={{ marginTop: 6 }}>
                    <table className="data">
                      <thead>
                        <tr>
                          <th>Method</th>
                          <th>URL</th>
                          <th>Status</th>
                          <th>Duration</th>
                          <th aria-label="Copy as cURL" />
                        </tr>
                      </thead>
                      <tbody>
                        {test.network.map((entry, index) => (
                          <tr key={index}>
                            <td>{entry.method}</td>
                            <td className="mono" style={{ wordBreak: 'break-all' }}>
                              {entry.url}
                            </td>
                            <td className="num">{entry.status ?? '—'}</td>
                            <td className="num">{entry.durationMs ? `${entry.durationMs}ms` : '—'}</td>
                            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                              <CopyButton
                                value={curlFor(entry)}
                                label="cURL"
                                title="Copy this request as a redacted cURL command"
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          ) : null}

          {tab === 'attachments' ? (
            <div className="section-gap">
              {test.pixelMismatch ? (
                <div>
                  <div className="t-meta">Pixel mismatch</div>
                  <div
                    className="num t-body"
                    style={{ marginTop: 6 }}
                    data-testid="attachments-pixel-mismatch"
                  >
                    {formatPixelMismatch(test.pixelMismatch)}
                  </div>
                </div>
              ) : null}

              {test.attachments.length === 0 ? (
                test.detailTrimmed ? (
                  <Empty
                    title="Attachments not carried"
                    detail="This report omits attachments for tests that passed or were skipped, to keep the file openable at scale."
                  />
                ) : (
                  <Empty title="No attachments" detail="This test attached no files." />
                )
              ) : (
                test.attachments.map((attachment, index) => (
                  <AttachmentCard
                    key={`${attachment.name}-${index}`}
                    attachment={attachment}
                    // Chapters come from the attempt that recorded the video,
                    // not from whichever attempt the drawer is currently showing
                    // — a video of attempt 1 with attempt 2's steps would seek to
                    // timestamps that mean something else.
                    steps={test.attempts[attachment.attemptIndex ?? 0]?.steps ?? []}
                    durationMs={test.attempts[attachment.attemptIndex ?? 0]?.durationMs ?? attachment.sizeBytes ?? 0}
                    onZoom={setZoomed}
                  />
                ))
              )}
            </div>
          ) : null}

          {tab === 'history' ? (
            <div className="section-gap">
              {test.history ? (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                    <OutcomeSparks outcomes={test.history.last7Outcomes} />
                    <Chip>{titleCase(test.history.regressionStatus.replace('-', ' '))}</Chip>
                    {test.history.firstFailingRun ? (
                      <Chip>First failed in run #{test.history.firstFailingRun}</Chip>
                    ) : null}
                  </div>

                  <div className="card-2" style={{ padding: 14 }}>
                    <div className="t-meta">Duration baseline</div>
                    <div className="num t-body" style={{ marginTop: 4 }}>
                      {formatDuration(test.totalDurationMs)} now · median{' '}
                      {formatDuration(test.history.medianDurationMs)}
                      {test.history.medianDurationMs > 0
                        ? ` (${test.history.durationDeltaPct >= 0 ? '+' : ''}${test.history.durationDeltaPct.toFixed(1)}%)`
                        : ''}
                    </div>
                    {test.history.isSlower ? (
                      <Chip tone="timeout" className="chip" >
                        Slower than baseline
                      </Chip>
                    ) : null}
                  </div>

                  {test.history.last10Runs.length > 0 ? (
                    <div className="table-wrap">
                      <table className="data">
                        <thead>
                          <tr>
                            <th>Run</th>
                            <th>Outcome</th>
                            <th>Duration</th>
                          </tr>
                        </thead>
                        <tbody>
                          {test.history.last10Runs.map((run) => (
                            <tr key={run.runNumber}>
                              <td className="num">#{run.runNumber}</td>
                              <td>
                                <span className={`chip chip-${run.outcome}`}>{titleCase(run.outcome)}</span>
                              </td>
                              <td className="num">{formatDuration(run.durationMs)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty title="No recorded history" detail="This test has not been seen in a previous run." />
                  )}
                </>
              ) : (
                <Empty title="History disabled" detail="This report was generated without a history file." />
              )}
            </div>
          ) : null}
        </div>
      </aside>

      {/*
        Rendered outside the `<aside>` on purpose. The drawer is an
        `aria-modal` dialog with its own focus trap, and a lightbox nested
        inside it would be a second dialog the trap does not know about —
        Tab would walk the page behind it while the screen reader still says
        "dialog". A sibling gets its own trap, and Escape closes the lightbox
        first because its capture-phase handler runs before the drawer's.
      */}
      {zoomed ? <Lightbox attachment={zoomed} onClose={() => setZoomed(undefined)} /> : null}
    </>
  );
}
