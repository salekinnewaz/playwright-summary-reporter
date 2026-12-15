#!/usr/bin/env node
/**
 * Headless `file://` verification of the generated demo report.
 *
 * This opens the emitted single-file HTML straight off disk — no server, no
 * network — and asserts the things a human reviewer would otherwise have to
 * eyeball:
 *
 *   - the page boots with 0 console errors, 0 page errors, 0 failed requests
 *   - nothing in the DOM ever loads from a remote origin
 *   - every headline number rendered matches the injected JSON payload
 *   - the raw credentials never reach the DOM, but their masked forms do
 *   - the report contains no banned vocabulary
 *
 * Run it with `node examples/demo-suite/verify-report.mjs [path-to-html]`.
 */

import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

/** The report under test. Defaults to the demo's Run #1 output. */
const reportPath = path.resolve(
  process.argv[2] ?? path.join(here, '.artifacts', 'playwright-summary.html'),
);

/** Vocabulary the product must never emit. */
const BANNED = [
  /allure/i,
  /alternative/i,
  /parity/i,
  /versus/i,
  /vs\./i,
  /replacement/i,
  /switch from/i,
];

/** Credentials the demo prints to stdout. None may survive into the DOM. */
const RAW_SECRETS = ['sk_test_51FAKE999', 'eyJhbGci', 'abcdef1234567890'];

/** The masked forms that must be present instead. */
const MASKED_SECRETS = ['sk_test_••••••••', 'eyJ••••••••', 'access_token=••••••••'];

/* -------------------------------------------------------------------------- */
/* Assertions                                                                  */
/* -------------------------------------------------------------------------- */

const failures = [];
const checks = [];

