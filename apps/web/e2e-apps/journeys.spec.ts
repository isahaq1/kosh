/**
 * Journeys end to end (RFC 0041 item 9): Dina starts a drafted welcome journey; the list's reader enters within
 * seconds, is welcomed and waits a day — every move on their record.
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

test('a journey started: the reader enters, is welcomed and waits', async ({ page }) => {
  await signIn(page, 'dina');
  await page.goto('/campaigns/a/marketing.action_journeys');
  await page.getByRole('row').filter({ hasText: 'E2E welcome' }).getByText('E2E welcome').click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Yes' }).click();
  await expect(page.getByRole('button', { name: /^State: Running/ })).toBeVisible();

  // The server moves journeys on by itself: the reader is in it within seconds.
  await expect
    .poll(
      async () => {
        await page.goto('/campaigns/a/marketing.action_journey_participants');
        return page.getByRole('row').filter({ hasText: 'journey.reader@example.test' }).count();
      },
      { timeout: 30_000, intervals: [2_000] },
    )
    .toBe(1);
  const row = page.getByRole('row').filter({ hasText: 'journey.reader@example.test' });
  await expect(row).toContainText('In the journey');
  await row.getByText('journey.reader@example.test').click();
  await expect(page.getByText('Sent “Welcome”.')).toBeVisible();
  await expect(page.getByText(/^Waits until /)).toBeVisible();
});

test('a journey previewed on the past: who would have entered', async ({ page }) => {
  await signIn(page, 'dina');
  await page.goto('/campaigns/a/marketing.action_journey_preview');
  await expect(page.getByRole('heading', { name: 'Preview a journey' })).toBeVisible();
  await page.getByLabel('Journey').selectOption({ label: 'E2E welcome' });
  await page.getByLabel('Past days').fill('30');
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  const result = page.getByRole('region', { name: 'What it would have done' });
  // The list's reader joined today: one person would have entered, nobody left out.
  await expect(result.getByText('Would have entered')).toBeVisible();
  await expect(result.locator('dd').first()).toHaveText('1');
});
