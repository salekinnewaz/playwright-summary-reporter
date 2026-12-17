# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - 2026-12-15

### Added

- **Single-file offline interactive HTML report** (`htmlOutputFile`). One `.html` that opens over
  `file://` with inline CSS and JS, system font stacks, dark and light themes, and no network
  requests. React, Tailwind and Vite are build-time devDependencies only — the published package
  still has zero runtime dependencies.
- **Release Verdict** (`HOLD RELEASE` / `SHIP IT`) derived from a **Quality Gate** and the unmuted
  failure set, printed as one line to the terminal and rendered at the top of the report.
- **Root-Cause Fingerprints** (`FP-XXXX`) — normalised, FNV-1a-hashed error signatures that collapse
  same-cause failures into one **Failure Cluster** with an execution count.
- **Readiness Score** (0–100, graded `Ready` / `Caution` / `Hold`) with an expandable breakdown of
  every deduction.
- **History Diff** — New / Fixed / Still Failing / Slower / Flakier, from a persistent
  `.playwright-history.json` (`historyFile`) holding the last 20 runs.
- **Quarantine Candidates** — tests flaky in at least 3 of the last 7 runs, with a copy-ready
  `test.fixme(...)` snippet.
- **Owner Load**, **Epic Health** and **severity cards**, all fed by native Playwright taxonomy read
  from tags (`@epic:`, `@feature:`, `@story:`, `@severity:`, `@owner:`, `@issue:`) and annotations.
- **Test Detail Drawer** — retry attempt tabs, a recursive `test.step()` waterfall, an
  Expected-and-Actual diff slider, the source snippet around the failure, redacted Console & Network
  with a **copy-as-cURL** button per row, inlined attachments, and per-test history with a 7-run
  spark.
- **Screenshot lightbox** — every inlined screenshot enlarges into a full-viewport zoom with in /
  out / reset, and Escape closes the lightbox before the drawer underneath it.
- **Visual-diff triple** — Expected / Actual / Diff with a draggable and keyboard-operable slider,
  each chip naming the share of its side that is actually visible at 0 / 25 / 50 / 75 / 100%, and
  one pixel count and ratio rendered identically in the Error tab, the Attachments tab, the cluster
  card and the Markdown.
- **Inline video player** — the steps of the attempt that recorded the video become chapters, with a
  duration readout and a seek that moves the element.
- **Trace panel** — a download under the file's real `.zip` name, the local `show-trace` command,
  and an "Open in Trace Viewer" link when the trace is served over HTTP(S).
- **Virtualised Tests table** — a windowed list that keeps ~23 rows in the DOM, so 10,000 tests
  scroll at 60 fps instead of paginating.
- **Scroll reset** on a section or run change, so a tall page never drops the reader thousands of
  rows from the heading they asked for.
- **Missing-attachment placeholder** — an attachment whose file was gone at collection time keeps
  its recorded path, renders a fixed-aspect "File unavailable" card, and never becomes a 404 link.
- **Interrupted vs never-started tests** — a run that died mid-flight reports the tests Playwright
  planned but never produced a result for, in their own table with a `State` column, and keeps them
  out of the pass-rate denominator.
- **Wall / P95 KPI cell** — the Overview states the run's wall time next to the duration 95% of
  tests finish under, so a slow run caused by *count* is not mistaken for slow tests.
- **Load spread** — the gap between the busiest and idlest shard, computed from test counts rather
  than durations, so a shard that ran three slow tests does not read as unbalanced.
- **Readiness Score and Quality Gate breakdown** — the Overview renders every readiness factor with
  the arithmetic it used and every gate rule with its expectation and actual, behind *Show Readiness
  Score formula*. The factors sum to the score on the chip.
- **Shard arithmetic in the Markdown** — the v3 Markdown carries the same wall time, CPU total,
  speedup and load spread the HTML Shard cards render, from the same functions.
- **Command palette** (`⌘K` / `Ctrl+K`), shortcuts modal (`?`), `g o/b/t/f/s/m` navigation, `?`
  search focus, Saved Views, Compare Runs, Import Playwright JSON, and Export clean HTML.
- **PR sticky comment** (`prCommentFile`) and **Slack Block Kit payload** (`slackPayloadFile`).
- **`playwright-summary-reporter merge` CLI** — folds parallel CI shard fragments into one unified
  HTML and Markdown report, merging history without double-counting shared runs. The input directory
  accepts this reporter's `shard-<n>-of-<m>.json` fragments, **Playwright blob reports** (`*.zip`
  from `--reporter=blob`), or a mix of both. A standalone `playwright-summary-merge` bin points at
  the same entry point.
- **Secret redaction** across stdout, stderr, network URLs, cURL exports, attachment previews,
  imported JSON and AI Fix Prompts, preserving the readable prefix (`sk_test_••••••••`).