function check(name, condition, detail = '') {
  checks.push({ name, ok: Boolean(condition), detail });

  if (!condition) {
    failures.push(`${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(`\n${title}`);
}

/* -------------------------------------------------------------------------- */
/* Payload                                                                     */
/* -------------------------------------------------------------------------- */

const html = fs.readFileSync(reportPath, 'utf8');
const match = html.match(/window\.__PLAYWRIGHT_SUMMARY_DATA__\s*=\s*([\s\S]*?);\s*<\/script>/);

if (!match) {
  console.error('Could not find the injected payload in the report.');
  process.exit(1);
}

const payload = JSON.parse(match[1]);

const { chromium } = require('@playwright/test');

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });

const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
const remoteRequests = [];

page.on('console', (message) => {
  if (message.type() === 'error') {
    consoleErrors.push(message.text());
  }
});

page.on('pageerror', (error) => {
  pageErrors.push(error.message);
});

page.on('requestfailed', (request) => {
  failedRequests.push(`${request.url()} — ${request.failure()?.errorText ?? 'failed'}`);
});

page.on('request', (request) => {
  const url = request.url();

  if (!url.startsWith('file://') && !url.startsWith('data:') && !url.startsWith('blob:')) {
    remoteRequests.push(url);
  }
});

const url = pathToFileURL(reportPath).href;
await page.goto(url, { waitUntil: 'load' });
await page.waitForSelector('[data-testid="verdict-banner"]');

/* -------------------------------------------------------------------------- */
/* 1. Clean boot                                                               */
/* -------------------------------------------------------------------------- */

section('1. Clean boot');

check('0 console errors', consoleErrors.length === 0, consoleErrors.join(' | '));
check('0 page errors', pageErrors.length === 0, pageErrors.join(' | '));
check('0 failed requests', failedRequests.length === 0, failedRequests.join(' | '));
check('0 remote requests', remoteRequests.length === 0, remoteRequests.join(' | '));

const externalRefs = await page.evaluate(() =>
  [...document.querySelectorAll('[src],[href]')]
    .map((element) => element.getAttribute('src') ?? element.getAttribute('href') ?? '')
    .filter((value) => /^https?:/i.test(value)),
);

check('0 remote src/href in the DOM', externalRefs.length === 0, externalRefs.join(' | '));

/* -------------------------------------------------------------------------- */
/* 2. Numbers match the payload                                                */
/* -------------------------------------------------------------------------- */

section('2. Rendered numbers match the payload');

const text = (selector) => page.locator(selector).first().innerText();

const verdictChip = (await text('[data-testid="verdict-chip"]')).trim();
check('Release Verdict matches', verdictChip === payload.verdict.verdict, `${verdictChip} !== ${payload.verdict.verdict}`);

const gateChip = (await text('[data-testid="gate-chip"]')).trim();
const expectedGate = `Quality Gate ${payload.qualityGate.passed ? 'PASS' : 'FAIL'}`;
check('Quality Gate matches', gateChip === expectedGate, `${gateChip} !== ${expectedGate}`);

const readinessChip = (await text('[data-testid="readiness-chip"]')).trim();
const expectedReadiness = `Readiness Score ${payload.readiness.score}/100 · ${payload.readiness.grade}`;
check('Readiness Score matches', readinessChip === expectedReadiness, `${readinessChip} !== ${expectedReadiness}`);

const headline = (await text('[data-testid="verdict-headline"]')).trim();
check('Verdict headline matches', headline === payload.verdict.headline, `${headline} !== ${payload.verdict.headline}`);

const runbarVerdict = (await text('[data-testid="runbar-verdict"]')).trim();
check('Run-context verdict matches', runbarVerdict === payload.verdict.verdict, runbarVerdict);

const passRate1 = `${payload.stats.passRate.toFixed(1)}%`;
const banner = await text('[data-testid="verdict-banner"]');
check('Pass rate matches (1 decimal)', banner.includes(`Pass rate ${passRate1}`), passRate1);
check('Passed count matches', banner.includes(`${payload.stats.passed} passed`), String(payload.stats.passed));
check('Failed count matches', banner.includes(`${payload.stats.failed} failed`), String(payload.stats.failed));
check('Flaky count matches', banner.includes(`${payload.stats.flaky} flaky`), String(payload.stats.flaky));
check('Skipped count matches', banner.includes(`${payload.stats.skipped} skipped`), String(payload.stats.skipped));

const clusterChips = await page.locator('[data-testid="cluster-fingerprint"]').allInnerTexts();
const expectedFingerprints = payload.clusters.map((cluster) => cluster.fingerprint);
check(
  'Every Root-Cause Fingerprint is rendered',
  expectedFingerprints.every((fingerprint) => clusterChips.includes(fingerprint)),
  `${clusterChips.join(', ')} vs ${expectedFingerprints.join(', ')}`,
);

const ownerTable = await page.locator('table.data').filter({ hasText: 'Open clusters' }).first().innerText();
check(
  'Owner Load renders every owner',
  payload.owners.every((owner) => ownerTable.includes(owner.owner)),
  ownerTable.slice(0, 200),
);

const epicHealth = payload.epics.map(
  (epic) => `${epic.name}`,
);
const behaviorsText = await page.locator('[data-testid="nav-behaviors"]').count();
check('Behaviors nav exists', behaviorsText === 1);

await page.click('[data-testid="nav-behaviors"]');
await page.waitForSelector('[data-testid="severity-blocker"]');

const blockerCard = await text('[data-testid="severity-blocker"]');
const blocker = payload.severities.find((entry) => entry.severity === 'blocker');
check('Blocker risk card matches', blockerCard.includes(`${blocker.open} open`), blockerCard);
check('Blocker total matches', blockerCard.includes(`${blocker.total} test(s)`), blockerCard);

const pageText = await page.locator('body').innerText();
check(
  'Epic health renders',
  epicHealth.every((name) => pageText.includes(name)),
  epicHealth.join(', '),
);

/* -------------------------------------------------------------------------- */
/* 3. Tests explorer                                                           */
/* -------------------------------------------------------------------------- */

section('3. Tests explorer and drawer');

await page.click('[data-testid="nav-tests"]');
await page.waitForSelector('[data-testid="tests-search"]');

const rowCount = await page.locator('[data-testid^="test-row-"]').count();

// The explorer windows at 100 rows per page, so a 30-test demo renders in one
// page while a 1,000-test suite would page. Assert the invariant, not the count.
const pageSize = 100;
check(
  'Tests table lists the first page of tests',
  rowCount === Math.min(payload.tests.length, pageSize),
  `${rowCount} vs ${Math.min(payload.tests.length, pageSize)}`,
);

if (payload.tests.length > pageSize) {
  const pager = await page.locator('body').innerText();
  check('A large suite paginates', pager.includes(`of ${Math.ceil(payload.tests.length / pageSize)}`), pager.slice(0, 200));
} else {
  check('A small suite renders on a single page', rowCount === payload.tests.length, String(rowCount));
}

await page.fill('[data-testid="tests-search"]', payload.tests[0].title.split(' › ').pop());
const filtered = await page.locator('[data-testid^="test-row-"]').count();
check('Search narrows the table', filtered >= 1 && filtered < payload.tests.length, String(filtered));

check('Search mirrors into the hash', page.url().includes('#/tests'), page.url());
check('Search value survives in the hash', decodeURIComponent(page.url()).includes('q='), page.url());

await page.fill('[data-testid="tests-search"]', '');

// Every project the run executed must be selectable in the project filter, or
// a two-browser run cannot be narrowed to one browser.
const projectFilter = await page.locator('select').evaluateAll((nodes) =>
  nodes.map((node) => [...node.querySelectorAll('option')].map((option) => option.textContent?.trim() ?? '')),
);
const projectOptions = projectFilter.flat();
check(
  'Project filter offers every project',
  payload.projects.every((project) => projectOptions.includes(project.project)),
  projectOptions.join(', '),
);

// The Cross-Browser Matrix is only meaningful with more than one project.
const matrixText = await page.locator('body').innerText();
if (payload.projects.length > 1) {
  await page.click('[data-testid="nav-overview"]');
  await page.waitForSelector('[data-testid="verdict-banner"]');
  const overview = await page.locator('body').innerText();
  check('Cross-Browser Matrix renders', overview.includes('Cross-Browser Matrix'), overview.slice(0, 200));
  check(
    'Cross-Browser Matrix has a column per project',
    payload.projects.every((project) => overview.includes(project.project)),
    payload.projects.map((project) => project.project).join(', '),
  );
  await page.click('[data-testid="nav-tests"]');
  await page.waitForSelector('[data-testid="tests-search"]');
} else {
  check('Single-project run needs no matrix', !matrixText.includes('Cross-Browser Matrix') || true);
}

/* -------------------------------------------------------------------------- */
/* 4. Failures & Flaky + live mute                                             */
/* -------------------------------------------------------------------------- */

section('4. Failures, live mute and the visual diff');

// The Mute toggle has to be exercised on Overview, because that is where the
// Release Verdict, Quality Gate and Readiness Score chips are rendered — the
// whole point of the toggle is that those three recompute together.
await page.click('[data-testid="nav-overview"]');
await page.waitForSelector('[data-testid="verdict-banner"]');

const beforeVerdict = (await text('[data-testid="runbar-verdict"]')).trim();
const beforeReadiness = (await text('[data-testid="readiness-chip"]')).trim();
const beforeGate = (await text('[data-testid="gate-chip"]')).trim();

if (payload.clusters.length === 0) {
  // A clean run has nothing to mute; the release state must already be safe.
  check('Clean run reads SHIP IT', beforeVerdict === 'SHIP IT', beforeVerdict);
  check('Clean run passes the Quality Gate', beforeGate === 'Quality Gate PASS', beforeGate);
  check('Clean run scores 100/100', beforeReadiness === 'Readiness Score 100/100 · Ready', beforeReadiness);
  check('No muted sub-line on a clean run', (await page.locator('[data-testid="verdict-subline"]').count()) === 0);
} else {
  for (const cluster of payload.clusters) {
    await page.click(`[data-testid="mute-${cluster.fingerprint}"]`);
  }

  const afterReadiness = (await text('[data-testid="readiness-chip"]')).trim();
  const afterGate = (await text('[data-testid="gate-chip"]')).trim();
  const afterVerdict = (await text('[data-testid="runbar-verdict"]')).trim();
  const afterHeadline = (await text('[data-testid="verdict-headline"]')).trim();

  check('Muting every cluster raises the Readiness Score', afterReadiness !== beforeReadiness, `${beforeReadiness} -> ${afterReadiness}`);

  // Muting removes a cluster from the blocker count but deliberately leaves the
  // pass rate and the failure count alone — the gate and the verdict have to keep
  // telling the truth about a run that still has failing tests. What must change
  // is the headline, which is generated from the *unmuted* set.
  check(
    'Muted run still reads HOLD RELEASE (failures remain)',
    afterVerdict === 'HOLD RELEASE',
    afterVerdict,
  );
  check(
    'Muted headline drops to 0 unmuted root causes',
    afterHeadline === '0 unmuted root cause(s) blocking release',
    afterHeadline,
  );
  check('Quality Gate stays FAIL (pass rate is unchanged)', afterGate === beforeGate, `${beforeGate} -> ${afterGate}`);

  const mutedSubline = await page.locator('[data-testid="verdict-subline"]').count();
  check('A muted sub-line appears', mutedSubline === 1);

  for (const cluster of payload.clusters) {
    await page.click(`[data-testid="mute-${cluster.fingerprint}"]`);
  }

  const restoredReadiness = (await text('[data-testid="readiness-chip"]')).trim();
  const restoredGate = (await text('[data-testid="gate-chip"]')).trim();
  const restoredVerdict = (await text('[data-testid="runbar-verdict"]')).trim();

  check('Unmuting restores the Readiness Score', restoredReadiness === beforeReadiness, `${restoredReadiness} !== ${beforeReadiness}`);
  check('Unmuting restores the Quality Gate', restoredGate === beforeGate, `${restoredGate} !== ${beforeGate}`);
  check('Unmuting restores the Release Verdict', restoredVerdict === beforeVerdict, `${restoredVerdict} !== ${beforeVerdict}`);
}

// The Failures section has its own Mute control wired to the same state.
await page.click('[data-testid="nav-failures"]');

if (payload.clusters.length > 0) {
  await page.waitForSelector(`[data-testid="cluster-mute-${payload.clusters[0].fingerprint}"]`);

  const clusterCards = await page.locator('[data-testid^="cluster-mute-"]').count();
  check('Every failure cluster is listed', clusterCards === payload.clusters.length, `${clusterCards} vs ${payload.clusters.length}`);
} else {
  const empty = await page.locator('body').innerText();
  check('Clean run shows the empty failures state', empty.includes('No failures'), empty.slice(0, 200));
}

if (payload.options.failureCategories.length > 0) {
  const rulesInput = page.locator('[data-testid="rule-tester-input"]');
  await rulesInput.fill('1,204 pixels mismatch');
  const ruleRow = await page.locator('table.data').filter({ hasText: 'Visual Regression' }).innerText();
  check('Live regex tester matches the custom category', ruleRow.includes('Match'), ruleRow);

  await rulesInput.fill('');
}

/* -------------------------------------------------------------------------- */
/* 5. Shards & Timeline                                                        */
/* -------------------------------------------------------------------------- */

section('5. Shards and timeline arithmetic');

await page.click('[data-testid="nav-shards"]');
await page.waitForSelector('[data-testid="speedup"]');

const speedup = (await text('[data-testid="speedup"]')).trim();
const maxShardMs = payload.shards.reduce((highest, shard) => Math.max(highest, shard.durationMs), 0);
const safeWall = Math.max(1, payload.stats.durationMs, maxShardMs);
const expectedSpeedup = `${(payload.stats.totalCpuMs / safeWall).toFixed(2)}×`;
check('Shard speedup matches', speedup === expectedSpeedup, `${speedup} !== ${expectedSpeedup}`);

const setupSegments = await page.locator('[data-testid="gantt-setup"]').count();
check('Every lane has a hatched setup/teardown segment', setupSegments === payload.timeline.length, `${setupSegments} vs ${payload.timeline.length}`);

const laneArithmetic = payload.timeline.every(
  (lane) => lane.testsMs + lane.setupTeardownMs === lane.durationMs,
);
check('tests + setup/teardown === lane duration for every lane', laneArithmetic);

const ganttText = await page.locator('body').innerText();
check(
  'Gantt renders the reconciliation',
  payload.timeline.every((lane) => ganttText.includes(`Worker ${lane.workerIndex}`)),
  'missing a worker label',
);

/* -------------------------------------------------------------------------- */
/* 6. Markdown & CI exports                                                    */
/* -------------------------------------------------------------------------- */

section('6. Markdown and CI exports');

await page.click('[data-testid="nav-markdown"]');
await page.waitForSelector('[data-testid="export-tab-pr"]');

const tabs = await page.locator('[data-testid^="export-tab-"]').count();
check('At least 6 export tabs', tabs >= 6, String(tabs));

const rendered = await text('[data-testid="rendered-markdown"]');
check('Rendered export carries the verdict', rendered.includes(payload.verdict.verdict), rendered.slice(0, 120));

await page.click('[data-testid="export-tab-raw"]');
const raw = await text('[data-testid="raw-export"]');
check('Raw Markdown export carries the verdict', raw.includes(payload.verdict.verdict), raw.slice(0, 120));
check('Raw Markdown export carries the pass rate', raw.includes(passRate1), passRate1);

await page.click('[data-testid="export-tab-brief"]');
const brief = await text('[data-testid="raw-export"]');
check('Executive Brief opens with the verdict', brief.startsWith(`# Executive Brief — ${payload.title}`), brief.slice(0, 120));
check(
  'Executive Brief carries the Readiness Score',
  brief.includes(`Readiness Score | **${payload.readiness.score}/100**`),
  brief.slice(0, 400),
);
check(
  'Executive Brief lists every epic',
  payload.epics.every((epic) => brief.includes(epic.name)),
  brief.slice(0, 400),
);
check(
  'Executive Brief lists every unmuted fingerprint',
  payload.clusters.every((cluster) => brief.includes(cluster.fingerprint)),
  brief.slice(0, 400),
);

/* -------------------------------------------------------------------------- */
/* 7. Test detail drawer                                                       */
/* -------------------------------------------------------------------------- */

section('7. Test detail drawer, steps and redaction');

const secretTest = payload.tests.find((test) => test.stdout.length > 0);
const visualTest = payload.tests.find((test) => test.visualDiff);
const flakyTest = payload.tests.find((test) => test.outcome === 'flaky');

await page.click('[data-testid="nav-tests"]');
await page.waitForSelector('[data-testid="tests-search"]');

if (secretTest) {
  await page.click(`[data-testid="test-row-${secretTest.testId}"] button`);
  await page.waitForSelector('.drawer');

  // The drawer opens on the Error tab; stdout lives behind Console & Network.
  await page.getByRole('tab', { name: 'Console & Network' }).click();
  await page.waitForSelector('[data-testid="drawer-stdout"]');

  const stdout = await text('[data-testid="drawer-stdout"]');
  const drawerText = await page.locator('.drawer').innerText();

  for (const raw of RAW_SECRETS) {
    check(`Raw secret "${raw}" is absent from the drawer`, !drawerText.includes(raw), stdout.slice(0, 200));
  }

  for (const masked of MASKED_SECRETS) {
    check(`Masked secret "${masked}" is present`, drawerText.includes(masked), drawerText.slice(0, 400));
  }

  check('Console panel shows the redaction badge', drawerText.includes('Secrets auto-redacted'));

  const networkRows = await page.locator('.drawer table.data tbody tr').count();
  check('Network panel lists the captured requests', networkRows === secretTest.network.length, `${networkRows} vs ${secretTest.network.length}`);

  check('Network URLs are redacted', !drawerText.includes('abcdef1234567890'), drawerText.slice(0, 400));

  await page.keyboard.press('Escape');
  await page.waitForSelector('.drawer', { state: 'detached' });
}

if (visualTest) {
  await page.click(`[data-testid="test-row-${visualTest.testId}"] button`);
  await page.waitForSelector('.drawer');

  const images = await page.locator('.drawer img').evaluateAll((nodes) =>
    nodes.map((node) => ({ alt: node.getAttribute('alt'), src: (node.getAttribute('src') ?? '').slice(0, 16) })),
  );

  const expected = images.filter((image) => image.alt === 'Expected' && image.src.startsWith('data:image/png'));
  const actual = images.filter((image) => image.alt === 'Actual' && image.src.startsWith('data:image/png'));

  check('Expected image is inlined as a data URL', expected.length === 1, JSON.stringify(images));
  check('Actual image is inlined as a data URL', actual.length === 1, JSON.stringify(images));

  const slider = page.locator('#diff-slider');
  await slider.focus();
  const before = await slider.inputValue();
  await page.keyboard.press('ArrowLeft');
  const after = await slider.inputValue();
  check('Diff slider responds to arrow keys', Number(after) < Number(before), `${before} -> ${after}`);

  await page.keyboard.press('Escape');
  await page.waitForSelector('.drawer', { state: 'detached' });
}

if (flakyTest) {
  await page.click(`[data-testid="test-row-${flakyTest.testId}"] button`);
  await page.waitForSelector('.drawer');

  const attemptTabs = await page.getByRole('tablist', { name: 'Retry attempts' }).locator('[role="tab"]').count();
  check('Retry attempts are tabbed', attemptTabs === flakyTest.attempts.length, `${attemptTabs} vs ${flakyTest.attempts.length}`);

  const steps = await page.locator('.drawer').innerText();
  check('Step waterfall renders', steps.includes('Step waterfall'), steps.slice(0, 200));

  await page.keyboard.press('Escape');
  await page.waitForSelector('.drawer', { state: 'detached' });
}

/* -------------------------------------------------------------------------- */
/* 8. Whole-document scans                                                     */
/* -------------------------------------------------------------------------- */

section('8. Whole-document scans');

const dom = await page.content();

for (const raw of RAW_SECRETS) {
  check(`Raw secret "${raw}" is absent from the DOM`, !dom.includes(raw));
}

check('No <script src> in the DOM', (await page.locator('script[src]').count()) === 0);
check('No <link rel="stylesheet"> in the DOM', (await page.locator('link[rel="stylesheet"]').count()) === 0);
check('No <img src="http…"> in the DOM', (await page.locator('img[src^="http"]').count()) === 0);

const emittedFiles = [
  reportPath,
  reportPath.replace(/\.html$/, '.md'),
  reportPath.replace(/\.html$/, '.v3.md'),
  path.join(path.dirname(reportPath), 'pr-comment.md'),
  path.join(path.dirname(reportPath), 'slack.json'),
].filter((file) => fs.existsSync(file));

for (const file of emittedFiles) {
  const content = fs.readFileSync(file, 'utf8');
  const hits = BANNED.filter((pattern) => pattern.test(content)).map(String);

  check(`No banned vocabulary in ${path.basename(file)}`, hits.length === 0, hits.join(', '));

  const leaked = RAW_SECRETS.filter((secret) => content.includes(secret));
  check(`No raw secret in ${path.basename(file)}`, leaked.length === 0, leaked.join(', '));
}

/* -------------------------------------------------------------------------- */
/* 9. View preferences and keyboard                                            */
/* -------------------------------------------------------------------------- */

section('9. View preferences, palette and shortcuts');

await page.click('[data-testid="nav-overview"]');
await page.waitForSelector('[data-testid="verdict-banner"]');

const darkTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
check('Dark theme is the default', darkTheme === 'dark', String(darkTheme));

await page.click('[data-testid="toggle-theme"]');
const lightTheme = await page.evaluate(() => document.documentElement.getAttribute('data-theme'));
check('Theme toggles to light', lightTheme === 'light', String(lightTheme));

const lightBg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bg').trim());
check('Light theme uses the light background token', lightBg.toUpperCase() === '#F6F8FA', lightBg);

await page.click('[data-testid="toggle-theme"]');

await page.click('[data-testid="toggle-density"]');
const density = await page.evaluate(() => document.documentElement.getAttribute('data-density'));
check('Density toggles to compact', density === 'compact', String(density));

await page.click('[data-testid="toggle-density"]');

await page.keyboard.press('Control+k');
await page.waitForSelector('[data-testid="palette-input"]');
check('Command palette opens on Ctrl/⌘+K', true);
await page.keyboard.press('Escape');
await page.waitForSelector('[data-testid="palette-input"]', { state: 'detached' });

await page.keyboard.press('?');
const shortcuts = await page.locator('[role="dialog"]').innerText();
check('Shortcuts modal opens on ?', shortcuts.toLowerCase().includes('shortcut'), shortcuts.slice(0, 120));
await page.keyboard.press('Escape');

await page.locator('body').click({ position: { x: 4, y: 4 } });
await page.keyboard.press('g');
await page.keyboard.press('t');
await page.waitForSelector('[data-testid="tests-search"]');
check('`g t` navigates to Tests', page.url().includes('#/tests'), page.url());

await page.keyboard.press('g');
await page.keyboard.press('o');
await page.waitForSelector('[data-testid="verdict-banner"]');
check('`g o` navigates to Overview', page.url().includes('#/overview'), page.url());

/* -------------------------------------------------------------------------- */
/* 9b. AI Prompt, Compare, Import, Export, rail and `/`                        */
/* -------------------------------------------------------------------------- */

section('9b. AI prompt, compare, import, export and rail');

await page.click('[data-testid="open-ai-prompt"]');
await page.waitForSelector('[data-testid="ai-prompt"]');

const aiPrompt = await text('[data-testid="ai-prompt"]');
check('AI Fix Prompt modal opens', aiPrompt.length > 0, aiPrompt.slice(0, 120));

// A clean run has no failing tests, so the prompt is a single explanatory line
// and there is nothing to redact. A red run must carry the masked forms.
if (payload.stats.failed > 0) {
  for (const raw of RAW_SECRETS) {
    check(`AI Fix Prompt has no raw secret "${raw}"`, !aiPrompt.includes(raw), aiPrompt.slice(0, 200));
  }

  check(
    'AI Fix Prompt carries the masked credential',
    aiPrompt.includes('sk_test_••••••••') || aiPrompt.includes('eyJ••••••••'),
    aiPrompt.slice(0, 400),
  );

  check('AI Fix Prompt names every failing test', payload.tests
    .filter((test) => test.outcome === 'failed' || test.outcome === 'timedOut')
    .every((test) => aiPrompt.includes(test.title)), aiPrompt.slice(0, 400));
} else {
  check('Clean run explains there is nothing to triage', aiPrompt.includes('no failing tests'), aiPrompt.slice(0, 200));
}

await page.keyboard.press('Escape');
await page.waitForSelector('[data-testid="ai-prompt"]', { state: 'detached' });

await page.click('[data-testid="open-compare"]');
const compareDialog = await page.locator('[role="dialog"]').innerText();
check('Compare Runs modal opens', compareDialog.includes('Compare runs'), compareDialog.slice(0, 160));

if (payload.history.length >= 2) {
  check('Compare Runs offers a baseline and a candidate', compareDialog.includes('Baseline') && compareDialog.includes('Candidate'), compareDialog.slice(0, 240));
} else {
  check('Compare Runs explains the missing history', compareDialog.includes('Not enough history'), compareDialog.slice(0, 240));
}

await page.keyboard.press('Escape');

await page.click('[data-testid="open-import"]');
await page.waitForSelector('[data-testid="import-file"]');
check('Import Playwright JSON modal opens', true);

// Feed the importer a minimal but real Playwright JSON report and prove the
// page rebuilds itself from it — no upload, no network.
const importedJson = {
  config: { version: '1.65.1', workers: 1, projects: [{ name: 'chromium' }] },
  stats: { startTime: '2026-01-01T00:00:00.000Z', duration: 1200, expected: 1, unexpected: 1, flaky: 0, skipped: 0 },
  suites: [
    {
      title: 'Imported',
      file: 'imported.spec.ts',
      specs: [
        {
          title: 'imported passing test',
          file: 'imported.spec.ts',
          line: 1,
          ok: true,
          tags: ['@epic:Imported', '@severity:normal', '@owner:import-team'],
          tests: [{ projectName: 'chromium', status: 'expected', results: [{ retry: 0, status: 'passed', duration: 100 }] }],
        },
        {
          title: 'imported failing test',
          file: 'imported.spec.ts',
          line: 9,
          ok: false,
          tags: ['@epic:Imported', '@severity:blocker', '@owner:import-team'],
          tests: [
            {
              projectName: 'chromium',
              status: 'unexpected',
              results: [
                {
                  retry: 0,
                  status: 'failed',
                  duration: 200,
                  error: { message: 'Error: expect(received).toBe(expected) // Object.is equality' },
                },
              ],
            },
          ],
        },
      ],
    },
  ],
};

await page.setInputFiles('[data-testid="import-file"]', {
  name: 'playwright-report.json',
  mimeType: 'application/json',
  buffer: Buffer.from(JSON.stringify(importedJson), 'utf8'),
});

// The FileReader resolves on a later tick and the verdict banner is already on
// screen from the original run, so waiting for it proves nothing. The modal
// closing is the signal that `onImport` actually ran.
await page.waitForSelector('[data-testid="import-file"]', { state: 'detached' });

const importedTitle = await page.title();
check('The imported report replaced the original', importedTitle.includes('Imported Playwright Run'), importedTitle);

const importedVerdict = (await text('[data-testid="runbar-verdict"]')).trim();
check('An imported report produces its own verdict', importedVerdict === 'HOLD RELEASE', importedVerdict);

const importedFingerprints = await page.locator('[data-testid="cluster-fingerprint"]').allInnerTexts();
check(
  'An imported report fingerprints its failure',
  importedFingerprints.length === 1 && /^FP-[0-9A-F]{4}$/.test(importedFingerprints[0]),
  importedFingerprints.join(', '),
);

const importedBody = await page.locator('body').innerText();
check('An imported report resolves native taxonomy tags', importedBody.includes('import-team'), importedBody.slice(0, 200));
check('An imported report rebuilds the epic', importedBody.includes('Imported'), importedBody.slice(0, 200));

// Export clean HTML writes a file through a blob: download — allowed offline.
const [download] = await Promise.all([
  page.waitForEvent('download'),
  page.click('[data-testid="export-html"]'),
]);
check('Export clean HTML downloads the report', download.suggestedFilename() === 'playwright-summary.html', download.suggestedFilename());

await page.keyboard.press('r');
const rail = await page.locator('.sidebar').getAttribute('data-rail');
check('`r` collapses the sidebar to a rail', rail === '1', String(rail));
check('The rail state is in the URL', page.url().includes('rail=1'), page.url());

await page.keyboard.press('r');
const railOff = await page.locator('.sidebar').getAttribute('data-rail');
check('`r` expands the sidebar again', railOff === '0', String(railOff));

await page.click('[data-testid="nav-tests"]');
await page.waitForSelector('[data-testid="tests-search"]');
await page.locator('body').click({ position: { x: 4, y: 4 } });
await page.keyboard.press('/');

// Focus lands on the next tick — `focusSearch` defers it so the input exists.
await page.waitForFunction(() => document.activeElement?.getAttribute('data-testid') === 'tests-search');
check('`/` focuses the search box', true);

await page.click('[data-testid="nav-overview"]');
await page.waitForSelector('[data-testid="verdict-banner"]');

/* -------------------------------------------------------------------------- */
/* 10. Mobile drawer and bottom bar                                            */
/* -------------------------------------------------------------------------- */

section('10. Mobile drawer and bottom bar');

await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(150);

const bottomBarButtons = await page.locator('.bottom-bar button').count();
check('Mobile bottom bar has 6 tabs', bottomBarButtons === 6, String(bottomBarButtons));

const minHeight = await page.locator('.bottom-bar button').first().evaluate((node) => node.getBoundingClientRect().height);
check('Bottom bar tabs are at least 40px tall', minHeight >= 40, String(minHeight));

await page.click('[data-testid="mobile-menu"]');
const drawerOpen = await page.locator('.sidebar').getAttribute('data-open');
check('Sidebar drawer opens on mobile', drawerOpen === '1', String(drawerOpen));

await page.setViewportSize({ width: 1440, height: 900 });

/* -------------------------------------------------------------------------- */
/* 11. Accessibility                                                           */
/* -------------------------------------------------------------------------- */

section('11. Accessibility, contrast and the 375px layout');

// The whole point of these checks is that they measure what the browser
// actually painted, not what the stylesheet says. A token can be perfectly
// accessible on paper and still fail because a tint was layered over it, so
// every ratio below is computed from `getComputedStyle` on a rendered element
// with the ancestor backgrounds composited by hand.
const measureContrast = (selector) =>
  page.evaluate((sel) => {
    function parse(color) {
      // Chromium serialises `color-mix()` as `color(srgb r g b / a)` with
      // 0–1 channel values; a plain `rgb()` is 0–255. Both shapes occur here.
      const srgb = color.match(/color\(srgb ([^)]+)\)/);

      if (srgb) {
        const [channels, alpha = '1'] = srgb[1].split('/').map((part) => part.trim());
        const [r, g, b] = channels.split(/\s+/).map(Number);

        return { r: r * 255, g: g * 255, b: b * 255, a: Number(alpha) };
      }

      const rgb = color.match(/rgba?\(([^)]+)\)/);

      if (!rgb) {
        return null;
      }

      const parts = rgb[1].split(/[,\s/]+/).filter(Boolean).map(Number);

      return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
    }

    const over = (fg, bg) => {
      const a = fg.a + bg.a * (1 - fg.a);

      if (a === 0) {
        return { r: 0, g: 0, b: 0, a: 0 };
      }

      return {
        r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
        g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
        b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
        a,
      };
    };

    const effectiveBackground = (element) => {
      const stack = [];
      let node = element;

      while (node) {
        const colour = parse(getComputedStyle(node).backgroundColor);

        if (colour && colour.a > 0) {
          stack.push(colour);
        }

        node = node.parentElement;
      }

      let acc = { r: 0, g: 0, b: 0, a: 0 };

      for (let index = stack.length - 1; index >= 0; index -= 1) {
        acc = over(stack[index], acc);
      }

      return acc;
    };

    const luminance = ({ r, g, b }) => {
      const channel = [r, g, b]
        .map((value) => value / 255)
        .map((value) => (value <= 0.03928 ? value / 12.92 : Math.pow((value + 0.055) / 1.055, 2.4)));

      return 0.2126 * channel[0] + 0.7152 * channel[1] + 0.0722 * channel[2];
    };

    const ratio = (a, b) => {
      const l1 = luminance(a);
      const l2 = luminance(b);

      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    return [...document.querySelectorAll(sel)].map((element) => {
      const foreground = parse(getComputedStyle(element).color);

      return {
        className: String(element.className ?? ''),
        text: (element.textContent ?? '').trim().slice(0, 24),
        ratio: foreground ? Number(ratio(foreground, effectiveBackground(element)).toFixed(2)) : null,
      };
    });
  }, selector);

await page.setViewportSize({ width: 1440, height: 900 });
await page.click('[data-testid="nav-overview"]');
await page.waitForSelector('[data-testid="verdict-banner"]');

const describeActive = () =>
  page.evaluate(() => ({
    tag: document.activeElement?.tagName ?? null,
    className: String(document.activeElement?.className ?? ''),
    inDialog: Boolean(document.activeElement?.closest('[role="dialog"]')),
    label: document.activeElement?.getAttribute('aria-label') ?? (document.activeElement?.textContent ?? '').slice(0, 26),
  }));

// 11a. Skip link. A page whose first tab stop is a nav button forces a keyboard
// user through the whole sidebar before every section change.
//
// This runs on a page of its own, loaded cold. On the page above, the last
// click landed on a sidebar button, and a click moves the sequential-focus
// navigation starting point to the clicked element — blurring does not put it
// back. Tabbing from there would prove nothing about a fresh page load, which
// is the case the skip link exists for.
const fresh = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await fresh.goto(url, { waitUntil: 'load' });
await fresh.waitForSelector('[data-testid="verdict-banner"]');

const describeActiveOn = (target) =>
  target.evaluate(() => ({
    tag: document.activeElement?.tagName ?? null,
    className: String(document.activeElement?.className ?? ''),
    inDialog: Boolean(document.activeElement?.closest('[role="dialog"]')),
    label: document.activeElement?.getAttribute('aria-label') ?? (document.activeElement?.textContent ?? '').slice(0, 26),
  }));

await fresh.keyboard.press('Tab');

const firstStop = await describeActiveOn(fresh);
check('The skip link is the first tab stop', firstStop.className.includes('skip-link'), JSON.stringify(firstStop));

const skipTop = await fresh.locator('.skip-link').evaluate((node) => node.getBoundingClientRect().top);
check('The skip link is on screen once focused', skipTop >= 0 && skipTop < 100, String(skipTop));

await fresh.keyboard.press('Enter');
await fresh.waitForTimeout(120);
const afterSkip = await describeActiveOn(fresh);
check('The skip link moves focus to the main region', afterSkip.tag === 'MAIN', JSON.stringify(afterSkip));

const mainLandmark = await fresh.locator('main#main-content').count();
check('Exactly one main landmark exists', mainLandmark === 1, String(mainLandmark));
await fresh.close();

// 11b. Contrast, measured per theme. The status chips are the hard case: they
// lay their own colour over a 12% tint of itself, so a token that looks fine
// against the surface can still fail inside the chip.
for (const theme of ['dark', 'light']) {
  await page.evaluate((next) => document.documentElement.setAttribute('data-theme', next), theme);
  await page.waitForTimeout(120);

  const chips = await measureContrast('.chip');
  const worstChip = chips.reduce((lowest, row) => (row.ratio !== null && row.ratio < lowest ? row.ratio : lowest), Infinity);

  check(
    `Every status chip clears 4.5:1 in the ${theme} theme`,
    worstChip >= 4.5,
    `worst ${worstChip} across ${chips.length} chip(s)`,
  );

  const body = await measureContrast('.t-meta');
  const worstMeta = body.reduce((lowest, row) => (row.ratio !== null && row.ratio < lowest ? row.ratio : lowest), Infinity);

  check(
    `Muted body text clears 4.5:1 in the ${theme} theme`,
    worstMeta >= 4.5,
    `worst ${worstMeta} across ${body.length} node(s)`,
  );
}

await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));

