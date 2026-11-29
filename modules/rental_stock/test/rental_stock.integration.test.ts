/**
 * Rental ↔ Stockroom on real PostgreSQL (RFC 0038): a rental's goods leave the stock at pickup — refused while
 * some are missing — and come back where they left from at the return; a service moves nothing; from a chosen
 * location, never one without stock; a rental clerk needs no stock rights.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { rentalStock } from '../src/index.js';

const O = '/api/v1/models/rental.order';
const T = '/api/v1/models/stock.picking';
const H = 3_600_000;
const at = (hours: number): string =>
  new Date(Math.floor(Date.now() / H) * H + hours * H).toISOString();
let erp: TestInstallation;
const ids: Record<string, number> = {};

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, body?: unknown) => {
  const res = await erp.call(method, url, as, body);
  return { status: res.status, json: res.json as Json };
};
const make = async (model: string, as: string, values: Record<string, unknown>) => {
  const made = await call('POST', `/api/v1/models/${model}`, as, values);
  expect(made.status, `${model}: ${JSON.stringify(made.json)}`).toBe(201);
  return made.json.id as number;
};
const step = (id: number, name: string) => call('POST', `${O}/${id}/transitions/${name}`, 'rita');
const receive = async (product: string, quantity: string, to = ids['stock']) => {
  const id = await make('stock.picking', 'mona', {
    kind: 'receipt',
    source: ids['vendors'],
    destination: to,
    moves: { create: [{ product: ids[product], quantity }] },
  });
  await call('POST', `${T}/${id}/transitions/confirm`, 'mona');
  expect((await call('POST', `${T}/${id}/transitions/validate`, 'mona')).status).toBe(200);
};
const onHand = async (product: string) =>
  Number(
    (await call('GET', `/api/v1/models/product.product/${ids[product]}?fields=qtyOnHand`, 'mona'))
      .json.qtyOnHand,
  );
/** A rental of `lines` reserved. */
const reserved = async (lines: [string, string][], extra: Record<string, unknown> = {}) => {
  const id = await make('rental.order', 'rita', {
    partner: ids['customer'],
    start: at(2),
    stop: at(26),
    lines: { create: lines.map(([p, quantity]) => ({ product: ids[p], quantity })) },
    ...extra,
  });
  const done = await step(id, 'confirm');
  expect(done.status, JSON.stringify(done.json)).toBe(200);
  return id;
};
const transfers = async (id: number) =>
  (await call('GET', `${O}/${id}?fields=pickupTransfer,returnTransfer`, 'mona')).json as Json;

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [rentalStock],
    users: {
      mona: ['rental.manager', 'stock.manager', 'product.manager'],
      rita: ['rental_stock.user'],
    },
    company: { name: 'Padma Rentals', currency: 'BDT' },
  });
  const locations = (
    await call('GET', '/api/v1/models/stock.location?fields=usage,name,warehouse&limit=100', 'mona')
  ).json.items as Json[];
  let warehouse: number | undefined;
  for (const l of locations) {
    ids[
      l.usage === 'internal'
        ? 'stock'
        : l.usage === 'vendor'
          ? 'vendors'
          : String(l.name).toLowerCase()
    ] = l.id;
    if (l.usage === 'internal') warehouse = l.warehouse?.id ?? l.warehouse;
  }
  ids['branch'] = await make('stock.location', 'mona', {
    name: 'Gulshan branch',
    usage: 'internal',
    parent: ids['stock'],
    warehouse,
  });
  ids['customer'] = await make('res.partner', 'rita', { name: 'Sonali Events' });
  ids['generator'] = await make('product.product', 'mona', {
    name: 'Generator 5 kVA',
    rentable: true,
    rentUnit: 'day',
    rentPrice: '2500',
    rentQuantity: '5',
  });
  ids['setup'] = await make('product.product', 'mona', {
    name: 'Set-up on site',
    kind: 'service',
    rentable: true,
    rentUnit: 'day',
    rentPrice: '1000',
    rentQuantity: '10',
  });
  await receive('generator', '1');
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('goods leave the stock at pickup — not while missing — and come back at the return', async () => {
  const id = await reserved([
    ['generator', '2'],
    ['setup', '1'],
  ]);
  const short = await step(id, 'pickup');
  expect(short.status).toBe(422);
  expect(JSON.stringify(short.json)).toContain('Not in stock to hand over: Generator 5 kVA (1)');
  expect(await onHand('generator')).toBe(1);

  await receive('generator', '1');
  const picked = await step(id, 'pickup');
  expect(picked.status, JSON.stringify(picked.json)).toBe(200);
  expect(await onHand('generator')).toBe(0);
  const out = await transfers(id);
  const pickup = (
    await call(
      'GET',
      `${T}/${out.pickupTransfer?.id ?? out.pickupTransfer}?fields=state,moves`,
      'mona',
    )
  ).json as Json;
  expect(pickup).toMatchObject({ state: 'done' });
  // The service is not in the transfer.
  expect(pickup.moves).toHaveLength(1);
  expect(out.returnTransfer).toBeNull();

  expect((await step(id, 'receive')).status).toBe(200);
  expect(await onHand('generator')).toBe(2);
  const back = await transfers(id);
  expect(back.returnTransfer).not.toBeNull();
  // The clerk did all of it without a right on the stock.
  expect((await call('GET', T, 'rita')).status).toBe(403);
});

test('from a chosen location, back to it; never from a place without stock', async () => {
  await receive('generator', '1', ids['branch']);
  const id = await reserved([['generator', '1']], { stockFrom: ids['branch'] });
  expect((await step(id, 'pickup')).status).toBe(200);
  expect((await step(id, 'receive')).status).toBe(200);
  const back = await transfers(id);
  const t = (
    await call(
      'GET',
      `${T}/${back.returnTransfer?.id ?? back.returnTransfer}?fields=destination`,
      'mona',
    )
  ).json as Json;
  expect(t.destination?.id ?? t.destination).toBe(ids['branch']);

  const wrong = await reserved([['generator', '1']], { stockFrom: ids['vendors'] });
  const refused = await step(wrong, 'pickup');
  expect(refused.status).toBe(422);
  expect(JSON.stringify(refused.json)).toContain('handed over from a place that holds stock');
});

test('a rental of services only moves nothing', async () => {
  const id = await reserved([['setup', '2']]);
  expect((await step(id, 'pickup')).status).toBe(200);
  expect((await transfers(id)).pickupTransfer).toBeNull();
  expect((await step(id, 'receive')).status).toBe(200);
  expect((await transfers(id)).returnTransfer).toBeNull();
});
