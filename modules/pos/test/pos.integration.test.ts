/**
 * Counter on real PostgreSQL (RFC 0021): a cashier's session opened with its cash; a sale posted whole with two
 * payments, paid at once, the change given; the same sale from the device accepted once; a sale not covered by
 * its payments refused; a cashier sees only their own sessions; closing needs the count and a reason for a
 * difference; one open session per cashier.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accounting } from '@kosh/accounting';
import { contacts } from '@kosh/contacts';
import { createMemoryMailer } from '@kosh/mail';
import { messaging } from '@kosh/messaging';
import { createMemoryMessenger } from '@kosh/notify';
import { permissions } from '@kosh/permissions';
import { product } from '@kosh/product';
import { reporting } from '@kosh/reporting';
import {
  type AppHost,
  applyApps,
  base,
  createAppHost,
  installBase,
  installDefaults,
  prepareApps,
  recordInstalledApps,
} from '@kosh/server';
import { type Driver, orm, pg } from '@kosh/server/orm';
import { type TestDatabase, testDatabase } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { posModule } from '../src/index.js';

const PASSWORD = 'correct horse battery';
const mailer = createMemoryMailer();
const messenger = createMemoryMessenger();
const pos = posModule({ mailer, messenger });
const catalogue = [
  base,
  settings,
  contacts,
  product,
  accounting,
  messaging,
  permissions,
  reporting,
  pos,
];

let container: TestDatabase;
let driver: Driver;
let dir: string;
let host: AppHost;
const tokens = new Map<string, string>();
const ids: Record<string, number> = {};

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
async function call(
  login: string,
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  url: string,
  payload?: unknown,
): Promise<{ status: number; json: Json }> {
  let token = tokens.get(login);
  if (token === undefined) {
    const res = await host.server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { login, password: PASSWORD },
    });
    token = (res.json() as { token: string }).token;
    tokens.set(login, token);
  }
  const res = await host.server.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return { status: res.statusCode, json: res.body === '' ? null : res.json() };
}

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  container = await testDatabase();
  driver = pg.createDriver({
    url: container.getConnectionUri(),
    max: 4,
    parseNumeric: orm.toDecimal,
  });
  dir = await mkdtemp(join(tmpdir(), 'kosh-pos-'));
  await recordInstalledApps(driver, [], [], 'test');
  await applyApps(
    await prepareApps({ driver, catalogue, change: { install: ['settings', 'pos'] }, dir }),
    { driver, dir, actor: 'test' },
  );
  host = await createAppHost({
    databaseUrl: container.getConnectionUri(),
    catalogue,
    migrationsDir: dir,
    logger: false,
    listen: false,
    auth: { secureCookies: false, cacheMs: 0, loginLimit: 0 },
    rateLimit: { max: 0, timeWindow: '1 minute' },
  });
  const auth = host.server.auth;
  if (auth === undefined) throw new Error('base is installed');
  const { company } = await installBase(host.server.shutro, auth, {
    company: { name: 'Padma Traders', currency: 'BDT' },
    admin: { login: 'admin', name: 'Administrator', password: PASSWORD },
  });
  await installDefaults(host.server.shutro, host.server.registry.loaded.modules, { company });
  for (const [login, groups] of [
    ['maria', ['pos.manager', 'product.manager', 'account.manager']],
    ['rahim', ['pos.cashier']],
    ['sam', ['pos.cashier']],
    // Nobody at the Counter: the receipts are not hers to look up.
    ['nadia', ['product.manager']],
  ] as const)
    await auth.createUser({
      login,
      name: login,
      password: PASSWORD,
      company,
      companies: [company],
      groups: [...groups],
    });
  const tea = await call('maria', 'POST', '/api/v1/models/product.product', {
    name: 'Tea 500 g',
    listPrice: '250',
    standardPrice: '180',
  });
  expect(tea.status, JSON.stringify(tea.json)).toBe(201);
  ids['tea'] = tea.json.id;
  const shop = await call('maria', 'POST', '/api/v1/models/pos.shop', {
    name: 'Padma Shop',
    pricesIncludeTax: true,
    // The tea sold loose, one key at the register (RFC 0040).
    quickKeys: { set: [ids['tea']] },
    methods: {
      create: [
        { name: 'Cash', kind: 'cash', sequence: 1 },
        { name: 'Card', kind: 'card', sequence: 2 },
      ],
    },
  });
  expect(shop.status, JSON.stringify(shop.json)).toBe(201);
  ids['shop'] = shop.json.id;
  const shops = await call('rahim', 'GET', '/api/v1/counter/shops');
  expect(shops.status, JSON.stringify(shops.json)).toBe(200);
  for (const m of shops.json.shops[0].methods as { id: number; kind: string }[]) ids[m.kind] = m.id;
  expect(shops.json.shops[0].quickKeys).toEqual([ids['tea']]);
  // How its scale prints labels (RFC 0040 §2): weights after 21, prices after 22, five digits of the item.
  expect(shops.json.shops[0].scale).toEqual({
    weightPrefix: '21',
    pricePrefix: '22',
    itemDigits: 5,
  });
  // The payment screen (RFC 0040 §4): the notes to tap, and the receipt printed with a button by default.
  expect(shops.json.shops[0].cashNotes).toEqual(['1000', '500', '200', '100', '50', '20', '10']);
  expect(shops.json.shops[0].receiptPrinting).toBe('ask');
  for (const bad of [
    { weightPrefix: '19' },
    { pricePrefix: '21' },
    { scaleItemDigits: 8 },
    { cashNotes: '500,abc' },
    { cashNotes: '0,100' },
  ])
    expect(
      (await call('maria', 'PATCH', `/api/v1/models/pos.shop/${ids['shop']}`, bad)).status,
    ).toBe(422);
}, 240_000);

afterAll(async () => {
  await host?.close();
  await driver?.end();
  await container?.stop();
  await rm(dir, { recursive: true, force: true });
});

test('a session opened with its cash; the catalogue for the register; one open session per cashier', async () => {
  expect(
    (await call('rahim', 'GET', `/api/v1/counter/session?shop=${ids['shop']}`)).json.session,
  ).toBeNull();
  const opened = await call('rahim', 'POST', '/api/v1/counter/sessions', {
    shop: ids['shop'],
    openingCash: '1000',
  });
  expect(opened.status, JSON.stringify(opened.json)).toBe(201);
  expect(opened.json.session.state).toBe('open');
  expect(Number(opened.json.session.openingCash)).toBe(1000);
  expect(Number(opened.json.session.expectedCash)).toBe(1000);
  ids['session'] = opened.json.session.id;
  const again = await call('rahim', 'POST', '/api/v1/counter/sessions', {
    shop: ids['shop'],
    openingCash: '5',
  });
  expect(again.status).toBe(422);
  const catalogue = await call('rahim', 'GET', `/api/v1/counter/catalogue?shop=${ids['shop']}`);
  // Plain products carry no family (variants do: RFC 0030 §3.4).
  expect(catalogue.json.products[0]).toMatchObject({ template: null, values: [] });
  expect(catalogue.json.products.map((p: { name: string }) => p.name)).toContain('Tea 500 g');
});

test('a sale with two payments, paid at once, the change given; the device sends it twice, accepted once', async () => {
  const sale = {
    session: ids['session'],
    clientId: 'device-1-0001',
    lines: [{ product: ids['tea'], quantity: '2' }],
    payments: [
      { method: ids['card'], amount: '300' },
      { method: ids['cash'], amount: '250' },
    ],
  };
  const first = await call('rahim', 'POST', '/api/v1/counter/orders', sale);
  expect(first.status, JSON.stringify(first.json)).toBe(201);
  expect(first.json.order.state).toBe('paid');
  expect(Number(first.json.order.total)).toBe(500);
  expect(Number(first.json.order.amountPaid)).toBe(550);
  expect(Number(first.json.order.change)).toBe(50);
  const second = await call('rahim', 'POST', '/api/v1/counter/orders', sale);
  expect(second.status).toBe(200);
  expect(second.json).toMatchObject({ repeated: true, order: { id: first.json.order.id } });
  // The drawer: 1,000 + 250 in cash − 50 change.
  const session = await call('rahim', 'GET', `/api/v1/counter/session?shop=${ids['shop']}`);
  expect(Number(session.json.session.expectedCash)).toBe(1200);
  expect(session.json.session.orderCount).toBe(1);
  expect(Number(session.json.session.total)).toBe(500);
});

test('a sale not covered by its payments is refused; a cashier sees only their own sessions', async () => {
  const short = await call('rahim', 'POST', '/api/v1/counter/orders', {
    session: ids['session'],
    lines: [{ product: ids['tea'], quantity: '1' }],
    payments: [{ method: ids['cash'], amount: '100' }],
  });
  expect(short.status).toBe(409);
  expect(short.json.detail).toContain('cover the total');
  const mine = await call('sam', 'GET', '/api/v1/models/pos.session?fields=name');
  expect(mine.json.items).toEqual([]);
  expect(
    (await call('sam', 'GET', `/api/v1/counter/session?shop=${ids['shop']}`)).json.session,
  ).toBeNull();
  expect(
    (await call('maria', 'GET', '/api/v1/models/pos.session?fields=name')).json.items,
  ).toHaveLength(1);
});

test('closing: the count is needed, a difference needs a reason; closed with the difference kept', async () => {
  const noCount = await call(
    'rahim',
    'POST',
    `/api/v1/counter/sessions/${ids['session']}/close`,
    {},
  );
  expect(noCount.status).toBe(422);
  const unexplained = await call(
    'rahim',
    'POST',
    `/api/v1/counter/sessions/${ids['session']}/close`,
    {
      closingCash: '1150',
    },
  );
  expect(unexplained.status).toBe(422);
  expect(unexplained.json.detail).toContain('why');
  const closed = await call('rahim', 'POST', `/api/v1/counter/sessions/${ids['session']}/close`, {
    closingCash: '1150',
    differenceReason: 'A 50 note given as change by mistake',
  });
  expect(closed.status, JSON.stringify(closed.json)).toBe(200);
  expect(closed.json.session.state).toBe('closed');
  expect(Number(closed.json.session.closingDifference)).toBe(-50);
  expect(
    (await call('rahim', 'GET', `/api/v1/counter/session?shop=${ids['shop']}`)).json.session,
  ).toBeNull();
  // A receipt for the sale, through the record's templates.
  const templates = await call('rahim', 'GET', '/api/v1/models/pos.order/documents');
  expect(templates.status, JSON.stringify(templates.json)).toBe(200);
  const receiptTemplate = (templates.json.templates as { id: number; name: string }[]).find(
    (tpl) => tpl.name === 'Receipt',
  );
  expect(receiptTemplate).toBeDefined();
  const order = (await call('rahim', 'GET', '/api/v1/models/pos.order?fields=name')).json.items[0];
  const receipt = await host.server.app.inject({
    method: 'POST',
    url: `/api/v1/models/pos.order/documents/${receiptTemplate?.id}?format=html`,
    headers: { authorization: `Bearer ${tokens.get('rahim')}` },
    payload: { ids: [order.id] },
  });
  expect(receipt.statusCode, receipt.body.slice(0, 200)).toBe(200);
  expect(receipt.body).toContain('Tea 500 g');
});

test('step 2: a closed session books one posted entry; the receipt goes by email and by text', async () => {
  // The chart, the shop's sales journal and the methods' journals.
  const me = await call('maria', 'GET', '/api/v1/auth/me');
  const installed = await call('maria', 'POST', '/api/v1/accounting/charts/install', {
    template: 'generic',
  });
  expect(installed.status, `${JSON.stringify(installed.json)} as ${JSON.stringify(me.json)}`).toBe(
    200,
  );
  const journals = (await call('maria', 'GET', '/api/v1/models/account.journal?fields=code')).json
    .items as { id: number; code: string }[];
  const journal = (code: string) => journals.find((j) => j.code === code)?.id;
  expect(journal('INV')).toBeTruthy();
  expect(
    (
      await call('maria', 'PATCH', `/api/v1/models/pos.shop/${ids['shop']}`, {
        salesJournal: journal('INV'),
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await call('maria', 'PATCH', `/api/v1/models/pos.payment.method/${ids['cash']}`, {
        journal: journal('CSH'),
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await call('maria', 'PATCH', `/api/v1/models/pos.payment.method/${ids['card']}`, {
        journal: journal('BNK'),
      })
    ).status,
  ).toBe(200);
  // Another cashier's session: a sale half by card, half in cash, then closed on the count.
  const opened = await call('sam', 'POST', '/api/v1/counter/sessions', {
    shop: ids['shop'],
    openingCash: '100',
  });
  expect(opened.status, JSON.stringify(opened.json)).toBe(201);
  const session = opened.json.session.id;
  const sale = await call('sam', 'POST', '/api/v1/counter/orders', {
    session,
    lines: [{ product: ids['tea'], quantity: '2' }],
    payments: [
      { method: ids['card'], amount: '300' },
      { method: ids['cash'], amount: '200' },
    ],
  });
  expect(sale.status, JSON.stringify(sale.json)).toBe(201);
  const closed = await call('sam', 'POST', `/api/v1/counter/sessions/${session}/close`, {
    closingCash: '300',
  });
  expect(closed.status, JSON.stringify(closed.json)).toBe(200);
  const read = await call('maria', 'GET', `/api/v1/models/pos.session/${session}?fields=entry`);
  const entryId = read.json.entry?.id ?? read.json.entry;
  expect(entryId).toBeTruthy();
  const entry = await call(
    'maria',
    'GET',
    `/api/v1/models/account.move/${entryId}?fields=state,kind,ref`,
  );
  expect(entry.json).toMatchObject({ state: 'posted', kind: 'entry' });
  const lines = (
    await call(
      'maria',
      'GET',
      `/api/v1/models/account.move.line?filter=${encodeURIComponent(JSON.stringify({ move: entryId }))}&fields=debit,credit,name`,
    )
  ).json.items as { debit: unknown; credit: unknown; name: string }[];
  const amount = (v: unknown) => Number((v as { amount?: unknown })?.amount ?? v);
  const debit = lines.reduce((sum, l) => sum + amount(l.debit), 0);
  const credit = lines.reduce((sum, l) => sum + amount(l.credit), 0);
  expect(debit).toBeCloseTo(500, 2);
  expect(debit).toBeCloseTo(credit, 2);
  // The receipt by email (the document) and by text (a summary).
  const sent = await call('sam', 'POST', `/api/v1/counter/orders/${sale.json.order.id}/receipt`, {
    email: 'buyer@example.test',
    phone: '+8801711000000',
  });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  expect(sent.json.sent).toEqual(['email', 'sms']);
  expect(mailer.sent).toHaveLength(1);
  expect(mailer.sent[0]?.subject).toMatch(/^Receipt R/);
  expect(mailer.sent[0]?.html).toContain('Tea 500 g');
  expect(messenger.sent).toHaveLength(1);
  expect(messenger.sent[0]?.text).toContain('Total 500');
  // The receipt for the till's roll (RFC 0041 item 10, part 3b): text lines the device bridge prints, and the
  // drawer opened with it as cash was paid; a width beyond what a roll holds is refused.
  const roll = await call(
    'sam',
    'GET',
    `/api/v1/counter/orders/${sale.json.order.id}/receipt-lines`,
  );
  expect(roll.status, JSON.stringify(roll.json)).toBe(200);
  expect(roll.json.cash).toBe(true);
  const texts = (roll.json.lines as { text: string }[]).map((l) => l.text);
  expect(texts[1]).toMatch(/^Receipt R/);
  expect(texts.some((t) => t.startsWith('Tea 500 g'))).toBe(true);
  expect(texts.find((t) => t.startsWith('TOTAL'))).toMatch(/ 500\.00$/);
  expect(texts.every((t) => t.length <= 42)).toBe(true);
  expect(roll.json.lines[0]).toMatchObject({ bold: true, center: true });
  expect(
    (
      await call(
        'sam',
        'GET',
        `/api/v1/counter/orders/${sale.json.order.id}/receipt-lines?width=90`,
      )
    ).status,
  ).toBe(400);
});

test('step 3: a refund with its reason is a negative sale paid back, linked; only the own open session or a manager; the entry nets it', async () => {
  // Sam's new session: a sale of two teas, one brought back.
  const opened = await call('sam', 'POST', '/api/v1/counter/sessions', {
    shop: ids['shop'],
    openingCash: '0',
  });
  expect(opened.status, JSON.stringify(opened.json)).toBe(201);
  const session = opened.json.session.id;
  const sale = await call('sam', 'POST', '/api/v1/counter/orders', {
    session,
    lines: [{ product: ids['tea'], quantity: '2' }],
    payments: [{ method: ids['cash'], amount: '500' }],
  });
  expect(sale.status, JSON.stringify(sale.json)).toBe(201);
  const noReason = await call(
    'sam',
    'POST',
    `/api/v1/counter/orders/${sale.json.order.id}/refund`,
    {
      session,
      lines: [{ product: ids['tea'], quantity: '1' }],
    },
  );
  expect(noReason.status).toBe(422);
  const tooMany = await call('sam', 'POST', `/api/v1/counter/orders/${sale.json.order.id}/refund`, {
    session,
    reason: 'Broken seal',
    lines: [{ product: ids['tea'], quantity: '3' }],
  });
  expect(tooMany.status).toBe(422);
  const refund = await call('sam', 'POST', `/api/v1/counter/orders/${sale.json.order.id}/refund`, {
    session,
    reason: 'Broken seal',
    lines: [{ product: ids['tea'], quantity: '1' }],
  });
  expect(refund.status, JSON.stringify(refund.json)).toBe(201);
  expect(refund.json.order).toMatchObject({ state: 'paid' });
  expect(Number(refund.json.order.total)).toBe(-250);
  expect(Number(refund.json.order.change)).toBe(0);
  const linked = await call(
    'sam',
    'GET',
    `/api/v1/models/pos.order/${refund.json.order.id}?fields=refundOf,refundReason`,
  );
  expect(linked.json.refundOf?.id ?? linked.json.refundOf).toBe(sale.json.order.id);
  expect(linked.json.refundReason).toBe('Broken seal');
  // A sale of Sam's earlier, closed session: not this session's, and Sam is no manager.
  const earlier = (
    await call(
      'sam',
      'GET',
      `/api/v1/models/pos.order?filter=${encodeURIComponent(JSON.stringify({ state: 'paid', 'session.state': 'closed' }))}&fields=name`,
    )
  ).json.items as { id: number }[];
  expect(earlier.length).toBeGreaterThan(0);
  const other = earlier[0] as { id: number };
  const forbidden = await call('sam', 'POST', `/api/v1/counter/orders/${other.id}/refund`, {
    session,
    reason: 'Changed mind',
  });
  expect(forbidden.status, JSON.stringify(forbidden.json)).toBe(403);
  // Maria, a manager, refunds it in full into her own open session.
  const hers = await call('maria', 'POST', '/api/v1/counter/sessions', {
    shop: ids['shop'],
    openingCash: '1000',
  });
  expect(hers.status, JSON.stringify(hers.json)).toBe(201);
  const managerRefund = await call('maria', 'POST', `/api/v1/counter/orders/${other.id}/refund`, {
    session: hers.json.session.id,
    reason: 'Changed mind',
  });
  expect(managerRefund.status, JSON.stringify(managerRefund.json)).toBe(201);
  expect(Number(managerRefund.json.order.total)).toBeLessThan(0);
  // Sam's session expects 250 in the drawer (500 taken, 250 given back) and books the net.
  const read = await call(
    'maria',
    'GET',
    `/api/v1/models/pos.session/${session}?fields=expectedCash`,
  );
  expect(Number(read.json.expectedCash)).toBe(250);
  const closed = await call('sam', 'POST', `/api/v1/counter/sessions/${session}/close`, {
    closingCash: '250',
  });
  expect(closed.status, JSON.stringify(closed.json)).toBe(200);
  const booked = await call('maria', 'GET', `/api/v1/models/pos.session/${session}?fields=entry`);
  const entryId = booked.json.entry?.id ?? booked.json.entry;
  expect(entryId).toBeTruthy();
  const lines = (
    await call(
      'maria',
      'GET',
      `/api/v1/models/account.move.line?filter=${encodeURIComponent(JSON.stringify({ move: entryId }))}&fields=debit,credit`,
    )
  ).json.items as { debit: unknown; credit: unknown }[];
  const amount = (v: unknown) => Number((v as { amount?: unknown })?.amount ?? v);
  expect(lines.reduce((sum, l) => sum + amount(l.debit), 0)).toBeCloseTo(250, 2);
  expect(lines.reduce((sum, l) => sum + amount(l.credit), 0)).toBeCloseTo(250, 2);
});

test('the shop’s price list prices the catalogue and a line sold without a price (RFC 0028)', async () => {
  const list = await call('maria', 'POST', '/api/v1/models/product.pricelist', {
    name: 'Counter offer',
    rules: { create: [{ appliesTo: 'all', compute: 'discount', discount: '20' }] },
  });
  expect(list.status, JSON.stringify(list.json)).toBe(201);
  expect(
    (
      await call('maria', 'PATCH', `/api/v1/models/pos.shop/${ids['shop']}`, {
        pricelist: list.json.id,
      })
    ).status,
  ).toBe(200);
  const catalogue = await call('rahim', 'GET', `/api/v1/counter/catalogue?shop=${ids['shop']}`);
  expect(catalogue.status, JSON.stringify(catalogue.json)).toBe(200);
  const tea = (catalogue.json.products as { id: number; price: string }[]).find(
    (p) => p.id === ids['tea'],
  );
  expect(Number(tea?.price)).toBe(200);
  const opened = await call('rahim', 'POST', '/api/v1/counter/sessions', {
    shop: ids['shop'],
    openingCash: '100',
  });
  expect(opened.status, JSON.stringify(opened.json)).toBe(201);
  const sale = await call('rahim', 'POST', '/api/v1/counter/orders', {
    session: opened.json.session.id,
    lines: [{ product: ids['tea'], quantity: '1' }],
    payments: [{ method: ids['cash'], amount: '200' }],
  });
  expect(sale.status, JSON.stringify(sale.json)).toBe(201);
  const lines = (
    await call(
      'maria',
      'GET',
      `/api/v1/models/pos.order.line?fields=priceUnit&filter=${encodeURIComponent(JSON.stringify({ order: sale.json.order.id }))}`,
    )
  ).json.items as { priceUnit: string }[];
  expect(lines.map((l) => Number(l.priceUnit))).toEqual([200]);
});

test('the customer of a sale is named by a phone number or an email: one contact or none, by people of the Counter', async () => {
  const rina = await call('maria', 'POST', '/api/v1/models/res.partner', {
    name: 'Rina Akter',
    email: 'rina@example.com',
    mobile: '+880 1711-000111',
  });
  expect(rina.status, JSON.stringify(rina.json)).toBe(201);
  for (const twin of [
    { name: 'Karim Uddin', phone: '01999 555 444' },
    { name: 'Salma Uddin', mobile: '01999-555444' },
  ])
    expect((await call('maria', 'POST', '/api/v1/models/res.partner', twin)).status).toBe(201);
  const find = (login: string, q: string) =>
    call(login, 'GET', `/api/v1/counter/customers?shop=${ids['shop']}&q=${encodeURIComponent(q)}`);
  // However the number was written down, and however it is typed.
  const byPhone = await find('rahim', '880 1711 000111');
  expect(byPhone.status, JSON.stringify(byPhone.json)).toBe(200);
  expect(byPhone.json.customer).toEqual({
    partner: rina.json.id,
    name: 'Rina Akter',
    note: null,
    ownPrices: false,
  });
  expect((await find('rahim', 'RINA@example.com')).json.customer.partner).toBe(rina.json.id);
  // Typed without the country code, as cashiers do: the last ten digits are the number.
  expect((await find('rahim', '01711000111')).json.customer.partner).toBe(rina.json.id);
  expect((await find('rahim', '1711000111')).json.customer.partner).toBe(rina.json.id);
  // Nobody's address, a part of a number: nobody; too little to look for.
  expect((await find('rahim', 'nobody@example.com')).status).toBe(404);
  expect((await find('rahim', '000111')).status).toBe(404);
  expect((await find('rahim', 'Ri')).status).toBe(400);
  // A number two contacts share, or a name: the contacts to choose from, told apart by the end of their number.
  const shared = await find('rahim', '01999555444');
  expect(shared.status, JSON.stringify(shared.json)).toBe(200);
  expect(shared.json.customer).toBeUndefined();
  expect(
    (shared.json.choices as { name: string; hint: string }[]).map((c) => [c.name, c.hint]).sort(),
  ).toEqual([
    ['Karim Uddin', '…5444'],
    ['Salma Uddin', '…5444'],
  ]);
  const byName = (await find('rahim', 'uddin')).json.choices as { partner: number; name: string }[];
  expect(byName.map((c) => c.name).sort()).toEqual(['Karim Uddin', 'Salma Uddin']);
  // The one picked names the sale's customer.
  const salma = byName.find((c) => c.name === 'Salma Uddin');
  expect((await find('rahim', `partner:${salma?.partner}`)).json.customer).toMatchObject({
    partner: salma?.partner,
    name: 'Salma Uddin',
  });
  expect((await find('rahim', 'partner:999999')).status).toBe(404);
  // The sale carries the customer named.
  const session = await call('rahim', 'GET', `/api/v1/counter/session?shop=${ids['shop']}`);
  const price = Number(
    (
      (await call('rahim', 'GET', `/api/v1/counter/catalogue?shop=${ids['shop']}`)).json
        .products as { id: number; price: string }[]
    ).find((p) => p.id === ids['tea'])?.price,
  );
  const sale = await call('rahim', 'POST', '/api/v1/counter/orders', {
    session: session.json.session.id,
    partner: byPhone.json.customer.partner,
    lines: [{ product: ids['tea'], quantity: '1' }],
    payments: [{ method: ids['cash'], amount: String(price) }],
  });
  expect(sale.status, JSON.stringify(sale.json)).toBe(201);
  const kept = await call(
    'maria',
    'GET',
    `/api/v1/models/pos.order/${sale.json.order.id}?fields=partner`,
  );
  expect(kept.json.partner?.id ?? kept.json.partner).toBe(rina.json.id);
});

test('a receipt scanned at the till: the sale its reference names, for those who may read it', async () => {
  const [mine] = (
    await call(
      'sam',
      'GET',
      `/api/v1/models/pos.order?filter=${encodeURIComponent(JSON.stringify({ state: 'paid' }))}&fields=name,total&limit=1`,
    )
  ).json.items as { id: number; name: string; total: string }[];
  expect(mine).toBeDefined();
  const found = await call(
    'sam',
    'GET',
    `/api/v1/counter/sales?name=${encodeURIComponent(mine?.name ?? '')}`,
  );
  expect(found.status, JSON.stringify(found.json)).toBe(200);
  expect(found.json.order).toMatchObject({ id: mine?.id, name: mine?.name, state: 'paid' });
  expect(Number(found.json.order.total)).toBe(Number(mine?.total));
  // No such receipt; too short to be one.
  expect((await call('sam', 'GET', '/api/v1/counter/sales?name=NO-SUCH-SALE')).status).toBe(404);
  expect((await call('sam', 'GET', '/api/v1/counter/sales?name=ab')).status).toBe(400);
  const outsider = await call(
    'nadia',
    'GET',
    `/api/v1/counter/sales?name=${encodeURIComponent(mine?.name ?? '')}`,
  );
  expect(outsider.status, JSON.stringify(outsider.json)).toBe(403);
});

test('a held sale waits for any register of the shop and is recalled once (RFC 0040 §6)', async () => {
  const sessionOf = async (login: 'rahim' | 'sam'): Promise<number> => {
    const open = (await call(login, 'GET', `/api/v1/counter/session?shop=${ids['shop']}`)).json
      .session as { id: number } | null;
    if (open !== null) return open.id;
    const made = await call(login, 'POST', '/api/v1/counter/sessions', {
      shop: ids['shop'],
      openingCash: '0',
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json.session.id;
  };
  const rahims = await sessionOf('rahim');
  const sams = await sessionOf('sam');
  const hold = (login: 'rahim' | 'sam' | 'nadia', body: Record<string, unknown>) =>
    call(login, 'POST', '/api/v1/counter/held', body);
  const line = { product: ids['tea'], quantity: '2' };
  const held = await hold('rahim', {
    session: rahims,
    label: 'Mr Karim',
    lines: [line],
    total: '240',
  });
  expect(held.status, JSON.stringify(held.json)).toBe(201);
  expect(held.json.held).toMatchObject({ label: 'Mr Karim', lines: [line], heldBy: 'rahim' });
  // Nothing to hold, a quantity of nothing, a product nobody has, another cashier's session, no name.
  for (const [body, status] of [
    [{ session: rahims, label: 'X', lines: [] }, 400],
    [{ session: rahims, label: 'X', lines: [{ ...line, quantity: '0' }] }, 400],
    [{ session: rahims, label: 'X', lines: [{ product: 999_999, quantity: '1' }] }, 422],
    [{ session: sams, label: 'X', lines: [line] }, 404],
    [{ session: rahims, label: ' ', lines: [line] }, 400],
  ] as const)
    expect((await hold('rahim', body)).status, JSON.stringify(body)).toBe(status);
  // Another register of the shop sees it; someone outside the Counter does not.
  const seen = await call('sam', 'GET', `/api/v1/counter/held?shop=${ids['shop']}`);
  expect(seen.json.held.map((h: { id: number }) => h.id)).toContain(held.json.held.id);
  expect((await call('nadia', 'GET', `/api/v1/counter/held?shop=${ids['shop']}`)).status).toBe(403);
  // Two registers recall it at once: served once.
  const recalls = await Promise.all(
    (['rahim', 'sam'] as const).map((login) =>
      call(login, 'POST', `/api/v1/counter/held/${held.json.held.id}/recall`),
    ),
  );
  // The other finds it gone (404) or is refused as a conflict (409) when both deleted at the same instant.
  const statuses = recalls.map((r) => r.status).sort();
  expect(statuses[0], JSON.stringify(recalls.map((r) => r.json))).toBe(200);
  expect([404, 409], JSON.stringify(recalls.map((r) => r.json))).toContain(statuses[1]);
  const served = recalls.find((r) => r.status === 200);
  expect(served?.json.held).toMatchObject({ label: 'Mr Karim', lines: [line], total: '240' });
  expect(
    (await call('sam', 'GET', `/api/v1/counter/held?shop=${ids['shop']}`)).json.held.map(
      (h: { id: number }) => h.id,
    ),
  ).not.toContain(held.json.held.id);
});

test('the customer display shows what the register wrote, for the session’s cashier (RFC 0040 §5)', async () => {
  const session = (await call('rahim', 'GET', `/api/v1/counter/session?shop=${ids['shop']}`)).json
    .session.id as number;
  const url = `/api/v1/counter/sessions/${session}/display`;
  const empty = await call('rahim', 'GET', url);
  expect(empty.status, JSON.stringify(empty.json)).toBe(200);
  expect(empty.json).toMatchObject({ id: null, shows: null, open: true });
  const first = await call('rahim', 'PUT', url, { shows: { stage: 'sale', total: '240' } });
  expect(first.status, JSON.stringify(first.json)).toBe(200);
  const second = await call('rahim', 'PUT', url, { shows: { stage: 'paying', due: '240' } });
  expect(second.json.id).toBe(first.json.id);
  expect((await call('rahim', 'GET', url)).json).toMatchObject({
    id: first.json.id,
    shows: { stage: 'paying', due: '240' },
  });
  expect((await call('rahim', 'PUT', url, { shows: [1, 2] })).status).toBe(400);
  // Another cashier's session, and someone outside the Counter.
  expect((await call('sam', 'PUT', url, { shows: { stage: 'sale' } })).status).toBe(404);
  expect((await call('nadia', 'GET', url)).status).toBe(403);
});

test('a manager’s PIN allows a discount or cash out once; wrong PINs pause the register (RFC 0040 §6)', async () => {
  const session = (await call('rahim', 'GET', `/api/v1/counter/session?shop=${ids['shop']}`)).json
    .session.id as number;
  // Only managers set a PIN, never a guessable one, never one another manager has.
  expect((await call('rahim', 'PUT', '/api/v1/counter/pin', { pin: '2580' })).status).toBe(403);
  for (const weak of ['1234', '1111', '98765', '12a4', '123'])
    expect((await call('maria', 'PUT', '/api/v1/counter/pin', { pin: weak })).status, weak).toBe(
      422,
    );
  expect((await call('maria', 'PUT', '/api/v1/counter/pin', { pin: '2580' })).status).toBe(200);
  expect((await call('maria', 'GET', '/api/v1/counter/pin')).json).toEqual({
    manager: true,
    set: true,
  });
  expect((await call('rahim', 'GET', '/api/v1/counter/pin')).json).toEqual({
    manager: false,
    set: false,
  });
  const pins = (await call('maria', 'GET', '/api/v1/models/pos.pin?fields=pinHash')).status;
  expect(pins).toBe(403);

  // A discount beyond the cashier's limit (0 % here) needs a manager.
  const sale = (extra: Record<string, unknown>, clientId: string) => ({
    session,
    clientId,
    lines: [{ product: ids['tea'], quantity: '1', discount: '10', ...extra }],
    payments: [{ method: ids['cash'], amount: '1000' }],
  });
  const alone = await call('rahim', 'POST', '/api/v1/counter/orders', sale({}, 'pin-1'));
  expect(alone.status, JSON.stringify(alone.json)).toBe(403);
  const approve = (pin: string, action = 'override') =>
    call('rahim', 'POST', '/api/v1/counter/approvals', {
      session,
      pin,
      action,
      reason: 'Damaged box',
    });
  const wrong = await approve('9999');
  expect(wrong.status).toBe(403);
  expect(wrong.json.triesLeft).toBe(2);
  const allowed = await approve('2580');
  expect(allowed.status, JSON.stringify(allowed.json)).toBe(201);
  expect(allowed.json.approval.manager).toBe('maria');
  const sold = await call(
    'rahim',
    'POST',
    '/api/v1/counter/orders',
    sale({ approval: allowed.json.approval.id }, 'pin-2'),
  );
  expect(sold.status, JSON.stringify(sold.json)).toBe(201);
  const [line] = (
    await call(
      'maria',
      'GET',
      `/api/v1/models/pos.order.line?fields=discount,approvedBy,overrideReason&filter=${encodeURIComponent(JSON.stringify({ order: sold.json.order.id }))}`,
    )
  ).json.items as { discount: string; approvedBy: unknown; overrideReason: string }[];
  expect(Number(line?.discount)).toBe(10);
  expect(line?.overrideReason).toBe('Damaged box');
  expect(line?.approvedBy).toBeTruthy();
  // Used once.
  const again = await call(
    'rahim',
    'POST',
    '/api/v1/counter/orders',
    sale({ approval: allowed.json.approval.id }, 'pin-3'),
  );
  expect(again.status, JSON.stringify(again.json)).toBe(403);

  // Cash in with its reason; cash out only with a manager's approval for it.
  const expected = async () =>
    Number(
      (await call('rahim', 'GET', `/api/v1/counter/session?shop=${ids['shop']}`)).json.session
        .expectedCash,
    );
  const before = await expected();
  const cash = (body: Record<string, unknown>) =>
    call('rahim', 'POST', `/api/v1/counter/sessions/${session}/cash`, body);
  expect((await cash({ kind: 'in', amount: '500', reason: 'Float' })).status).toBe(201);
  expect(await expected()).toBe(before + 500);
  expect((await cash({ kind: 'out', amount: '200', reason: 'Milk supplier' })).status).toBe(403);
  expect((await cash({ kind: 'in', amount: '0', reason: 'Nothing' })).status).toBe(400);
  expect((await cash({ kind: 'in', amount: '5', reason: '' })).status).toBe(400);
  // An approval for a discount does not take cash out.
  const forPrice = await approve('2580');
  expect(
    (
      await cash({
        kind: 'out',
        amount: '200',
        reason: 'Milk',
        approval: forPrice.json.approval.id,
      })
    ).status,
  ).toBe(403);
  const forCash = await approve('2580', 'cash_out');
  expect(
    (await cash({ kind: 'out', amount: '200', reason: 'Milk', approval: forCash.json.approval.id }))
      .status,
  ).toBe(201);
  expect(await expected()).toBe(before + 300);
  // Another cashier cannot use this register's approvals or move its cash.
  expect(
    (
      await call('sam', 'POST', `/api/v1/counter/sessions/${session}/cash`, {
        kind: 'in',
        amount: '5',
        reason: 'x',
      })
    ).status,
  ).toBe(404);

  // A held sale nobody came back for: voided with the reason and a manager's approval for a void — never by the
  // cashier alone, never through the API's delete.
  const held = await call('rahim', 'POST', '/api/v1/counter/held', {
    session,
    label: 'Left at the counter',
    lines: [{ product: ids['tea'], quantity: '1' }],
    total: '250',
  });
  expect(held.status, JSON.stringify(held.json)).toBe(201);
  const heldId = held.json.held.id as number;
  const voiding = (body: Record<string, unknown>) =>
    call('rahim', 'POST', `/api/v1/counter/held/${heldId}/void`, {
      session,
      reason: 'Never came back',
      ...body,
    });
  expect((await voiding({})).status).toBe(403);
  expect(
    (await call('rahim', 'GET', `/api/v1/counter/held?shop=${ids['shop']}`)).json.held.length,
  ).toBeGreaterThan(0);
  const deleted = await host.server.app.inject({
    method: 'DELETE',
    url: `/api/v1/models/pos.held/${heldId}`,
    headers: { authorization: `Bearer ${tokens.get('rahim')}` },
  });
  expect(deleted.statusCode).toBe(403);
  const forCashOut = await approve('2580', 'cash_out');
  expect((await voiding({ approval: forCashOut.json.approval.id })).status).toBe(403);
  const forVoid = await approve('2580', 'void');
  expect(forVoid.status, JSON.stringify(forVoid.json)).toBe(201);
  const voided = await voiding({ approval: forVoid.json.approval.id });
  expect(voided.status, JSON.stringify(voided.json)).toBe(200);
  expect(
    (await call('rahim', 'GET', `/api/v1/counter/held?shop=${ids['shop']}`)).json.held.map(
      (h: { id: number }) => h.id,
    ),
  ).not.toContain(heldId);
  expect((await voiding({ approval: forVoid.json.approval.id })).status).toBe(404);

  // Three wrong PINs in a row pause the register: even the right one waits.
  expect((await approve('1357')).status).toBe(403);
  expect((await approve('1358')).status).toBe(403);
  const paused = await approve('1359');
  expect(paused.status).toBe(429);
  expect((await approve('2580')).status).toBe(429);
});

test('part of a sale back, never more than sold; the X report while open, the Z report frozen at close (RFC 0040 §7)', async () => {
  const session = (await call('sam', 'GET', `/api/v1/counter/session?shop=${ids['shop']}`)).json
    .session.id as number;
  const sold = await call('sam', 'POST', '/api/v1/counter/orders', {
    session,
    clientId: 'z-1',
    lines: [{ product: ids['tea'], quantity: '3' }],
    payments: [{ method: ids['cash'], amount: '1000' }],
  });
  expect(sold.status, JSON.stringify(sold.json)).toBe(201);
  const sale = sold.json.order as { id: number; name: string; total: string };
  const refund = (body: Record<string, unknown>) =>
    call('sam', 'POST', `/api/v1/counter/orders/${sale.id}/refund`, {
      session,
      reason: 'Torn pack',
      ...body,
    });
  // One back, then the rest (two), then nothing is left to take back.
  const one = await refund({ lines: [{ product: ids['tea'], quantity: '1' }] });
  expect(one.status, JSON.stringify(one.json)).toBe(201);
  expect(Number(one.json.order.lines[0].quantity)).toBe(-1);
  expect((await refund({ lines: [{ product: ids['tea'], quantity: '3' }] })).status).toBe(422);
  const found = await call(
    'sam',
    'GET',
    `/api/v1/counter/sales?name=${encodeURIComponent(sale.name)}`,
  );
  expect(found.json.order.lines[0].returned).toBe('1');
  const rest = await refund({});
  expect(rest.status, JSON.stringify(rest.json)).toBe(201);
  expect(Number(rest.json.order.lines[0].quantity)).toBe(-2);
  expect((await refund({})).status).toBe(422);

  // The X report: what the session holds now.
  await call('sam', 'POST', `/api/v1/counter/sessions/${session}/cash`, {
    kind: 'in',
    amount: '100',
    reason: 'Float',
  });
  const x = await call('sam', 'GET', `/api/v1/counter/sessions/${session}/report`);
  expect(x.status, JSON.stringify(x.json)).toBe(200);
  expect(x.json).toMatchObject({ kind: 'X', cashIn: '100.00', cashOut: '0.00' });
  expect(x.json.returns.count).toBeGreaterThanOrEqual(2);
  expect(x.json.last).toBe(sale.name);
  const cash = (
    x.json.byMethod as { kind: string; sales: string; returns: string; net: string }[]
  ).find((m) => m.kind === 'cash');
  expect(Number(cash?.net)).toBeCloseTo(Number(cash?.sales) - Number(cash?.returns), 2);
  // Not someone else's register: another cashier, or someone outside the Counter.
  expect((await call('rahim', 'GET', `/api/v1/counter/sessions/${session}/report`)).status).toBe(
    404,
  );
  expect((await call('nadia', 'GET', `/api/v1/counter/sessions/${session}/report`)).status).toBe(
    403,
  );

  // Closed: the Z report, its figures written on the session once.
  const closed = await call('sam', 'POST', `/api/v1/counter/sessions/${session}/close`, {
    closingCash: x.json.expectedCash,
  });
  expect(closed.status, JSON.stringify(closed.json)).toBe(200);
  expect(closed.json.report).toMatchObject({
    kind: 'Z',
    sales: x.json.sales,
    returns: x.json.returns,
  });
  const z = await call('sam', 'GET', `/api/v1/counter/sessions/${session}/report`);
  expect(z.json.kind).toBe('Z');
  const kept = (
    await call(
      'maria',
      'GET',
      `/api/v1/models/pos.session/${session}?fields=salesCount,salesTotal,returnCount,cashIn,firstSale,lastSale`,
    )
  ).json;
  expect(kept).toMatchObject({
    salesCount: x.json.sales.count,
    returnCount: x.json.returns.count,
    lastSale: sale.name,
  });
  expect(Number(kept.cashIn)).toBe(100);
  const totals = (
    await call(
      'maria',
      'GET',
      `/api/v1/models/pos.session.total?fields=net&filter=${encodeURIComponent(JSON.stringify({ session }))}`,
    )
  ).json.items as { net: string }[];
  expect(totals.length).toBe(x.json.byMethod.length);
});

test('the catalogue whole, then only what changed since: products saved, those no longer on sale (RFC 0040 §8)', async () => {
  const url = (since?: string) =>
    `/api/v1/counter/catalogue?shop=${ids['shop']}${since === undefined ? '' : `&since=${encodeURIComponent(since)}`}`;
  const first = await call('rahim', 'GET', url());
  expect(first.status, JSON.stringify(first.json)).toBe(200);
  expect(first.json.full).toBe(true);
  expect(first.json.products.length).toBeGreaterThan(0);
  // Taxes sent once, products naming them by id.
  for (const p of first.json.products as { taxes: unknown[] }[])
    for (const t of p.taxes) expect(typeof t).toBe('number');
  // Nothing changed: nothing sent.
  const quiet = await call('rahim', 'GET', url(first.json.version));
  expect(quiet.json).toMatchObject({ full: false, products: [], removed: [] });
  // A product made, one taken off sale: the one comes, the other is named gone.
  const made = await call('maria', 'POST', '/api/v1/models/product.product', {
    name: 'Rice 5 kg',
    listPrice: '480',
  });
  expect(made.status).toBe(201);
  const gone = await call('maria', 'POST', '/api/v1/models/product.product', {
    name: 'Old stock',
    listPrice: '10',
  });
  const between = await call('rahim', 'GET', url(first.json.version));
  expect(between.json.products.map((p: { id: number }) => p.id)).toEqual(
    expect.arrayContaining([made.json.id, gone.json.id]),
  );
  await call('maria', 'PATCH', `/api/v1/models/product.product/${gone.json.id}`, { saleOk: false });
  const after = await call('rahim', 'GET', url(between.json.version));
  expect(after.json.full).toBe(false);
  expect(after.json.removed).toContain(gone.json.id);
  expect(after.json.products.map((p: { id: number }) => p.id)).not.toContain(gone.json.id);
  // A category renamed: every product shows its category, so the whole catalogue comes again.
  const aisle = await call('maria', 'POST', '/api/v1/models/product.category', { name: 'Aisle 9' });
  expect(aisle.status, JSON.stringify(aisle.json)).toBe(201);
  expect((await call('rahim', 'GET', url(after.json.version))).json.full).toBe(true);
  // A version older than a day, or none that reads as a date: the whole catalogue.
  expect((await call('rahim', 'GET', url('2020-01-01T00:00:00Z'))).json.full).toBe(true);
  expect((await call('rahim', 'GET', url('yesterday'))).json.full).toBe(true);
});
