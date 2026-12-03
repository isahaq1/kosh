/**
 * Engineering change orders end to end (RFC 0041 item 5): Dina has a lamp made of one steel beam; she writes a
 * change order on its bill, drafts the change — the bill's next version —, makes it two beams there, and submits
 * the order: the server wrote down what changes, and the order waits for the new version's review.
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

async function pick(page: Page, field: string, option: RegExp): Promise<void> {
  await page.getByRole('combobox', { name: field }).click();
  await page.keyboard.type(option.source);
  await page.getByRole('option', { name: option }).click();
}

test('a change order: the change drafted as the next version, what changes written by the server, submitted', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/product/a/product.action_products/new');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('E2E Lamp');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/product\.action_products\/\d+$/);

  await page.goto('/production/a/production.action_boms/new');
  await pick(page, 'Product', /E2E Lamp/);
  const lines = page.getByRole('table', { name: 'lines' });
  await lines.locator('..').getByRole('button', { name: 'Add a line' }).click();
  await lines.locator('tbody tr').last().getByRole('combobox').first().click();
  await page.keyboard.type('Steel beam');
  await page.getByRole('option', { name: /Steel beam/ }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/production\.action_boms\/\d+$/);

  // The change order, from the menu's list.
  await page.goto('/production/a/production.action_ecos/new');
  await page
    .getByRole('textbox', { name: 'Change', exact: true })
    .fill('Two beams for a steadier lamp');
  await pick(page, 'Bill in use', /E2E Lamp v1/);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/production\.action_ecos\/\d+$/);
  const order = page.url();
  await page.getByRole('button', { name: 'Draft the change' }).click();
  // The server's field: shown, not picked.
  await expect(page.getByText('E2E Lamp v2').first()).toBeVisible();

  // The new version: two beams.
  const found = (await (
    await page.request.get(
      `/api/v1/models/production.bom?fields=id,label&filter=${encodeURIComponent(JSON.stringify({ label: 'E2E Lamp v2' }))}`,
    )
  ).json()) as { items: { id: number }[] };
  await page.goto(`/production/a/production.action_boms/${String(found.items[0]?.id)}`);
  await expect(page.getByRole('table', { name: 'lines' })).toContainText('Steel beam');
  const quantity = page
    .getByRole('table', { name: 'lines' })
    .locator('tbody tr')
    .first()
    .getByRole('textbox')
    .first();
  await quantity.fill('2');
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === 'PATCH' && /\/production\.bom\/\d+$/.test(new URL(r.url()).pathname),
  );
  await page.getByRole('button', { name: 'Save' }).click();
  await saved;

  // Submitted: the difference is on the order, which waits for the version's review.
  await page.goto(order);
  await page.getByRole('button', { name: 'Submit' }).click();
  await expect(page.getByRole('button', { name: /^State: Under review/ })).toBeVisible();
  const changes = page.getByRole('table', { name: 'changes' });
  const row = changes.locator('tbody tr').first();
  await expect(row.getByRole('combobox', { name: 'Change' })).toContainText('Changed');
  await expect(row.getByRole('textbox').nth(0)).toHaveValue('Steel beam');
  await expect(row.getByRole('textbox').nth(1)).toHaveValue('1');
  await expect(row.getByRole('textbox').nth(2)).toHaveValue('2');
});
