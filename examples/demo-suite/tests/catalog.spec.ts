import { expect, test } from '@playwright/test';

/**
 * The search & discovery epic.
 *
 * This file carries the two behaviours that make the rest of the report
 * meaningful: a deterministic flaky test, and a test that prints a credential
 * to stdout so the redaction can be proven rather than asserted.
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
    'exposes a pre-signed search endpoint to the browser',
    {
      tag: ['@epic:Search', '@feature:Keyword search', '@story:Pre-signed requests', '@severity:normal', '@owner:platform-team'],
    },
    async ({ page }, testInfo) => {
      await page.setContent('<p id="state">ready</p>');

      // These are fake credentials with the shape of real ones. The reporter
      // must mask them everywhere — stdout, the AI Fix Prompt, the exported
      // HTML — while keeping the readable prefix so a reviewer can tell which
      // key leaked.
      console.log('charging with key sk_test_51FAKE999SECRET1234567890');
      console.log('authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjMifQ.sig');
      console.log('GET /search?q=shoes&access_token=abcdef1234567890');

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

      await expect(page.locator('#state')).toHaveText('ready');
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
