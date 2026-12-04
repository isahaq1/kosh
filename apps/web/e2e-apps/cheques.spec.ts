/**
 * Cheques end to end (RFC 0041 item 8): Dina writes a cheque to a vendor from the cheque book on screen and issues
 * it; it takes the book's first leaf and its payment is made at once; the register lists it.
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

async function pick(page: Page, field: string, option: string): Promise<void> {
  await page.getByRole('combobox', { name: field }).click();
  await page.keyboard.type(option);
  await page.getByRole('option', { name: option }).first().click();
}

test('a cheque written from the book and issued: the first leaf, its payment made, in the register', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/accounting/a/accounting.action_cheques_issued/new');
  await pick(page, 'Cheque book', 'Current account');
  await pick(page, 'Partner', 'Acme Trading');
  await page.getByRole('textbox', { name: 'Amount' }).fill('7250');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/accounting\.action_cheques_issued\/\d+$/);
  await page.getByRole('button', { name: 'Issue', exact: true }).click();
  // The first leaf of the book, the partner's name written on it, the payment made by the server.
  await expect(page.getByText('200101').first()).toBeVisible();
  await expect(page.getByText('Acme Trading').first()).toBeVisible();
  await expect(page.getByText(/BNK\/\d{4}\/\d+/).first()).toBeVisible();
  // Pays is optional (a payment on account): an empty to-many relation is not listed as missing.
  await expect(page.getByRole('region', { name: /to fill in/ })).toHaveCount(0);

  await page.goto('/accounting/a/accounting.action_cheques');
  const row = page.getByRole('row').filter({ hasText: '200101' });
  await expect(row).toContainText('Acme Trading');
  await expect(row).toContainText('7,250');
  await expect(row).toContainText('Issued');
});