- **New options**: `htmlOutputFile`, `html`, `historyFile`, `historyDir`, `historyLimit`,
  `shardOutputDir`, `shardInputDir`, `qualityGate`, `failureCategories`, `knownIssues`, `owners`,
  `prCommentFile`, `slackPayloadFile`, `openHtmlReport`, `maxInlineAttachmentBytes`,
  `maxTotalInlineBytes`, `groupFailuresByError`, `includeShardSummary`, `includeSeveritySummary`,
  `theme`.
- `knownIssues` accepts a **list form** with `pattern`, `issueUrl` and `title`, so a team can
  declare a known issue before its fingerprint exists. A `RegExp` pattern survives a shard merge —
  the fragment carries its `source` and `flags`, and the merge recompiles it.
- `qualityGate` gained `maxFailed`, `maxFlakyRate`, `maxDurationMs` and `failOnBlockerSeverity`.
  `maxFailedTests` is still accepted, and `maxBlockerFailures` is still accepted as the pre-v3
  spelling of `maxBlockerClusters`.
- `examples/demo-suite/` — a real Playwright suite exercising every v3 surface, plus
  `verify-report.mjs`, a headless `file://` verification harness and a `playwright.shard.config.ts`
  that produces two real shards for the merge proof. Excluded from the published tarball.
- `examples/scale-benchmark.mjs` (`npm run bench:scale`) — builds a 10,000-test report and measures
  frame rate, DOM node count, boot time, JS heap and 375px overflow in headless Chromium.

### Changed

- Pass rate, Epic Health, fingerprints, the Quality Gate and the Readiness Score now live in one
  shared metrics module imported by both the Node reporter and the browser viewer, so a number can
  never disagree with itself between the terminal, the Markdown and the HTML.
- Pass rate and its deltas are computed from unrounded floats and rounded once, at render time.
- An imported Playwright JSON is redacted **before** it is classified and fingerprinted, so the same
  run produces the same `FP-XXXX` whether the reporter collected it or the viewer imported it.
- Improved npm SEO metadata: refreshed `description` and expanded `keywords`.

### Fixed

- `mergeHistories` recounted a run every shard inherited from the same history file once per shard;
  merged counters are now recomputed from the unioned test map.
- The shard merge dropped the reporter's custom `failureCategories`, re-fingerprinting visual
  regressions as plain assertions; categories are now recompiled from the fragment.
- **Muting a known issue did not release the verdict.** The blocker count, the regression count,
  the gate and the Readiness Score all honoured the muted set, but the verdict still held on the
  raw `stats.failed`, so a report could claim a passing gate while saying `HOLD RELEASE`. The
  verdict, the gate and the score now derive from the same unmuted remainder — including the
  optional `maxFailedTests` check. A run-level error still holds unconditionally.
- The viewer's live recompute filtered failures as `failed || timedOut` while `stats.failed` also
  counts `interrupted`, so muting a cluster on an interrupted run could have flipped the verdict to
  `SHIP IT`. Both sides now use `isFailureOutcome`.
- A test that began and never ended was counted by Playwright's `computeTestCaseOutcome` but never
  read, so it vanished from the report entirely. It is now a not-run test.
- **A stack trace published the producing machine's layout.** `TestRecord.file`,
  `error.location.file` and the source snippet were relativised at collection time, but the stack
  is one opaque string that nobody decomposes — so `/Users/<someone>/…` survived into the payload
  and into every artifact built from it. Stack traces, step errors, primary error messages and
  run-level `onError` text are now workspace-relative, on both the live path and the blob path. An
  out-of-tree path keeps its absolute form, because no relative form still points at the file.
- **A shard present in both shapes was read twice.** A matrix job that runs Playwright's blob
  reporter *and* this reporter into one directory is an ordinary setup, and `readShardFragments`
  pushed both — so the merged report carried two shard cards for one shard, doubling its share of
  the wall clock, the CPU total and the load spread. Fragments are now deduped by shard index with
  the JSON shape winning, because it is the one written with the reporter's real options.
- **A phantom lane could be drawn for a worker that ran no test.** The timeline is now keyed on
  shard + worker *slot* rather than Playwright's monotonic `workerIndex`, a restarted worker is one
  lane labelled with its process count, and a lane with no test segment is never drawn.
- **The in-report Markdown export omitted the `Pixels` column** that `src/formatter.ts` carries, so
  the fourth surface carrying the pixel count disagreed with the other three. It now renders the
  same string, with the same `(varies)` suffix and the same em-dash fallback.
- **The worker Gantt showed no load spread and no restart label**, so a reader comparing lane count
  against worker count could conclude a restarted run was less parallel than it was.
- **The v3 Markdown carried no shard arithmetic.** The HTML Shard cards render wall time, CPU total,
  speedup and load spread, but neither `src/formatter.ts` nor the in-report Markdown export did — so
  the document a reviewer pastes into a ticket was missing four numbers the report showed. Both
  Markdown surfaces now render the same table from the same `computeShardSpeedup` and
  `computeLoadSpread` the HTML uses.

### Migration

