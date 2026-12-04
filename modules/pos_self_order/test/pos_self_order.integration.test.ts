/**
 * Self-ordering (RFC 0041 item 10, part 1) on real PostgreSQL: a manager gives the tables their codes; a guest with
 * a code reads the menu at the shop's prices and orders into the table's tab — for the waiter to confirm, or
 * straight to the kitchen —, once per order key; what is not on the menu, an empty order, a closed restaurant and
 * too many orders a minute refused; prices are the server's; a code renewed stops the old one; who may.
 */
import { pos } from '@kosh/pos';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { posSelfOrder } from '../src/index.js';

let erp: TestInstallation;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
/** A guest: no sign-in. */
const guest = async (method: 'GET' | 'POST', url: string, payload?: unknown) => {
  const res = await erp.host.server.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return {
    status: res.statusCode,
    body: res.body,
    json: res.headers['content-type']?.includes('json') ? (res.json() as Json) : null,
  };
};
const ids: Record<string, number> = {};
const keys: Record<string, string> = {};
const P = '/api/v1/public/self-order';
const order = (
  key: string,
  lines: unknown[],
  orderKey = `order-${Math.random().toString(36).slice(2, 12)}`,
) => guest('POST', `${P}/${key}/orders`, { key: orderKey, lines });
const tabLines = (table: number) =>
  sql<{
    name: string;
    quantity: string;
    price: string;
    state: string;
    guest: boolean;
    note: string | null;
  }>(
    `SELECT l.name, l.quantity::text AS quantity, l.price_unit::text AS price, l.state, l.by_guest AS guest, l.note
       FROM pos_tab_line l JOIN pos_tab t ON t.id = l.tab_id
      WHERE t.table_id = $1 AND t.state = 'open' ORDER BY l.id`,
    [table],
  );

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [pos, posSelfOrder],
    users: { dina: ['pos.manager', 'product.manager'], karim: ['pos.cashier'] },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  for (const [key, name, listPrice] of [
    ['tea', 'Masala tea', '80'],
    ['biryani', 'Kacchi biryani', '450'],
  ] as const) {
    const made = await call('POST', '/api/v1/models/product.product', 'dina', { name, listPrice });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    ids[key] = made.json.id;
  }
  const hidden = await call('POST', '/api/v1/models/product.product', 'dina', {
    name: 'Staff meal',
    listPrice: '1',
    saleOk: false,
  });
  ids['hidden'] = hidden.json.id;
  const shop = await call('POST', '/api/v1/models/pos.shop', 'dina', {
    name: 'Padma Kitchen',
    restaurant: true,
    selfOrder: 'confirm',
    selfOrderPerMinute: 3,
    methods: { create: [{ name: 'Cash', kind: 'cash' }] },
  });
  expect(shop.status, JSON.stringify(shop.json)).toBe(201);
  ids['shop'] = shop.json.id;
  const floor = await call('POST', '/api/v1/models/pos.floor', 'dina', {
    shop: ids['shop'],
    name: 'Dining room',
    tables: {
      create: [
        { name: 'T1', seats: 4 },
        { name: 'T2', seats: 2 },
      ],
    },
  });
  expect(floor.status, JSON.stringify(floor.json)).toBe(201);
  ids['floor'] = floor.json.id;
  for (const t of await sql<{ id: number; name: string }>(
    'SELECT id, name FROM pos_table WHERE floor_id = $1',
    [ids['floor']],
  ))
    ids[t.name] = Number(t.id);
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('the tables get their codes from a manager; the sheet prints them as QR codes', async () => {
  expect(
    (await call('POST', '/api/v1/counter/self-order/keys', 'karim', { tables: [ids['T1']] }))
      .status,
  ).toBe(403);
  const given = await call('POST', '/api/v1/counter/self-order/keys', 'dina', {
    tables: [ids['T1'], ids['T2']],
  });
  expect(given.status, JSON.stringify(given.json)).toBe(200);
  expect(given.json.given).toBe(2);
  // Given once: asked again without renewing, nothing changes.
  expect(
    (await call('POST', '/api/v1/counter/self-order/keys', 'dina', { tables: [ids['T1']] })).json
      .given,
  ).toBe(0);
  for (const t of await sql<{ name: string; key: string }>(
    'SELECT name, order_key AS key FROM pos_table WHERE floor_id = $1',
    [ids['floor']],
  ))
    keys[t.name] = t.key;
  expect(keys['T1']).toMatch(/^[A-Za-z0-9_-]{20,}$/);
  const sheet = await erp.call(
    'GET',
    `/api/v1/counter/self-order/floors/${ids['floor']}/sheet`,
    'dina',
  );
  expect(sheet.status).toBe(200);
});

test('a closed restaurant takes no orders; an unknown code opens nothing', async () => {
  expect((await guest('GET', `${P}/not-a-real-code-at-all/menu`)).status).toBe(404);
  const page = await guest('GET', `${P}/not-a-real-code-at-all/page`);
  expect(page.status).toBe(404);
  expect(page.body).toContain('does not open a table');
  // No session is open yet.
  const closed = await order(keys['T1'] as string, [{ product: ids['tea'], quantity: 1 }]);
  expect(closed.status).toBe(409);
  expect(closed.json.detail).toContain('not taking orders');
  const session = await call('POST', '/api/v1/counter/sessions', 'karim', {
    shop: ids['shop'],
    openingCash: '0',
  });
  expect(session.status, JSON.stringify(session.json)).toBe(201);
});

