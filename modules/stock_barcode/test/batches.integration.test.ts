/**
 * Batches and waves (RFC 0041 item 4, part 2) on real PostgreSQL through the HTTP API: a batch of two deliveries
 * started with a tote each; its walk by location in walking order, each stop saying what goes into which tote; a
 * scan in the batch counted on the transfer it is for; the batch done — the picked transfers validated with their
 * backorders, the one nobody picked freed —; a wave made by its rule, saying what it left and why; who may.
 */
import type { Env } from '@kosh/server/orm';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { runWaves, stockBarcode } from '../src/index.js';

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
const B = '/api/v1/models/stock.batch';
const S = '/api/v1/scanner';
const ids: Record<string, number> = {};
const TEA = '8901234000011';
const RICE = '8901234000028';
let n = 0;

const transfer = async (
  kind: 'receipt' | 'delivery',
  source: number,
  lines: readonly Record<string, unknown>[],
  extra: Record<string, unknown> = {},
): Promise<number> => {
  const id = await make('stock.picking', 'rahim', {
    kind,
    warehouse: ids['warehouse'],
    source,
    destination: kind === 'receipt' ? source : ids['customers'],
    moves: { create: lines },
    ...extra,
  });
  const confirmed = await call('POST', `${T}/${id}/transitions/confirm`, 'rahim');
  expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
  return id;
};
/** Stock received into `location`, validated. */
const receive = async (location: number, product: number, quantity: string): Promise<void> => {
  const id = await make('stock.picking', 'rahim', {
    kind: 'receipt',
    warehouse: ids['warehouse'],
    source: ids['vendors'],
    destination: location,
    moves: { create: [{ product, quantity }] },
  });
  for (const step of ['confirm', 'validate']) {
    const done = await call('POST', `${T}/${id}/transitions/${step}`, 'rahim');
    expect(done.status, JSON.stringify(done.json)).toBe(200);
  }
};
const scanBatch = async (barcode: string, quantity = '1') => {
  n += 1;
  const sent = await call('POST', `${S}/batches/${ids['batch']}/scans`, 'rahim', {
    scans: [{ clientId: `batch-${n}`, barcode, quantity }],
  });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  return sent.json.results[0] as Json;
};
const stateOf = async (table: string, id: number | undefined) =>
  String(
    (await sql<{ state: string }>(`SELECT state FROM ${table} WHERE id = $1`, [id]))[0]?.state,
  );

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
  // Two shelves: B is walked before A.
  ids['shelfA'] = await make('stock.location', 'dina', {
    name: 'Shelf A',
    parent: ids['stock'],
    warehouse: ids['warehouse'],
    usage: 'internal',
    barcode: 'LOC-A',
    walkOrder: 20,
  });
  ids['shelfB'] = await make('stock.location', 'dina', {
    name: 'Shelf B',
    parent: ids['stock'],
    warehouse: ids['warehouse'],
    usage: 'internal',
    barcode: 'LOC-B',
    walkOrder: 10,
  });
  ids['tea'] = await make('product.product', 'dina', { name: 'Tea 500 g', barcode: TEA });
  ids['rice'] = await make('product.product', 'dina', { name: 'Rice 5 kg', barcode: RICE });
  await receive(ids['shelfA'], ids['tea'], '10');
  await receive(ids['shelfB'], ids['rice'], '10');
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a batch starts with a tote per transfer; not empty, and not with a transfer of another kind', async () => {
  ids['first'] = await transfer('delivery', ids['stock'] ?? 0, [
    { product: ids['tea'], quantity: '2' },
    { product: ids['rice'], quantity: '1' },
  ]);
  ids['second'] = await transfer('delivery', ids['stock'] ?? 0, [
    { product: ids['tea'], quantity: '3' },
  ]);
  ids['third'] = await transfer('delivery', ids['stock'] ?? 0, [
    { product: ids['rice'], quantity: '4' },
  ]);
  ids['batch'] = await make('stock.batch', 'rahim', {
    warehouse: ids['warehouse'],
    kind: 'delivery',
  });
  // Empty: it does not start.
  expect((await call('POST', `${B}/${ids['batch']}/transitions/start`, 'rahim')).status).toBe(409);
  for (const key of ['first', 'second', 'third'])
    expect((await call('PATCH', `${T}/${ids[key]}`, 'rahim', { batch: ids['batch'] })).status).toBe(
      200,
    );
  // Nobody numbers a tote by hand.
  expect((await call('PATCH', `${T}/${ids['first']}`, 'rahim', { tote: 9 })).status).toBe(403);
  const started = await call('POST', `${B}/${ids['batch']}/transitions/start`, 'rahim');
  expect(started.status, JSON.stringify(started.json)).toBe(200);
  const totes = await sql<{ id: number; tote: number }>(
    'SELECT id, tote FROM stock_picking WHERE batch_id = $1 ORDER BY tote',
    [ids['batch']],
  );
  expect(totes.map((t) => [Number(t.id), Number(t.tote)])).toEqual([
    [ids['first'], 1],
    [ids['second'], 2],
    [ids['third'], 3],
  ]);
  // A batch of deliveries does not start over a receipt.
  const mixed = await make('stock.batch', 'rahim', {
    warehouse: ids['warehouse'],
    kind: 'delivery',
  });
  const receipt = await transfer(
    'receipt',
    ids['stock'] ?? 0,
    [{ product: ids['tea'], quantity: '1' }],
    {
      source: ids['vendors'],
      destination: ids['stock'],
    },
  );
  await call('PATCH', `${T}/${receipt}`, 'rahim', { batch: mixed });
  expect((await call('POST', `${B}/${mixed}/transitions/start`, 'rahim')).status).toBe(409);
  // Cancelled, it frees its transfer.
  expect((await call('POST', `${B}/${mixed}/transitions/cancel`, 'rahim')).status).toBe(200);
  const [freed] = await sql<{ batch: number | null }>(
    'SELECT batch_id AS batch FROM stock_picking WHERE id = $1',
    [receipt],
  );
  expect(freed?.batch).toBeNull();
  await call('POST', `${T}/${receipt}/transitions/cancel`, 'rahim');
});

