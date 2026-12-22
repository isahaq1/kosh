/**
 * Shipments for any delivery on real PostgreSQL (RFC 0041 item 11, part 3): installing the Shop and Sales with
 * Stockroom proposes the bridge; a back-office order with a courier's delivery method and cash on delivery gets a
 * shipment when its delivery is validated — the weight of what was moved, the cash for what it is worth, the last
 * delivery collecting what is left —, once per transfer; without cash on delivery nothing is collected; without a
 * courier nothing is drafted; Shop orders keep their own path; people without Sales cannot read shipments.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planApps } from '@kosh/modules-sdk';
import { saleStock, saleStockWorker } from '@kosh/sale_stock';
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
import { setCouriers, testCourier, websiteSale } from '@kosh/website_sale';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { deliveryShipmentWorker, stockDelivery } from '../src/index.js';

const PASSWORD = 'correct horse battery';
const catalogue = [base, settings, websiteSale, saleStock, stockDelivery];
const T = '/api/v1/models/stock.picking';
const O = '/api/v1/models/sale.order';
const S = '/api/v1/models/delivery.shipment';

let container: TestDatabase;
let driver: Driver;
let dir: string;
let host: AppHost;
let company: number;
const ids: Record<string, number> = {};
const tokens = new Map<string, string>();

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
async function call(
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  as: string,
  payload?: unknown,
): Promise<{ status: number; json: Json }> {
  let token = tokens.get(as);
  if (token === undefined) {
    const login = await host.server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { login: as, password: PASSWORD },
    });
    token = (login.json() as { token: string }).token;
    tokens.set(as, token);
  }
  const res = await host.server.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return { status: res.statusCode, json: res.body === '' ? null : res.json() };
}
const find = async (model: string, filter: unknown, fields: string, as = 'sumi') =>
  (
    await call(
      'GET',
      `/api/v1/models/${model}?filter=${encodeURIComponent(JSON.stringify(filter))}&fields=${fields}&order=id+asc`,
      as,
    )
  ).json.items as Json[];
const run = async (url: string, as = 'sumi') => {
  const res = await call('POST', url, as);
  expect(res.status, JSON.stringify(res.json)).toBe(200);
  return res.json;
};
async function receive(name: string, quantity: string): Promise<void> {
  const made = await call('POST', T, 'sumi', {
    kind: 'receipt',
    source: ids['vendors'],
    destination: ids['stock'],
    moves: { create: [{ product: ids[name], quantity }] },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  await run(`${T}/${made.json.id}/transitions/confirm`);
  await run(`${T}/${made.json.id}/transitions/validate`);
}
/** A confirmed order of `quantity` beams at 1 000 each, with its delivery made. */
async function order(values: Record<string, unknown>, quantity = '10'): Promise<number> {
  const made = await call('POST', O, 'sumi', {
    partner: ids['customer'],
    currency: ids['bdt'],
    lines: {
      create: [{ product: ids['Steel beam'], name: 'Steel beam', quantity, priceUnit: '1000' }],
    },
    ...values,
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  await run(`${O}/${made.json.id}/transitions/confirm`);
  await saleStockWorker({ shutro: host.server.shutro }).drain();
  return made.json.id as number;
}
const shipments = (orderId: number) =>
  find(
    'delivery.shipment',
    { order: orderId },
    'name,picking,cod,weight,recipient,city,state,courier',
  );

test('the plan proposes the bridge when the Shop, Sales and Stockroom come', () => {
  const plan = planApps(catalogue, [], { install: ['website_sale', 'stock'] });
  expect(plan.install.find((i) => i.name === 'stock_delivery')).toEqual({
    name: 'stock_delivery',
    reason: 'bridge',
  });
});

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off'; // the test drains the subscribers itself
  setCouriers(new Map([['fake', testCourier]]));
  container = await testDatabase();
  driver = pg.createDriver({
    url: container.getConnectionUri(),
    max: 4,
    parseNumeric: orm.toDecimal,
  });
  dir = await mkdtemp(join(tmpdir(), 'kosh-stock-delivery-'));
  await recordInstalledApps(driver, [], [], 'test');
  await applyApps(
    await prepareApps({
      driver,
      catalogue,
      change: { install: ['settings', 'website_sale', 'stock'] },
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
  ({ company } = await installBase(host.server.shutro, auth, {
    company: { name: 'Padma Traders', currency: 'BDT' },
    admin: { login: 'admin', name: 'Administrator', password: PASSWORD },
  }));
  await installDefaults(host.server.shutro, host.server.registry.loaded.modules, { company });
  for (const [login, groups] of [
    ['sumi', ['website_sale.manager', 'stock.manager', 'product.manager', 'contacts.manager']],
    ['kamal', ['stock.user']],
  ] as const)
    await auth.createUser({
      login,
      name: login,
      password: PASSWORD,
      company,
      companies: [company],
      groups: [...groups],
    });
  for (const l of await find('stock.location', {}, 'usage'))
    ids[l.usage === 'internal' ? 'stock' : l.usage === 'vendor' ? 'vendors' : String(l.usage)] =
      l.id;
  const [bdt] = await host.server.shutro.bootstrap(
    { reason: 'test', company },
    (env) => env.sql<{ id: number }>`SELECT id FROM res_currency WHERE name = 'BDT'`,
  );
  ids['bdt'] = bdt?.id as number;
  const customer = await call('POST', '/api/v1/models/res.partner', 'sumi', {
    name: 'Acme Trading',
    isCustomer: true,
    phone: '01711000111',
    street: 'House 3, Road 2, Mirpur 10',
    city: 'Dhaka',
  });
  expect(customer.status, JSON.stringify(customer.json)).toBe(201);
  ids['customer'] = customer.json.id;
  const beam = await call('POST', '/api/v1/models/product.product', 'sumi', {
    name: 'Steel beam',
    kind: 'goods',
    weight: '2.5',
  });
  expect(beam.status, JSON.stringify(beam.json)).toBe(201);
  ids['Steel beam'] = beam.json.id;
  for (const [key, courier] of [
    ['courier', 'fake'],
    ['by hand', 'none'],
  ] as const) {
    const made = await call('POST', '/api/v1/models/delivery.carrier', 'sumi', {
      name: key,
      kind: 'fixed',
      price: '100',
      cod: true,
      courier,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    ids[key] = made.json.id;
  }
  await receive('Steel beam', '100');
}, 240_000);

afterAll(async () => {
  await host?.close();
  await driver?.end();
  await container?.stop();
  await rm(dir, { recursive: true, force: true });
});

test('cash on delivery: each validated delivery a shipment with its weight and the cash for it; the last collects what is left', async () => {
  const worker = deliveryShipmentWorker({ shutro: host.server.shutro });
  await worker.drain();
  const id = await order({ carrier: ids['courier'], collectOnDelivery: true });
  const [delivery] = await find('stock.picking', { saleOrder: id }, 'id,name');
  const [line] = await find('stock.move', { picking: delivery.id }, 'id');
  // Four of the ten go first.
  await call('PATCH', `/api/v1/models/stock.move/${line.id}`, 'sumi', { quantityDone: '4' });
  await run(`${T}/${delivery.id}/transitions/validate`);
  expect(await shipments(id)).toHaveLength(0); // not yet: the outbox
  await worker.drain();
  const [first, ...none] = await shipments(id);
  expect(none).toHaveLength(0);
  expect(first).toMatchObject({
    picking: delivery.id,
    cod: '4000',
    weight: '10',
    recipient: 'Acme Trading',
    city: 'Dhaka',
    state: 'draft',
    courier: 'fake',
  });
  // The event again makes nothing more.
  await host.server.shutro.bootstrap({ reason: 'test: replay', company }, (env) =>
    env.emit('stock.picking.done', { id: delivery.id }),
  );
  await worker.drain();
  expect(await shipments(id)).toHaveLength(1);

  // The rest: the last delivery collects what the order still owes.
  const [backorder] = await find('stock.picking', { backorderOf: delivery.id }, 'id');
  await run(`${T}/${backorder.id}/transitions/validate`);
  await worker.drain();
  const [, second] = await shipments(id);
  expect(second).toMatchObject({ picking: backorder.id, cod: '6000', weight: '15' });
  const total = (await call('GET', `${O}/${id}?fields=amountTotal`, 'sumi')).json.amountTotal;
  expect(Number(first.cod) + Number(second.cod)).toBe(Number(total.amount ?? total));

  // Booked with the courier like any shipment; the transfer shows it.
  expect((await call('POST', `${S}/${first.id}/transitions/book`, 'sumi')).status).toBe(200);
  expect((await call('GET', `${S}/${first.id}?fields=state`, 'sumi')).json.state).toBe('booked');
});

test('paid already: nothing to collect; delivered by hand or with no method: no shipment', async () => {
  const worker = deliveryShipmentWorker({ shutro: host.server.shutro });
  await worker.drain();
  for (const [values, expected] of [
    [{ carrier: ids['courier'] }, 1],
    [{ carrier: ids['by hand'], collectOnDelivery: true }, 0],
    [{}, 0],
  ] as const) {
    const id = await order(values, '2');
    const [delivery] = await find('stock.picking', { saleOrder: id }, 'id');
    await run(`${T}/${delivery.id}/transitions/validate`);
    await worker.drain();
    const made = await shipments(id);
    expect(made).toHaveLength(expected);
    if (expected === 1) expect(made[0]).toMatchObject({ cod: '0', weight: '5' });
  }
});

test('people without Sales cannot read shipments; the order form offers cash on delivery', async () => {
  expect((await call('GET', S, 'kamal')).status).toBe(403);
  const form = await call('GET', '/api/v1/views/sale.order.form', 'sumi');
  expect(JSON.stringify(form.json)).toContain('order_collect_on_delivery');
});

test('a delivery packed into packages: one parcel per package with its weight, the cash with the first', async () => {
  const worker = deliveryShipmentWorker({ shutro: host.server.shutro });
  await worker.drain();
  const carton = await call('POST', '/api/v1/models/stock.package.type', 'sumi', {
    name: 'Beam crate',
    emptyWeight: '1',
  });
  expect(carton.status, JSON.stringify(carton.json)).toBe(201);
  const made = await call('POST', O, 'sumi', {
    partner: ids['customer'],
    currency: ids['bdt'],
    carrier: ids['courier'],
    collectOnDelivery: true,
    lines: {
      create: [
        { product: ids['Steel beam'], name: 'Steel beam', quantity: '2', priceUnit: '1000' },
        { product: ids['Steel beam'], name: 'Steel beam', quantity: '2', priceUnit: '1000' },
      ],
    },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const id = made.json.id as number;
  await run(`${O}/${id}/transitions/confirm`);
  await saleStockWorker({ shutro: host.server.shutro }).drain();
  const [delivery] = await find('stock.picking', { saleOrder: id }, 'id,name');
  const lines = await find('stock.move', { picking: delivery.id }, 'id');
  expect(lines).toHaveLength(2);
  await call('PATCH', `${T}/${delivery.id}`, 'sumi', { packType: carton.json.id });
  // One crate per line: the second line waits while the first is packed.
  await call('PATCH', `/api/v1/models/stock.move/${lines[1].id}`, 'sumi', { quantityDone: '0' });
  await run(`${T}/${delivery.id}/transitions/pack`);
  await call('PATCH', `/api/v1/models/stock.move/${lines[1].id}`, 'sumi', { quantityDone: '2' });
  await run(`${T}/${delivery.id}/transitions/pack`);
  await run(`${T}/${delivery.id}/transitions/validate`);
  await worker.drain();
  const parcels = await find('delivery.shipment', { order: id }, 'picking,package,cod,weight');
  expect(parcels).toHaveLength(2);
  expect(new Set(parcels.map((p: Json) => p.package?.id ?? p.package)).size).toBe(2);
  // Two beams of 2.5 kg and the crate's own kilogram each.
  expect(parcels.map((p: Json) => Number(p.weight))).toEqual([6, 6]);
  const total = (await call('GET', `${O}/${id}?fields=amountTotal`, 'sumi')).json.amountTotal;
  expect(Number(parcels[0].cod)).toBe(Number(total.amount ?? total));
  expect(Number(parcels[1].cod)).toBe(0);
  // Again: nothing more.
  await host.server.shutro.bootstrap({ reason: 'test: replay', company }, (env) =>
    env.emit('stock.picking.done', { id: delivery.id }),
  );
  await worker.drain();
  expect(await find('delivery.shipment', { order: id }, 'id')).toHaveLength(2);
});
