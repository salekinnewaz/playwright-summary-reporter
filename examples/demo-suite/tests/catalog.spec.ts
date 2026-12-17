import { expect, test } from '@playwright/test';

/**
 * The search & discovery epic.
 *
 * This file carries the deterministic flaky test that makes the rest of the
 * report meaningful.
 *
 * The credential and missing-artifact fixtures used to live here, on passing
 * tests. They live in `checkout.spec.ts` now, on tests that fail: the report
 * does not carry steps, console output, network or attachments for a test that
 * passed or was skipped — that is what keeps a 10,000-test report openable —
 * so a fixture on a passing test is a fixture no reader can ever see.
 */
test.describe('Search', () => {
  test(
    'returns matching products for a keyword query',
    {
      tag: ['@epic:Search', '@feature:Keyword search', '@story:Search by keyword', '@severity:normal', '@owner:search-team'],
    },
    async ({ page }) => {
      await page.setContent(`
        <ul id="results">
          <li class="hit">Blue running shoes</li>
          <li class="hit">Blue trail shoes</li>
        </ul>
      `);

      await test.step('submit the query', async () => {
        await expect(page.locator('#results')).toBeVisible();
      });

      await test.step('every result matches the keyword', async () => {
        const hits = await page.locator('.hit').allTextContents();

        expect(hits).toHaveLength(2);
        expect(hits.every((hit) => hit.toLowerCase().includes('blue'))).toBe(true);
      });
    },
  );

  test(
    'retries a search request that raced the index rebuild',
    {
      tag: ['@epic:Search', '@feature:Keyword search', '@story:Retry a racing request', '@severity:critical', '@owner:search-team'],
    },
    async ({ page }, testInfo) => {
      await page.setContent('<p id="state">ready</p>');

      // Deterministic flakiness: the first attempt always fails and the retry
      // always passes, so the report shows a flaky test with two attempts —
      // no randomness, no clock dependence, same result on every machine.
      await test.step('wait for the index to be rebuilt', async () => {
        await expect(page.locator('#state')).toHaveText('ready');
      });

      if (testInfo.retry === 0 && process.env.DEMO_FIX_ALL !== '1') {
        throw new Error('Index rebuild had not finished after 5000ms');
      }
    },
  );

  test(
    'filters results by price range',
    {
      tag: ['@epic:Search', '@feature:Faceted filtering', '@story:Filter by price', '@severity:normal', '@owner:search-team'],
    },
    async ({ page }) => {
      await page.setContent(`
        <ul id="results">
          <li class="hit" data-price="45">Blue running shoes</li>
          <li class="hit" data-price="190">Blue trail shoes</li>
        </ul>
      `);

      await test.step('apply the price filter', async () => {
        const affordable = await page.locator('.hit[data-price]').evaluateAll((nodes) =>
          nodes
            .map((node) => Number((node as HTMLElement).dataset.price))
            .filter((price) => price <= 100),
        );

        expect(affordable).toEqual([45]);
      });
    },
  );

  test(
    'paginates beyond the first page of results',
    {
      tag: ['@epic:Search', '@feature:Pagination', '@story:Load the next page', '@severity:minor', '@owner:search-team'],
    },
    async ({ page }) => {
      await page.setContent('<div id="page">1</div>');

      await test.step('load page 2', async () => {
        await page.locator('#page').evaluate((node) => {
          (node as HTMLElement).textContent = '2';
        });
      });

      await expect(page.locator('#page')).toHaveText('2');
    },
  );
});
