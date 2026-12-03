/**
 * The Scanner, part 3 (RFC 0041 item 4) on real PostgreSQL through the HTTP API: a move in three scans — once,
 * refused in words when a code is unknown, the place is the same, the product is tracked or the stock is not
 * there, leaving nothing behind —; a receipt of tracked products scanned with its lots and serial numbers, new
 * ones made at validation; and the counts under way listed with the warehouse's work.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { stockBarcode } from '../src/index.js';

let erp: TestInstallation;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const make = async (model: string, as: string, values: Record<string, unknown>) => {
  const made = await call('POST', `/api/v1/models/${model}`, as, values);
  expect(made.status, `${model}: ${JSON.stringify(made.json)}`).toBe(201);
  return made.json.id as number;
};
const T = '/api/v1/models/stock.picking';
const S = '/api/v1/scanner';
const ids: Record<string, number> = {};
const TEA = '8901234000011';
const MILK = '8901234000042';
const PHONE = '8901234000059';
let n = 0;
const held = async (product: number | undefined, location: number | undefined) =>
  Number(
    (
      await sql<{ q: string }>(
        'SELECT coalesce(sum(quantity), 0)::text AS q FROM stock_quant WHERE product_id = $1 AND location_id = $2',
        [product, location],
      )
    )[0]?.q,
  );
const move = (body: Record<string, unknown>, as = 'rahim') => {
  n += 1;
  return call('POST', `${S}/moves`, as, { clientId: `move-${n}`, ...body });
};
const scan = async (picking: number, barcode: string, extra: Record<string, unknown> = {}) => {
  n += 1;
  const sent = await call('POST', `${S}/scans`, 'rahim', {
    scans: [{ clientId: `scan-${n}`, picking, barcode, ...extra }],
  });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  return sent.json.results[0] as Json;
};
const receipt = async (lines: readonly Record<string, unknown>[], destination?: number) => {
  const id = await make('stock.picking', 'rahim', {
    kind: 'receipt',
    warehouse: ids['warehouse'],
    source: ids['vendors'],
    destination: destination ?? ids['stock'],
    moves: { create: lines },
  });
  const confirmed = await call('POST', `${T}/${id}/transitions/confirm`, 'rahim');
  expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
  return id;
};

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [stockBarcode],
    users: {
      dina: ['stock.manager', 'stock_barcode.user', 'product.manager'],
      rahim: ['stock_barcode.user'],
      karim: ['stock.user'],
    },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const location = async (usage: string) =>
    Number(
      (
        await sql<{ id: number }>(
          'SELECT id FROM stock_location WHERE usage = $1 ORDER BY id LIMIT 1',
          [usage],
        )
      )[0]?.id,
    );
  ids['vendors'] = await location('vendor');
  ids['stock'] = await location('internal');
  ids['warehouse'] = Number(
    (
      await sql<{ id: number }>('SELECT warehouse_id AS id FROM stock_location WHERE id = $1', [
        ids['stock'],
      ])
    )[0]?.id,
  );
  for (const [key, name, barcode] of [
    ['shelfA', 'Shelf A', 'LOC-A'],
    ['shelfB', 'Shelf B', 'LOC-B'],
  ] as const)
    ids[key] = await make('stock.location', 'dina', {
      name,
      parent: ids['stock'],
      warehouse: ids['warehouse'],
      usage: 'internal',
      barcode,
    });
  await call('PATCH', `/api/v1/models/stock.location/${ids['vendors']}`, 'dina', {
    barcode: 'LOC-VENDORS',
  });
  ids['tea'] = await make('product.product', 'dina', { name: 'Tea 500 g', barcode: TEA });
  ids['milk'] = await make('product.product', 'dina', {
    name: 'Milk 1 l',
    barcode: MILK,
    tracking: 'lot',
  });
  ids['phone'] = await make('product.product', 'dina', {
    name: 'Phone',
    barcode: PHONE,
    tracking: 'serial',
  });
  const stocked = await receipt([{ product: ids['tea'], quantity: '10' }], ids['shelfA']);
  expect((await call('POST', `${T}/${stocked}/transitions/validate`, 'rahim')).status).toBe(200);
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a move in three scans: the stock changes place, once', async () => {
  const moved = await move({ from: 'LOC-A', barcode: TEA, quantity: '4', to: 'LOC-B' });
  expect(moved.status, JSON.stringify(moved.json)).toBe(200);
  expect(moved.json).toMatchObject({ product: 'Tea 500 g', quantity: '4' });
  expect(moved.json.transfer.name).toMatch(/^TR\//);
  expect(await held(ids['tea'], ids['shelfA'])).toBe(6);
  expect(await held(ids['tea'], ids['shelfB'])).toBe(4);
  const [made] = await sql<{ state: string; kind: string; origin: string }>(
    'SELECT state, kind, origin FROM stock_picking WHERE id = $1',
    [moved.json.transfer.id],
  );
  expect(made).toMatchObject({ state: 'done', kind: 'internal', origin: 'Scanner' });
  // The same reference again — the answer was lost —: the same transfer, nothing moved twice.
  const again = await call('POST', `${S}/moves`, 'rahim', {
    clientId: `move-${n}`,
    from: 'LOC-A',
    barcode: TEA,
    quantity: '4',
    to: 'LOC-B',
  });
  expect(again.status).toBe(200);
  expect(again.json).toMatchObject({ replayed: true, transfer: { id: moved.json.transfer.id } });
  expect(await held(ids['tea'], ids['shelfA'])).toBe(6);
});

test('a move that cannot be: said in words, and nothing is left behind', async () => {
  const transfers = async () => (await sql('SELECT 1 FROM stock_picking')).length;
  const before = await transfers();
  const unknownPlace = await move({ from: 'LOC-Z', barcode: TEA, to: 'LOC-B' });
  expect(unknownPlace.status).toBe(409);
  expect(unknownPlace.json.detail).toContain('LOC-Z');
  expect((await move({ from: 'LOC-A', barcode: TEA, to: 'LOC-A' })).status).toBe(409);
  expect((await move({ from: 'LOC-VENDORS', barcode: TEA, to: 'LOC-B' })).json.detail).toContain(
    'does not hold stock',
  );
  expect((await move({ from: 'LOC-A', barcode: '0000', to: 'LOC-B' })).status).toBe(409);
  expect((await move({ from: 'LOC-A', barcode: MILK, to: 'LOC-B' })).json.detail).toContain(
    'tracked',
  );
  // More than the shelf holds.
  const tooMuch = await move({ from: 'LOC-A', barcode: TEA, quantity: '50', to: 'LOC-B' });
  expect(tooMuch.status).toBe(409);
  expect(tooMuch.json.detail).toContain('does not hold 50');
  expect((await move({ from: 'LOC-A', barcode: TEA, quantity: '0', to: 'LOC-B' })).status).toBe(
    400,
  );
  expect(await transfers()).toBe(before);
  expect(await held(ids['tea'], ids['shelfA'])).toBe(6);
  // The Scanner role.
  expect((await move({ from: 'LOC-A', barcode: TEA, to: 'LOC-B' }, 'karim')).status).toBe(403);
});

test('a receipt of a product tracked by lot: scanned with its lot, the lot made at validation', async () => {
  const id = await receipt([{ product: ids['milk'], quantity: '6' }]);
  const work = await call('GET', `${S}/work`, 'rahim');
  expect(work.json.transfers.find((p: Json) => p.id === id).lines[0].tracking).toBe('lot');
  // Without its lot it is not counted.
  expect(await scan(id, MILK)).toMatchObject({ applied: false, refusal: 'needs-lot' });
  expect(await scan(id, MILK, { quantity: '4', lot: 'L-2026-12' })).toMatchObject({
    applied: true,
    lot: 'L-2026-12',
  });
  expect(await scan(id, MILK, { quantity: '2', lot: 'L-2026-12' })).toMatchObject({
    applied: true,
  });
  const lines = await sql<{ name: string; quantity: string }>(
    'SELECT lot_name AS name, quantity::text FROM stock_lot_line WHERE picking_id = $1',
    [id],
  );
  expect(lines.map((l) => [l.name, Number(l.quantity)])).toEqual([['L-2026-12', 6]]);
  const validated = await call('POST', `${S}/pickings/${id}/validate`, 'rahim', {});
  expect(validated.status, JSON.stringify(validated.json)).toBe(200);
  const lots = await sql<{ name: string }>('SELECT name FROM stock_lot WHERE product_id = $1', [
    ids['milk'],
  ]);
  expect(lots.map((l) => l.name)).toEqual(['L-2026-12']);
  // The lot is there now: a second receipt names it by scanning its label alone.
  const next = await receipt([{ product: ids['milk'], quantity: '3' }]);
  expect(await scan(next, 'L-2026-12', { quantity: '3' })).toMatchObject({
    applied: true,
    lot: 'L-2026-12',
  });
});

test('serial numbers: one at a time, each once', async () => {
  const id = await receipt([{ product: ids['phone'], quantity: '2' }]);
  expect(await scan(id, PHONE, { lot: 'SN-1', quantity: '2' })).toMatchObject({
    applied: false,
    refusal: 'other-lot',
  });
  expect(await scan(id, PHONE, { lot: 'SN-1' })).toMatchObject({ applied: true, lot: 'SN-1' });
  const twice = await scan(id, PHONE, { lot: 'SN-1' });
  expect(twice).toMatchObject({ applied: false, refusal: 'other-lot' });
  expect(twice.reason).toContain('SN-1');
  expect(await scan(id, PHONE, { lot: 'SN-2' })).toMatchObject({ applied: true });
  const validated = await call('POST', `${S}/pickings/${id}/validate`, 'rahim', {});
  expect(validated.status, JSON.stringify(validated.json)).toBe(200);
  // Received: its label alone is refused on a later receipt.
  const next = await receipt([{ product: ids['phone'], quantity: '1' }]);
  expect(await scan(next, 'SN-2')).toMatchObject({ applied: false, refusal: 'other-lot' });
});

test('the counts under way are listed with the warehouse’s work', async () => {
  const count = await make('stock.count', 'dina', { location: ids['shelfA'] });
  expect((await call('GET', `${S}/work`, 'rahim')).json.counts).toEqual([]);
  const started = await call(
    'POST',
    `/api/v1/models/stock.count/${count}/transitions/start`,
    'dina',
  );
  expect(started.status, JSON.stringify(started.json)).toBe(200);
  const work = await call('GET', `${S}/work`, 'rahim');
  expect(work.json.counts).toHaveLength(1);
  expect(work.json.counts[0]).toMatchObject({ id: count });
  expect(work.json.counts[0].location).toContain('Shelf A');
});
