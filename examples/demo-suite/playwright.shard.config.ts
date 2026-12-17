import * as path from 'path';

import { defineConfig } from '@playwright/test';

/**
 * The shard-proof run.
 *
 * The demo suite itself runs unsharded, so the merge has nothing to prove. This
 * config runs the *same* tests split across CI-style shards and emits a
 * Playwright **blob report** per shard instead of the reporter's own fragment —
 * the merge proof has to go through the blob reader, which is the path a team
 * that already uploads `blob-report/` to CI actually uses.
 *
 * `PLAYWRIGHT_SUMMARY_SHARD_DIR` is what the reporter reads, and the blob
 * reporter is configured with `PLAYWRIGHT_BLOB_OUTPUT_DIR` — both point at the
 * same directory, so one `playwright-summary-merge` consumes whichever shape a
 * job happened to produce.
 *
 * ```bash
 * npx playwright test --config examples/demo-suite/playwright.shard.config.ts --shard=1/2
 * npx playwright test --config examples/demo-suite/playwright.shard.config.ts --shard=2/2
 * node dist/merge.js examples/demo-suite/.artifacts/shard-proof \
 *   --html examples/demo-suite/.artifacts/shard-proof/merged.html \
 *   --md examples/demo-suite/.artifacts/shard-proof/merged.md
 * ```
 */
export default defineConfig({
  testDir: path.join(__dirname, 'tests'),
  outputDir: path.join(__dirname, '.artifacts', 'shard-test-results'),
  fullyParallel: true,
  workers: 2,
  retries: 1,
  timeout: 30_000,
  snapshotDir: path.join(__dirname, '.artifacts', 'snapshots'),
  reporter: [
    ['list'],
    ['blob', { outputDir: path.join(__dirname, '.artifacts', 'shard-proof') }],
    [
      path.resolve(__dirname, '../../dist/index.js'),
      {
        title: 'Demo Storefront Regression',
        outputFile: path.join(__dirname, '.artifacts', 'shard-proof', 'playwright-summary.md'),
        // No HTML here on purpose: the merged report is the one under proof, and
        // a per-shard HTML file sitting in the working directory would be a
        // second artifact nobody asked for.
        htmlOutputFile: false,
        shardOutputDir: path.join(__dirname, '.artifacts', 'shard-proof'),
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
    viewport: { width: 320, height: 200 },
  },
});
