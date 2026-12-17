import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Chip, CopyButton, Empty } from './ui';
import { cx } from './lib';
import { useDialogFocus } from './hooks';
import type { Attachment, TestStep } from './data';

/**
 * The media surfaces the drawer renders.
 *
 * They live outside `drawer.tsx` for the same reason the virtual-window maths
 * does: a screenshot lightbox and a chaptered video player are each a small
 * state machine, and burying them inside an 800-line drawer is how a focus trap
 * or an escape handler gets forgotten.
 */

/** Flattens a step tree in render order, preserving depth. */
function flatten(steps: TestStep[]): TestStep[] {
  return steps.flatMap((step) => [step, ...flatten(step.steps)]);
}

/* -------------------------------------------------------------------------- */
/* Screenshot lightbox                                                         */
/* -------------------------------------------------------------------------- */

/**
 * A full-viewport zoom for one screenshot.
 *
 * A thumbnail in a card is the right default and the wrong thing to *read*: a
 * 320×200 screenshot of a 1440×900 page is unreadable at card size, and opening
 * the file in a new tab is not an option for an inlined data URL that only
 * exists inside this page.
 *
 * Zoom is a real control rather than a browser pinch, because the report is
 * opened over `file://` on a desktop where there is no pinch, and because the
 * Escape key has to close the lightbox rather than the drawer underneath it.
 */
export function Lightbox({
  attachment,
  onClose,
}: {
  attachment: Attachment;
  onClose: () => void;
}): React.ReactElement {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(1);

  useDialogFocus(dialogRef);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      // Captured on the window, not on the dialog, so the handler still fires
      // when focus has been dragged onto the zoomed image itself.
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();

        return;
      }

      if (event.key === '+' || event.key === '=') {
        setZoom((value) => Math.min(4, Number((value + 0.5).toFixed(2))));
      }

      if (event.key === '-') {
        setZoom((value) => Math.max(0.5, Number((value - 0.5).toFixed(2))));
      }

      if (event.key === '0') {
        setZoom(1);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);

    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const source = attachment.preview ?? attachment.path;

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${attachment.name} — enlarged`}
      data-testid="lightbox"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      style={{ alignItems: 'center', padding: 24 }}
    >
      <div
        ref={dialogRef}
        className="modal"
        style={{ width: 'min(1100px, 100%)', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '12px 16px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div className="t-card" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {attachment.name}
            </div>
            <div className="t-meta">
              {attachment.contentType}
              {attachment.sizeLabel ? ` · ${attachment.sizeLabel}` : ''}
              {` · ${Math.round(zoom * 100)}%`}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn"
              onClick={() => setZoom((value) => Math.max(0.5, Number((value - 0.5).toFixed(2))))}
              aria-label="Zoom out"
              data-testid="lightbox-zoom-out"
            >
              −
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setZoom(1)}
              aria-label="Reset zoom"
              data-testid="lightbox-zoom-reset"
            >
              100%
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setZoom((value) => Math.min(4, Number((value + 0.5).toFixed(2))))}
              aria-label="Zoom in"
              data-testid="lightbox-zoom-in"
            >
              +
            </button>
            <button type="button" className="btn btn-ghost" onClick={onClose} aria-label="Close">
              ✕
            </button>
          </div>
        </div>

        <div style={{ flex: '1 1 auto', overflow: 'auto', padding: 16, background: 'var(--surface-3)' }}>
          {source ? (
            <img
              src={source}
              alt={attachment.name}
              data-testid="lightbox-image"
              style={{
                display: 'block',
                margin: '0 auto',
                width: `${zoom * 100}%`,
                maxWidth: 'none',
                borderRadius: 8,
                border: '1px solid var(--border)',
              }}
            />
          ) : (
            <Empty title="No image source" detail="This attachment carries neither a preview nor a path." />
          )}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Chaptered video player                                                      */
/* -------------------------------------------------------------------------- */

/** One chapter of a recorded attempt. */
interface Chapter {
  title: string;
  offsetMs: number;
  depth: number;
}

/** Formats a millisecond offset as `m:ss`. */
function clock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;

  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * An inline video player with the attempt's steps as chapters.
 *
 * The chapter list comes from the steps of the attempt that recorded the video
 * — `attachment.attemptIndex` — because a video is a recording of one attempt
 * and showing another attempt's steps would put a click at a timestamp that
 * means something else.
 *
 * Chapters are derived from `offsetMs` rather than from `durationMs`: an offset
 * is where the step *started*, which is the only thing a seek can target.
 */
export function VideoPlayer({
  attachment,
  steps,
  durationMs,
}: {
  attachment: Attachment;
  steps: TestStep[];
  durationMs: number;
}): React.ReactElement {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [duration, setDuration] = useState(durationMs / 1000);
  const [currentTime, setCurrentTime] = useState(0);
  const [failed, setFailed] = useState(false);

  const chapters = useMemo<Chapter[]>(
    () => flatten(steps).map((step) => ({ title: step.title, offsetMs: step.offsetMs, depth: step.depth })),
    [steps],
  );

  const seekTo = useCallback((seconds: number) => {
    const video = videoRef.current;

    if (!video) {
      return;
    }

    video.currentTime = seconds;
    void video.play().catch(() => {
      // Autoplay can be refused; the seek still happened, which is the point.
    });
  }, []);

  const source = attachment.preview ?? attachment.path;

  if (!source) {
    return (
      <div data-testid="video-unavailable">
        <Empty
          title="No video source"
          detail="This attachment records neither an inline payload nor a path on disk."
        />
      </div>
    );
  }

  return (
    <div data-testid="video-player">
      {failed ? (
        <div
          data-testid="video-error"
          style={{
            aspectRatio: '16 / 9',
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
        >
          <span className="t-body">Video could not be played</span>
          <span className="t-meta">
            This browser refused the {attachment.contentType} source. The file is still linked above.
          </span>
        </div>
      ) : (
        <video
          ref={videoRef}
          src={source}
          controls
          preload="metadata"
          data-testid="video-element"
          onLoadedMetadata={(event) => setDuration(event.currentTarget.duration || durationMs / 1000)}
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onError={() => setFailed(true)}
          style={{
            width: '100%',
            aspectRatio: '16 / 9',
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--surface-3)',
          }}
        />
      )}

      <div
        className="num t-meta"
        style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 6 }}
        data-testid="video-time"
      >
        <span>
          {clock(currentTime * 1000)} / {clock(duration * 1000)}
        </span>
        <span>{chapters.length} chapter(s)</span>
      </div>

      {chapters.length > 0 ? (
        <div
          style={{ display: 'flex', flexDirection: 'column', gap: 2, marginTop: 8, maxHeight: 200, overflow: 'auto' }}
          data-testid="video-chapters"
        >
          {chapters.map((chapter, index) => {
            const start = chapter.offsetMs / 1000;
            const next = chapters[index + 1];
            const end = next ? next.offsetMs / 1000 : duration;
            const active = currentTime >= start && currentTime < end;

            return (
              <button
                key={`${chapter.title}-${index}`}
                type="button"
                className={cx('btn btn-ghost', active && 'btn-primary')}
                onClick={() => seekTo(start)}
                aria-current={active ? 'true' : undefined}
                data-testid={`video-chapter-${index}`}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  gap: 8,
                  paddingLeft: 8 + chapter.depth * 12,
                  textAlign: 'left',
                }}
              >
                <span className="t-body" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {chapter.title}
                </span>
                <span className="num t-meta">{clock(chapter.offsetMs)}</span>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="t-meta" style={{ margin: '8px 0 0' }}>
          No steps were recorded for the attempt this video came from, so it has no chapters.
        </p>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Trace viewer link                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The URL that opens a trace in Playwright's hosted Trace Viewer.
 *
 * `https://trace.playwright.dev/?trace=<url>` fetches the trace over CORS, so
 * the trace has to be reachable by that origin. A `file://` report has no such
 * URL, which is exactly why this is a *link to open* rather than an embed: the
 * report tells the reader what the command is and never silently produces a
 * link that cannot work.
 */
