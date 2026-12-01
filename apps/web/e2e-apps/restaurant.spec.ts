/**
 * The Restaurant end to end (RFC 0038 step 9): a manager sets up a room; Karim, a cashier, seats a table, takes an
 * order by course and sends it; the kitchen screen shows it and it is made; it is served at the table; the bill is
 * split: one dish paid apart at the register, then the rest — and the table is free.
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

test('a table seated, its order sent to the kitchen, made, served and paid in two at the register', async ({
  page,
  browser,
}) => {
  // The manager sets the restaurant up: a shop of its own, a room with one table, the PIN.
  await signIn(page, 'dina');
  const csrf = await page.evaluate(() => sessionStorage.getItem('kosh.csrf'));
  const headers = { 'x-csrf-token': csrf ?? '' };
  const made = await page.request.post('/api/v1/models/pos.shop', {
    headers,
    data: {
      name: 'E2E Restaurant',
      restaurant: true,
      methods: { create: [{ name: 'Cash', kind: 'cash' }] },
    },
  });
  expect(made.status()).toBeLessThan(300);
  const shop = (await made.json()) as { id: number };
  const floor = await page.request.post('/api/v1/models/pos.floor', {
    headers,
    data: { shop: shop.id, name: 'E2E room', tables: { create: [{ name: 'E1', seats: 4 }] } },
  });
  expect(floor.status()).toBeLessThan(300);
  // The Counter's spec sets the same PIN for Dina.
  expect(
    (await page.request.put('/api/v1/counter/pin', { headers, data: { pin: '2580' } })).status(),
  ).toBe(200);

  // Karim waits at the tables: a cashier has one open session at a time, so the Counter's own specs, which open
  // Dina's, run beside this one.
  const context = await browser.newContext();
  const waiter = await context.newPage();
  await signIn(waiter, 'karim');
  await waiter.goto('/counter/a/counter.action_register');
  const shopButton = waiter.getByRole('button', { name: 'E2E Restaurant' });
  await expect(shopButton.or(waiter.getByLabel('Cash in the drawer'))).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await waiter.getByLabel('Cash in the drawer').fill('100');
  await waiter.getByRole('button', { name: 'Open the session' }).click();
  await expect(waiter.getByRole('combobox', { name: 'Search or scan' })).toBeFocused();

  await waiter.goto('/counter/a/counter.action_tables');
  const plan = waiter.getByRole('region', { name: 'Tables' });
  const shopTab = plan.getByRole('button', { name: 'E2E Restaurant' });
  await expect(shopTab.or(plan.getByRole('button', { name: 'E2E room' })).first()).toBeVisible();
  if (await shopTab.isVisible()) await shopTab.click();
  await plan.getByRole('button', { name: 'E2E room' }).click();
  await plan.getByRole('button', { name: 'E1, free' }).click();
  await plan.getByLabel('Guests').fill('2');
  await plan.getByRole('button', { name: 'Open the tab' }).click();
  const tab = waiter.getByRole('complementary', { name: 'The tab' });
  await expect(tab.getByRole('heading')).toContainText('E1 · 2 guests');
  await tab.getByLabel('Note for the kitchen').fill('Extra crisp');
  await tab.getByLabel('Add an item: name or code').fill('steel beam');
  await tab.getByLabel('Add an item: name or code').press('Enter');
  await expect(tab.getByRole('region', { name: 'Course 1' })).toContainText('Steel beam');
  await expect(tab.getByRole('region', { name: 'Course 1' })).toContainText('Extra crisp');
  await tab.getByRole('button', { name: 'Send 1 line to the kitchen' }).click();
  await expect(tab.getByText('1 line sent to the kitchen.')).toBeVisible();

  // The kitchen makes it.
  await waiter.goto('/counter/a/counter.action_kitchen');
  const kitchenShop = waiter.getByRole('button', { name: 'E2E Restaurant' });
  const ticket = waiter.getByRole('listitem', { name: 'Table E1' });
  await expect(kitchenShop.or(ticket).first()).toBeVisible();
  if (await kitchenShop.isVisible()) await kitchenShop.click();
  await expect(ticket).toContainText('Extra crisp');
  await ticket.getByRole('button', { name: 'Steel beam for E1 is ready' }).click();
  await expect(ticket.getByRole('button', { name: /is ready$/ })).toHaveCount(0);

  // Served at the table; a second dish for the mains.
  await waiter.goto('/counter/a/counter.action_tables');
  await expect(shopTab.or(plan.getByRole('button', { name: 'E2E room' })).first()).toBeVisible();
  if (await shopTab.isVisible()) await shopTab.click();
  await plan.getByRole('button', { name: 'E2E room' }).click();
  await plan.getByRole('button', { name: 'E1, 2 guests' }).click();
  await tab.getByRole('button', { name: 'Served' }).click();
  await expect(tab.getByRole('region', { name: 'Course 1' })).toContainText('Served');
  await tab.getByRole('button', { name: 'Course 2' }).click();
  await tab.getByLabel('Add an item: name or code').fill('steel beam');
  await tab.getByLabel('Add an item: name or code').press('Enter');
  await expect(tab.getByRole('region', { name: 'Course 2' })).toContainText('Steel beam');

  // A split bill: one guest pays the first dish at the register.
  await tab
    .getByRole('region', { name: 'Course 1' })
    .getByRole('checkbox', { name: 'Pay Steel beam apart' })
    .check();
  await tab.getByRole('button', { name: 'Pay 1 line apart' }).click();
  await expect(waiter.getByRole('note')).toContainText('Paying E1: 1 line of its tab.');
  await expect(waiter.getByRole('textbox', { name: /Quantity of Steel beam/ })).toHaveValue('1');
  await waiter.keyboard.press('F9');
  await waiter
    .getByRole('dialog')
    .getByRole('button', { name: /^Exact/ })
    .click();
  await expect(waiter.getByRole('dialog').getByLabel('Cash', { exact: true })).toBeFocused();
  await waiter.keyboard.press('Enter');
  await expect(waiter.getByText('E1: paid.')).toBeVisible();

  // The rest of the tab; then the table is free.
  await waiter.goto('/counter/a/counter.action_tables');
  await expect(shopTab.or(plan.getByRole('button', { name: 'E2E room' })).first()).toBeVisible();
  if (await shopTab.isVisible()) await shopTab.click();
  await plan.getByRole('button', { name: 'E2E room' }).click();
  await plan.getByRole('button', { name: 'E1, 2 guests' }).click();
  await expect(tab.getByRole('region', { name: 'Course 1' })).toContainText('Paid');
  await tab.getByRole('button', { name: 'Pay the tab' }).click();
  await expect(waiter.getByRole('note')).toContainText('Paying E1: 1 line of its tab.');
  await waiter.keyboard.press('F9');
  await waiter
    .getByRole('dialog')
    .getByRole('button', { name: /^Exact/ })
    .click();
  await expect(waiter.getByRole('dialog').getByLabel('Cash', { exact: true })).toBeFocused();
  await waiter.keyboard.press('Enter');
  await expect(waiter.getByText('E1: paid.')).toBeVisible();
  await waiter.goto('/counter/a/counter.action_tables');
  await expect(shopTab.or(plan.getByRole('button', { name: 'E2E room' })).first()).toBeVisible();
  if (await shopTab.isVisible()) await shopTab.click();
  await plan.getByRole('button', { name: 'E2E room' }).click();
  await expect(plan.getByRole('button', { name: 'E1, free' })).toBeVisible();

  // The session closes as usual.
  await waiter.goto('/counter/a/counter.action_register');
  await expect(
    shopButton.or(waiter.getByRole('button', { name: 'Close the session' })),
  ).toBeVisible();
  if (await shopButton.isVisible()) await shopButton.click();
  await waiter.getByRole('button', { name: 'Close the session' }).click();
  const closing = waiter.getByRole('dialog');
  await closing.getByLabel('Cash counted').fill('100');
  await closing.getByLabel('If it differs, why').fill('E2E');
  await closing.getByRole('button', { name: 'Close the session' }).click();
  await expect(waiter.getByText(/closed: .* sold, difference/)).toBeVisible();
  await context.close();
});

test('a manager places a table on the floor plan: picked, then put in its cell', async ({
  page,
}) => {
  await signIn(page, 'dina');
  const csrf = await page.evaluate(() => sessionStorage.getItem('kosh.csrf'));
  const headers = { 'x-csrf-token': csrf ?? '' };
  const made = await page.request.post('/api/v1/models/pos.shop', {
    headers,
    data: {
      name: 'E2E Plan',
      restaurant: true,
      methods: { create: [{ name: 'Cash', kind: 'cash' }] },
    },
  });
  const shop = (await made.json()) as { id: number };
  const floor = await page.request.post('/api/v1/models/pos.floor', {
    headers,
    data: {
      shop: shop.id,
      name: 'Plan room',
      tables: {
        create: [
          { name: 'P1', planX: 0, planY: 0 },
          { name: 'P2', planX: 1, planY: 0 },
        ],
      },
    },
  });
  expect(floor.status()).toBeLessThan(300);
  await page.goto('/counter/a/counter.action_tables');
  const plan = page.getByRole('region', { name: 'Tables' });
  await plan.getByRole('button', { name: 'E2E Plan' }).click();
  await plan.getByRole('button', { name: 'Plan room' }).click();
  await plan.getByRole('button', { name: 'Edit the plan' }).click();
  await plan.getByRole('button', { name: 'P2, free' }).click();
  await plan.getByRole('button', { name: 'Place the table here (column 4, row 2)' }).click();
  // Placed: the cell it left is free, the one it took is not.
  await expect(
    plan.getByRole('button', { name: 'Place the table here (column 2, row 1)' }),
  ).toBeVisible();
  await expect(
    plan.getByRole('button', { name: 'Place the table here (column 4, row 2)' }),
  ).toHaveCount(0);
  const tables = (await (
    await page.request.get(`/api/v1/counter/floors?shop=${shop.id}`)
  ).json()) as { floors: { tables: { name: string; planX: number; planY: number }[] }[] };
  expect(tables.floors[0]?.tables.find((t) => t.name === 'P2')).toMatchObject({
    planX: 3,
    planY: 1,
  });
});
