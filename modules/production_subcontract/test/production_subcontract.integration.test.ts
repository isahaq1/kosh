/**
 * Subcontracting (RFC 0041 item 5, part 2) on real PostgreSQL through the HTTP API: a confirmed purchase order of a
 * product its vendor makes becomes a subcontract order — once — with the components and their transfer to the
 * vendor's own location; a receipt the vendor holds no components for is refused and nothing moves; once they are
 * sent, a receipt in part consumes its share at the vendor's and the rest follows; a cancelled order's components
 * stay home; a vendor who is not a subcontractor gets no subcontract order; nobody writes one by hand.
 */
import { purchaseStockWorker } from '@kosh/purchase_stock';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { productionSubcontract, productionSubcontractWorkers } from '../src/index.js';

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
const O = '/api/v1/models/purchase.order';
const SUB = '/api/v1/models/production.subcontract';
const ids: Record<string, number> = {};
const names: Record<number, string> = {};
const run = async (url: string, as = 'maria') => {
  const done = await call('POST', url, as);
  expect(done.status, `${url}: ${JSON.stringify(done.json)}`).toBe(200);
};
const held = async (product: number | undefined, location: number | undefined) =>
  Number(
    (
      await sql<{ q: string }>(
        'SELECT coalesce(sum(quantity), 0)::text AS q FROM stock_quant WHERE product_id = $1 AND location_id = $2',
        [product, location],
      )
    )[0]?.q,
  );
/** A confirmed purchase order of `quantity` boards from `vendor`, its subscribers drained. */
const order = async (vendor: number | undefined, quantity: string): Promise<number> => {
  const id = await make('purchase.order', 'maria', {
    partner: vendor,
    currency: ids['bdt'],
    lines: { create: [{ product: ids['board'], name: 'Driver board', quantity, priceUnit: '80' }] },
  });
  await run(`${O}/${id}/transitions/submit`);
  await run(`${O}/${id}/transitions/confirm`);
  await drain();
  return id;
};
const subOf = async (orderId: number) =>
  (
    await call(
      'GET',
      `${SUB}?filter=${encodeURIComponent(JSON.stringify({ purchaseOrder: orderId }))}&fields=id,name,quantity,received,status,location`,
      'maria',
    )
  ).json.items as Json[];
const components = async (sub: number) =>
  (
    await call(
      'GET',
      `/api/v1/models/production.subcontract.component?filter=${encodeURIComponent(JSON.stringify({ subcontract: sub }))}&fields=product,required,consumed,held`,
      'maria',
    )
  ).json.items.map((c: Json) => [
    names[Number(c.product?.id ?? c.product)],
    Number(c.required),
    Number(c.consumed),
    Number(c.held),
  ]);
