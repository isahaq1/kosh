/**
 * Paying at the table (RFC 0041 item 10, part 2) on real PostgreSQL with the test provider: guests order, the page
 * offers to pay what the tab owes, the payment is made in the tab's session and held once the provider confirms it
 * — a second refused —; the register paying the tab counts it by its reference, once; nothing is held after.
 */
import { pos } from '@kosh/pos';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { posSelfOrderPayment } from '../src/index.js';

let erp: TestInstallation;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const guest = async (method: 'GET' | 'POST', url: string, payload?: unknown) => {
  const res = await erp.host.server.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return {
    status: res.statusCode,
    json: res.headers['content-type']?.includes('json') ? (res.json() as Json) : null,
  };
};
/** The guest on the provider's page: they pay, and are sent back to the table's page. */
const payOnProvider = async (url: string): Promise<string> => {
  const path = new URL(url).pathname;
  expect((await erp.host.server.app.inject({ method: 'GET', url: path })).statusCode).toBe(200);
  const res = await erp.host.server.app.inject({
    method: 'POST',
    url: `${path}?outcome=paid`,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: '',
  });
  const back = await erp.host.server.app.inject({
    method: 'GET',
    url: new URL(String(res.headers.location ?? ''), 'http://localhost:3000').pathname,
  });
  return String(back.headers.location ?? '');
};
const ids: Record<string, number> = {};
let key = '';
const P = '/api/v1/public/self-order';

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [pos, posSelfOrderPayment],
    users: { maria: ['pos.manager', 'product.manager', 'account.manager'], karim: ['pos.cashier'] },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  expect(
    (await call('POST', '/api/v1/accounting/charts/install', 'maria', { template: 'generic' }))
      .status,
  ).toBe(200);
  const journals = (
    await call('GET', '/api/v1/models/account.journal?fields=id,code,type', 'maria')
  ).json.items as { id: number; type: string }[];
  const bank = journals.find((j) => j.type === 'bank')?.id;
  const cash = journals.find((j) => j.type === 'cash')?.id;
  const sales = journals.find((j) => j.type === 'sale')?.id;
  const provider = await call('POST', '/api/v1/models/payment.provider', 'maria', {
    name: 'Test payments',
    code: 'fake',
    journal: bank,
  });
  expect(provider.status, JSON.stringify(provider.json)).toBe(201);
  const tea = await call('POST', '/api/v1/models/product.product', 'maria', {
    name: 'Masala tea',
    listPrice: '80',
  });
  ids['tea'] = tea.json.id;
  const shop = await call('POST', '/api/v1/models/pos.shop', 'maria', {
    name: 'Padma Kitchen',
    restaurant: true,
    selfOrder: 'confirm',
    pricesIncludeTax: true,
    salesJournal: sales,
    methods: {
      create: [
        { name: 'Cash', kind: 'cash', sequence: 1, journal: cash },
        { name: 'bKash', kind: 'mobile', sequence: 2, provider: provider.json.id, journal: bank },
      ],
    },
  });
  expect(shop.status, JSON.stringify(shop.json)).toBe(201);
  ids['shop'] = shop.json.id;
  for (const m of await sql<{ id: number; name: string }>(
    'SELECT id, name FROM pos_payment_method WHERE shop_id = $1',
    [ids['shop']],
  ))
    ids[m.name] = Number(m.id);
  const floor = await call('POST', '/api/v1/models/pos.floor', 'maria', {
    shop: ids['shop'],
    name: 'Dining room',
    tables: { create: [{ name: 'T1', seats: 4 }] },
  });
  const [table] = await sql<{ id: number }>('SELECT id FROM pos_table WHERE floor_id = $1', [
    floor.json.id,
  ]);
  ids['table'] = Number(table?.id);
  expect(
    (await call('POST', '/api/v1/counter/self-order/keys', 'maria', { tables: [ids['table']] }))
      .status,
  ).toBe(200);
  key = String(
    (
      await sql<{ key: string }>('SELECT order_key AS key FROM pos_table WHERE id = $1', [
        ids['table'],
      ])
    )[0]?.key,
  );
  const session = await call('POST', '/api/v1/counter/sessions', 'karim', {
    shop: ids['shop'],
    openingCash: '0',
  });
  expect(session.status, JSON.stringify(session.json)).toBe(201);
  ids['session'] = session.json.session.id;
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('nothing ordered, nothing to pay', async () => {
  const menu = await guest('GET', `${P}/${key}/menu`);
  expect(menu.json.tab).toMatchObject({ pay: true, owed: '0.00' });
  expect((await guest('POST', `${P}/${key}/pay`, {})).status).toBe(409);
});

