import * as fs from 'node:fs';
import * as path from 'node:path';

import { expect, test } from '@playwright/test';

import { expectedImage } from '../fixtures';

/**
 * The checkout epic.
 *
 * Every test here carries native Playwright taxonomy tags, so the report's
 * Behaviors & Severity section is populated from real reporter data rather than
 * from a fixture. `@severity:blocker` + `@owner:payments-team` on the two
 * failures below is what makes the Release Verdict land on HOLD RELEASE.
 *
 * The credential, network and missing-artifact fixtures are attached to the
 * *failing* tests on purpose. The report does not carry steps, console output,
 * network or attachments for a test that passed or was skipped — that is what
 * keeps a 10,000-test report openable — so a fixture hung on a passing test is
 * a fixture no reader can ever see.
 */
test.describe('Checkout', () => {
  test(
    'applies a promo code to the cart total',
    {
      tag: ['@epic:Checkout', '@feature:Promo codes', '@story:Apply a promo code', '@severity:normal', '@owner:checkout-team'],
    },
    async ({ page }) => {
      await page.setContent(`
        <main>
          <h1>Cart</h1>
          <p id="subtotal">$120.00</p>
          <p id="discount">-$20.00</p>
          <p id="total">$100.00</p>
        </main>
      `);

      await test.step('open the cart', async () => {
        await expect(page.locator('h1')).toHaveText('Cart');
      });

      await test.step('read the subtotal', async () => {
        await expect(page.locator('#subtotal')).toHaveText('$120.00');
      });

      await test.step('apply the promo code', async () => {
        await expect(page.locator('#discount')).toHaveText('-$20.00');
      });

      await test.step('verify the discounted total', async () => {
        await expect(page.locator('#total')).toHaveText('$100.00');
      });
    },
  );

  test(
    'keeps the cart total in sync across a page reload',
    {
      tag: ['@epic:Checkout', '@feature:Cart', '@story:Persist the cart', '@severity:minor', '@owner:checkout-team'],
    },
    async ({ page }) => {
      // A data: URL rather than `setContent`, because `page.reload()` has to
      // re-fetch the document — `setContent` leaves the page on about:blank and
      // a reload would wipe the markup out from under the assertion.
      await page.goto('data:text/html,<p id="total">$100.00</p>');

      await test.step('capture the total before the reload', async () => {
        await expect(page.locator('#total')).toHaveText('$100.00');
      });

      await test.step('reload the page', async () => {
        await page.reload();
      });

      await test.step('the total survives the reload', async () => {
        await expect(page.locator('#total')).toHaveText('$100.00');
      });
    },
  );

  test(
    'declines an expired card at the gateway',
    {
      tag: ['@epic:Checkout', '@feature:Payments', '@story:Decline an expired card', '@severity:blocker', '@owner:payments-team'],
    },
    async ({ page }, testInfo) => {
      await page.setContent('<p id="status">declined</p>');

      // `DEMO_FIX_ALL=1` is the demo's "the bug is fixed" switch: Run #2 has to
      // be a clean green run so the History Diff can show Newly Fixed.
      if (process.env.DEMO_FIX_ALL === '1') {
        await expect(page.locator('#status')).toHaveText('declined');

        return;
      }

      testInfo.annotations.push({
        type: 'issue',
        description: 'PAY-4417',
      });

      // The gateway call the assertion below is really about. Printing the
      // credential here is what proves the AI Fix Prompt — which embeds the
      // failing test's stdout — masks secrets too, not just the drawer.
      console.log('gateway charge attempt with key sk_test_51FAKE999SECRET1234567890');
      console.log('authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.sig');
      console.log('GET /search?q=shoes&access_token=abcdef1234567890');

      // A reporter cannot see the wire from outside the browser, so the network
      // log is attached by the test itself and the report renders it. Every URL
      // goes through the redaction sweep before it is written.
      await testInfo.attach('network', {
        contentType: 'application/json',
        body: Buffer.from(
          JSON.stringify([
            {
              method: 'GET',
              url: 'https://api.example.com/v1/search?q=shoes&access_token=abcdef1234567890',
              status: 200,
              durationMs: 42,
            },
            {
              method: 'POST',
              url: 'https://api.example.com/v1/charges?api_key=sk_test_51FAKE999SECRET1234567890',
              status: 201,
              durationMs: 118,
            },
            {
              method: 'GET',
              url: 'https://api.example.com/v1/orders/8812',
              status: 404,
              durationMs: 19,
              failure: 'net::ERR_ABORTED',
            },
          ]),
          'utf8',
        ),
      });

      await test.step('submit the card', async () => {
        await expect(page.locator('#status')).toHaveText('declined');
      });

      // The same root cause as the next test. Both fail with an identical
      // `expect(received).toBe(expected)` signature, so the fingerprint
      // normaliser collapses them into a single FP-XXXX cluster with two
      // executions.
      expect('declined').toBe('authorised');
    },
  );

  test(
    'declines a card over its credit limit',
    {
      tag: ['@epic:Checkout', '@feature:Payments', '@story:Decline a card over limit', '@severity:blocker', '@owner:payments-team'],
    },
    async ({ page }, testInfo) => {
      await page.setContent('<p id="status">declined</p>');

      if (process.env.DEMO_FIX_ALL === '1') {
        await expect(page.locator('#status')).toHaveText('declined');

        return;
      }

      testInfo.annotations.push({
        type: 'issue',
        description: 'PAY-4417',
      });

      // Deliberately the same failing assertion as the test above, so the two
      // blocker failures share one normalised signature and therefore one
      // cluster — two executions, one root cause.
      expect('declined').toBe('authorised');
    },
  );

  /*
   * The artifact-heavy test lives in its own describe because Playwright scopes
   * `retries` to a describe block and a `test(title, details, body)` call
   * accepts no such option. It is a deterministic failure, so a retry cannot
   * change the outcome — it would only double every attachment.
   *
   * The recorded trace and video live in `media.spec.ts` instead: `trace` and
   * `video` are worker-scoped option fixtures, and Playwright refuses
   * `test.use({ trace })` inside a describe group.
   */
  test.describe('visual baseline', () => {
    test.describe.configure({ retries: 0 });

    test(
      'renders the checkout summary without layout shift',
      {
        tag: ['@epic:Checkout', '@feature:Payments', '@story:Visual baseline', '@severity:critical', '@owner:design-system'],
      },
      async ({ page }, testInfo) => {
        // The baseline is written from `fixtures.ts` rather than committed, so
        // the demo suite ships no binaries — and so the comparison below is a
        // *real* `toHaveScreenshot`. Playwright then produces the pixel count,
        // the expected/actual/diff triple and the error message itself, which is
        // the only way the report's one pixel measurement can be proved against
        // the real thing rather than against a string this file made up.
        const baseline = testInfo.snapshotPath('checkout-summary.png', { kind: 'screenshot' });

        fs.mkdirSync(path.dirname(baseline), { recursive: true });
        fs.writeFileSync(baseline, expectedImage());

        // The page renders the same blue as the baseline when the layout is
        // right and a red panel when it is not. `DEMO_FIX_ALL=1` is the "bug is
        // fixed" switch, so Run #2 of the demo is a clean green run.
        //
        // No text, no glyphs, no antialiasing: the two screenshots are flat
        // colours, so every pixel differs and the count is the full 320×200 on
        // both projects. That is what lets the report prove *one* measurement
        // across every surface — a glyph in the frame would render a few pixels
        // differently per engine and the cluster would have to say "varies".
        const broken = process.env.DEMO_FIX_ALL !== '1';

        await page.setContent(`<body style="margin:0;background:#${broken ? 'dc2626' : '1868b7'}"></body>`);

        // A `body` attachment never touches disk in a way the reporter can miss:
        // it stays in Playwright's memory and is handed over as a buffer, so no
        // amount of file deletion can make it unreadable. It is the control.
        await testInfo.attach('retained.png', {
          contentType: 'image/png',
          body: await page.screenshot({ type: 'png' }),
        });

        // A `path` attachment is the shape that actually breaks. Playwright
        // copies the file into the test's own output directory and records *the
        // copy*, so deleting the source is a no-op — the reporter would still
        // find a perfectly readable screenshot and this test would prove
        // nothing.
        //
        // So the copy is what has to go, and `testInfo.attachments` is where the
        // copied path lives. Removing it here reproduces the real failure
        // exactly: an artifact sweep, a `--output` cleanup or a container
        // teardown that empties the directory between the test finishing and
        // the report being written.
        const scratch = path.join(testInfo.outputDir, 'vanished.png');

        fs.mkdirSync(testInfo.outputDir, { recursive: true });
        fs.writeFileSync(scratch, await page.screenshot({ type: 'png' }));

        await testInfo.attach('vanished.png', { contentType: 'image/png', path: scratch });

        const copied = testInfo.attachments.find((attachment) => attachment.name === 'vanished.png')?.path;

        if (!copied) {
          throw new Error('Playwright did not record a copied attachment path');
        }

        fs.rmSync(scratch, { force: true });
        fs.rmSync(copied, { force: true });

        // On a mismatch Playwright attaches `checkout-summary-expected.png`,
        // `-actual.png` and `-diff.png` — the triple the viewer turns into a
        // draggable slider — and fails with its own pixel sentence.
        await expect(page).toHaveScreenshot('checkout-summary.png');
      },
    );
  });

  test.skip(
    'supports Apple Pay as a payment method',
    {
      tag: ['@epic:Checkout', '@feature:Payments', '@story:Apple Pay', '@severity:trivial', '@owner:payments-team'],
    },
    async () => {
      // Skipped on purpose so the report exercises the skipped bucket and the
      // pass-rate denominator that excludes it.
    },
  );
});