const receiptOf = async (orderId: number) =>
  Number(
    (
      await sql<{ id: number }>(
        "SELECT id FROM stock_picking WHERE purchase_order_id = $1 AND kind = 'receipt' AND state = 'confirmed' ORDER BY id DESC LIMIT 1",
        [orderId],
      )
    )[0]?.id,
  );

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [productionSubcontract],
    users: {
      maria: [
        'production.manager',
        'stock.manager',
        'product.manager',
        'purchase.manager',
        'production_subcontract.user',
      ],
      karim: ['stock.user'],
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
  ids['bdt'] = Number(
    (await sql<{ id: number }>("SELECT id FROM res_currency WHERE name = 'BDT'"))[0]?.id,
  );
  ids['vendor'] = await make('res.partner', 'maria', { name: 'Bright Circuits', isCompany: true });
  ids['other'] = await make('res.partner', 'maria', { name: 'Plain Supplies', isCompany: true });
  for (const [key, name] of [
    ['copper', 'Copper wire'],
    ['resin', 'Resin'],
    ['board', 'Driver board'],
  ] as const) {
    ids[key] = await make('product.product', 'maria', { name, kind: 'goods', standardPrice: '10' });
    names[ids[key] ?? 0] = name;
  }
  // 20 copper and 10 resin at home.
  const [stock] = await sql<{ id: number }>(
    "SELECT id FROM stock_location WHERE usage = 'internal' AND warehouse_id IS NOT NULL ORDER BY id LIMIT 1",
  );
  ids['stock'] = Number(stock?.id);
  const [vendors] = await sql<{ id: number }>(
    "SELECT id FROM stock_location WHERE usage = 'vendor' ORDER BY id LIMIT 1",
  );
  const stocked = await make('stock.picking', 'maria', {
    kind: 'receipt',
    source: vendors?.id,
    destination: ids['stock'],
    moves: {
      create: [
        { product: ids['copper'], quantity: '20' },
        { product: ids['resin'], quantity: '10' },
      ],
    },
  });
  await run(`${T}/${stocked}/transitions/confirm`);
  await run(`${T}/${stocked}/transitions/validate`);
  // A board is two copper wires and one resin, made by Bright Circuits.
  ids['bom'] = await make('production.bom', 'maria', {
    product: ids['board'],
    lines: {
      create: [
        { product: ids['copper'], quantity: '2' },
        { product: ids['resin'], quantity: '1' },
      ],
    },
    subcontractors: { set: [ids['vendor']] },
  });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a confirmed order to a subcontractor makes the subcontract order, once, with its components to send', async () => {
  ids['po'] = await order(ids['vendor'], '4');
  const [sub, ...more] = await subOf(ids['po'] ?? 0);
  expect(more).toEqual([]);
  expect(sub.name).toMatch(/^SUB\/\d{4}\/\d{5}$/);
  expect(Number(sub.quantity)).toBe(4);
  expect(sub.status).toBe('to_send');
  ids['sub'] = sub.id;
  ids['at'] = Number(sub.location?.id ?? sub.location);
  expect(await components(sub.id)).toEqual([
    ['Copper wire', 8, 0, 0],
    ['Resin', 4, 0, 0],
  ]);
  // The vendor's own location: internal, under Subcontracting.
  const [place] = await sql<{ usage: string; parent: string; name: string }>(
    "SELECT l.usage, p.name->>'en_US' AS parent, l.name->>'en_US' AS name FROM stock_location l JOIN stock_location p ON p.id = l.parent_id WHERE l.id = $1",
    [ids['at']],
  );
  expect(place).toMatchObject({
    usage: 'internal',
    parent: 'Subcontracting',
    name: 'Bright Circuits',
  });
  // The components' transfer: home to the vendor, confirmed and reserved.
  const [send] = await sql<{ id: number; kind: string; state: string; availability: string }>(
    'SELECT id, kind, state, availability FROM stock_picking WHERE subcontract_id = $1',
    [sub.id],
  );
  expect(send).toMatchObject({ kind: 'internal', state: 'confirmed', availability: 'full' });
  ids['send'] = Number(send?.id);
  // Drained again, nothing more.
  await drain();
  expect(await subOf(ids['po'] ?? 0)).toHaveLength(1);
});

test('a receipt before the components are sent is refused, and nothing moves', async () => {
  const receipt = await receiptOf(ids['po'] ?? 0);
  ids['receipt'] = receipt;
  const refused = await call('POST', `${T}/${receipt}/transitions/validate`, 'maria');
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(refused.json)).toContain('Bright Circuits holds only');
  expect(await held(ids['board'], ids['stock'])).toBe(0);
  expect(await held(ids['copper'], ids['stock'])).toBe(20);
  const [state] = await sql<{ state: string }>('SELECT state FROM stock_picking WHERE id = $1', [
    receipt,
  ]);
  expect(state?.state).toBe('confirmed');
});

