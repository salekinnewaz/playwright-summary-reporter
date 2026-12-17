import { expect, test } from '@playwright/test';

/**
 * The recorded-media test.
 *
 * It lives in its own file because `trace` and `video` are worker-scoped option
 * fixtures: Playwright refuses `test.use({ trace })` inside a describe group
 * ("because it forces a new worker"), so the override has to be top-level in a
 * file — and a top-level override applies to every test in that file. One test
 * per file is therefore the only way to record a trace and a video for a single
 * test without making every other test in the suite pay for artifacts nothing
 * reads.
 */
test.use({ trace: 'on', video: 'on' });

test.describe('gateway latency', () => {
  // A deterministic failure, so a retry cannot change the outcome — it would
  // only record a second video whose chapters are the same steps as the first.
  test.describe.configure({ retries: 0 });

  test(
    'keeps the card form mounted while the gateway responds',
    {
      tag: ['@epic:Checkout', '@feature:Payments', '@story:Gateway latency', '@severity:normal', '@owner:payments-team'],
    },
    async ({ page }, testInfo) => {
      // The test fails on purpose: the report does not carry steps, console
      // output, network or attachments for a test that passed or was skipped,
      // so media on a passing test would be media no reader can ever see.
      await page.setContent('<p id="state">idle</p>');

      await test.step('open the payment form', async () => {
        await expect(page.locator('#state')).toHaveText('idle');
      });

      await test.step('wait for the gateway to settle', async () => {
        await page.waitForTimeout(900);
      });

      await test.step('read the settled state', async () => {
        await expect(page.locator('#state')).toHaveText('idle');
      });

      if (process.env.DEMO_FIX_ALL === '1') {
        return;
      }

      testInfo.annotations.push({ type: 'issue', description: 'PAY-4502' });

      expect('settled').toBe('mounted');
    },
  );
});