Every v2 option keeps its name, type and default, and the v2 Markdown output is written
byte-for-byte unchanged. Two behavioural differences are worth knowing:

- A run that raised an error outside any test (`onError`) now forces `HOLD RELEASE` regardless of
  the test table. v2 had no verdict.
- A muted known issue now releases the verdict, the gate and the Readiness Score together.

New options are all opt-in and absent by default: `htmlOutputFile`, `html`, `historyFile`,
`historyDir`, `historyLimit`, `qualityGate`, `knownIssues`, `failureCategories`, `owners`,
`prCommentFile`, `slackPayloadFile`, `shardOutputDir`, `shardInputDir`, `openHtmlReport`,
`maxInlineAttachmentBytes`, `maxTotalInlineBytes`, `groupFailuresByError`, `includeShardSummary`,
`includeSeveritySummary`, `theme`.

### Known gaps

- No embedded trace viewer. The hosted Trace Viewer fetches the trace from the browser over CORS, so
  it needs an HTTP(S) URL that a `file://` report does not have. The trace panel downloads under the
  file's real `.zip` name, offers the local `show-trace` command, and states the precondition rather
  than rendering a link that opens a CORS error.

### Tooling

- `npm run lint` (ESLint 9 flat config, `typescript-eslint` recommended) added to
  `prepublishOnly` alongside `typecheck`, `build` and `test`. Still zero runtime dependencies —
  `dependencies` remains `{}`.
- `npm run bench:scale` for the 10,000-test browser benchmark, `npm run test:demo` for the real
  demo suite.

## [Unreleased]

### Added

- `SECURITY.md` with private vulnerability reporting via GitHub Security Advisories.
- `CONTRIBUTING.md` covering fork, install, build, test, and pull-request workflow.

## [2.1.0] - 2026-11-19

### Added

- **GitHub-Flavored Alert Card** at the top of the report — a green `> [!TIP]` for a fully
  passing run, a red `> [!CAUTION]` otherwise, carrying the status, pass rate and the full
  result breakdown.
- **Proportional Unicode health bar** (12 blocks: 🟩 🟥 🟨 ⬜) rendered inline in the alert
  card, with largest-remainder allocation so the segments always sum to the total.
- **KPI summary table** with high-contrast bold numbers for Passed, Failed, Flaky, Skipped,
  Total, Pass Rate and Duration.
- **Native Mermaid pie chart** titled *Test Results Distribution*, rendering only the
  non-zero result categories.
- **Deterministic failure classification** — every failure is categorised as
  `🎯 Assertion`, `⏱️ Timeout`, `🔍 Locator` or `💥 Runtime` and rendered as a badge column
  in the Failed Tests table.
- **Copy-ready re-run command** — a bash block with `npx playwright test <file>:<line>`
  targeting only the failed tests.
- **AI debugging prompt accordion** — a collapsed `<details>` block bundling every failure
  with its location, error message and triage guidelines for Copilot / Claude / Cursor.
- **Relative duration bars** in the Slowest Tests table (10 segments) showing each test's
  duration relative to the slowest.
- **Collapsible sections** via the new `collapsibleDetails` option.

### Changed

- `timedOut` is now a **sub-classification of Failed** rather than a separate bucket, so the
  four result buckets are mutually exclusive and collectively exhaustive. The invariant
  `Total === Passed + Failed + Flaky + Skipped` now holds across every table, the chart and
  the KPI strip. `timedOut` remains available as a sub-count and is surfaced as a timeout
  badge and in the alert card.
- The build now asserts the count invariant and throws a descriptive error rather than
  silently rendering inconsistent totals.

### New Options

- `includeChart` (default `true`) — render the Mermaid pie chart.
- `includeRerunCommand` (default `true`) — render the copy-ready re-run command block.
- `includeAiPrompt` (default `true`) — render the AI debugging prompt accordion.
- `collapsibleDetails` (default `false`) — wrap long sections in `<details>` accordions.

## [2.0.0] - 2026-11-19

### Added

- Zero-dependency Playwright custom reporter that generates a Markdown test summary.
- Summary report with total / passed / failed / flaky / skipped counts, pass rate and total duration.
- Per-project breakdown table for multi-browser projects.
- Failed tests table with truncated, ANSI-stripped error messages.
- Flaky tests table including retry counts.
- Slowest tests table with a configurable limit.
- Automatic appending to the GitHub Actions Job Summary via `GITHUB_STEP_SUMMARY`.
- Configurable options: `outputFile`, `title`, `writeToGitHubSummary`, `showFailedTests`,
  `showFlakyTests`, `showSlowestTests`, `maxErrorLength`, `includeProjectBreakdown`.
- TypeScript declarations shipped with the package (`dist/index.d.ts`).

[2.1.0]: https://github.com/salekinnewaz/playwright-summary-reporter/releases/tag/v2.1.0
[2.0.0]: https://github.com/salekinnewaz/playwright-summary-reporter/releases/tag/v2.0.0
