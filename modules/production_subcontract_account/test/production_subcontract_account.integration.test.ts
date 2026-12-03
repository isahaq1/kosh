/**
 * The cost of what a subcontractor made (RFC 0041 item 5, part 3) on real PostgreSQL: a board bought at 80 from the
 * vendor who makes it from 30 worth of components is worth 110 — its receipt's layer and the average cost carry the
 * components —; Work in progress, debited by the consumption, is credited by the same amount and nets to nothing;
 * the Inventory account equals the stock's value; each consumption is carried once.
 */

import { productionSubcontractWorkers } from '@kosh/production_subcontract';
import { purchaseStockWorker } from '@kosh/purchase_stock';
import type { Env } from '@kosh/server/orm';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { capitalize, productionSubcontractAccount } from '../src/index.js';

let erp: TestInstallation;
let drain: () => Promise<void>;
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
const run = async (url: string) => {
  const done = await call('POST', url, 'maria');
  expect(done.status, `${url}: ${JSON.stringify(done.json)}`).toBe(200);
};
/** The balance of an account, by its code. */
const balance = async (code: string) =>
  Number(
    (
      await sql<{ b: string }>(
        `SELECT coalesce(sum(l.debit - l.credit), 0)::text AS b
           FROM account_move_line l JOIN account_account a ON a.id = l.account_id
           JOIN account_move m ON m.id = l.move_id
          WHERE a.code = $1 AND m.state = 'posted'`,
        [code],
      )
    )[0]?.b,
  );
const boardLayers = async () =>
  (
    await sql<{ value: string; quantity: string }>(
      'SELECT value::text, quantity::text FROM stock_valuation_layer WHERE product_id = $1 AND quantity > 0 ORDER BY id',
      [ids['board']],
    )
  ).map((l) => [Number(l.quantity), Number(l.value)]);
const receiptOf = async (orderId: number) =>
  Number(
    (
      await sql<{ id: number }>(
        "SELECT id FROM stock_picking WHERE purchase_order_id = $1 AND kind = 'receipt' AND state = 'confirmed' ORDER BY id DESC LIMIT 1",
        [orderId],
      )
    )[0]?.id,
  );
const standardPrice = async () =>
  Number(
    (
      await sql<{ p: string }>(
        'SELECT standard_price::text AS p FROM product_product WHERE id = $1',
        [ids['board']],
      )
    )[0]?.p,
  );

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [productionSubcontractAccount],
    users: {
      maria: [
        'production.manager',
        'stock.manager',
        'product.manager',
        'purchase.manager',
        'account.manager',
        'production_subcontract_account.user',
      ],
    },
    company: { name: 'Padma Works', currency: 'BDT' },
  });
  const workers = [
    purchaseStockWorker({ shutro: erp.host.server.shutro }),
    ...productionSubcontractWorkers({ shutro: erp.host.server.shutro }),
  ];
  drain = async () => {
    for (let round = 0; round < 2; round += 1) for (const w of workers) await w.drain();
  };
  const chart = await call('POST', '/api/v1/accounting/charts/install', 'maria', {
    template: 'generic',
  });
  expect(chart.status, JSON.stringify(chart.json)).toBe(200);
  ids['bdt'] = Number(
    (await sql<{ id: number }>("SELECT id FROM res_currency WHERE name = 'BDT'"))[0]?.id,
  );
  ids['vendor'] = await make('res.partner', 'maria', { name: 'Bright Circuits', isCompany: true });
  for (const [key, name, price] of [
    ['copper', 'Copper wire', '10'],
    ['resin', 'Resin', '10'],
    ['board', 'Driver board', '0'],
  ] as const)
    ids[key] = await make('product.product', 'maria', {
      name,
      kind: 'goods',
      standardPrice: price,
    });
  const [stock] = await sql<{ id: number }>(
    "SELECT id FROM stock_location WHERE usage = 'internal' AND warehouse_id IS NOT NULL ORDER BY id LIMIT 1",
  );
  const [vendors] = await sql<{ id: number }>(
    "SELECT id FROM stock_location WHERE usage = 'vendor' ORDER BY id LIMIT 1",
  );
  // 20 copper and 10 resin at home, at 10 each.
  const stocked = await make('stock.picking', 'maria', {
    kind: 'receipt',
    source: vendors?.id,
    destination: stock?.id,
    moves: {
      create: [
        { product: ids['copper'], quantity: '20' },
        { product: ids['resin'], quantity: '10' },
      ],
    },
  });
  await run(`${T}/${stocked}/transitions/confirm`);
  await run(`${T}/${stocked}/transitions/validate`);
  // A board: two copper wires and one resin — 30 of components —, made by Bright Circuits at 80.
  await make('production.bom', 'maria', {
    product: ids['board'],
    lines: {
      create: [
        { product: ids['copper'], quantity: '2' },
        { product: ids['resin'], quantity: '1' },
      ],
    },
    subcontractors: { set: [ids['vendor']] },
  });
  ids['po'] = await make('purchase.order', 'maria', {
    partner: ids['vendor'],
    currency: ids['bdt'],
    lines: {
      create: [{ product: ids['board'], name: 'Driver board', quantity: '4', priceUnit: '80' }],
    },
  });
  await run(`/api/v1/models/purchase.order/${ids['po']}/transitions/submit`);
  await run(`/api/v1/models/purchase.order/${ids['po']}/transitions/confirm`);
  await drain();
  const [send] = await sql<{ id: number }>(
    "SELECT id FROM stock_picking WHERE subcontract_id IS NOT NULL AND kind = 'internal'",
  );
  await run(`${T}/${send?.id}/transitions/validate`);
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('sending the components moves no value: they are still our stock, somewhere else', async () => {
  expect(await balance('1200')).toBe(300);
  expect(await balance('1250')).toBe(0);
});

