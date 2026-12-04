/**
 * Self-ordering end to end (RFC 0041 item 10): a manager sets up a bistro whose guests order from their phones and
 * gives its table a code; Selma opens the session; a guest, signed in nowhere, opens the table's page, orders, and
 * sees the order waiting for the waiter.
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

const csrfOf = async (page: Page) => ({
  'x-csrf-token': (await page.evaluate(() => sessionStorage.getItem('kosh.csrf'))) ?? '',
});

test('a guest orders from the table’s page; the order waits for the waiter', async ({
  page,
  browser,
}) => {
  await signIn(page, 'dina');
  const headers = await csrfOf(page);
  const shop = await page.request.post('/api/v1/models/pos.shop', {
    headers,
    data: {
      name: 'E2E Bistro',
      restaurant: true,
      selfOrder: 'confirm',
      methods: { create: [{ name: 'Cash', kind: 'cash' }] },
    },
  });
  expect(shop.status()).toBeLessThan(300);
  const shopId = ((await shop.json()) as { id: number }).id;
  const floor = await page.request.post('/api/v1/models/pos.floor', {
    headers,
    data: { shop: shopId, name: 'Bistro room', tables: { create: [{ name: 'B1', seats: 2 }] } },
  });
  expect(floor.status()).toBeLessThan(300);
  const floorId = ((await floor.json()) as { id: number }).id;
  // The floor's sheet gives its tables their codes, as printing it does.
  expect(
    (await page.request.get(`/api/v1/counter/self-order/floors/${floorId}/sheet`)).status(),
  ).toBe(200);
  const tables = (await (
    await page.request.get(
      `/api/v1/models/pos.table?filter=${encodeURIComponent(JSON.stringify({ floor: floorId }))}&fields=id,orderKey`,
    )
  ).json()) as { items: { orderKey: string }[] };
  const key = tables.items[0]?.orderKey ?? '';
  expect(key).not.toBe('');

  // Selma opens the bistro's session.
  const waiter = await (await browser.newContext()).newPage();
  await signIn(waiter, 'selma');
  const opened = await waiter.request.post('/api/v1/counter/sessions', {
    headers: await csrfOf(waiter),
    data: { shop: shopId, openingCash: '0' },
  });
  expect(opened.status()).toBeLessThan(300);

  // A guest, signed in nowhere.
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(`/api/v1/public/self-order/${key}/page`);
  await expect(guest.getByRole('heading', { name: 'Table B1' })).toBeVisible();
  await guest.getByRole('button', { name: 'Add one: Steel beam' }).click();
  await guest.getByRole('button', { name: 'Add one: Steel beam' }).click();
  await guest.getByRole('button', { name: 'Order', exact: true }).click();
  await expect(guest.getByText('Ordered. Your waiter will confirm it in a moment.')).toBeVisible();
  await expect(guest.getByText('2 × Steel beam — Waiting for the waiter')).toBeVisible();
});
