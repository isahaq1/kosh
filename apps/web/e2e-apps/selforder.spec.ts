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

test('paid at the table: the register finds the payment on the tab and the sale counts it', async ({
  page,
  browser,
}) => {
  await signIn(page, 'dina');
  const headers = await csrfOf(page);
  const list = async (model: string, fields: string, filter: unknown = {}) =>
    (
      (await (
        await page.request.get(
          `/api/v1/models/${model}?fields=${fields}&limit=50&filter=${encodeURIComponent(JSON.stringify(filter))}`,
        )
      ).json()) as { items: Record<string, unknown>[] }
    ).items;
  const post = async (url: string, data: Record<string, unknown>) => {
    const made = await page.request.post(url, { headers, data });
    expect(made.status(), `${url}: ${await made.text()}`).toBeLessThan(300);
    return (await made.json()) as { id: number };
  };
  const bank = (await list('account.journal', 'type')).find((j) => j['type'] === 'bank');
  const cash = (await list('account.journal', 'type')).find((j) => j['type'] === 'cash');
  const provider = await post('/api/v1/models/payment.provider', {
    name: `E2E table wallet ${Date.now()}`,
    code: 'fake',
    journal: bank?.['id'],
  });
  const shop = await post('/api/v1/models/pos.shop', {
    name: 'E2E Cafe',
    restaurant: true,
    selfOrder: 'confirm',
    pricesIncludeTax: true,
    methods: {
      create: [
        { name: 'Cash', kind: 'cash', sequence: 1, journal: cash?.['id'] },
        {
          name: 'Table wallet',
          kind: 'mobile',
          sequence: 2,
          provider: provider.id,
          journal: bank?.['id'],
        },
      ],
    },
  });
  const floor = await post('/api/v1/models/pos.floor', {
    shop: shop.id,
    name: 'Cafe room',
    tables: { create: [{ name: 'C1', seats: 2 }] },
  });
  expect(
    (await page.request.get(`/api/v1/counter/self-order/floors/${floor.id}/sheet`)).status(),
  ).toBe(200);
  const [table] = await list('pos.table', 'id,orderKey', { floor: floor.id });
  const key = String(table?.['orderKey'] ?? '');

  // Tariq opens the cafe's session at the register (Selma has the bistro's: one open session a cashier).
  const waiter = await (await browser.newContext()).newPage();
  await signIn(waiter, 'tariq');
  await waiter.goto('/counter/a/counter.action_register');
  const shopButton = waiter.getByRole('button', { name: 'E2E Cafe' });
  await expect(shopButton.or(waiter.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await waiter.getByLabel('Cash in the drawer').fill('0');
  await waiter.getByRole('button', { name: 'Open the session' }).click();
  await expect(waiter.getByRole('combobox', { name: 'Search or scan' })).toBeFocused();

  // The guest orders, then pays at the table on the provider's page.
  const guest = await (await browser.newContext()).newPage();
  await guest.goto(`/api/v1/public/self-order/${key}/page`);
  await guest.getByRole('button', { name: 'Add one: Steel beam' }).click();
  await guest.getByRole('button', { name: 'Order', exact: true }).click();
  await expect(
    guest.getByText('2 × Steel beam').or(guest.getByText('1 × Steel beam')),
  ).toBeVisible();
  await guest.getByRole('button', { name: 'Pay at the table' }).click();
  // The page sends the guest to the provider's page; here they pay it straight away.
  await expect
    .poll(
      async () =>
        (await list('payment.transaction', 'reference', { provider: provider.id })).length,
    )
    .toBe(1);
  const [asked] = await list('payment.transaction', 'reference', { provider: provider.id });
  const paid = await guest.request.post(
    `/api/v1/payment/fake/checkout/${String(asked?.['reference'])}?outcome=paid`,
    { headers: { 'content-type': 'application/x-www-form-urlencoded' }, data: '', maxRedirects: 0 },
  );
  expect(paid.status()).toBeLessThan(400);

  // The waiter pays the tab: the payment made at the table is there, confirmed; the sale counts it.
  const [tab] = await list('pos.tab', 'id', { table: table?.['id'] });
  await waiter.goto(`/counter/a/counter.action_register?tab=${String(tab?.['id'])}`);
  const cafe = waiter.getByRole('button', { name: 'E2E Cafe' });
  await expect(cafe.or(waiter.getByRole('region', { name: 'Sale' }))).toBeVisible();
  if (await cafe.isVisible()) await cafe.click();
  await expect(waiter.getByRole('region', { name: 'Sale' })).toContainText('Steel beam');
  await waiter.getByRole('button', { name: 'Pay', exact: true }).click();
  const dialog = waiter.getByRole('dialog');
  await expect(dialog.getByText(`Paid: ${String(asked?.['reference'])}`)).toBeVisible({
    timeout: 20_000,
  });
  await dialog.getByRole('button', { name: 'Confirm the sale' }).click();
  await expect(waiter.getByText('C1: paid.')).toBeVisible();
  const [closed] = await list('pos.tab', 'state', { id: tab?.['id'] });
  expect(closed?.['state']).toBe('paid');
});
