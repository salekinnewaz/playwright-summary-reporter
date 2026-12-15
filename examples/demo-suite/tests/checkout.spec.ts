import { expect, test } from '@playwright/test';

import { actualImage, diffImage, expectedImage } from '../fixtures';

/**
 * The checkout epic.
 *
 * Every test here carries native Playwright taxonomy tags, so the report's
 * Behaviors & Severity section is populated from real reporter data rather than
 * from a fixture. `@severity:blocker` + `@owner:payments-team` on the two
 * failures below is what makes the Release Verdict land on HOLD RELEASE.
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

  test(
    'renders the checkout summary without layout shift',
    {
      tag: ['@epic:Checkout', '@feature:Payments', '@story:Visual baseline', '@severity:critical', '@owner:design-system'],
    },
    async ({ page }, testInfo) => {
      await page.setContent('<div id="summary">Checkout summary</div>');

      await testInfo.attach('expected.png', {
        contentType: 'image/png',
        body: expectedImage(),
      });

      await testInfo.attach('actual.png', {
        contentType: 'image/png',
        body: actualImage(),
      });

      await testInfo.attach('diff.png', {
        contentType: 'image/png',
        body: diffImage(),
      });

      // The three images above are the expected/actual/diff triple the viewer
      // turns into a draggable slider. With DEMO_FIX_ALL=1 the visual matches
      // and the test passes; otherwise it fails on a pixel mismatch the
      // attachments make inspectable.
      if (process.env.DEMO_FIX_ALL === '1') {
        await expect(page.locator('#summary')).toHaveText('Checkout summary');

        return;
      }

      expect('1,204 pixels').toBe('1,188 pixels');
    },
  );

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