export function traceViewerUrl(traceUrl: string): string {
  return `https://trace.playwright.dev/?trace=${encodeURIComponent(traceUrl)}`;
}

/**
 * The file name a trace should be saved and opened under.
 *
 * Playwright names the attachment `trace` — no extension — while the file it
 * points at is `trace.zip`. Using the attachment name for the download or for
 * `show-trace` would therefore hand the reader a file that is not a zip, and
 * `show-trace` would fail on a name it cannot recognise. The recorded path is
 * the only place the real name exists, so it wins when there is one.
 */
export function traceFileName(attachment: Attachment): string {
  const recorded = attachment.path?.split(/[\\/]/).pop();

  return recorded && recorded.length > 0 ? recorded : attachment.name;
}

/**
 * The trace panel: download plus the two ways to read it.
 *
 * The download always works and is therefore the primary control. The hosted
 * viewer only works for a trace served over HTTP(S), so it is rendered as a
 * link *with its precondition stated*, rather than as a button that quietly
 * opens a tab showing a CORS error.
 */
export function TracePanel({ attachment }: { attachment: Attachment }): React.ReactElement {
  const href = attachment.preview ?? attachment.path;
  const isRemote = Boolean(href && /^https?:/i.test(href));
  const fileName = traceFileName(attachment);

  return (
    <div data-testid="trace-panel" style={{ marginTop: 8 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {href ? (
          <a className="btn" href={href} download={fileName} data-testid="trace-download">
            Download trace
          </a>
        ) : null}

        {isRemote ? (
          <a
            className="btn"
            href={traceViewerUrl(href as string)}
            target="_blank"
            rel="noreferrer"
            data-testid="trace-viewer-link"
          >
            Open in Trace Viewer
          </a>
        ) : (
          <Chip>Trace Viewer needs a served URL</Chip>
        )}

        <CopyButton
          value={`npx playwright show-trace ${JSON.stringify(fileName)}`}
          label="Copy show-trace"
          title="Copy the local command that opens this trace"
        />
      </div>

      <p className="t-meta" style={{ margin: '8px 0 0' }}>
        A trace is a zip of the whole session, so it is never rendered inline. Download it, or run{' '}
        <code className="mono">npx playwright show-trace</code> against the file.
        {isRemote
          ? ''
          : ' The hosted Trace Viewer can only open a trace served over HTTP(S) — a report opened from file:// has no such URL.'}
      </p>
    </div>
  );
}