test('the walk: stops by location in walking order, each saying what goes into which tote', async () => {
  const walk = await call('GET', `${S}/batches/${ids['batch']}/walk`, 'rahim');
  expect(walk.status, JSON.stringify(walk.json)).toBe(200);
  expect(walk.json.state).toBe('progress');
  expect(walk.json.transfers.map((t: Json) => t.tote)).toEqual([1, 2, 3]);
  // Shelf B (10) before Shelf A (20): the rice, then the tea.
  expect(walk.json.stops.map((s: Json) => [s.barcode, s.product, Number(s.quantity)])).toEqual([
    ['LOC-B', 'Rice 5 kg', 5],
    ['LOC-A', 'Tea 500 g', 5],
  ]);
  expect(walk.json.stops[0].totes.map((t: Json) => [t.tote, Number(t.quantity)])).toEqual([
    [1, 1],
    [3, 4],
  ]);
  expect(walk.json.stops[1].totes.map((t: Json) => [t.tote, Number(t.quantity)])).toEqual([
    [1, 2],
    [2, 3],
  ]);
  // The work of the warehouse lists the open batch.
  const work = await call('GET', `${S}/work`, 'rahim');
  expect(work.json.batches.map((b: Json) => [b.id, b.state, b.transfers])).toEqual([
    [ids['batch'], 'progress', 3],
  ]);
});

test('a scan in the batch counts on the transfer it is for, tote by tote, once', async () => {
  // Tea: tote 1 wants 2, tote 2 wants 3.
  expect(await scanBatch(TEA, '2')).toMatchObject({ applied: true, tote: 1 });
  const next = await scanBatch(TEA);
  expect(next).toMatchObject({ applied: true, tote: 2 });
  // The same reference again: the first answer, nothing added.
  const again = await call('POST', `${S}/batches/${ids['batch']}/scans`, 'rahim', {
    scans: [{ clientId: `batch-${n}`, barcode: TEA }],
  });
  expect(again.json.results[0]).toMatchObject({ applied: true, replayed: true });
  expect(await scanBatch(TEA, '2')).toMatchObject({ applied: true, tote: 2 });
  // All five teas are picked: a sixth is beyond the batch.
  expect(await scanBatch(TEA)).toMatchObject({ applied: false, refusal: 'complete' });
  // Rice for tote 1 only; tote 3 is left unpicked.
  expect(await scanBatch(RICE)).toMatchObject({ applied: true, tote: 1 });
  expect(await scanBatch('0000000000000')).toMatchObject({ applied: false, refusal: 'unknown' });
});

test('done: picked transfers validated, the one nobody picked freed for another batch', async () => {
  const preview = await call('POST', `${S}/batches/${ids['batch']}/done`, 'rahim', {
    preview: true,
  });
  expect(preview.status, JSON.stringify(preview.json)).toBe(200);
  expect(preview.json.validate.map((v: Json) => [v.id, v.short])).toEqual([
    [ids['first'], 0],
    [ids['second'], 0],
  ]);
  expect(preview.json.release.map((r: Json) => r.id)).toEqual([ids['third']]);
  expect(await stateOf('stock_batch', ids['batch'])).toBe('progress'); // a preview writes nothing

  const done = await call('POST', `${S}/batches/${ids['batch']}/done`, 'rahim', {});
  expect(done.status, JSON.stringify(done.json)).toBe(200);
  expect(done.json.state).toBe('done');
  expect(await stateOf('stock_batch', ids['batch'])).toBe('done');
  expect(await stateOf('stock_picking', ids['first'])).toBe('done');
  expect(await stateOf('stock_picking', ids['second'])).toBe('done');
  expect(await stateOf('stock_picking', ids['third'])).toBe('confirmed');
  const [freed] = await sql<{ batch: number | null; tote: number | null }>(
    'SELECT batch_id AS batch, tote FROM stock_picking WHERE id = $1',
    [ids['third']],
  );
  expect(freed).toMatchObject({ batch: null, tote: null });
  // Five teas left the shelf.
  const [tea] = await sql<{ quantity: string }>(
    'SELECT sum(quantity)::text AS quantity FROM stock_quant WHERE product_id = $1 AND location_id = $2',
    [ids['tea'], ids['shelfA']],
  );
  expect(Number(tea?.quantity)).toBe(5);
  // A done batch takes no scan.
  expect(await scanBatch(RICE)).toMatchObject({ applied: false, refusal: 'closed' });
});