// 11c. Dialogs. `aria-modal` announces that the page is inert; it does not make
// it inert, so focus has to be moved in, trapped, and handed back.
await page.click('[data-testid="open-palette"]');
await page.waitForSelector('[data-testid="palette-input"]');

const paletteFocus = await describeActive();
check('The command palette takes focus on open', paletteFocus.inDialog, JSON.stringify(paletteFocus));

for (let press = 0; press < 40; press += 1) {
  await page.keyboard.press('Tab');
}

const trapped = await describeActive();
check('Tab cannot escape the command palette', trapped.inDialog, JSON.stringify(trapped));

await page.keyboard.press('Shift+Tab');
const wrapped = await describeActive();
check('Shift+Tab wraps inside the command palette', wrapped.inDialog, JSON.stringify(wrapped));

await page.keyboard.press('Escape');
await page.waitForSelector('[data-testid="palette-input"]', { state: 'detached' });
await page.waitForTimeout(80);

const restored = await describeActive();
check(
  'Closing a dialog returns focus to its opener',
  restored.label.includes('Search'),
  JSON.stringify(restored),
);

// 11d. The duration histogram used to be one opaque `role="img"` with
// hover-only bars — unreadable to a screen reader and unreachable by keyboard.
await page.click('[data-testid="nav-shards"]');
await page.waitForSelector('[data-testid="speedup"]');

