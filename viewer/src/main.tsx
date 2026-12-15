import React from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import './styles.css';

/**
 * The report is a single file opened from `file://`, so there is no error
 * boundary to fall back to — a thrown render would otherwise leave a blank
 * page with no explanation of why.
 */
class RootBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | undefined }
> {
  public override state: { error: Error | undefined } = { error: undefined };

  public static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  public override render(): React.ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }

    return (
      <div className="content" style={{ paddingTop: 64 }}>
        <section className="card">
          <h1 className="t-display" style={{ margin: 0 }}>
            This report could not be rendered
          </h1>
          <p className="t-body" style={{ margin: '12px 0 0', color: 'var(--text-2)' }}>
            The report data was read, but the viewer failed while drawing it. The raw error is below.
          </p>
          <pre
            className="mono t-meta"
            style={{
              marginTop: 16,
              background: 'var(--surface-2)',
              border: '1px solid var(--border)',
              borderRadius: 12,
              padding: 12,
              whiteSpace: 'pre-wrap',
            }}
          >
            {this.state.error.message}
          </pre>
        </section>
      </div>
    );
  }
}

const container = document.getElementById('root');

if (container) {
  createRoot(container).render(
    <RootBoundary>
      <App />
    </RootBoundary>,
  );
}
