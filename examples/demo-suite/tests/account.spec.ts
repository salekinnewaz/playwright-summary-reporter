import { expect, test } from '@playwright/test';

/**
 * The account epic.
 *
 * A second project (`firefox`) runs this file too, so the Cross-Browser Matrix
 * has a real row to render and the shard merge has more than one project to
 * reconcile.
 */
test.describe('Account', () => {
  test(
    'signs a user in with an email and password',
    {
      tag: ['@epic:Account', '@feature:Authentication', '@story:Sign in', '@severity:critical', '@owner:identity-team'],
    },
    async ({ page }) => {
      await page.setContent(`
        <form id="login">
          <input id="email" value="demo@example.com" />
          <input id="password" type="password" value="hunter2" />
          <p id="welcome">Welcome back</p>
        </form>
      `);

      await test.step('fill the email field', async () => {
        await expect(page.locator('#email')).toHaveValue('demo@example.com');
      });

      await test.step('submit the form', async () => {
        await expect(page.locator('#welcome')).toHaveText('Welcome back');
      });
    },
  );

  test(
    'rejects a password shorter than the minimum length',
    {
      tag: ['@epic:Account', '@feature:Authentication', '@story:Validate a password', '@severity:normal', '@owner:identity-team'],
    },
    async ({ page }) => {
      await page.setContent('<p id="error">Password must be at least 12 characters</p>');

      await expect(page.locator('#error')).toContainText('at least 12 characters');
    },
  );

  test(
    'updates the display name on the profile page',
    {
      tag: ['@epic:Account', '@feature:Profile', '@story:Update the display name', '@severity:minor', '@owner:identity-team'],
    },
    async ({ page }) => {
      await page.setContent('<h2 id="name">Ada Lovelace</h2>');

      await test.step('rename the profile', async () => {
        await page.locator('#name').evaluate((node) => {
          (node as HTMLElement).textContent = 'Ada King';
        });
      });

      await expect(page.locator('#name')).toHaveText('Ada King');
    },
  );

  test(
    'renders the avatar upload control',
    {
      tag: ['@epic:Account', '@feature:Profile', '@story:Upload an avatar', '@severity:trivial', '@owner:identity-team'],
    },
    async ({ page }) => {
      await page.setContent('<input id="avatar" type="file" />');

      await expect(page.locator('#avatar')).toBeVisible();
    },
  );
});
