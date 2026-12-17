# playwright-summary-reporter

[![npm version](https://img.shields.io/npm/v/playwright-summary-reporter)](https://www.npmjs.com/package/playwright-summary-reporter)
[![npm downloads](https://img.shields.io/npm/dw/playwright-summary-reporter)](https://www.npmjs.com/package/playwright-summary-reporter)
[![CI status](https://github.com/salekinnewaz/playwright-summary-reporter/actions/workflows/ci.yml/badge.svg)](https://github.com/salekinnewaz/playwright-summary-reporter/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![npm](https://img.shields.io/npm/v/playwright-summary-reporter?logo=npm&logoColor=cb3837)](https://www.npmjs.com/package/playwright-summary-reporter)
[![npm downloads](https://img.shields.io/npm/dm/playwright-summary-reporter?logo=npm&logoColor=cb3837)](https://www.npmjs.com/package/playwright-summary-reporter)
[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](https://opensource.org/licenses/MIT)

A zero-dependency Playwright custom reporter that turns a test run into a **single-file, fully
offline interactive HTML triage console** — plus a Markdown dashboard for the GitHub Actions Job
Summary, a PR comment body, a Slack Block Kit payload, and a persistent run history that tells you
what got worse since last time.

## Key Features

- 🖥️ **Single-file offline HTML report** — one `.html` you can open over `file://`, email, or
  archive. No CDN, no network requests, no external stylesheets. Inline CSS and JS, system font
  stacks, dark and light themes.
- 🚦 **Release Verdict** — `HOLD RELEASE` or `SHIP IT`, derived from a **Quality Gate** and the
  unmuted failure set, printed as a single line to the terminal and rendered at the top of the report.
- 🎯 **Root-Cause Fingerprints** — every failure is normalised (durations, numbers and ids masked)
  and hashed to a stable `FP-XXXX`. Two tests failing for the same reason collapse into **one
  Failure Cluster** with two executions.
- 📈 **Readiness Score** — 0–100 with an expandable breakdown of every deduction, graded
  `Ready` / `Caution` / `Hold`.
- 🕓 **History Diff** — New / Fixed / Still Failing / Slower / Flakier, computed against the
  previous run stored in `.playwright-history.json`.
- 🧪 **Quarantine Candidates** — tests flaky in ≥ 3 of the last 7 runs, with a copy-ready
  `test.fixme(...)` line.
- 👥 **Owner Load** — failures and open clusters per owner, from native Playwright tags.
- 🔍 **Test Detail Drawer** — retry attempt tabs, a `test.step()` waterfall, an Expected-and-Actual
  diff slider, the source snippet around the failure, redacted Console & Network with a copy-as-cURL
  button per row, inlined attachments, and per-test run history with a 7-run spark.
- 🎬 **Attachment surfaces** — a screenshot lightbox with zoom, an Expected / Actual / Diff triple
  with a draggable and keyboard-operable slider, an inline video player whose chapters are the
  recorded attempt's steps, and a trace download plus the two ways to read it.
- ⚡ **Virtualised Tests table** — 10,000 tests scroll at 60 fps with ~23 rows in the DOM.
- ⌘K **Command palette**, `?` shortcuts modal, URL-hash-synced filters, Saved Views, Compare Runs,
  and an Import Playwright JSON flow.
- 🔒 **Secrets auto-redacted** — stdout, stderr, network URLs, cURL exports, attachment previews,
  imported JSON and AI Fix Prompts all mask credentials while keeping the readable prefix
  (`sk_test_••••••••`).
- 🧩 **Parallel shard merging** — a `playwright-summary-reporter merge` CLI folds CI matrix
  fragments, Playwright blob reports, or both into one unified report.
- 📦 **Zero runtime dependencies** — only Node.js built-ins (`fs`, `path`, `os`, `crypto`,
  `child_process`). React, Tailwind and Vite are build-time devDependencies only.
- 🔢 **Mathematically airtight totals** — `Total === Passed + Failed + Flaky + Skipped`, always. A
  timeout is a kind of failure, never a fifth bucket.
- 🚀 Appends to `GITHUB_STEP_SUMMARY` automatically.
- 🧩 Ships TypeScript declarations (`dist/index.d.ts`).

## Installation

```bash
npm install -D playwright-summary-reporter
```

Requires Node.js 18+ and `@playwright/test` `>=1.40.0` (peer dependency).

## Quick Start

```ts
// playwright.config.ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  reporter: [
    ['list'],
    [
      'playwright-summary-reporter',
      {
        title: 'Nightly Regression',
        outputFile: 'playwright-summary.md',
        htmlOutputFile: 'playwright-summary.html',
        historyFile: '.playwright-history.json',
        qualityGate: { maxBlockerClusters: 0, minPassRate: 90 },
      },
    ],
  ],
});
```

Running `npx playwright test` now writes:

| File | What it is |
| --- | --- |
| `playwright-summary.html` | The single-file offline interactive report. |
| `playwright-summary.md` | The Markdown dashboard (also appended to `GITHUB_STEP_SUMMARY`). |
| `playwright-summary.v3.md` | The v3 Markdown summary (verdict, gate, clusters, diff). |
| `.playwright-history.json` | The persistent run history, last 20 runs. |

You can also point Playwright at the compiled file directly:

```ts
reporter: [['./dist/index.js', { outputFile: 'playwright-summary.md' }]]
```

## The HTML Report

Open `playwright-summary.html` directly in a browser. It is one file: no server, no network, no
build step on your machine. Every asset the report needs — styles, scripts, fonts, screenshots,
traces and videos under the inline budget — is embedded.

Six sections, reachable from the sidebar, the mobile bottom bar, or the `g` shortcuts:

| Section | Shortcut | What it answers |
| --- | --- | --- |
| **Overview** | `g o` | Can we ship? Verdict, Quality Gate, Readiness Score, Executive Brief, History Diff. |
| **Behaviors & Severity** | `g b` | Which epic and which severity is hurting? Epic Health, severity cards, Owner Load. |
| **Tests** | `g t` | Everything, filterable. Search, status / severity / owner / epic filters, 7-run sparks, Saved Views. |
| **Failures & Flaky** | `g f` | Why did it break? Failure Clusters with a live **Mute** toggle, a live regex tester for custom categories, quarantine candidates. |
| **Shards & Timeline** | `g s` | Where did the time go? Per-worker Gantt lanes with hatched setup/teardown, per-shard summary, parallel speedup. |
| **Markdown & CI** | `g m` | What do I paste? Rendered summary, raw Markdown, PR sticky comment, Slack Block Kit JSON, config snippets, Quality Gate config, Executive Brief. |

Other controls:

- `⌘K` / `Ctrl+K` — command palette.
- `?` — keyboard shortcuts.
- `/` — focus search.
- Theme toggle (dark default, light available), density toggle, sidebar rail toggle.
- **Export clean HTML** — strip the run data and share the shell.
- **Compare Runs** and **Import Playwright JSON** modals.

URL parameters, useful for bookmarking or embedding:

| Parameter | Effect |
| --- | --- |
| `?theme=dark` / `?theme=light` | Force a theme. |
| `?density=compact` | Compact spacing (14px card padding, 16px section gaps). |
| `?rail=1` | Collapse the sidebar to a 64px icon rail. |
| `?brief=1` | Open straight into the Executive Brief. |

The report is print-styled, so **Print → Save as PDF** from the Overview gives you a clean
Executive Brief.

## Options Reference

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `outputFile` | `string` | `'playwright-summary.md'` | Path of the Markdown file to write. Parent directories are created automatically. |
| `htmlOutputFile` | `string \| false` | `'playwright-summary.html'` | Path of the single-file interactive HTML report. `false` disables it. |
| `historyFile` | `string \| false` | `'.playwright-history.json'` | Persistent run history. `false` disables history, the History Diff, sparks and quarantine. |
| `title` | `string` | `'Playwright Test Summary'` | Heading rendered at the top of the report. |
| `qualityGate` | `object` | `{ maxBlockerClusters: 0, minPassRate: 90 }` | Gate thresholds. See [Quality Gate](#quality-gate) for every key. |
| `failureCategories` | `{ name; match }[]` | `[]` | Extra failure categories matched before the built-in classifier. First match wins. |
| `knownIssues` | `Record<fingerprint, entry> \| entry[]` | `{}` | Mute a fingerprint — or a `pattern` — so it stops blocking the verdict and the gate while staying visible. |
| `owners` | `Record<string, string[]>` | `{}` | Owner fallback: owner name → case-insensitive title substrings. |
| `prCommentFile` | `string` | — | Write the PR sticky-comment body to this path. |
| `slackPayloadFile` | `string` | — | Write the Slack Block Kit JSON payload to this path. |
| `shardOutputDir` | `string` | `PLAYWRIGHT_SUMMARY_SHARD_DIR` | Directory to emit `shard-<current>-of-<total>.json` into. |
| `shardInputDir` | `string` | — | Directory to read previously emitted shard files from. |
| `historyLimit` | `number` | `20` | Number of runs retained in the history file. |
| `openHtmlReport` | `'never' \| 'on-failure' \| 'always'` | `'never'` | Open the HTML report in a browser after the run. |
| `maxInlineAttachmentBytes` | `number` | `2097152` | Per-attachment inline cap. |
| `maxTotalInlineBytes` | `number` | `15728640` | Total inline base64 budget across the whole report. |
| `writeToGitHubSummary` | `boolean` | `true` | Append the report to `GITHUB_STEP_SUMMARY` when the env var is set. |
| `showFailedTests` | `boolean` | `true` | Render the *Failed Tests* table (only when failures exist). |
| `showFlakyTests` | `boolean` | `true` | Render the *Flaky Tests* table (only when flaky tests exist). |
| `showSlowestTests` | `number` | `5` | Number of slowest tests to list. Set to `0` to disable the section. |
| `maxErrorLength` | `number` | `250` | Maximum length of an error message before truncation. |
| `includeProjectBreakdown` | `boolean` | `true` | Render the per-project breakdown table. |
| `includeChart` | `boolean` | `true` | Render the Mermaid *Test Results Distribution* pie chart. |
| `includeRerunCommand` | `boolean` | `true` | Render the copy-ready "re-run only failed tests" command block. |
| `includeAiPrompt` | `boolean` | `true` | Render the collapsible AI debugging prompt accordion. |
| `includeShardSummary` | `boolean` | `true` | Render the per-shard summary. |
| `includeSeveritySummary` | `boolean` | `true` | Render the severity summary. |
| `groupFailuresByError` | `boolean` | `true` | Render the Failure Clusters section. |
| `collapsibleDetails` | `boolean` | `false` | Wrap long sections (e.g. *Slowest Tests*) in `<details>` accordions. |
| `historyDir` | `string` | — | Directory holding `.playwright-history.json`, used when `historyFile` is not set. |
| `theme` | `'dark' \| 'light' \| 'auto'` | `'dark'` | Initial theme of the HTML report. |
| `html` | `object` | — | Object form of the HTML options. Wins over the flat `htmlOutputFile` / `maxInlineAttachmentBytes` / `theme` options. |

### `html` (object form)

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `outputFile` | `string \| false` | `'playwright-summary.html'` | Path of the HTML report. `false` disables it. |
| `embedAttachments` | `boolean` | `true` | Inline attachments as `data:` URLs. `false` links them by relative path instead. |
| `maxEmbedBytes` | `number` | `2097152` | Per-attachment inline cap, in bytes. |
| `theme` | `'dark' \| 'light' \| 'auto'` | `'dark'` | Initial theme. |

```ts
html: { outputFile: 'reports/summary.html', embedAttachments: false, theme: 'auto' }
```

The flat options remain supported and unchanged. Supplying both is not an error — the `html`
object wins, because it is the newer and more specific form.

### Quality Gate

```ts
qualityGate: {
  maxBlockerClusters: 0,        // unmuted blocker root causes allowed — counted by cluster
  minPassRate: 90,              // pass rate floor, in percent
  maxFailed: 5,                 // optional — cap on failed tests (maxFailedTests still accepted)
  maxFlakyTests: 2,             // optional — cap on flaky tests
  maxFlakyRate: 5,              // optional — cap on the flaky rate, in percent
  maxDurationMs: 600_000,       // optional — cap on the run's wall time
  failOnBlockerSeverity: 'critical', // optional — hold on any unmuted root cause at this severity or worse
  failBuildOnBreach: true,      // set process.exitCode = 1 and print the verdict to stderr
}
```

Every threshold is optional except the two that have defaults. A check is only evaluated when its
threshold is set, so adding `maxFlakyRate` never silently turns on `maxFailed`.

`maxBlockerClusters` counts **root causes**, not executions: one fingerprint that broke twenty tests
is one blocker. `maxBlockerFailures` is the pre-v3 spelling of the same threshold and is still
accepted; `maxBlockerClusters` wins when both are set.

With `failBuildOnBreach: true` a breached gate fails the CI job and prints one line:

```text
HOLD RELEASE · Quality Gate FAIL · Readiness Score 2/100 · Pass Rate 71.4%
```

### Custom failure categories

```ts
failureCategories: [{ name: 'Visual Regression', match: /pixels/i }]
```

A custom category is matched against the error message before the built-in classifier, so the
fingerprint stays stable across runs and across shard merges.

### Muting a known issue

The record form is keyed by fingerprint, which is all v2.1.2 supported and still works unchanged:

```ts
knownIssues: {
  'FP-66F3': { issueId: 'PAY-1234', muted: true, owner: 'payments-team' },
}
```

The list form additionally matches on a `pattern`, which is what lets a team declare a known issue
*before* the fingerprint exists — a fingerprint is a hash of the normalised error, so nobody can
predict it:

```ts
knownIssues: [
  {
    pattern: /payment gateway did not respond/i,
    issueId: 'PAY-1234',
    issueUrl: 'https://example.com/issues/1234',
    title: 'Gateway outage',
    muted: true,
    owner: 'payments-team',
  },
]
```

A `fingerprint` wins over a `pattern` when both are given. A `RegExp` survives a shard merge: the
fragment carries its `source` and `flags`, and the merge recompiles it, so pattern matching works
across shards rather than only inside one.

Muting removes a cluster from the blocker count, the new-regression count and the verdict
headline. It deliberately does **not** touch the pass rate or the failure count — the Quality Gate
and the verdict keep telling the truth about a run that still has failing tests. You can also mute
and unmute live in the HTML report to see the Readiness Score recalculate.

## Native Playwright Taxonomy

Taxonomy comes straight from Playwright — no separate mapping file. Both **tags** and
**annotations** are read, and annotations win when both are present.

```ts
test('declines an expired card at the gateway', async ({ page }) => {
  test.info().annotations.push({ type: 'epic', description: 'Checkout' });
  // …or tag the title:
  // 'declines an expired card @epic:Checkout @feature:Payments @story:Decline an expired card
  //  @severity:blocker @owner:payments-team @issue:PAY-1234'
});
```

| Key | Tag | Annotation type | Fallback |
| --- | --- | --- | --- |
| Epic | `@epic:` | `epic` | Top-level suite or directory. |
| Feature | `@feature:` | `feature` | File basename. |
| Story | `@story:` | `story` | The feature. |
| Severity | `@severity:` | `severity` | `normal`. |
| Owner | `@owner:` | `owner` | `unassigned`, or the `owners` option. |
| Issue | `@issue:` | `issue` | — |
| Known issue | — | `known-issue` | — |

Severity vocabulary: `blocker`, `critical`, `normal`, `minor`, `trivial`.

These feed **Epic Health**, the **severity cards**, **Owner Load**, the blocker count in the Quality
Gate and the Readiness Score.

## Metrics, Defined Once

The Node reporter and the browser viewer import the *same* metrics module, so a number can never
disagree with itself between the terminal, the Markdown and the HTML.

```text
executed   = passed + failed + flaky
passRate   = executed > 0 ? (passed / executed) * 100 : 100     // 1 decimal everywhere
delta      = current - previous                                // from unrounded floats
```

A pass rate of `81.25` against a previous `100` renders as `+18.8pp` — the subtraction happens on
the true floats and rounding happens once, at the end. Epic Health uses the same formula.

**Readiness Score** starts at 100 and deducts:

| Factor | Deduction |
| --- | --- |
| Unmuted blocker **root causes** | `-min(40, blockerClusters × 20)` |
| New regression **root causes** | `-min(24, regressionClusters × 8)` |
| Pass-rate gap | `-round((100 - passRate) × 0.8)` |
| Flaky instability | `-min(15, round(flakyRatePct × 1.5))` |

```text
score = max(0, 100
              - min(40, unmutedBlockerClusters × 20)
              - min(24, newRegressionClusters × 8)
              - round((100 - passRate) × 0.8)
              - min(15, round(flakyRatePct × 1.5)))
```

Both cluster terms count **root causes, not executions** — one fingerprint that broke twenty tests is
one deduction, and a muted known issue is excluded from both. The report renders this exact table,
with the arithmetic it used, behind **Show Readiness Score formula** on the Overview, next to every
Quality Gate rule with its expectation and its actual.

Grades: `Ready` (≥ 90), `Caution` (≥ 70), `Hold` (below). A single unmuted blocker root cause caps
the grade at `Hold` no matter how high the score is — a blocker is a release decision, not an
arithmetic one.

**Root-Cause Fingerprints.** The error message is normalised — `\d+ms` → `<N>ms`, numbers →
`<N>`, `#id` → `#<id>`, trimmed — then hashed with a 16-bit FNV-1a over
`` `${category}::${normalized}` `` to produce `FP-XXXX`. Two failures with the same normalised
signature land in the same cluster, no matter which spec or which shard produced them.

**Slower** is flagged only when both bars clear: at least **+20%** against the median of the last 5
runs **and** at least **+1000ms** absolute. **Flakier** appears only when the run has flaky tests
*and* more of them than the previous run — and it is always labelled as a delta, never as a bare
count.

**Quarantine.** A test flaky in ≥ 3 of the last 7 runs is a quarantine candidate. The report hands
you the `test.fixme(...)` line to paste.

**Parallel speedup.** `speedup = totalCpuMs / max(1, wallTimeMs, longestShardMs)`, to two decimals.
The wall time of a merged run is its **longest** shard, never their sum — parallel jobs overlapped.

**Load spread.** `(busiest - idlest) / busiest × 100`, from **test counts** rather than durations:
a shard that ran three slow tests is not unbalanced merely because it took longer. A single shard
reports `0`.

**Interrupted vs never started.** A run that dies mid-flight leaves tests Playwright planned but
never produced a result for. They are counted in `stats.notRun`, listed in their own table, and
kept out of the pass-rate denominator — a run that lost a shard must not read as a smaller clean
one. The two cases are told apart because they need different triage: an `Interrupted` test was
executing when the run died, so re-running it alone usually reproduces the failure, while a test
that `Never started` proves nothing about why the run stopped.

## Parallel CI Shards

Each matrix job writes its own fragment; the merge CLI folds them into one report.

```yaml
jobs:
  test:
    strategy:
      matrix:
        shard: [1, 2]
    steps:
      - run: npx playwright test --shard=${{ matrix.shard }}/2
      - uses: actions/upload-artifact@v4
        with:
          name: shard-${{ matrix.shard }}
          path: .playwright-summary-shards

  report:
    needs: test
    steps:
      - uses: actions/download-artifact@v4
        with: { path: shards, merge-multiple: true }
      - run: npx playwright-summary-reporter merge shards --title "Nightly Regression" --pr pr-comment.md
```

```bash
playwright-summary-reporter merge <input-dir> [options]

  <input-dir> holds the shard fragments this reporter writes
  (shard-<n>-of-<m>.json), Playwright blob reports (*.zip), or both.

  --html <file>      Path of the merged HTML report (default: playwright-summary.html)
  --no-html          Skip the HTML report
  --md <file>        Path of the merged Markdown summary (default: playwright-summary.md)
  --history <path>   History directory, or a .json file (default: .playwright-history.json)
  --no-history       Skip reading and writing history
  --title <text>     Override the report title
  --pr <file>        Write the PR comment body to <file>
  --slack <file>     Write the Slack Block Kit payload to <file>
  --help             Show this message
```

Two bins point at the same entry point, so both of these work:

```bash
npx playwright-summary-reporter merge shards
npx playwright-summary-merge shards
```

The input directory is not picky. It reads this reporter's own `shard-<n>-of-<m>.json` fragments,
**Playwright blob reports** (`*.zip` from `--reporter=blob`), or a mix of both — which means a
matrix job can keep using Playwright's built-in blob reporter and still get a merged v3 report.
Blob attachments are extracted next to the HTML report as `<report-name>-assets/`, so they resolve
as relative links; without an HTML report nothing is extracted and nothing is inlined.

A shard present in **both** shapes is read once. A job that runs the blob reporter and this reporter
together is an ordinary setup, and without the dedupe the merged report would carry two shard cards
for one shard — doubling its share of the wall clock, the CPU total and the load spread. The JSON
fragment wins: it is the one written with the reporter's real options, so its failure categories,
owners and known issues survive the merge, which a blob cannot carry. A superseded blob still costs
the disk its extracted `resources/*` leave behind, and nothing else.

Playwright's blob reporter clears its output directory at the start of a run, so the second shard
of a matrix into a shared directory needs `PWTEST_BLOB_DO_NOT_REMOVE=1` — otherwise it deletes the
first shard's archive before writing its own.

The merged run's wall time is the **longest** shard — parallel jobs overlapped, so summing them
would overstate the run by a factor of the shard count. Merged history counters are recomputed from
the unioned test map, so a run every shard inherited from the same history file is never
double-counted.

## GitHub Actions Integration

The reporter detects `GITHUB_STEP_SUMMARY` automatically, so a normal workflow is enough:

```yaml
name: Playwright Tests

on: [push, pull_request]

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
      - run: npm ci
      - run: npx playwright install --with-deps chromium
      - run: npx playwright test
```

The summary is rendered in the **Job Summary** section of the workflow run, and the Markdown and
HTML files are written to disk as usual. Upload `playwright-summary.html` as an artifact and anyone
can open it offline.

To opt out of the GitHub append, pass `writeToGitHubSummary: false`.

### Keeping history across runs

The History Diff, the 7-run sparks and quarantine all read `.playwright-history.json`. A CI runner
starts from a clean checkout every time, so without a cache the history is always empty and those
three features silently report nothing. Restore and save the file around the test step:

```yaml
      - uses: actions/cache@v4
        with:
          path: .playwright-history.json
          key: playwright-history-${{ github.ref_name }}
          restore-keys: playwright-history-
      - run: npx playwright test
```

A missing or corrupt cache entry is not an error — the reporter starts a fresh history file and the
run completes. The file holds the last `historyLimit` runs (20 by default) and nothing else.

## Sample Rendered Output

A failing run surfaces everything at a glance — red alert card, failure-type badges, the exact
`file:line` to re-run, and a ready-to-paste AI debugging prompt:

<img src="./examples/preview-failed-summary.png" alt="playwright-summary-reporter rendered output for a failing run — red caution alert card, health bar, KPI table, Mermaid pie chart, failed tests table with type badges, re-run command and slowest tests" width="100%">

A fully passing run renders the same dashboard in green:

<img src="./examples/preview-summary.png" alt="playwright-summary-reporter rendered output for a passing run — green tip alert card with health bar, KPI table, Mermaid pie chart, project breakdown and slowest tests" width="100%">

```markdown
## Playwright Test Summary

> [!CAUTION]
>
> ### ❌ FAILED — 60% pass rate
>
> `🟩🟩🟩🟩🟩🟩🟥🟥🟥🟨⬜⬜` &nbsp; **Health Bar**
>
> ✅ **Passed:** 6 &nbsp;•&nbsp; ❌ **Failed:** 3 &nbsp;•&nbsp; ⚠️ **Flaky:** 1 &nbsp;•&nbsp; ⏭️ **Skipped:** 2
>
> 📊 **Total:** 12 &nbsp;•&nbsp; ⏱️ **Duration:** 12.4s
>
> ⏱️ **Timed Out:** 1 (counted within Failed)

| Metric | Value |
| --- | --- |
| ✅ Passed | **6** |
| ❌ Failed | **3** |
| ⚠️ Flaky | **1** |
| ⏭️ Skipped | **2** |
| 📊 Total | **12** |
| 🎯 Pass Rate | **60%** |
| ⏱️ Duration | **12.4s** |

### 📊 Project Breakdown

| Project | Total | Passed | Failed | Flaky | Skipped | Duration |
| --- | --- | --- | --- | --- | --- | --- |
| chromium | 5 | 3 | 2 | 1 | 0 | 6.6s |
| firefox | 4 | 2 | 1 | 0 | 1 | 4.5s |
| webkit | 3 | 2 | 0 | 0 | 1 | 640ms |

### ❌ Failed Tests

| Type | Test | Project | Location | Error |
| --- | --- | --- | --- | --- |
| 🎯 Assertion | authentication › should reject invalid password | firefox | tests/auth/login.spec.ts:24 | Error: expect(received).toBe(expected) |
| ⏱️ Timeout | payment › should validate expired card | chromium | tests/payment/card.spec.ts:55 | Error: Test timeout of 5000ms exceeded. |

#### 🔁 Re-run only failed tests

```bash
npx playwright test tests/auth/login.spec.ts:24 tests/payment/card.spec.ts:55
```

<details>
<summary>🤖 AI Debugging Prompt (click to copy for Copilot / Claude / Cursor)</summary>

```text
You are triaging a failing Playwright test run ("Playwright Test Summary").
...
```

</details>

### ⚠️ Flaky Tests

| Test | Project | Retries | Duration | Location |
| --- | --- | --- | --- | --- |
| cart › should add item to basket | chromium | 1 | 2.4s | tests/cart/add.spec.ts:12 |

### 🐢 Slowest Tests

| Test | Project | Duration | Relative |
| --- | --- | --- | --- |
| authentication › should reject invalid password | firefox | 3.1s | `██████████` |
| cart › should add item to basket | chromium | 2.4s | `████████░░` |

_Generated by [playwright-summary-reporter](https://www.npmjs.com/package/playwright-summary-reporter)_
```

## Demo Suite

`examples/demo-suite/` is a real Playwright suite that exercises every v3 surface: taxonomy tags,
nested `test.step()` waterfalls, a deterministic flaky test, a visual-diff triple with generated
PNGs, a skipped test, two failures sharing one root cause, an attachment whose file is deleted
before the report is written, and a credential printed to stdout that the reporter has to mask. It
runs **two projects** — `chromium` and `firefox` — so the Cross-Browser Matrix and the per-project
breakdown have real data.

```bash
npx playwright test --config examples/demo-suite/playwright.config.ts               # red run
DEMO_FIX_ALL=1 npx playwright test --config examples/demo-suite/playwright.config.ts  # green run

# The merge proof goes through the blob reader, which is the path a team that already
# uploads blob-report/ to CI actually uses.
npx playwright test --config examples/demo-suite/playwright.shard.config.ts --shard=1/2
PWTEST_BLOB_DO_NOT_REMOVE=1 npx playwright test \
  --config examples/demo-suite/playwright.shard.config.ts --shard=2/2
node dist/merge.js examples/demo-suite/.artifacts/shard-proof \
  --html examples/demo-suite/.artifacts/shard-proof/merged.html \
  --md examples/demo-suite/.artifacts/shard-proof/merged.md
```

`node examples/demo-suite/verify-report.mjs [path-to-html]` then walks the report in headless
Chromium over `file://` and asserts, among ~230 checks: zero console errors, zero page errors, zero
failed and zero remote requests; that every rendered number matches the embedded JSON; that the
Readiness Score factors sum to the score on the chip and every Quality Gate rule is drawn with its
expectation and actual; that raw secrets are absent from the DOM and from the AI Fix Prompt; that
the diff slider's Expected / Actual chips name the visible side at 0 / 25 / 50 / 75 / 100%; that one
pixel count is identical in the Error tab, the Attachments tab, the cluster card and the Markdown;
that the lightbox zooms and Escape closes it before the drawer; that the video loads, carries a
chapter per recorded step and seeks; that the trace downloads under a `.zip` name; that the missing
attachment renders a fixed-aspect placeholder instead of a 404 link; that the shard arithmetic
reconciles lane by lane; that the Import Playwright JSON flow rebuilds a report offline and that
markup carried in an imported file renders as text instead of executing; and that no banned
vocabulary leaked into any emitted file.

`npm run bench:scale` is the other half: it builds a 10,000-test report, opens it in headless
Chromium, and asserts the frame rate, the DOM node count, the boot time, the JS heap, and zero
horizontal overflow at 375px in every section.

The demo suite is **excluded from the published tarball**.

## Total Consistency

A timeout is a **kind of failure**, not a separate bucket. The four result buckets are
mutually exclusive and collectively exhaustive, so this invariant always holds — in every
table, in the chart, in the KPI strip, and in the shard timeline:

```text
Total === Passed + Failed + Flaky + Skipped
```

Timeouts are still surfaced: as a `⏱️ Timeout` badge in the Failed Tests table, and as a
`Timed Out` line in the alert card. They are never double-counted.

## What Ships Today

An honest inventory, so nothing in this README reads as a promise the code does not keep.

**Works, verified end-to-end**

- Single-file offline HTML report — zero network requests, zero console errors, opened over
  `file://` and asserted by `examples/demo-suite/verify-report.mjs`.
- Release Verdict, Quality Gate, Readiness Score, root-cause fingerprints, Failure Clusters, the
  live Mute toggle, History Diff, quarantine candidates, Owner Load, Epic Health, severity cards,
  per-shard summary, load spread and parallel speedup. The Readiness Score's factors and every
  Quality Gate rule are rendered with their arithmetic, and the factors sum to the score on the chip.
- A **virtualised Tests table** — 10,000 rows scroll at 60 fps with 23 rows in the DOM.
  `npm run bench:scale` measures it in headless Chromium and asserts the frame rate.
- **Copy-as-cURL** on every network row, quoting the URL and re-masking the credential.
- **Scroll reset** on a section or run change, so a 10,000-row run never lands the reader
  thousands of rows from the heading they asked for.
- **Screenshot lightbox** — every inlined screenshot enlarges, with zoom in / out / reset, and
  Escape closes the lightbox before the drawer underneath it.
- **Visual diff** — Expected / Actual / Diff with a draggable and keyboard-operable slider, each
  chip naming the share of its side that is actually visible, and **one** pixel count and ratio
  rendered identically in the Error tab, the Attachments tab, the cluster card and the Markdown.
- **Inline video player** — the recorded attempt's steps become chapters, with a duration readout and
  a seek that really moves the element.
- **Traces** — a download under the file's real `.zip` name, the local `show-trace` command, and an
  "Open in Trace Viewer" link when the trace is served over HTTP(S).
- The **missing-file placeholder** — an attachment whose file was gone at collection time keeps its
  recorded path, renders a fixed-aspect "File unavailable" card, and never becomes a 404 link.
- **Parallel shard merge** via `playwright-summary-reporter merge`, including unioned history,
  Playwright blob reports as input, one lane per shard + worker slot, and a wall / CPU / speedup /
  load-spread reconciliation that holds exactly.
- Secret redaction on every surface: stdout, stderr, network URLs, cURL exports, attachment
  previews, imported JSON, the AI Fix Prompt and the Markdown.
- The v2 Markdown output, byte-for-byte, alongside the v3 document.

**Present but not yet exercised by a real run**

- Nothing in this list. Every surface above is driven by a real Playwright run in the demo suite and
  asserted by `verify-report.mjs`.

**Not implemented**

- **An embedded trace viewer.** The hosted Trace Viewer fetches the trace from the browser over
  CORS, so it needs an HTTP(S) URL. A report opened from `file://` has none, and the panel says so
  rather than offering a button that opens a tab showing a CORS error. Download and `show-trace`
  always work.

## Migrating from v2

Every v2 option keeps its name, its type and its default. Nothing has to change for an existing
config to keep producing the same Markdown.

| v2 | v3 | Notes |
| --- | --- | --- |
| `outputFile` | `outputFile` | Unchanged. The v2 Markdown is still written, verbatim. |
| — | `htmlOutputFile` | New. Set to `false` to opt out of the HTML report entirely. |
| — | `html.outputFile` | Object form of the above; wins when both are present. |
| `maxInlineAttachmentBytes` | `maxInlineAttachmentBytes` / `html.maxEmbedBytes` | Same default (2 MiB). The object form wins. |
| `showFailedTests`, `showFlakyTests`, `showSlowestTests`, `includeProjectBreakdown`, `includeChart`, `includeRerunCommand`, `includeAiPrompt`, `collapsibleDetails`, `maxErrorLength` | same | Unchanged, same defaults, same effect on the Markdown. |
| — | `qualityGate`, `knownIssues`, `failureCategories`, `owners` | New. Absent by default, so a v2 config behaves exactly as before. |
| — | `historyFile` / `historyDir` | New. Set `historyFile: false` to disable history entirely. |
| `qualityGate.maxFailedTests` | `qualityGate.maxFailed` | Renamed. The old key is still accepted; `maxFailedTests` wins when both are set. |

Two behaviour changes are worth knowing:

- A run that raised an error **outside** any test (`onError`) now forces `HOLD RELEASE` regardless
  of the test table. v2 had no verdict to change.
- The pass rate, the Readiness Score and the verdict are computed from one shared module. A muted
  known issue now releases the verdict and the gate together — v2 had no muting.

## Production Notes

- Console output is ANSI-stripped, redacted and capped at 50 KB (head and tail preserved).
- Attachments are inlined as `data:<mime>;base64,…` while the total stays under
  `maxTotalInlineBytes`; past the budget they degrade to a POSIX relative path plus a size label.
- An attachment whose file was gone at collection time is recorded as `absent`, not dropped: the
  path stays in the report as text, the card renders a fixed-aspect placeholder, and nothing links
  to a file that 404s.
- An attachment outside the report's own directory keeps its absolute path as text. There is no
  relative form a browser can resolve from `file://`, and a link that silently resolves against
  the report directory is worse than no link.
- An imported Playwright JSON is redacted before it is classified and fingerprinted, so the same
  run produces the same `FP-XXXX` whether the reporter collected it or the viewer imported it.
- The runner's layout never reaches the payload. `file`, `error.location.file`, the source snippet
  *and* the stack trace are all workspace-relative, so a report merged across machines names no
  `/Users/<someone>/…`. An out-of-tree path keeps its absolute form — there is no relative form
  that still points at the file.
- A corrupt history file, a missing `git`, or an attachment deleted between the run and the report
  never crash the run — the report degrades and the run completes.
- A report is worth less than the run that produced it. Every output path is best-effort.
- A video attachment Playwright names `video` is really `video.webm`, and a trace named `trace` is
  really `trace.zip`. The download uses the recorded file name, because a `show-trace` handed a file
  that is not a zip refuses to open it.
- A trace is never rendered inline. The hosted Trace Viewer fetches the trace from the browser over
  CORS, so the link only appears for an HTTP(S) trace; otherwise the panel states the precondition.

## Author

**Md Salekin Newaz** — Senior Software QA Engineer, ISTQB®

[![LinkedIn](https://img.shields.io/badge/LinkedIn-0A66C2?logo=linkedin&logoColor=white)](https://www.linkedin.com/in/md-salekin-newaz)
[![GitHub](https://img.shields.io/badge/GitHub-181717?logo=github&logoColor=white)](https://github.com/salekinnewaz)
[![Portfolio](https://img.shields.io/badge/Portfolio-000000?logo=vercel&logoColor=white)](https://salekin-dev.vercel.app)
[![dev.to](https://img.shields.io/badge/dev.to-0A0A0A?logo=devdotto&logoColor=black)](https://dev.to/md_salekin_newaz)

- LinkedIn: [Md Salekin Newaz](https://www.linkedin.com/in/md-salekin-newaz)
- GitHub: [salekinnewaz](https://github.com/salekinnewaz)
- Portfolio: [https://salekin-dev.vercel.app](https://salekin-dev.vercel.app)
- Write-up: [Building a Zero-Dependency Playwright Summary Reporter](https://salekin-dev.vercel.app/blog/zero-dependency-playwright-summary-reporter) — why this reporter has no runtime dependencies, and what that decision cost

## Contributing

Contributions are welcome! Please read [CONTRIBUTING.md](./CONTRIBUTING.md) before opening a pull
request, and see [SECURITY.md](./SECURITY.md) for how to report security issues.

## License

[MIT](./LICENSE) © 2026 Md Salekin Newaz
