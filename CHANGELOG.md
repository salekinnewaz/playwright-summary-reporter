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
  Expected-and-Actual diff slider, the source snippet around the failure, redacted Console & Network,
  inlined attachments, and per-test history with a 7-run spark.
- **Command palette** (`⌘K` / `Ctrl+K`), shortcuts modal (`?`), `g o/b/t/f/s/m` navigation, `?`
  search focus, Saved Views, Compare Runs, Import Playwright JSON, and Export clean HTML.
- **PR sticky comment** (`prCommentFile`) and **Slack Block Kit payload** (`slackPayloadFile`).
- **`playwright-summary-merge` CLI** — folds parallel CI shard fragments into one unified HTML and
  Markdown report, merging history without double-counting shared runs.
- **Secret redaction** across stdout, stderr, network URLs, cURL exports, attachment previews and AI
  Fix Prompts, preserving the readable prefix (`sk_test_••••••••`).
- **New options**: `htmlOutputFile`, `historyFile`, `historyLimit`, `shardOutputDir`,
  `shardInputDir`, `qualityGate`, `failureCategories`, `knownIssues`, `owners`, `prCommentFile`,
  `slackPayloadFile`, `openHtmlReport`, `maxInlineAttachmentBytes`, `maxTotalInlineBytes`,
  `groupFailuresByError`, `includeShardSummary`, `includeSeveritySummary`.
- `examples/demo-suite/` — a real Playwright suite exercising every v3 surface, plus
  `verify-report.mjs`, a headless `file://` verification harness. Excluded from the published
  tarball.

### Changed

- Pass rate, Epic Health, fingerprints, the Quality Gate and the Readiness Score now live in one
  shared metrics module imported by both the Node reporter and the browser viewer, so a number can
  never disagree with itself between the terminal, the Markdown and the HTML.
- Pass rate and its deltas are computed from unrounded floats and rounded once, at render time.
- Improved npm SEO metadata: refreshed `description`, expanded `keywords`, and normalised the
  `author` field to a structured object.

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

- The Tests table paginates at 100 rows rather than virtualising; the reporter itself builds a
  10,000-test report in roughly 80 ms.
- No in-report video player with chapters, and no in-report trace viewer — both are downloads.
- Copy-as-cURL has no button yet; the redaction helper exists but nothing calls it.
- Scroll position is not reset when changing section or run.

### Tooling

- `npm run lint` (ESLint 9 flat config, `typescript-eslint` recommended) added to
  `prepublishOnly` alongside `typecheck`, `build` and `test`. Still zero runtime dependencies —
  `dependencies` remains `{}`.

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