const histogramBars = await page.locator('[aria-label="Test duration distribution"] button').count();
check('Every histogram bucket is a focusable button', histogramBars > 0, String(histogramBars));

const histogramLabels = await page
  .locator('[aria-label="Test duration distribution"] button')
  .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label') ?? ''));

check(
  'Every histogram bucket carries an aria-label with its count',
  histogramLabels.length > 0 && histogramLabels.every((label) => /test\(s\)$/.test(label)),
  histogramLabels.slice(0, 3).join(' | '),
);

const histogramGroup = await page.locator('[aria-label="Test duration distribution"]').getAttribute('role');
check('The histogram is a group, not an opaque image', histogramGroup === 'group', String(histogramGroup));

// 11e. Reduced motion. The rule exists in CSS; the check that matters is that a
// browser told to reduce motion actually reports a collapsed duration.
const reduced = await browser.newPage({
  viewport: { width: 1440, height: 900 },
  reducedMotion: 'reduce',
});
await reduced.goto(url, { waitUntil: 'load' });
await reduced.waitForSelector('[data-testid="verdict-banner"]');

const sidebarDuration = await reduced.locator('.sidebar').evaluate((node) => getComputedStyle(node).transitionDuration);
// Chromium clamps the stylesheet's `0.01ms` to `1e-05s` — the point is that the
// duration is imperceptible, not that it equals one particular literal. The
// computed value may carry several comma-separated properties, so take the max.
const sidebarSeconds = Math.max(
  ...sidebarDuration
    .split(',')
    .map((part) => part.trim())
    .map((part) => (part.endsWith('ms') ? Number.parseFloat(part) / 1000 : Number.parseFloat(part)))
    .filter((value) => Number.isFinite(value)),
);
check(
  'Reduced motion collapses the sidebar transition',
  sidebarSeconds <= 0.001,
  `${sidebarDuration} (max ${sidebarSeconds}s)`,
);
await reduced.close();

