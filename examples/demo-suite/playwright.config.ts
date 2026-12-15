import * as path from 'path';

import { defineConfig } from '@playwright/test';

/**
 * The demo suite.
 *
 * It exists to exercise every v3 surface against real Playwright data: native
 * taxonomy tags, nested `test.step()` waterfalls, a deterministic flaky test,
 * a visual-diff triple, a skipped test, a same-root-cause failure cluster, and
 * a credential printed to stdout that the reporter has to mask.
 *
 * Run it three times to see the whole report:
 *
 * ```bash
 * npx playwright test --config examples/demo-suite/playwright.config.ts
 * DEMO_FIX_ALL=1 npx playwright test --config examples/demo-suite/playwright.config.ts
 * npx playwright test --config examples/demo-suite/playwright.config.ts --shard=1/2
 * ```
 */
export default defineConfig({
  testDir: path.join(__dirname, 'tests'),
  outputDir: path.join(__dirname, '.artifacts', 'test-results'),
  fullyParallel: true,
  workers: 2,
  // One retry is what turns the deterministic first-attempt failure into a
  // flaky test rather than a hard failure.
  retries: 1,
  timeout: 30_000,
  reporter: [
    ['list'],
    [
      path.resolve(__dirname, '../../dist/index.js'),
      {
        title: 'Demo Storefront Regression',
        outputFile: path.join(__dirname, '.artifacts', 'playwright-summary.md'),
        htmlOutputFile: path.join(__dirname, '.artifacts', 'playwright-summary.html'),
        historyFile: path.join(__dirname, '.artifacts', '.playwright-history.json'),
        shardOutputDir: path.join(__dirname, '.artifacts', 'shards'),
        prCommentFile: path.join(__dirname, '.artifacts', 'pr-comment.md'),
        slackPayloadFile: path.join(__dirname, '.artifacts', 'slack.json'),
        qualityGate: {
          maxBlockerFailures: 0,
          minPassRate: 90,
          maxFlakyTests: 2,
          failBuildOnBreach: false,
        },
        failureCategories: [{ name: 'Visual Regression', match: /pixels/i }],
        owners: {
          'payments-team': ['declines a card'],
        },
      },
    ],
  ],
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
    {
      name: 'firefox',
      use: { browserName: 'firefox' },
    },
  ],
  use: {
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
});