test('sent, then received in part: its share consumed at the vendor’s, the rest after', async () => {
  await run(`${T}/${ids['send']}/transitions/validate`);
  expect(await held(ids['copper'], ids['at'])).toBe(8);
  expect(await held(ids['copper'], ids['stock'])).toBe(12);
  expect((await subOf(ids['po'] ?? 0))[0].status).toBe('sent');
  expect(await components(ids['sub'] ?? 0)).toEqual([
    ['Copper wire', 8, 0, 8],
    ['Resin', 4, 0, 4],
  ]);
  // One board of the four comes back.
  const [line] = await sql<{ id: number }>('SELECT id FROM stock_move WHERE picking_id = $1', [
    ids['receipt'],
  ]);
  expect(
    (await call('PATCH', `/api/v1/models/stock.move/${line?.id}`, 'maria', { quantityDone: '1' }))
      .status,
  ).toBe(200);
  await run(`${T}/${ids['receipt']}/transitions/validate`);
  expect(await held(ids['board'], ids['stock'])).toBe(1);
  expect(await components(ids['sub'] ?? 0)).toEqual([
    ['Copper wire', 8, 2, 6],
    ['Resin', 4, 1, 3],
  ]);
  const [sub] = await subOf(ids['po'] ?? 0);
  expect(Number(sub.received)).toBe(1);
  expect(sub.status).toBe('partial');
  const consumed = await sql<{ kind: string; state: string; usage: string }>(
    "SELECT p.kind, p.state, d.usage FROM stock_picking p JOIN stock_location d ON d.id = p.destination_id WHERE p.subcontract_id = $1 AND p.kind = 'production'",
    [ids['sub']],
  );
  expect(consumed).toEqual([{ kind: 'production', state: 'done', usage: 'production' }]);
  // The other three, on the backorder.
  const rest = await receiptOf(ids['po'] ?? 0);
  expect(rest).not.toBe(ids['receipt']);
  await run(`${T}/${rest}/transitions/validate`);
  expect(await held(ids['board'], ids['stock'])).toBe(4);
  expect(await components(ids['sub'] ?? 0)).toEqual([
    ['Copper wire', 8, 8, 0],
    ['Resin', 4, 4, 0],
  ]);
  expect((await subOf(ids['po'] ?? 0))[0].status).toBe('done');
  const events = await sql<{ n: string }>(
    "SELECT count(*)::text AS n FROM shutro_outbox WHERE topic = 'production.subcontract.received'",
  );
  expect(Number(events[0]?.n)).toBe(2);
});

test('a cancelled order’s components stay home; a vendor who is not a subcontractor gets none', async () => {
  const cancelled = await order(ids['vendor'], '2');
  const [sub] = await subOf(cancelled);
  expect(sub.status).toBe('to_send');
  expect(await held(ids['copper'], ids['stock'])).toBe(12);
  await run(`${O}/${cancelled}/transitions/cancel`);
  await drain();
  const sends = await sql<{ state: string }>(
    "SELECT state FROM stock_picking WHERE subcontract_id = $1 AND kind = 'internal'",
    [sub.id],
  );
  expect(sends.map((s) => s.state)).toEqual(['cancel']);
  expect((await subOf(cancelled))[0].status).toBe('cancel');
  // The reservation is released: everything at home is free again.
  const [free] = await sql<{ q: string }>(
    'SELECT coalesce(sum(quantity - coalesce(reserved, 0)), 0)::text AS q FROM stock_quant WHERE product_id = $1 AND location_id = $2',
    [ids['copper'], ids['stock']],
  );
  expect(Number(free?.q)).toBe(12);
  // Bought from somebody who is not on the bill: an ordinary purchase.
  const plain = await order(ids['other'], '1');
  expect(await subOf(plain)).toEqual([]);
});

test('who may: subcontract orders are the server’s; Stockroom reads them', async () => {
  expect(
    (
      await call('POST', SUB, 'maria', {
        purchaseOrder: ids['po'],
        product: ids['board'],
        quantity: '1',
      })
    ).status,
  ).toBe(403);
  expect((await call('PATCH', `${SUB}/${ids['sub']}`, 'maria', { received: '0' })).status).toBe(
    403,
  );
  expect((await call('GET', `${SUB}/${ids['sub']}`, 'karim')).status).toBe(200);
  expect(
    (
      await call('PATCH', `/api/v1/models/stock.location/${ids['at']}`, 'maria', {
        subcontractor: null,
      })
    ).status,
  ).toBe(403);
});