test('one board received: worth the vendor’s 80 and the components’ 30, Work in progress back to nothing', async () => {
  const receipt = await receiptOf(ids['po'] ?? 0);
  const [line] = await sql<{ id: number }>('SELECT id FROM stock_move WHERE picking_id = $1', [
    receipt,
  ]);
  expect(
    (await call('PATCH', `/api/v1/models/stock.move/${line?.id}`, 'maria', { quantityDone: '1' }))
      .status,
  ).toBe(200);
  await run(`${T}/${receipt}/transitions/validate`);
  expect(await boardLayers()).toEqual([[1, 110]]);
  expect(await standardPrice()).toBe(110);
  expect(await balance('1250')).toBe(0);
  // Inventory: 300 of components, less the 30 consumed, plus the board at 110.
  expect(await balance('1200')).toBe(380);
  const [sub] = await sql<{ value: string }>(
    'SELECT component_value::text AS value FROM production_subcontract',
  );
  expect(Number(sub?.value)).toBe(30);
  const consumptions = await sql<{ entry: number | null }>(
    "SELECT subcontract_entry_id AS entry FROM stock_picking WHERE kind = 'production'",
  );
  expect(consumptions).toHaveLength(1);
  expect(consumptions[0]?.entry).not.toBeNull();
});

test('the other three: each layer carries its components; the average cost stays what a board costs', async () => {
  const rest = await receiptOf(ids['po'] ?? 0);
  await run(`${T}/${rest}/transitions/validate`);
  expect(await boardLayers()).toEqual([
    [1, 110],
    [3, 330],
  ]);
  expect(await standardPrice()).toBe(110);
  expect(await balance('1250')).toBe(0);
  // 300 − 120 of components consumed + 440 of boards.
  expect(await balance('1200')).toBe(620);
  // The stock's value — Stockroom's valuation — is what Inventory holds: 8 copper and 4 resin left at 10, 4 boards
  // at 110.
  const valuation = await call('GET', '/api/v1/stockroom/valuation', 'maria');
  expect(valuation.status, JSON.stringify(valuation.json)).toBe(200);
  const total = (valuation.json.products as Json[]).reduce((sum, p) => sum + Number(p.value), 0);
  expect(total).toBe(620);
  const board = (valuation.json.products as Json[]).find(
    (p) => Number(p.product?.id ?? p.product) === ids['board'],
  );
  expect(board).toMatchObject({ quantity: '4', value: '440.00' });
  // Carried once: asked again, nothing is posted.
  const receipts = (
    await sql<{ id: number }>(
      "SELECT id FROM stock_picking WHERE purchase_order_id = $1 AND kind = 'receipt'",
      [ids['po']],
    )
  ).map((r) => Number(r.id));
  const again = await erp.host.server.shutro.bootstrap(
    { reason: 'test', company: erp.company },
    (env) => capitalize(env as unknown as Env as never, receipts),
  );
  expect(again).toEqual([]);
  const [sub] = await sql<{ value: string }>(
    'SELECT component_value::text AS value FROM production_subcontract',
  );
  expect(Number(sub?.value)).toBe(120);
});