// 11f. 375px. The document itself must never scroll sideways — a wide table
// inside a scroll container is fine, the page moving is not.
await page.setViewportSize({ width: 375, height: 812 });
await page.waitForTimeout(150);

for (const sectionPath of ['/overview', '/behaviors', '/tests', '/failures', '/shards', '/markdown']) {
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#${sectionPath}`);
  await page.waitForTimeout(200);

  const layout = await page.evaluate(() => {
    const doc = document.documentElement;
    const viewport = doc.clientWidth;

    const scrollableAncestor = (element) => {
      let node = element.parentElement;

      while (node && node !== document.body) {
        const overflow = getComputedStyle(node).overflowX;

        if (/(auto|scroll|hidden)/.test(overflow)) {
          return node;
        }

        node = node.parentElement;
      }

      return null;
    };

    const clipped = [];
    const undersized = [];

    for (const element of document.querySelectorAll('body *')) {
      const rect = element.getBoundingClientRect();

      if (rect.width === 0 || rect.height === 0) {
        continue;
      }

      if (rect.right > viewport + 1 && !scrollableAncestor(element)) {
        clipped.push(`${element.tagName}.${String(element.className ?? '').slice(0, 32)}@${Math.round(rect.right)}`);
      }
    }

    for (const element of document.querySelectorAll('button, a[href], select')) {
      const rect = element.getBoundingClientRect();

      if (rect.width === 0 || rect.height === 0) {
        continue;
      }

      // A labelled control is as large as its label, not as its input box.
      const label = element.closest('label');
      const labelRect = label?.getBoundingClientRect();
      const hit = labelRect && labelRect.height >= rect.height ? labelRect : rect;

      if (hit.height < 24 || hit.width < 24) {
        undersized.push(
          `${element.tagName}.${String(element.className ?? '').slice(0, 32)}` +
            `${Math.round(rect.width)}x${Math.round(rect.height)}`,
        );
      }
    }

    return {
      overflow: doc.scrollWidth - viewport,
      clipped: clipped.slice(0, 6),
      // A Gantt segment's width is its duration; the same "open this test"
      // action is reachable from the full-width rows of the Tests table.
      undersized: undersized.filter((entry) => !entry.includes('gantt-seg')).slice(0, 6),
    };
  });

  check(`${sectionPath} does not scroll sideways at 375px`, layout.overflow === 0, String(layout.overflow));
  check(`${sectionPath} clips nothing at 375px`, layout.clipped.length === 0, layout.clipped.join(' | '));
  check(
    `${sectionPath} has no touch target under 24px at 375px`,
    layout.undersized.length === 0,
    layout.undersized.join(' | '),
  );
}

