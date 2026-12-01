/**
 * The Restaurant on real PostgreSQL (RFC 0038 step 9): a waiter opens a tab at a table in their own session, adds
 * lines by course and sends a course to the kitchen once; the cook sees it and says it is ready; the waiter serves
 * it. A line in the kitchen is changed, and a tab with one is cancelled, only with a manager's approval. The models
 * are not written through the API by the staff, and people outside the Counter see nothing.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accounting } from '@kosh/accounting';
import { contacts } from '@kosh/contacts';
import { messaging } from '@kosh/messaging';
import { permissions } from '@kosh/permissions';
import { pos } from '@kosh/pos';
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
import { posRestaurant } from '../src/index.js';

const PASSWORD = 'correct horse battery';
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
  posRestaurant,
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
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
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
  dir = await mkdtemp(join(tmpdir(), 'kosh-pos-restaurant-'));
  await recordInstalledApps(driver, [], [], 'test');
  await applyApps(
    await prepareApps({
      driver,
      catalogue,
      change: { install: ['settings', 'pos', 'pos_restaurant'] },
      dir,
    }),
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
    ['dina', ['pos.manager', 'product.manager']],
    ['karim', ['pos.cashier']],
    ['cook', ['pos_restaurant.kitchen']],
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
  for (const [key, name, listPrice] of [
    ['tea', 'Masala tea', '80'],
    ['biryani', 'Kacchi biryani', '450'],
  ] as const) {
    const made = await call('dina', 'POST', '/api/v1/models/product.product', { name, listPrice });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    ids[key] = made.json.id;
  }
  const shop = await call('dina', 'POST', '/api/v1/models/pos.shop', {
    name: 'Padma Kitchen',
    restaurant: true,
    methods: { create: [{ name: 'Cash', kind: 'cash' }] },
  });
  expect(shop.status, JSON.stringify(shop.json)).toBe(201);
  ids['shop'] = shop.json.id;
  const floor = await call('dina', 'POST', '/api/v1/models/pos.floor', {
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
  expect((await call('dina', 'PUT', '/api/v1/counter/pin', { pin: '2580' })).status).toBe(200);
  const session = await call('karim', 'POST', '/api/v1/counter/sessions', {
    shop: ids['shop'],
    openingCash: '0',
  });
  expect(session.status, JSON.stringify(session.json)).toBe(201);
  ids['session'] = session.json.session.id;
}, 240_000);

afterAll(async () => {
  await host?.close();
  await driver?.end();
  await container?.stop();
  await rm(dir, { recursive: true, force: true });
});

const tableNamed = async (name: string) => {
  const floors = await call('karim', 'GET', `/api/v1/counter/floors?shop=${ids['shop']}`);
  expect(floors.status, JSON.stringify(floors.json)).toBe(200);
  return (floors.json.floors[0].tables as Json[]).find((t) => t.name === name);
};

test('a tab at a table: lines by course, a course sent once, ready in the kitchen, served', async () => {
  const t1 = await tableNamed('T1');
  expect(t1).toMatchObject({ seats: 4, tab: null });
  const opened = await call('karim', 'POST', '/api/v1/counter/tabs', { table: t1.id, guests: 3 });
  expect(opened.status, JSON.stringify(opened.json)).toBe(201);
  const tab = opened.json.tab.id as number;
  ids['tab'] = tab;
  // One open tab a table; guests from 1.
  expect((await call('karim', 'POST', '/api/v1/counter/tabs', { table: t1.id })).status).toBe(422);
  expect(
    (await call('karim', 'POST', '/api/v1/counter/tabs', { table: t1.id, guests: 0 })).status,
  ).toBe(400);
  // Only with an open session of one's own: the manager has none.
  expect(
    (await call('dina', 'POST', '/api/v1/counter/tabs', { table: (await tableNamed('T2')).id }))
      .status,
  ).toBe(409);

  const add = (body: Record<string, unknown>) =>
    call('karim', 'POST', `/api/v1/counter/tabs/${tab}/lines`, body);
  const tea = await add({ product: ids['tea'], quantity: '2', course: 1, note: 'Less sugar' });
  expect(tea.status, JSON.stringify(tea.json)).toBe(201);
  expect(tea.json.line).toMatchObject({
    priceUnit: '80',
    course: 1,
    note: 'Less sugar',
    state: 'new',
  });
  const biryani = await add({ product: ids['biryani'], course: 2 });
  expect(biryani.status).toBe(201);
  expect((await add({ product: ids['tea'], course: 12 })).status).toBe(400);
  expect((await tableNamed('T1')).tab).toMatchObject({ guests: 3, toSend: 2, total: '610' });

  // The starters to the kitchen, once.
  const send = (course?: number) =>
    call(
      'karim',
      'POST',
      `/api/v1/counter/tabs/${tab}/send`,
      course === undefined ? {} : { course },
    );
  expect((await send(1)).json).toEqual({ sent: 1 });
  expect((await send(1)).json).toEqual({ sent: 0 });
  // The kitchen sees it, oldest first; people outside the Counter do not.
  const kitchen = await call('cook', 'GET', `/api/v1/counter/kitchen?shop=${ids['shop']}`);
  expect(kitchen.status, JSON.stringify(kitchen.json)).toBe(200);
  expect(kitchen.json.tickets).toHaveLength(1);
  expect(kitchen.json.tickets[0]).toMatchObject({ table: 'T1', guests: 3 });
  expect(kitchen.json.tickets[0].lines.map((l: Json) => [l.name, l.note])).toEqual([
    ['Masala tea', 'Less sugar'],
  ]);
  expect((await call('nadia', 'GET', `/api/v1/counter/kitchen?shop=${ids['shop']}`)).status).toBe(
    403,
  );
  expect((await call('nadia', 'GET', `/api/v1/counter/floors?shop=${ids['shop']}`)).status).toBe(
    403,
  );

  // Ready, once; then served at the table.
  const ready = () =>
    call('cook', 'POST', `/api/v1/counter/kitchen/lines/${tea.json.line.id}/ready`);
  expect((await ready()).status).toBe(200);
  expect((await ready()).status).toBe(409);
  expect((await tableNamed('T1')).tab).toMatchObject({ ready: 1, toSend: 1 });
  const served = await call(
    'karim',
    'POST',
    `/api/v1/counter/tabs/${tab}/lines/${tea.json.line.id}/served`,
  );
  expect(served.status, JSON.stringify(served.json)).toBe(200);
  const read = await call('karim', 'GET', `/api/v1/counter/tabs/${tab}`);
  expect(read.json.lines.map((l: Json) => [l.name, l.state])).toEqual([
    ['Masala tea', 'served'],
    ['Kacchi biryani', 'new'],
  ]);
});

test('a line in the kitchen changes only with a manager’s approval; the staff do not write tabs through the API', async () => {
  const tab = ids['tab'] as number;
  const read = await call('karim', 'GET', `/api/v1/counter/tabs/${tab}`);
  const [tea, biryani] = read.json.lines as Json[];
  // A line not sent yet: the waiter changes it alone.
  expect(
    (
      await call('karim', 'PATCH', `/api/v1/counter/tabs/${tab}/lines/${biryani.id}`, {
        quantity: '2',
      })
    ).status,
  ).toBe(200);
  // A line in the kitchen: refused alone, allowed once with a manager's PIN.
  const change = (body: Record<string, unknown>) =>
    call('karim', 'PATCH', `/api/v1/counter/tabs/${tab}/lines/${tea.id}`, body);
  expect((await change({ quantity: '1' })).status).toBe(403);
  const approval = await call('karim', 'POST', '/api/v1/counter/approvals', {
    session: ids['session'],
    pin: '2580',
    action: 'void',
    reason: 'One tea spilt',
  });
  expect(approval.status, JSON.stringify(approval.json)).toBe(201);
  expect((await change({ quantity: '1', approval: approval.json.approval.id })).status).toBe(200);
  expect((await change({ quantity: '3', approval: approval.json.approval.id })).status).toBe(403);
  // Not through the API's own routes.
  expect(
    (await call('karim', 'PATCH', `/api/v1/models/pos.tab.line/${tea.id}`, { quantity: '9' }))
      .status,
  ).toBe(403);
  expect(
    (await call('karim', 'PATCH', `/api/v1/models/pos.tab/${tab}`, { guests: 9 })).status,
  ).toBe(403);

  // Cancelling a tab with a line sent: a manager again.
  const cancel = (body: Record<string, unknown>) =>
    call('karim', 'POST', `/api/v1/counter/tabs/${tab}/cancel`, { reason: 'Guests left', ...body });
  expect((await cancel({})).status).toBe(403);
  const forCancel = await call('karim', 'POST', '/api/v1/counter/approvals', {
    session: ids['session'],
    pin: '2580',
    action: 'void',
    reason: 'Guests left',
  });
  expect((await cancel({ approval: forCancel.json.approval.id })).status).toBe(200);
  expect((await tableNamed('T1')).tab).toBeNull();
  const after = await call(
    'dina',
    'GET',
    `/api/v1/models/pos.tab/${tab}?fields=state,cancelReason`,
  );
  expect(after.json).toMatchObject({ state: 'cancelled', cancelReason: 'Guests left' });
  // A closed tab takes nothing more.
  expect(
    (await call('karim', 'POST', `/api/v1/counter/tabs/${tab}/lines`, { product: ids['tea'] }))
      .status,
  ).toBe(409);
});

test('a tab paid at the register in two sales: each line once, carried by its sale, the tab paid at the last', async () => {
  const t2 = await tableNamed('T2');
  const opened = await call('karim', 'POST', '/api/v1/counter/tabs', { table: t2.id, guests: 2 });
  expect(opened.status, JSON.stringify(opened.json)).toBe(201);
  const tab = opened.json.tab.id as number;
  const add = async (product: number, quantity: string) =>
    (await call('karim', 'POST', `/api/v1/counter/tabs/${tab}/lines`, { product, quantity })).json
      .line.id as number;
  const tea = await add(ids['tea'] as number, '2');
  const biryani = await add(ids['biryani'] as number, '1');
  const cash = (await call('karim', 'GET', '/api/v1/counter/shops')).json.shops.find(
    (s: Json) => s.id === ids['shop'],
  ).methods[0].id as number;
  const sale = (clientId: string, lines: Json[], amount: string, paid: number[]) =>
    call('karim', 'POST', '/api/v1/counter/orders', {
      session: ids['session'],
      clientId,
      lines,
      payments: [{ method: cash, amount }],
      origin: { kind: 'tab', tab, lines: paid },
    });
  // One guest pays the teas.
  const first = await sale('tab-1', [{ product: ids['tea'], quantity: '2' }], '160', [tea]);
  expect(first.status, JSON.stringify(first.json)).toBe(201);
  const half = await call('karim', 'GET', `/api/v1/counter/tabs/${tab}`);
  expect(half.json.state).toBe('open');
  expect(half.json.lines.map((l: Json) => [l.name, l.paid])).toEqual([
    ['Masala tea', true],
    ['Kacchi biryani', false],
  ]);
  // The teas again; a sale that does not carry the biryani: refused, and nothing is sold.
  expect(
    (await sale('tab-2', [{ product: ids['biryani'], quantity: '1' }], '450', [tea])).status,
  ).toBe(409);
  expect(
    (await sale('tab-3', [{ product: ids['tea'], quantity: '1' }], '80', [biryani])).status,
  ).toBe(409);
  const stillOwed = await call('karim', 'GET', `/api/v1/counter/tabs/${tab}`);
  expect(stillOwed.json.lines.find((l: Json) => l.id === biryani).paid).toBe(false);
  // A tab paid in part is not cancelled.
  expect(
    (await call('dina', 'POST', `/api/v1/counter/tabs/${tab}/cancel`, { reason: 'x' })).status,
  ).toBeGreaterThanOrEqual(409);
  // The other guest pays the biryani: the tab is paid and the table free.
  const last = await sale('tab-4', [{ product: ids['biryani'], quantity: '1' }], '450', [biryani]);
  expect(last.status, JSON.stringify(last.json)).toBe(201);
  expect((await call('karim', 'GET', `/api/v1/counter/tabs/${tab}`)).json.state).toBe('paid');
  expect((await tableNamed('T2')).tab).toBeNull();
});

test('a tab moved to a free table, and merged with another: its lines and guests, the total, one tab left', async () => {
  const floorId = (await call('karim', 'GET', `/api/v1/counter/floors?shop=${ids['shop']}`)).json
    .floors[0].id as number;
  const t3 = await call('dina', 'POST', '/api/v1/models/pos.table', {
    floor: floorId,
    name: 'T3',
    seats: 2,
  });
  expect(t3.status, JSON.stringify(t3.json)).toBe(201);
  const open = async (table: string, guests: number, product: number) => {
    const tab = (
      await call('karim', 'POST', '/api/v1/counter/tabs', {
        table: (await tableNamed(table)).id,
        guests,
      })
    ).json.tab.id as number;
    await call('karim', 'POST', `/api/v1/counter/tabs/${tab}/lines`, { product });
    return tab;
  };
  const first = await open('T1', 2, ids['tea'] as number);
  const second = await open('T2', 1, ids['biryani'] as number);
  // Moved to the free table; not onto a table with a tab.
  const moved = await call('karim', 'POST', `/api/v1/counter/tabs/${second}/move`, {
    table: t3.json.id,
  });
  expect(moved.status, JSON.stringify(moved.json)).toBe(200);
  expect((await tableNamed('T2')).tab).toBeNull();
  expect((await tableNamed('T3')).tab).toMatchObject({ id: second });
  expect(
    (await call('karim', 'POST', `/api/v1/counter/tabs/${first}/move`, { table: t3.json.id }))
      .status,
  ).toBe(422);
  // Merged: one party at T1.
  expect(
    (await call('karim', 'POST', `/api/v1/counter/tabs/${second}/merge`, { into: second })).status,
  ).toBe(422);
  const merged = await call('karim', 'POST', `/api/v1/counter/tabs/${second}/merge`, {
    into: first,
  });
  expect(merged.status, JSON.stringify(merged.json)).toBe(200);
  const party = await call('karim', 'GET', `/api/v1/counter/tabs/${first}`);
  expect(party.json).toMatchObject({ guests: 3, total: '530' });
  expect(party.json.lines.map((l: Json) => l.name).sort()).toEqual([
    'Kacchi biryani',
    'Masala tea',
  ]);
  expect((await tableNamed('T3')).tab).toBeNull();
  const gone = await call(
    'dina',
    'GET',
    `/api/v1/models/pos.tab/${second}?fields=state,cancelReason`,
  );
  expect(gone.json.state).toBe('cancelled');
  expect(gone.json.cancelReason).toMatch(/^Merged into TAB\//);
  // People outside the Counter move nothing.
  expect(
    (await call('nadia', 'POST', `/api/v1/counter/tabs/${first}/move`, { table: t3.json.id }))
      .status,
  ).toBe(403);
});
