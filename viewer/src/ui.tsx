import React, { useCallback, useRef, useState } from 'react';

import { copyText, cx } from './lib';
import { useDialogFocus } from './hooks';

/** A copy-to-clipboard button that confirms for a moment. */
export function CopyButton({
  value,
  label = 'Copy',
  copiedLabel = 'Copied',
  className,
  title,
}: {
  value: string;
  label?: string;
  copiedLabel?: string;
  className?: string;
  title?: string;
}): React.ReactElement {
  const [copied, setCopied] = useState(false);

  const onClick = useCallback(() => {
    void copyText(value).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    });
  }, [value]);

  return (
    <button type="button" className={cx('btn', className)} onClick={onClick} title={title ?? label}>
      {copied ? copiedLabel : label}
    </button>
  );
}

/** A status chip. */
export function Chip({
  children,
  tone = 'default',
  className,
  title,
}: {
  children: React.ReactNode;
  tone?: 'default' | 'passed' | 'failed' | 'flaky' | 'skipped' | 'timeout' | 'info' | 'accent';
  className?: string;
  title?: string;
}): React.ReactElement {
  return (
    <span className={cx('chip', tone !== 'default' ? `chip-${tone}` : undefined, className)} title={title}>
      {children}
    </span>
  );
}

/** A labelled card section header. */
export function SectionHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 12,
        marginBottom: 12,
      }}
    >
      <div>
        <h2 className="t-section" style={{ margin: 0 }}>
          {title}
        </h2>
        {subtitle ? (
          <p className="t-meta" style={{ margin: '4px 0 0' }}>
            {subtitle}
          </p>
        ) : null}
      </div>
      {actions ? <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>{actions}</div> : null}
    </div>
  );
}

/** A metric tile with a label and a tabular value. */
export function Metric({
  label,
  value,
  tone,
  hint,
}: {
  label: string;
  value: React.ReactNode;
  tone?: 'passed' | 'failed' | 'flaky' | 'skipped' | 'timeout' | 'info' | 'accent';
  hint?: string;
}): React.ReactElement {
  return (
    <div className="card" style={{ padding: 14 }}>
      <div className="t-meta">{label}</div>
      <div
        className="num t-card"
        style={{ marginTop: 4, color: tone ? `var(--${tone}-text)` : 'var(--text)' }}
        title={hint}
      >
        {value}
      </div>
    </div>
  );
}

/** A segmented control. */
export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
}): React.ReactElement {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      style={{
        display: 'inline-flex',
        border: '1px solid var(--border-strong)',
        borderRadius: 8,
        overflow: 'hidden',
      }}
    >
      {options.map((option) => {
        const active = option.value === value;

        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
            aria-pressed={active}
            style={{
              minHeight: 32,
              padding: '0 12px',
              border: 'none',
              background: active ? 'var(--accent-fill)' : 'var(--surface-2)',
              color: active ? '#fff' : 'var(--text-2)',
              fontSize: 14,
              cursor: 'pointer',
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/** An empty-state panel. */
export function Empty({
  title,
  detail,
}: {
  title: string;
  detail?: string;
}): React.ReactElement {
  return (
    <div className="card-2" style={{ textAlign: 'center', padding: 24 }}>
      <div className="t-card">{title}</div>
      {detail ? (
        <p className="t-meta" style={{ margin: '8px 0 0' }}>
          {detail}
        </p>
      ) : null}
    </div>
  );
}

/** A horizontally scrollable table wrapper. */
export function TableWrap({
  children,
  maxHeight,
}: {
  children: React.ReactNode;
  maxHeight?: number;
}): React.ReactElement {
  return (
    <div className="table-wrap" style={maxHeight ? { maxHeight, overflow: 'auto' } : undefined}>
      {children}
    </div>
  );
}

/** A modal dialog. */
export function Modal({
  title,
  onClose,
  children,
  width,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  width?: number;
}): React.ReactElement {
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useDialogFocus(dialogRef);

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal" ref={dialogRef} style={width ? { width } : undefined}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '12px 16px',
            borderBottom: '1px solid var(--border)',
            position: 'sticky',
            top: 0,
            background: 'var(--surface)',
            zIndex: 1,
          }}
        >
          <h2 className="t-card" style={{ margin: 0 }}>
            {title}
          </h2>
          <button type="button" className="btn btn-ghost" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div style={{ padding: 16 }}>{children}</div>
      </div>
    </div>
  );
}
