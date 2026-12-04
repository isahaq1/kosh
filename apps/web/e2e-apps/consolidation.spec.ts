/**
 * Consolidation end to end (RFC 0041 item 8): Dina computes the group's figures from the consolidation's form —
 * nothing is posted —, and the consolidated trial balance lists them by group code and company.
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

test('a consolidation computed on screen: its figures, and the consolidated trial balance', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/accounting/a/accounting.action_consolidations');
  await page.getByRole('row').filter({ hasText: 'E2E group' }).getByText('E2E group').click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('E2E group');
  await page.getByRole('button', { name: 'Compute', exact: true }).click();
  // Computed: the time is set, and the figures are there.
  // The chatter's change log says the server wrote them.
  await expect(page.getByText(/^Computed at: — → \d/)).toBeVisible();
  await expect(page.getByText(/^Group profit: — → [\d,.-]+$/)).toBeVisible();

  await page.goto('/accounting/a/accounting.action_consolidation_rows');
  await page.getByRole('button', { name: /^List/ }).click();
  await expect(page.getByRole('row').filter({ hasText: 'E2E group' }).first()).toBeVisible();
});
