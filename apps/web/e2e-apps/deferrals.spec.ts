/**
 * Deferrals end to end (RFC 0041 item 8): a year of support invoiced today has its schedule under Accounting ›
 * Deferrals — the amount, what is still deferred, a line per month —, and an invoice line asks for its period.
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

test('a posted invoice line with a period: its schedule by month, the rest deferred', async ({
  page,
}) => {
  await signIn(page, 'dina');
  // The subscriber makes the schedule within seconds of the posting.
  await expect
    .poll(
      async () => {
        await page.goto('/accounting/a/accounting.action_deferrals');
        return page.getByRole('row').filter({ hasText: 'Deferred revenue' }).count();
      },
      { timeout: 30_000, intervals: [2_000] },
    )
    .toBe(1);
  const row = page.getByRole('row').filter({ hasText: 'Deferred revenue' });
  await expect(row).toContainText('36,500');
  await expect(row).toContainText('Running');
  await row.getByText(/DEF\/\d{4}\/\d+/).click();
  // The record: the entry that deferred what is to come, and the months.
  await expect(page.getByText('Deferring entry').first()).toBeVisible();
  await expect(page.getByText('Still deferred').first()).toBeVisible();
  await expect(page.getByText('Months').first()).toBeVisible();

  // A new invoice's lines ask for the period they are for.
  await page.goto('/accounting/a/accounting.action_customer_invoices/new');
  await expect(page.getByText('Period from').first()).toBeVisible();
  await expect(page.getByText('Period to').first()).toBeVisible();
});
