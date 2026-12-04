/**
 * Social posts end to end (RFC 0041 item 9): Dina writes a post on screen, sends it to the test network's page,
 * and its line says it was posted, with where it is.
 */
import { expect, type Page, test } from '@playwright/test';

const PASSWORD = 'correct horse battery';

async function signIn(page: Page, login: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Login').fill(login);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Apps' })).toBeVisible();
}

test('a social post written on screen and posted now: its line says posted', async ({ page }) => {
  await signIn(page, 'dina');
  await page.goto('/campaigns/a/marketing.action_social_posts/new');
  await page.getByRole('textbox', { name: 'Post', exact: true }).fill('E2E opening');
  await page.getByRole('textbox', { name: 'Text', exact: true }).fill('We open on Friday.');
  await page.getByRole('combobox', { name: 'Post to' }).click();
  await page.getByRole('option', { name: 'E2E page' }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/marketing\.action_social_posts\/\d+$/);
  await page.getByRole('button', { name: 'Post now', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Yes' }).click();
  await expect(page.getByRole('button', { name: /^State: Sent/ })).toBeVisible();
  // The worker asks the network within seconds.
  await expect
    .poll(
      async () => {
        await page.reload();
        return page.getByRole('cell', { name: 'Posted', exact: true }).count();
      },
      { timeout: 30_000, intervals: [2_000] },
    )
    .toBe(1);
  await expect(page.getByText(/social\.test\/e2e-page\/posts\//).first()).toBeVisible();
});