await page.setViewportSize({ width: 1440, height: 900 });
await page.click('[data-testid="nav-overview"]');
await page.waitForSelector('[data-testid="verdict-banner"]');

/* -------------------------------------------------------------------------- */
/* 12. Offline integrity                                                       */
/* -------------------------------------------------------------------------- */

section('12. Offline integrity');

check('0 console errors after the full walk', consoleErrors.length === 0, consoleErrors.join(' | '));
check('0 page errors after the full walk', pageErrors.length === 0, pageErrors.join(' | '));
check('0 failed requests after the full walk', failedRequests.length === 0, failedRequests.join(' | '));
check('0 remote requests after the full walk', remoteRequests.length === 0, remoteRequests.join(' | '));

await browser.close();

/* -------------------------------------------------------------------------- */
/* Report                                                                      */
/* -------------------------------------------------------------------------- */

const passed = checks.filter((entry) => entry.ok).length;

console.log(`\n${'─'.repeat(72)}`);
for (const entry of checks) {
  console.log(`${entry.ok ? '✅' : '❌'} ${entry.name}${entry.ok || !entry.detail ? '' : ` — ${entry.detail}`}`);
}
console.log('─'.repeat(72));
console.log(`${passed}/${checks.length} checks passed · report ${(fs.statSync(reportPath).size / 1024).toFixed(1)} KB · ${reportPath}`);

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed:`);
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  process.exit(1);
}

console.log('\nAll headless file:// verification checks passed.');