test('a wave: made by its rule of what is ready, saying what it leaves and why', async () => {
  // Waiting now: the third delivery (4 rice, reserved). One more that is ready, one that cannot be.
  const ready = await transfer('delivery', ids['stock'] ?? 0, [
    { product: ids['tea'], quantity: '1' },
  ]);
  const short = await transfer('delivery', ids['stock'] ?? 0, [
    { product: ids['rice'], quantity: '50' },
  ]);
  const later = await transfer('delivery', ids['stock'] ?? 0, [
    { product: ids['tea'], quantity: '1' },
  ]);
  const rule = await make('stock.wave.rule', 'dina', {
    name: 'Morning deliveries',
    warehouse: ids['warehouse'],
    kind: 'delivery',
    maxTransfers: 2,
    maxLines: 10,
    auto: true,
  });
  const preview = await call('POST', `${S}/waves/${rule}/preview`, 'dina');
  expect(preview.status, JSON.stringify(preview.json)).toBe(200);
  expect(preview.json.take.map((t: Json) => t.id)).toEqual([ids['third'], ready]);
  const why = Object.fromEntries(preview.json.left.map((l: Json) => [l.id, l.why]));
  expect(why[short]).toContain('waits for stock');
  expect(why[later]).toContain('next one');
  expect((await sql('SELECT 1 FROM stock_batch WHERE rule_id = $1', [rule])).length).toBe(0); // a preview makes nothing

  const made = await call('POST', `${S}/waves/${rule}/make`, 'dina');
  expect(made.status, JSON.stringify(made.json)).toBe(200);
  expect(made.json.batch.name).toMatch(/^BATCH\/\d{4}\/\d{5}$/);
  const inWave = await sql<{ id: number }>(
    'SELECT id FROM stock_picking WHERE batch_id = $1 ORDER BY id',
    [made.json.batch.id],
  );
  expect(inWave.map((p) => Number(p.id))).toEqual([ids['third'], ready]);
  // A second wave takes what the first left for it — not what is already in an open one.
  const second = await call('POST', `${S}/waves/${rule}/preview`, 'dina');
  expect(second.json.take.map((t: Json) => t.id)).toEqual([later]);

  // The hourly run makes none while a wave of the rule is open; once it is cancelled, one.
  const system = <R>(fn: (env: Env) => Promise<R>) =>
    erp.host.server.shutro.bootstrap({ reason: 'test', company: erp.company }, (env) =>
      (env as unknown as Env).asSuperuser({ reason: 'test' }, (su) => fn(su as unknown as Env)),
    );
  expect(await system((su) => runWaves(su as never))).toEqual([]);
  expect((await call('POST', `${B}/${made.json.batch.id}/transitions/cancel`, 'dina')).status).toBe(
    200,
  );
  const auto = await system((su) => runWaves(su as never));
  expect(auto).toHaveLength(1);
  const taken = await sql<{ id: number }>(
    'SELECT id FROM stock_picking WHERE batch_id = $1 ORDER BY id',
    [auto[0]],
  );
  expect(taken.map((p) => Number(p.id))).toEqual([ids['third'], ready]);
});

test('who may: the Scanner role walks and scans; waves and their rules are the managers’', async () => {
  expect((await call('GET', `${S}/batches/${ids['batch']}/walk`, 'karim')).status).toBe(403);
  expect(
    (
      await call('POST', `${S}/batches/${ids['batch']}/scans`, 'karim', {
        scans: [{ clientId: 'k-1', barcode: TEA }],
      })
    ).status,
  ).toBe(403);
  expect((await call('POST', `${S}/batches/${ids['batch']}/done`, 'karim', {})).status).toBe(403);
  const [rule] = await sql<{ id: number }>('SELECT id FROM stock_wave_rule LIMIT 1');
  expect((await call('POST', `${S}/waves/${rule?.id}/preview`, 'rahim')).status).toBe(403);
  expect((await call('POST', `${S}/waves/${rule?.id}/make`, 'rahim')).status).toBe(403);
  expect(
    (
      await call('POST', '/api/v1/models/stock.wave.rule', 'rahim', {
        name: 'Mine',
        warehouse: ids['warehouse'],
      })
    ).status,
  ).toBe(403);
  expect((await call('GET', `${S}/batches/999999/walk`, 'rahim')).status).toBe(404);
});
