import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { CopyButton } from './ui';
import {
  copyText,
  downloadText,
  formatDuration,
  formatPassRate1,
  formatTimestamp,
  type GroupBy,
  type SortBy,
} from './lib';
import { compactReport, computeReleaseState, isFailureOutcome, serializeForScript } from './metrics';
import { readReport, type FailureCluster, type SummaryReport, type TestRecord } from './data';
import {
  CrossBrowserMatrix,
  EnvironmentStrip,
  FingerprintCards,
  HistoryDiffStrip,
  KpiRow,
  OwnerLoadCard,
  QuarantineCard,
  RunIntegrityCard,
  VerdictBanner,
  clusterPrompt,
  findTest,
} from './Overview';
import {
  CategoryRules,
  DurationDistribution,
  EpicTree,
  FailureClusters,
  FlakyTable,
  SeverityCards,
  ShardCards,
  ShardMetadata,
  SlowestSpecs,
  TestsView,
  WorkerGantt,
} from './sections';
import { MarkdownView } from './MarkdownView';
import { TestDrawer } from './drawer';
import { AiPromptModal, CommandPalette, CompareModal, ImportModal, ShortcutsModal, type Command } from './modals';
import { defaultRenderOptions, buildAiPrompt, renderExecutiveBrief, type RenderOptions } from './exports';
import { usePersistentState, useRoute, useSearchParam } from './hooks';

/** The six sections, in sidebar order. */
const SECTIONS = [
  { path: '/overview', label: 'Overview', icon: '◉', key: 'o' },
  { path: '/behaviors', label: 'Behaviors & Severity', icon: '◈', key: 'b' },
  { path: '/tests', label: 'Tests', icon: '☰', key: 't' },
  { path: '/failures', label: 'Failures & Flaky', icon: '⚑', key: 'f' },
  { path: '/shards', label: 'Shards & Timeline', icon: '▤', key: 's' },
  { path: '/markdown', label: 'Markdown & CI', icon: '⌗', key: 'm' },
] as const;

/** The path of the section a hash points at, defaulting to Overview. */
function resolveSection(path: string): string {
  return SECTIONS.some((section) => section.path === path) ? path : '/overview';
}

/** A saved Tests view. */
interface SavedView {
  name: string;
  status: string;
  project: string;
  owner: string;
  preset: string;
  search: string;
}

