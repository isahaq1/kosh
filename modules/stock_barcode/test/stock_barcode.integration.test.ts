/**
 * The Scanner (RFC 0041 item 4, part 1) on real PostgreSQL through the HTTP API: the work of a warehouse with its
 * lines and where they are reserved; a scan counted once however often it is sent; scans that fit nothing refused
 * in words and changing nothing; a scanned transfer validated with what nobody scanned left to a backorder; and
 * who may scan.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { stockBarcode } from '../src/index.js';
import { parseScan } from '../src/web/queue.js';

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
const ids: Record<string, number> = {};
let n = 0;
const scan = async (picking: number, barcode: string, extra: Record<string, unknown> = {}) => {
  n += 1;
  const sent = await call('POST', '/api/v1/scanner/scans', 'rahim', {
    scans: [{ clientId: `device-1-${n}`, picking, barcode, ...extra }],
  });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  return sent.json.results[0] as Json;
};
const transfer = async (
  kind: 'receipt' | 'delivery',
  lines: readonly Record<string, unknown>[],
): Promise<number> => {
  const id = await make('stock.picking', 'rahim', {
    kind,
    source: kind === 'receipt' ? ids['vendors'] : ids['stock'],
    destination: kind === 'receipt' ? ids['stock'] : ids['customers'],
    warehouse: ids['warehouse'],
    moves: { create: lines },
  });
  const confirmed = await call('POST', `${T}/${id}/transitions/confirm`, 'rahim');
  expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
  return id;
};
const done = async (picking: number) =>
  (
    await sql<{ product: number; done: string | null }>(
      'SELECT product_id AS product, quantity_done::text AS done FROM stock_move WHERE picking_id = $1 ORDER BY id',
      [picking],
    )
  ).map((r) => (r.done === null ? null : Number(r.done)));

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
  ids['customers'] = await location('customer');
  ids['stock'] = await location('internal');
  ids['warehouse'] = Number(
    (
      await sql<{ id: number }>('SELECT warehouse_id AS id FROM stock_location WHERE id = $1', [
        ids['stock'],
      ])
    )[0]?.id,
  );
  ids['tea'] = await make('product.product', 'dina', {
    name: 'Tea 500 g',
    barcode: '8901234000011',
    listPrice: '320',
  });
  ids['rice'] = await make('product.product', 'dina', {
    name: 'Rice 5 kg',
    barcode: '8901234000028',
    listPrice: '650',
  });
  ids['salt'] = await make('product.product', 'dina', {
    name: 'Salt 1 kg',
    barcode: '8901234000035',
    listPrice: '40',
  });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('3* before a code is three of it', () => {
  expect(parseScan(' 8901234000011 ')).toEqual({ barcode: '8901234000011', quantity: '1' });
  expect(parseScan('3*8901234000011')).toEqual({ barcode: '8901234000011', quantity: '3' });
  expect(parseScan('2.5*ABC')).toEqual({ barcode: 'ABC', quantity: '2.5' });
  expect(parseScan('0*ABC')).toBeNull();
  expect(parseScan('  ')).toBeNull();
});

test('the work of the warehouse: confirmed transfers with their lines and barcodes', async () => {
  ids['receipt'] = await transfer('receipt', [
    { product: ids['tea'], quantity: '5' },
    { product: ids['rice'], quantity: '2' },
  ]);
  const work = await call('GET', '/api/v1/scanner/work', 'rahim');
  expect(work.status, JSON.stringify(work.json)).toBe(200);
  expect(work.json.warehouses.length).toBeGreaterThan(0);
  const mine = work.json.transfers.find((p: Json) => p.id === ids['receipt']);
  expect(mine).toMatchObject({ kind: 'receipt', ready: true });
  expect(
    mine.lines.map((l: Json) => [l.product, l.barcode, Number(l.quantity), Number(l.done)]),
  ).toEqual([
    ['Tea 500 g', '8901234000011', 5, 0],
    ['Rice 5 kg', '8901234000028', 2, 0],
  ]);
});

test('a scan adds to its line once, however often the device sends it', async () => {
  const first = await scan(ids['receipt'] ?? 0, '8901234000011');
  expect(first).toMatchObject({ applied: true, product: 'Tea 500 g' });
  expect(Number(first.line.done)).toBe(1);
  // The same reference again — the answer was lost on the way —: counted once.
  const again = await call('POST', '/api/v1/scanner/scans', 'rahim', {
    scans: [{ clientId: `device-1-${n}`, picking: ids['receipt'], barcode: '8901234000011' }],
  });
  expect(again.json.results[0]).toMatchObject({ applied: true, replayed: true });
  expect(await done(ids['receipt'] ?? 0)).toEqual([1, null]);
  // Three at once; and several scans in one request, in order.
  expect(
    Number((await scan(ids['receipt'] ?? 0, '8901234000011', { quantity: '3' })).line.done),
  ).toBe(4);
  const batch = await call('POST', '/api/v1/scanner/scans', 'rahim', {
    scans: [
      { clientId: 'device-2-a', picking: ids['receipt'], barcode: '8901234000011' },
      { clientId: 'device-2-b', picking: ids['receipt'], barcode: '8901234000011' },
    ],
  });
  expect(batch.json.results.map((r: Json) => r.applied)).toEqual([true, false]);
  expect(batch.json.results[1].reason).toContain('5 of 5');
  expect(await done(ids['receipt'] ?? 0)).toEqual([5, null]);
  const [mark] = await sql<{ scanned: boolean }>(
    'SELECT scanned FROM stock_picking WHERE id = $1',
    [ids['receipt']],
  );
  expect(mark?.scanned).toBe(true);
});

test('what fits nothing is refused in words and changes nothing', async () => {
  const before = await done(ids['receipt'] ?? 0);
  expect(await scan(ids['receipt'] ?? 0, '0000000000000')).toMatchObject({
    applied: false,
    refusal: 'unknown',
  });
  const other = await scan(ids['receipt'] ?? 0, '8901234000035');
  expect(other).toMatchObject({ applied: false, refusal: 'not-here' });
  expect(other.reason).toContain('Salt 1 kg');
  expect(await scan(ids['receipt'] ?? 0, '8901234000028', { quantity: '-1' })).toMatchObject({
    applied: false,
    refusal: 'invalid',
  });
  expect(await done(ids['receipt'] ?? 0)).toEqual(before);
  // Every scan is kept, counted or not.
  const kept = await sql<{ n: string }>(
    'SELECT count(*)::text AS n FROM stock_scan WHERE picking_id = $1 AND NOT applied',
    [ids['receipt']],
  );
  expect(Number(kept[0]?.n)).toBe(4);
});

test('validated from the Scanner: what nobody scanned goes to a backorder', async () => {
  const preview = await call(
    'POST',
    `/api/v1/scanner/pickings/${ids['receipt']}/validate`,
    'rahim',
    { preview: true },
  );
  expect(preview.status, JSON.stringify(preview.json)).toBe(200);
  expect(preview.json.state).toBe('confirmed');
  expect(preview.json.missing).toHaveLength(1);
  expect(preview.json.missing[0]).toMatchObject({ product: 'Rice 5 kg' });
  expect(await done(ids['receipt'] ?? 0)).toEqual([5, null]); // a preview writes nothing

  const validated = await call(
    'POST',
    `/api/v1/scanner/pickings/${ids['receipt']}/validate`,
    'rahim',
    {},
  );
  expect(validated.status, JSON.stringify(validated.json)).toBe(200);
  expect(validated.json.state).toBe('done');
  expect(validated.json.backorder).not.toBeNull();
  // The rice was not received: it waits on the backorder, in full.
  const rest = await sql<{ product: number; quantity: string }>(
    'SELECT product_id AS product, quantity::text AS quantity FROM stock_move WHERE picking_id = $1',
    [validated.json.backorder.id],
  );
  expect(rest.map((r) => [Number(r.product), Number(r.quantity)])).toEqual([[ids['rice'], 2]]);
  const [tea] = await sql<{ quantity: string }>(
    'SELECT sum(quantity)::text AS quantity FROM stock_quant WHERE product_id = $1 AND location_id = $2',
    [ids['tea'], ids['stock']],
  );
  expect(Number(tea?.quantity)).toBe(5);
  // A done transfer takes no scan.
  expect(await scan(ids['receipt'] ?? 0, '8901234000011')).toMatchObject({
    applied: false,
    refusal: 'closed',
  });
});

test('a delivery says where its stock is reserved, by the location’s barcode and walk order', async () => {
  expect(
    (
      await call('PATCH', `/api/v1/models/stock.location/${ids['stock']}`, 'dina', {
        barcode: 'LOC-A-01',
        walkOrder: 10,
      })
    ).status,
  ).toBe(200);
  const delivery = await transfer('delivery', [{ product: ids['tea'], quantity: '2' }]);
  const work = await call('GET', '/api/v1/scanner/work', 'rahim');
  const mine = work.json.transfers.find((p: Json) => p.id === delivery);
  expect(mine.ready).toBe(true);
  expect(mine.lines[0].from).toHaveLength(1);
  expect(Number(mine.lines[0].from[0].quantity)).toBe(2);
  await scan(delivery, '8901234000011', { quantity: '2' });
  const validated = await call(
    'POST',
    `/api/v1/scanner/pickings/${delivery}/validate`,
    'rahim',
    {},
  );
  expect(validated.status, JSON.stringify(validated.json)).toBe(200);
  expect(validated.json.backorder).toBeNull();
});

test('who may scan: the Scanner role, on transfers they may read', async () => {
  expect((await call('GET', '/api/v1/scanner/work', 'karim')).status).toBe(403);
  expect(
    (
      await call('POST', '/api/v1/scanner/scans', 'karim', {
        scans: [{ clientId: 'k-1', picking: ids['receipt'], barcode: '8901234000011' }],
      })
    ).status,
  ).toBe(403);
  expect(
    (await call('POST', `/api/v1/scanner/pickings/${ids['receipt']}/validate`, 'karim', {})).status,
  ).toBe(403);
  // The trail is not a model anybody is served, and nobody marks a transfer scanned by hand.
  expect((await call('GET', '/api/v1/models/stock.scan', 'dina')).status).toBe(404);
  expect((await call('PATCH', `${T}/${ids['receipt']}`, 'dina', { scanned: false })).status).toBe(
    403,
  );
  expect((await call('POST', '/api/v1/scanner/scans', 'rahim', { scans: [] })).status).toBe(400);
});

test('packing by scan: a package type’s barcode or Pack puts what was scanned into a package; a packed line takes no more', async () => {
  const receipt = await transfer('receipt', [
    { product: ids['tea'], quantity: '4' },
    { product: ids['rice'], quantity: '3' },
    { product: ids['salt'], quantity: '2' },
  ]);
  expect(await scan(receipt, 'PACK', { pack: true })).toMatchObject({
    applied: false,
    refusal: 'nothing-to-pack',
  });
  await make('stock.package.type', 'dina', { name: 'Crate', barcode: 'CRATE-01' });
  await make('stock.package.type', 'dina', { name: 'Small box', barcode: 'BOX-1', maxUnits: '1' });
  expect(await scan(receipt, '8901234000011', { quantity: '4' })).toMatchObject({ applied: true });
  expect(await scan(receipt, '8901234000028')).toMatchObject({ applied: true });

  const crate = await scan(receipt, 'CRATE-01');
  expect(crate).toMatchObject({ applied: true, packed: { lines: 2 } });
  expect(crate.packed.name).toMatch(/^PACK\/\d{7}$/);
  // Once packed, a line takes no more scans: the rest of the rice goes to the backorder.
  const more = await scan(receipt, '8901234000028');
  expect(more).toMatchObject({ applied: false, refusal: 'packed' });
  expect(more.reason).toContain(crate.packed.name);

  // Too much for the type: refused, nothing packed.
  expect(await scan(receipt, '8901234000035', { quantity: '2' })).toMatchObject({ applied: true });
  const small = await scan(receipt, 'BOX-1');
  expect(small).toMatchObject({ applied: false, refusal: 'too-big' });
  expect(small.reason).toContain('at most 1');
  // Pack without a type: the salt into a package of its own.
  const loose = await scan(receipt, 'PACK', { pack: true });
  expect(loose).toMatchObject({ applied: true, packed: { lines: 1 } });

  const work = await call('GET', '/api/v1/scanner/work', 'rahim');
  const mine = work.json.transfers.find((p: Json) => p.id === receipt);
  expect(mine.lines.map((l: Json) => l.package)).toEqual([
    crate.packed.name,
    crate.packed.name,
    loose.packed.name,
  ]);

  const validated = await call('POST', `/api/v1/scanner/pickings/${receipt}/validate`, 'rahim', {});
  expect(validated.status, JSON.stringify(validated.json)).toBe(200);
  const inCrate = await sql<{ product: number; quantity: string }>(
    'SELECT q.product_id AS product, q.quantity::text AS quantity FROM stock_quant q JOIN stock_package p ON p.id = q.package_id WHERE p.name = $1 ORDER BY q.product_id',
    [crate.packed.name],
  );
  expect(inCrate.map((q) => [Number(q.product), Number(q.quantity)])).toEqual([
    [ids['tea'], 4],
    [ids['rice'], 1],
  ]);
});