test('the guest’s page and menu: the shop’s products at its prices, nothing else', async () => {
  const page = await guest('GET', `${P}/${keys['T1']}/page?lang=bn`);
  expect(page.status).toBe(200);
  expect(page.body).toContain('Padma Kitchen');
  expect(page.body).toContain('টেবিল');
  const menu = await guest('GET', `${P}/${keys['T1']}/menu`);
  expect(menu.status).toBe(200);
  expect(menu.json.menu.map((m: Json) => [m.name, m.price])).toEqual([
    ['Kacchi biryani', '450.00'],
    ['Masala tea', '80.00'],
  ]);
  expect(menu.json.tab).toEqual({ total: '0.00', owed: '0.00', pay: false, lines: [] });
});

test('an order goes on the table’s tab for the waiter, once, at the server’s prices', async () => {
  const lines = [
    { product: ids['tea'], quantity: 2, note: 'Less sugar', price: '1' },
    { product: ids['biryani'], quantity: 1 },
  ];
  const first = await order(keys['T1'] as string, lines, 'table-1-first-order');
  expect(first.status, JSON.stringify(first.json)).toBe(201);
  expect(first.json).toMatchObject({ lines: 2, sent: false, again: false });
  // The same order sent again (a double tap, a retry): taken once.
  const again = await order(keys['T1'] as string, lines, 'table-1-first-order');
  expect(again.status).toBe(200);
  expect(again.json).toMatchObject({ order: first.json.order, again: true });
  expect(await tabLines(ids['T1'] as number)).toEqual([
    {
      name: 'Masala tea',
      quantity: '2.000',
      price: '80.00',
      state: 'new',
      guest: true,
      note: 'Less sugar',
    },
    {
      name: 'Kacchi biryani',
      quantity: '1.000',
      price: '450.00',
      state: 'new',
      guest: true,
      note: null,
    },
  ]);
  // The tab is the waiter's: opened in the open session, by its cashier, seen on the floor plan.
  const floors = await call('GET', `/api/v1/counter/floors?shop=${ids['shop']}`, 'karim');
  const t1 = (floors.json.floors[0].tables as Json[]).find((t) => t.name === 'T1');
  expect(t1.tab).toMatchObject({ toSend: 2, total: '610' });
  // The guests see it too.
  const menu = await guest('GET', `${P}/${keys['T1']}/menu`);
  expect(menu.json.tab.lines.map((l: Json) => [l.name, l.state, l.byGuest])).toEqual([
    ['Masala tea', 'new', true],
    ['Kacchi biryani', 'new', true],
  ]);
});

test('refused: not on the menu, nothing, too much, too many a minute', async () => {
  const key = keys['T2'] as string;
  expect((await order(key, [{ product: ids['hidden'], quantity: 1 }])).status).toBe(409);
  expect((await order(key, [])).status).toBe(400);
  expect((await order(key, [{ product: ids['tea'], quantity: 0 }])).status).toBe(400);
  expect((await order(key, [{ product: ids['tea'], quantity: 100 }])).status).toBe(400);
  expect(
    (await guest('POST', `${P}/${key}/orders`, { lines: [{ product: ids['tea'], quantity: 1 }] }))
      .status,
  ).toBe(400);
  // Three a minute here: the fourth waits.
  for (let n = 0; n < 3; n += 1)
    expect((await order(key, [{ product: ids['tea'], quantity: 1 }])).status).toBe(201);
  const fourth = await order(key, [{ product: ids['tea'], quantity: 1 }]);
  expect(fourth.status).toBe(429);
});

test('straight to the kitchen when the shop says so', async () => {
  expect(
    (
      await call('PATCH', `/api/v1/models/pos.shop/${ids['shop']}`, 'dina', {
        selfOrder: 'kitchen',
        selfOrderPerMinute: 10,
      })
    ).status,
  ).toBe(200);
  const placed = await order(keys['T1'] as string, [{ product: ids['tea'], quantity: 1 }]);
  expect(placed.json).toMatchObject({ sent: true });
  const lines = await tabLines(ids['T1'] as number);
  expect(lines.at(-1)).toMatchObject({ name: 'Masala tea', state: 'sent', guest: true });
});

test('a code renewed: the old one opens nothing; off, no table takes orders', async () => {
  const old = keys['T2'] as string;
  expect(
    (
      await call('POST', '/api/v1/counter/self-order/keys', 'dina', {
        tables: [ids['T2']],
        renew: true,
      })
    ).json.given,
  ).toBe(1);
  expect((await guest('GET', `${P}/${old}/menu`)).status).toBe(404);
  expect(
    (await call('PATCH', `/api/v1/models/pos.shop/${ids['shop']}`, 'dina', { selfOrder: 'off' }))
      .status,
  ).toBe(200);
  expect((await guest('GET', `${P}/${keys['T1']}/menu`)).status).toBe(404);
});