/** The root of the single-file report. */
export function App(): React.ReactElement {
  const injected = useMemo(() => readReport(), []);
  const [imported, setImported] = useState<SummaryReport | undefined>(undefined);
  const report = imported ?? injected;

  const [route, navigate] = useRoute();
  const [theme, setTheme] = useSearchParam('theme', 'dark');
  const [density, setDensity] = useSearchParam('density', 'comfortable');
  const [rail, setRail] = useSearchParam('rail', '0');
  const [brief, setBrief] = useSearchParam('brief', '0');

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState<{ title: string; prompt: string } | undefined>(undefined);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const [mutedOverrides, setMutedOverrides] = useState<Record<string, boolean>>({});
  const [renderOptions, setRenderOptions] = useState<RenderOptions | undefined>(undefined);
  const [savedViews, setSavedViews] = usePersistentState<SavedView[]>('psr.savedViews', []);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const pendingG = useRef(false);

  const section = resolveSection(route.path);

  /* ------------------------------------------------------------------ */
  /* Document-level preferences                                          */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    const root = document.documentElement;

    root.setAttribute('data-theme', theme === 'light' ? 'light' : 'dark');
    root.setAttribute('data-density', density === 'compact' ? 'compact' : 'comfortable');
  }, [theme, density]);

  useEffect(() => {
    if (report) {
      document.title = `${report.title} — Run #${report.context.runNumber}`;
    }
  }, [report]);

  /**
   * A section or run change replaces the whole document below the fold, so
   * keeping the old offset drops the reader into the middle of a page they
   * never asked for — and on a 10,000-row run that is thousands of rows away
   * from the heading naming what they are looking at.
   *
   * Only `section` and `report` are dependencies on purpose. Filtering the
   * Tests table rewrites the query but not the path, and scrolling to the top
   * on every keystroke would throw away the row the reader is scanning; the
   * table's own scroller resets itself instead.
   *
   * Instant, not smooth: this is a re-render, not a journey. A smooth scroll
   * across a tall page is a visible stall before the new section arrives.
   */
  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    mainRef.current?.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [section, report]);

  /* ------------------------------------------------------------------ */
  /* Live release state                                                  */
  /* ------------------------------------------------------------------ */

  /**
   * The muted set lives in the browser so the Mute button is instant. The
   * verdict, the gate and the readiness score are then recomputed together by
   * the reporter's own `computeReleaseState`, which is the only way muting a
   * cluster can update all three without them disagreeing.
   */
  const clusters = useMemo<FailureCluster[]>(() => {
    if (!report) {
      return [];
    }

    return report.clusters.map((cluster) => {
      const override = mutedOverrides[cluster.fingerprint];

      if (override === undefined) {
        return cluster;
      }

      const base = cluster.knownIssue ?? {};

      return {
        ...cluster,
        knownIssue: {
          ...base,
          muted: override,
          ...(override ? { issueId: base.issueId ?? 'muted in this browser' } : {}),
        },
      };
    });
  }, [report, mutedOverrides]);

  const live = useMemo(() => {
    if (!report) {
      return undefined;
    }

    // `isFailureOutcome`, not an inline `failed || timedOut`, because
    // `stats.failed` — the number `failedCount` carries — also counts
    // interrupted tests. A narrower filter here would make the muted
    // subtraction in `computeReleaseState` over-subtract and could flip a run
    // with an unmuted interruption to SHIP IT.
    const failedTests = report.tests
      .filter((test) => isFailureOutcome(test.outcome))
      .map((test) => ({
        ...(test.fingerprint ? { fingerprint: test.fingerprint } : {}),
        severity: test.severity,
        ...(test.history?.regressionStatus ? { regressionStatus: test.history.regressionStatus } : {}),
      }));

    return computeReleaseState({
      clusters,
      failedTests,
      passRate: report.stats.passRate,
      flaky: report.stats.flaky,
      flakyRatePct: report.stats.flakyRatePct,
      failedCount: report.stats.failed,
      // The same clamped wall time the reporter fed its own gate, so the
      // `maxDurationMs` row cannot flip between the payload and a live mute.
      durationMs: report.stats.durationMs,
      thresholds: report.options.qualityGate,
      // Without this the live recompute would silently drop the global-error
      // force-HOLD, so muting a cluster on an interrupted run could flip the
      // verdict to SHIP IT — the one thing the reporter's own verdict refuses
      // to do.
      hasGlobalError: report.globalErrors.length > 0,
    });
  }, [report, clusters]);

  const liveReport = useMemo<SummaryReport | undefined>(() => {
    if (!report || !live) {
      return report;
    }

    return { ...report, clusters, verdict: live.verdict, qualityGate: live.qualityGate, readiness: live.readiness };
  }, [report, clusters, live]);

  const options = useMemo(
    () => renderOptions ?? (report ? defaultRenderOptions(report) : undefined),
    [renderOptions, report],
  );

  /* ------------------------------------------------------------------ */
  /* Navigation helpers                                                  */
  /* ------------------------------------------------------------------ */

  const go = useCallback(
    (path: string, query: Record<string, string> = {}) => {
      navigate({ path, query });
      setSidebarOpen(false);
      // The Executive Brief replaces the whole main area, so navigating to a
      // section has to leave it — otherwise the sidebar buttons would be dead.
      setBrief('0');
    },
    [navigate, setBrief],
  );

  /**
   * `/` and the palette's "Search tests" both land here. The Tests input is
   * unmounted until the section renders, so the focus is deferred by a tick
   * rather than lost.
   */
  const focusSearch = useCallback(() => {
    go('/tests', { q: route.query.q ?? '' });
    window.setTimeout(() => searchRef.current?.focus(), 0);
  }, [go, route.query.q]);

  const openTest = useCallback(
    (testId: string) => {
      navigate((current) => ({
        path: current.path,
        query: { ...current.query, test: testId },
      }));
    },
    [navigate],
  );

  const openFailures = useCallback(
    (fingerprint: string) => {
      go('/failures', { cluster: fingerprint });
    },
    [go],
  );

  const toggleMute = useCallback((fingerprint: string) => {
    setMutedOverrides((current) => {
      const cluster = clusters.find((entry) => entry.fingerprint === fingerprint);
      const next = !(current[fingerprint] ?? cluster?.knownIssue?.muted === true);

      return { ...current, [fingerprint]: next };
    });
  }, [clusters]);

  /* ------------------------------------------------------------------ */
  /* Test filters, mirrored into the URL hash                            */
  /* ------------------------------------------------------------------ */

  const statusFilter = route.query.status ?? '';
  const projectFilter = route.query.project ?? '';
  const ownerFilter = route.query.owner ?? '';
  const preset = route.query.preset ?? '';
  const search = route.query.q ?? '';
  const groupBy = (route.query.group ?? 'none') as GroupBy;
  const sortBy = (route.query.sort ?? 'status') as SortBy;

  const setQuery = useCallback(
    (patch: Record<string, string>) => {
      navigate((current) => {
        const query = { ...current.query, ...patch };

        for (const [key, value] of Object.entries(patch)) {
          if (value === '') {
            delete query[key];
          }
        }

        return { path: current.path, query };
      });
    },
    [navigate],
  );

  const filteredTests = useMemo(() => {
    if (!report) {
      return [] as TestRecord[];
    }

    const needle = search.trim().toLowerCase();

    return report.tests.filter((test) => {
      if (statusFilter && test.outcome !== statusFilter) {
        return false;
      }

      if (projectFilter && test.project !== projectFilter) {
        return false;
      }

      if (ownerFilter && test.owner !== ownerFilter) {
        return false;
      }

      if (preset) {
        const signal = test.history;

        if (preset === 'new' && signal?.regressionStatus !== 'new-failure') return false;
        if (preset === 'fixed' && signal?.regressionStatus !== 'newly-fixed') return false;
        if (preset === 'still' && signal?.regressionStatus !== 'known-failure') return false;
        if (preset === 'slower' && signal?.isSlower !== true) return false;
        if (preset === 'flaky' && test.outcome !== 'flaky') return false;
      }

      if (needle) {
        const haystack = `${test.title} ${test.file} ${test.error ?? ''} ${test.owner} ${test.fingerprint ?? ''}`.toLowerCase();

        if (!haystack.includes(needle)) {
          return false;
        }
      }

      return true;
    });
  }, [report, statusFilter, projectFilter, ownerFilter, preset, search]);

  const projects = useMemo(
    () => (report ? [...new Set(report.tests.map((test) => test.project))].sort() : []),
    [report],
  );

  const owners = useMemo(
    () => (report ? [...new Set(report.tests.map((test) => test.owner))].sort() : []),
    [report],
  );

  /* ------------------------------------------------------------------ */
  /* Actions                                                             */
  /* ------------------------------------------------------------------ */

  const openAiPrompt = useCallback(() => {
    if (!liveReport) {
      return;
    }

    const prompt = buildAiPrompt(
      liveReport.tests.filter((test) => test.outcome === 'failed' || test.outcome === 'timedOut'),
      liveReport.title,
    );

    if (!prompt) {
      setAiPrompt({
        title: 'AI Fix Prompt',
        prompt: 'There are no failing tests in this run, so there is nothing to triage.',
      });

      return;
    }

    setAiPrompt({ title: 'AI Fix Prompt', prompt });
  }, [liveReport]);

  const copyBrief = useCallback(() => {
    if (!liveReport) {
      return;
    }

    void copyText(renderExecutiveBrief(liveReport, clusters));
  }, [liveReport, clusters]);

  /**
   * Writes the current view — including a live mute — back out as a report.
   *
   * The payload is re-compacted and re-gzipped rather than written verbatim:
   * the export has to boot through the same loader the original did, and a
   * 21MB JSON literal wedged into a document that expects base64 would either
   * fail to parse or produce a file too large to open. Compressing in the
   * browser uses the same streams the loader decompresses with, so the round
   * trip is the one path that cannot disagree with itself.
   */
  const exportCleanHtml = useCallback(async () => {
    if (!liveReport) {
      return;
    }

    const json = serializeForScript(compactReport(liveReport));
    const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());

    let binary = '';

    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }

    const html = document.documentElement.outerHTML.replace(
      /window\.__PLAYWRIGHT_SUMMARY_DATA__\s*=\s*[\s\S]*?;\s*<\/script>/,
      () => `window.__PLAYWRIGHT_SUMMARY_DATA__ = ${JSON.stringify(btoa(binary))};</script>`,
    );

    downloadText('playwright-summary.html', `<!doctype html>\n${html}`, 'text/html;charset=utf-8');
  }, [liveReport]);

  /* ------------------------------------------------------------------ */
  /* Global keyboard shortcuts                                           */
  /* ------------------------------------------------------------------ */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null;
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable === true;

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);

        return;
      }

      if (event.key === 'Escape') {
        setPaletteOpen(false);
        setShortcutsOpen(false);
        setCompareOpen(false);
        setImportOpen(false);
        setAiPrompt(undefined);
        setSidebarOpen(false);
        setQuery({ test: '' });

        return;
      }

      if (typing || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      if (pendingG.current) {
        pendingG.current = false;
        const match = SECTIONS.find((entry) => entry.key === event.key.toLowerCase());

        if (match) {
          event.preventDefault();
          go(match.path);
        }

        return;
      }

      switch (event.key) {
        case 'g':
          pendingG.current = true;
          window.setTimeout(() => {
            pendingG.current = false;
          }, 900);
          break;
        case '/':
          event.preventDefault();
          focusSearch();
          break;
        case '?':
          event.preventDefault();
          setShortcutsOpen((open) => !open);
          break;
        case 'c':
          event.preventDefault();
          setCompareOpen(true);
          break;
        case 'i':
          event.preventDefault();
          setImportOpen(true);
          break;
        case 'e':
          event.preventDefault();
          exportCleanHtml();
          break;
        case 'd':
          event.preventDefault();
          setDensity(density === 'compact' ? 'comfortable' : 'compact');
          break;
        case 'r':
          event.preventDefault();
          setRail(rail === '1' ? '0' : '1');
          break;
        case 't':
          event.preventDefault();
          setTheme(theme === 'light' ? 'dark' : 'light');
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [go, setQuery, focusSearch, density, rail, theme, setDensity, setRail, setTheme, exportCleanHtml]);

  /* ------------------------------------------------------------------ */
  /* Command palette                                                     */
  /* ------------------------------------------------------------------ */

  const commands = useMemo<Command[]>(
    () => [
      ...SECTIONS.map((entry) => ({
        id: `go:${entry.path}`,
        label: `Go to ${entry.label}`,
        hint: `g ${entry.key}`,
        run: () => go(entry.path),
      })),
      {
        id: 'action:palette',
        label: 'Search tests',
        hint: '/',
        run: focusSearch,
      },
      { id: 'action:compare', label: 'Compare runs', hint: 'c', run: () => setCompareOpen(true) },
      { id: 'action:import', label: 'Import Playwright JSON', hint: 'i', run: () => setImportOpen(true) },
      { id: 'action:export', label: 'Export clean HTML', hint: 'e', run: exportCleanHtml },
      { id: 'action:ai', label: 'Open AI Fix Prompt', run: openAiPrompt },
      {
        id: 'view:theme',
        label: theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme',
        hint: 't',
        run: () => setTheme(theme === 'light' ? 'dark' : 'light'),
      },
      {
        id: 'view:density',
        label: density === 'compact' ? 'Use comfortable density' : 'Use compact density',
        hint: 'd',
        run: () => setDensity(density === 'compact' ? 'comfortable' : 'compact'),
      },
      {
        id: 'view:rail',
        label: rail === '1' ? 'Expand the sidebar' : 'Collapse the sidebar to a rail',
        hint: 'r',
        run: () => setRail(rail === '1' ? '0' : '1'),
      },
      {
        id: 'view:brief',
        label: brief === '1' ? 'Show the engineer view' : 'Show the Executive Brief',
        run: () => setBrief(brief === '1' ? '0' : '1'),
      },
      { id: 'view:shortcuts', label: 'Keyboard shortcuts', hint: '?', run: () => setShortcutsOpen(true) },
    ],
    [go, focusSearch, theme, density, rail, brief, setTheme, setDensity, setRail, setBrief, exportCleanHtml, openAiPrompt],
  );

  /* ------------------------------------------------------------------ */
  /* Render                                                              */
  /* ------------------------------------------------------------------ */

  if (!liveReport || !options) {
    return (
      <div className="content" style={{ paddingTop: 64 }}>
        <section className="card">
          <h1 className="t-display" style={{ margin: 0 }}>
            No report data
          </h1>
          <p className="t-body" style={{ margin: '12px 0 0', color: 'var(--text-2)' }}>
            This page was opened without a summary payload. Generate one with the reporter, or import a Playwright
            JSON report.
          </p>
          <div style={{ marginTop: 16 }}>
            <button type="button" className="btn btn-primary" onClick={() => setImportOpen(true)}>
              Import Playwright JSON
            </button>
          </div>
        </section>
        {importOpen ? (
          <ImportModal
            onClose={() => setImportOpen(false)}
            onImport={(next) => {
              setImported(next);
              go('/overview');
            }}
          />
        ) : null}
      </div>
    );
  }

  const activeTest = route.query.test ? findTest(liveReport, route.query.test) : undefined;
  const isBrief = brief === '1';

  return (
    <div className="app">
      {/*
        The first tab stop on the page. Without it a keyboard user has to walk
        the whole sidebar — six nav buttons — before reaching the content they
        actually asked for, on every section change. It targets `main`, which
        carries `tabIndex={-1}` so the focus really lands there rather than on
        the browser's default scroll position.
      */}
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>

      <aside className="sidebar" data-rail={rail} data-open={sidebarOpen ? '1' : '0'} aria-label="Sections">
        <div
          style={{
            height: 56,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '0 16px',
            borderBottom: '1px solid var(--border)',
          }}
        >
          {rail === '1' ? null : (
            <span className="t-card" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {liveReport.title}
            </span>
          )}
        </div>

        <nav style={{ padding: 8, display: 'flex', flexDirection: 'column', gap: 2 }}>
          {SECTIONS.map((entry) => (
            <button
              key={entry.path}
              type="button"
              className="nav-item"
              aria-current={section === entry.path ? 'page' : undefined}
              onClick={() => go(entry.path)}
              title={rail === '1' ? entry.label : undefined}
              data-testid={`nav-${entry.path.slice(1)}`}
            >
              <span aria-hidden="true" style={{ flex: '0 0 20px', textAlign: 'center' }}>
                {entry.icon}
              </span>
              {rail === '1' ? null : <span>{entry.label}</span>}
            </button>
          ))}
        </nav>

        <div style={{ marginTop: 'auto', padding: 12, borderTop: '1px solid var(--border)' }}>
          {rail === '1' ? null : (
            <button type="button" className="btn btn-ghost" onClick={() => setRail('1')} style={{ width: '100%' }}>
              Collapse
            </button>
          )}
        </div>
      </aside>

      <div style={{ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <header className="topbar">
          <button
            type="button"
            className="btn btn-ghost mobile-menu"
            onClick={() => setSidebarOpen((open) => !open)}
            aria-label="Toggle sections"
            aria-expanded={sidebarOpen}
            data-testid="mobile-menu"
          >
            ☰
          </button>

          <span className="t-card" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {liveReport.title}
          </span>

          <div className="topbar-actions" style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center' }}>
            <button type="button" className="btn" onClick={() => setPaletteOpen(true)} data-testid="open-palette">
              Search · ⌘K
            </button>
            <button type="button" className="btn" onClick={() => setShortcutsOpen(true)} aria-label="Keyboard shortcuts">
              ?
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}
              data-testid="toggle-theme"
            >
              {theme === 'light' ? 'Dark' : 'Light'}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setDensity(density === 'compact' ? 'comfortable' : 'compact')}
              data-testid="toggle-density"
            >
              {density === 'compact' ? 'Comfortable' : 'Compact'}
            </button>
            <button type="button" className="btn" onClick={() => setCompareOpen(true)} data-testid="open-compare">
              Compare
            </button>
            <button type="button" className="btn" onClick={() => setImportOpen(true)} data-testid="open-import">
              Import
            </button>
            <button type="button" className="btn" onClick={exportCleanHtml} data-testid="export-html">
              Export HTML
            </button>
          </div>
        </header>

        <div className="runbar" data-testid="runbar">
          <span className="num">Run #{liveReport.context.runNumber}</span>
          {liveReport.context.branch ? <span>· {liveReport.context.branch}</span> : null}
          {liveReport.context.shortCommit ? (
            <CopyButton value={liveReport.context.commit ?? liveReport.context.shortCommit} label={liveReport.context.shortCommit} />
          ) : null}
          {liveReport.context.ci ? <span>· {liveReport.context.ci}</span> : null}
          <span className="num">
            · shard {liveReport.context.shards.index}/{liveReport.context.shards.total}
            {liveReport.context.merged ? ' (merged)' : ''}
          </span>
          <span className="num">· {formatTimestamp(liveReport.context.timestamp)}</span>
          <span className="num">· {formatDuration(liveReport.stats.durationMs)}</span>

          <span
            className={liveReport.verdict.verdict === 'SHIP IT' ? 'chip chip-passed' : 'chip chip-failed'}
            style={{ marginLeft: 'auto' }}
            data-testid="runbar-verdict"
          >
            {liveReport.verdict.verdict}
          </span>
          <span className="chip chip-accent num">
            {formatPassRate1(liveReport.stats.passRate)}
          </span>
        </div>

        <main className="content section-gap" id="main-content" tabIndex={-1} ref={mainRef}>
          {isBrief ? (
            <section className="card">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <h1 className="t-display" style={{ margin: 0 }}>
                  Executive Brief
                </h1>
                <div style={{ display: 'flex', gap: 8 }}>
                  <CopyButton value={renderExecutiveBrief(liveReport, clusters)} label="Copy brief" />
                  <button type="button" className="btn" onClick={() => window.print()}>
                    Print / PDF
                  </button>
                  <button type="button" className="btn" onClick={() => setBrief('0')}>
                    Engineer View
                  </button>
                </div>
              </div>
              <pre
                className="mono t-meta"
                style={{
                  marginTop: 16,
                  background: 'var(--surface-2)',
                  border: '1px solid var(--border)',
                  borderRadius: 12,
                  padding: 16,
                  whiteSpace: 'pre-wrap',
                  maxHeight: 640,
                  overflow: 'auto',
                }}
                data-testid="brief-body"
              >
                {renderExecutiveBrief(liveReport, clusters)}
              </pre>
            </section>
          ) : (
            <>
              {section === '/overview' ? (
                <>
                  <VerdictBanner
                    report={liveReport}
                    clusters={clusters}
                    readinessOpen={readinessOpen}
                    onToggleReadiness={() => setReadinessOpen((open) => !open)}
                    view="engineer"
                    onChangeView={(next) => setBrief(next === 'brief' ? '1' : '0')}
                    onOpenAiPrompt={openAiPrompt}
                    onCopyBrief={copyBrief}
                    onPrint={() => window.print()}
                  />
                  {/* First, because it explains the rest: an interrupted run has
                      a low test count and a global error, and both would
                      otherwise be invisible. */}
                  <RunIntegrityCard report={liveReport} />
                  <FingerprintCards
                    clusters={clusters}
                    onOpenFailures={openFailures}
                    onToggleMute={toggleMute}
                    mutedOverrides={mutedOverrides}
                    onCopyPrompt={(fingerprint) => {
                      const cluster = clusters.find((entry) => entry.fingerprint === fingerprint);

                      return cluster ? clusterPrompt(liveReport, cluster) : '';
                    }}
                  />
                  <HistoryDiffStrip
                    report={liveReport}
                    onFilter={(value) => go('/tests', { preset: value })}
                  />
                  <KpiRow report={liveReport} />
                  <OwnerLoadCard
                    report={liveReport}
                    onFilterOwner={(owner) => go('/tests', { owner })}
                  />
                  <CrossBrowserMatrix report={liveReport} onOpenTest={openTest} />
                  <QuarantineCard report={liveReport} />
                  <EnvironmentStrip report={liveReport} />
                </>
              ) : null}

              {section === '/behaviors' ? (
                <>
                  <SeverityCards
                    report={liveReport}
                    onFilterSeverity={(severity) => go('/tests', { status: 'failed', owner: '', q: severity })}
                  />
                  <EpicTree report={liveReport} ownerFilter={ownerFilter} search={search} />
                  <OwnerLoadCard report={liveReport} onFilterOwner={(owner) => setQuery({ owner })} />
                </>
              ) : null}

              {section === '/tests' ? (
                <TestsView
                  tests={filteredTests}
                  totalCount={liveReport.tests.length}
                  density={density}
                  statusFilter={statusFilter}
                  onStatusFilter={(value) => setQuery({ status: value })}
                  projectFilter={projectFilter}
                  onProjectFilter={(value) => setQuery({ project: value })}
                  ownerFilter={ownerFilter}
                  onOwnerFilter={(value) => setQuery({ owner: value })}
                  preset={preset}
                  onPreset={(value) => setQuery({ preset: value })}
                  search={search}
                  onSearch={(value) => setQuery({ q: value })}
                  groupBy={groupBy}
                  onGroupBy={(value) => setQuery({ group: value })}
                  sortBy={sortBy}
                  onSortBy={(value) => setQuery({ sort: value })}
                  projects={projects}
                  owners={owners}
                  onOpenTest={openTest}
                  savedViews={savedViews}
                  onSaveView={(name) =>
                    setSavedViews([
                      ...savedViews,
                      { name, status: statusFilter, project: projectFilter, owner: ownerFilter, preset, search },
                    ])
                  }
                  onApplyView={(index) => {
                    const view = savedViews[index];

                    if (view) {
                      setQuery({
                        status: view.status,
                        project: view.project,
                        owner: view.owner,
                        preset: view.preset,
                        q: view.search,
                      });
                    }
                  }}
                  onDeleteView={(index) => setSavedViews(savedViews.filter((_, i) => i !== index))}
                  searchInputRef={searchRef}
                />
              ) : null}

              {section === '/failures' ? (
                <>
                  <FailureClusters
                    clusters={clusters}
                    mutedOverrides={mutedOverrides}
                    onToggleMute={toggleMute}
                    onOpenTest={openTest}
                    report={liveReport}
                  />
                  <FlakyTable report={liveReport} onOpenTest={openTest} />
                  <CategoryRules report={liveReport} />
                </>
              ) : null}

              {section === '/shards' ? (
                <>
                  <ShardCards report={liveReport} />
                  <WorkerGantt report={liveReport} onOpenTest={openTest} />
                  <DurationDistribution report={liveReport} />
                  <SlowestSpecs report={liveReport} onOpenTest={openTest} />
                  <ShardMetadata report={liveReport} />
                </>
              ) : null}

              {section === '/markdown' ? (
                <MarkdownView
                  report={liveReport}
                  clusters={clusters}
                  options={options}
                  onChangeOptions={setRenderOptions}
                />
              ) : null}
            </>
          )}
        </main>
      </div>

      <nav className="bottom-bar" aria-label="Sections">
        {SECTIONS.map((entry) => (
          <button
            key={entry.path}
            type="button"
            aria-current={section === entry.path ? 'page' : undefined}
            onClick={() => go(entry.path)}
          >
            <span aria-hidden="true">{entry.icon}</span>
            <span>{entry.label.split(' ')[0]}</span>
          </button>
        ))}
      </nav>

      {activeTest ? (
        <TestDrawer test={activeTest} onClose={() => setQuery({ test: '' })} />
      ) : null}

      {paletteOpen ? <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} /> : null}
      {shortcutsOpen ? <ShortcutsModal onClose={() => setShortcutsOpen(false)} /> : null}
      {compareOpen ? <CompareModal report={liveReport} onClose={() => setCompareOpen(false)} /> : null}
      {importOpen ? (
        <ImportModal
          onClose={() => setImportOpen(false)}
          onImport={(next) => {
            setImported(next);
            setMutedOverrides({});
            setRenderOptions(undefined);
            go('/overview');
          }}
        />
      ) : null}
      {aiPrompt ? (
        <AiPromptModal title={aiPrompt.title} prompt={aiPrompt.prompt} onClose={() => setAiPrompt(undefined)} />
      ) : null}
    </div>
  );
}
