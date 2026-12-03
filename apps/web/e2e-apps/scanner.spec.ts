/**
 * The Scanner end to end (RFC 0041 item 4): Dina expects three crates; on the Scanner she opens the receipt,
 * scans two of them, a code nothing has is refused in words, a scan made without the network waits on the device and
 * is counted once it is back, and validating says what is missing first; she scans the third, a fourth is refused,
 * and the receipt is done.
 */
import { expect, type Page, test } from '@playwright/test';
import { choose } from '../e2e/support.js';

const PASSWORD = 'correct horse battery';
const CRATE = '8901234000011';

async function signIn(page: Page, login: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Login').fill(login);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Apps' })).toBeVisible();
}

/** A confirmed receipt of `quantity` crates; its reference. */
async function receipt(page: Page, quantity: string): Promise<string> {
  await page.goto('/stockroom/a/stockroom.action_receipts/new');
  await expect(page.getByRole('combobox', { name: 'To' })).not.toHaveText(/^$/);
  const moves = page.getByRole('table', { name: 'moves' });
  await moves.locator('..').getByRole('button', { name: 'Add a line' }).click();
  const row = moves.locator('tbody tr').last();
  await row.getByRole('combobox').first().click();
  await page.keyboard.type('Scanner crate');
  await page.getByRole('option', { name: /Scanner crate/ }).click();
  await row.getByRole('textbox').nth(1).fill(quantity);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/stockroom\.action_receipts\/\d+$/);
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('button', { name: /^State: Confirmed/ })).toBeVisible();
  const name = (await page.getByRole('heading', { level: 1 }).innerText()).match(/TR\/\d{4}\/\d+/);
  expect(name).not.toBeNull();
  return (name as RegExpMatchArray)[0];
}

test('a receipt scanned on the Scanner: counted once, refused in words, what is missing said, then done', async ({
  page,
}) => {
  await signIn(page, 'dina');
  const name = await receipt(page, '3');
  await page.goto('/stockroom/a/stockroom.action_scanner');
  await expect(page.getByRole('heading', { name: 'Scanner' })).toBeVisible();
  // The device remembers its warehouse.
  await page.getByLabel('Warehouse').selectOption({ label: 'Main warehouse' });
  await page.getByRole('button', { name: new RegExp(name) }).click();
  const box = page.getByLabel('Scan a product, a lot or a serial number');
  await expect(box).toBeFocused();
  const line = page.getByRole('list', { name: `Lines of ${name}` }).getByRole('listitem');
  await expect(line).toContainText('0 / 3');

  // A scanner types the code and sends Enter.
  await box.fill(CRATE);
  await box.press('Enter');
  await expect(line).toContainText('1 / 3');
  await expect(page.getByText('Scanner crate: 1 of 3')).toBeVisible();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('');

  // A code nothing has: said, and nothing changes.
  await box.fill('0000000000000');
  await box.press('Enter');
  await expect(page.getByText('Nothing has the barcode 0000000000000.').first()).toBeVisible();
  await expect(line).toContainText('1 / 3');

  // Without the network the scan waits on the device; back, it is counted once.
  await page.context().setOffline(true);
  await box.fill(CRATE);
  await box.press('Enter');
  await expect(page.getByText(/1 scan waits on this device/)).toBeVisible();
  await expect(line).toContainText('2 / 3');
  await page.context().setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByText(/scan waits on this device/)).toHaveCount(0);
  await expect(page.getByText('Scanner crate: 2 of 3')).toBeVisible();

  // Validating says what is missing first.
  await page.getByRole('button', { name: 'Validate — 1 line is short' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('What is missing goes to a backorder:');
  await expect(dialog).toContainText('2 / 3');
  // She has the third crate after all: back to scanning, then everything is done.
  await dialog.getByRole('button', { name: 'Keep scanning' }).click();
  await box.fill(CRATE);
  await box.press('Enter');
  await expect(line).toContainText('3 / 3');
  await expect(line).toContainText('Complete');
  // A fourth is beyond the transfer.
  await box.fill(CRATE);
  await box.press('Enter');
  await expect(page.getByText(/3 of 3 done already/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Validate', exact: true }).click();
  await expect(dialog).toContainText('Everything is done.');
  await dialog.getByRole('button', { name: 'Validate' }).click();
  await expect(page.getByText(`${name} is done.`)).toBeVisible();
  // Back on the list, in the same warehouse: the receipt is gone.
  await expect(page.getByLabel('Warehouse')).toHaveValue(/\d+/);
  await expect(page.getByRole('heading', { name: 'Scanner' })).toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(`^${name} `) })).toHaveCount(0);
});

test('the Scanner in Bangla, and on a phone without sideways scroll', async ({ page }) => {
  await signIn(page, 'dina');
  await page.goto('/stockroom/a/stockroom.action_scanner');
  await expect(page.getByRole('heading', { name: 'Scanner' })).toBeVisible();
  await choose(page, 'Language', 'বাংলা');
  await expect(page.getByRole('heading', { name: 'স্ক্যানার' })).toBeVisible();
  await page.setViewportSize({ width: 390, height: 800 });
  await expect(page.getByRole('heading', { name: 'স্ক্যানার' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.setViewportSize({ width: 1280, height: 800 });
  await choose(page, 'ভাষা', 'English');
  await expect(page.getByRole('heading', { name: 'Scanner' })).toBeVisible();
});