test('paid at the table: held for the tab, once; the register counts it with the tab’s sale', async () => {
  const ordered = await guest('POST', `${P}/${key}/orders`, {
    key: 'first-order-of-t1',
    lines: [{ product: ids['tea'], quantity: 2 }],
  });
  expect(ordered.status, JSON.stringify(ordered.json)).toBe(201);
  expect((await guest('GET', `${P}/${key}/menu`)).json.tab).toMatchObject({
    pay: true,
    owed: '160.00',
  });

  const pay = await guest('POST', `${P}/${key}/pay`, {});
  expect(pay.status, JSON.stringify(pay.json)).toBe(201);
  expect(pay.json).toMatchObject({ amount: '160.00' });
  // Started a moment ago: another is refused until it is finished.
  expect((await guest('POST', `${P}/${key}/pay`, {})).status).toBe(409);
  const back = await payOnProvider(pay.json.url);
  expect(back).toContain(`/self-order/${key}/page?paid=1`);
  // Held: nothing owed at the table, and no second payment.
  expect((await guest('GET', `${P}/${key}/menu`)).json.tab).toMatchObject({ owed: '0.00' });
  const again = await guest('POST', `${P}/${key}/pay`, {});
  expect(again.status).toBe(409);
  expect(again.json.detail).toContain('with your waiter');

  // The waiter pays the tab at the register: the held payment is there to count.
  const [tab] = await sql<{ id: number }>(
    "SELECT id FROM pos_tab WHERE table_id = $1 AND state = 'open'",
    [ids['table']],
  );
  const prepaid = await call('GET', `/api/v1/counter/tabs/${tab?.id}/prepaid`, 'karim');
  expect(prepaid.status, JSON.stringify(prepaid.json)).toBe(200);
  expect(prepaid.json.prepaid).toEqual([
    { method: ids['bKash'], amount: '160.00', reference: pay.json.reference },
  ]);
  const lines = await sql<{ id: number }>('SELECT id FROM pos_tab_line WHERE tab_id = $1', [
    tab?.id,
  ]);
  const sold = await call('POST', '/api/v1/counter/orders', 'karim', {
    session: ids['session'],
    lines: [{ product: ids['tea'], quantity: '2' }],
    payments: [{ method: ids['bKash'], amount: '160.00', reference: pay.json.reference }],
    origin: { kind: 'tab', tab: tab?.id, lines: lines.map((l) => Number(l.id)) },
  });
  expect(sold.status, JSON.stringify(sold.json)).toBe(201);
  const [paidTab] = await sql<{ state: string }>('SELECT state FROM pos_tab WHERE id = $1', [
    tab?.id,
  ]);
  expect(paidTab?.state).toBe('paid');
  // Counted once: nothing held any more, and the same payment pays no other sale.
  expect(
    (await call('GET', `/api/v1/counter/tabs/${tab?.id}/prepaid`, 'karim')).json.prepaid,
  ).toEqual([]);
  const twice = await call('POST', '/api/v1/counter/orders', 'karim', {
    session: ids['session'],
    lines: [{ product: ids['tea'], quantity: '2' }],
    payments: [{ method: ids['bKash'], amount: '160.00', reference: pay.json.reference }],
  });
  expect(twice.status).toBe(409);
});

test('a shop without a provider’s method takes payment at the register only', async () => {
  expect(
    (
      await call('PATCH', `/api/v1/models/pos.payment.method/${ids['bKash']}`, 'maria', {
        active: false,
      })
    ).status,
  ).toBe(200);
  const menu = await guest('GET', `${P}/${key}/menu`);
  expect(menu.json.tab.pay).toBe(false);
  expect((await guest('POST', `${P}/${key}/pay`, {})).status).toBe(409);
});
