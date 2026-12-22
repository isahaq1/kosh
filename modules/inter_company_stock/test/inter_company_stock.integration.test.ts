/**
 * The stock link between sister companies on real PostgreSQL (RFC 0043 §2.3): Padma Traders buys cotton yarn,
 * tracked by lot, from its sister Meghna Mills. Meghna delivers six units packed into a carton, then the four left
 * on a backorder. Each delivery, once validated, is written down once on Padma's side and proposed on Padma's open
 * receipt: the six in a package of Padma's named after Meghna's, with their lot and its expiry, then the four loose
 * on the receipt's backorder. Receiving more than Meghna delivered is refused by the server; what was delivered is
 * read by Stockroom users and written by nobody.
 */

import { interCompanyWorkers } from '@kosh/inter_company';
import { purchaseStockWorker } from '@kosh/purchase_stock';
import { saleStockWorker } from '@kosh/sale_stock';
import type { Env as AnyEnv } from '@kosh/server/orm';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { defaultLocations } from '@kosh/stock';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { interCompanyStock, interCompanyStockWorker, recordDelivery } from '../src/index.js';

let erp: TestInstallation;
const ids: Record<string, number> = {};
let workers: { drain(): Promise<number> }[];

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  as: string,
  body?: unknown,
) => {
  // The helper's type leaves PUT out; its request passes any method through.
  const res = await erp.call(method as 'POST', url, as, body);
  return { status: res.status, json: res.json as Json };
};
const sql = async <R>(text: string, params: unknown[] = []): Promise<R[]> =>
  (await erp.host.server.driver.query({ text, params })) as unknown as R[];
/** As the system in a company. */
const inCompany = <T>(company: number, fn: (env: AnyEnv) => Promise<T>) =>
  erp.host.server.shutro.bootstrap({ reason: 'inter-company stock test', company }, (env) =>
    (env as unknown as AnyEnv).asSuperuser({ reason: 'inter-company stock test' }, (su) =>
      fn((su as AnyEnv).withFlags({ checkCompany: false }) as AnyEnv),
    ),
  );
/** Serves every waiting event, as the server would, until nothing is left. */
const drain = async () => {
  let served = 0;
  for (let round = 0; round < 6; round++) {
    let now = 0;
    for (const w of workers) now += await w.drain();
    served += now;
    if (now === 0) break;
  }
  return served;
};
type Picking = {
  browse(ids: number[]): { write(v: unknown): Promise<void> };
};
const pickings = (env: AnyEnv) => env.model('stock.picking' as never) as unknown as Picking;
/** Runs a transfer's transition as the system. */
const act = async (env: AnyEnv, id: number, transition: string) => {
  const one = pickings(env).browse([id]) as unknown as Record<string, () => Promise<void>>;
  await one[transition]?.call(one);
};
const moves = (picking: number) =>
  sql<{
    id: number;
    quantity: string;
    quantity_done: string | null;
    result_package_id: number | null;
  }>(
    'SELECT id, quantity::text, quantity_done::text, result_package_id FROM stock_move WHERE picking_id = $1 ORDER BY id',
    [picking],
  );
const receiptsOf = (order: number) =>
  sql<{ id: number; state: string }>(
    "SELECT id, state FROM stock_picking WHERE purchase_order_id = $1 AND kind = 'receipt' ORDER BY id",
    [order],
  );
const run = (id: number, transition: string, as = 'anna') =>
  call('POST', `/api/v1/models/stock.picking/${id}/transitions/${transition}`, as);

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off'; // the test drains the subscribers itself
  erp = await testInstallation({
    modules: [settings, interCompanyStock],
    users: {
      anna: ['purchase.manager', 'stock.user'],
      boss: ['inter_company.manager'],
      sam: ['sales.manager'],
      pia: ['purchase.user'],
      maya: ['product.manager', 'stock.manager'],
    },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const shutro = erp.host.server.shutro;
  workers = [
    ...interCompanyWorkers({ shutro }),
    saleStockWorker({ shutro }),
    purchaseStockWorker({ shutro }),
    interCompanyStockWorker({ shutro }),
  ];
  await drain(); // each subscriber starts reading the outbox from here
  ids['padma'] = erp.company;
  const [bdt] = await sql<{ id: number }>("SELECT id FROM res_currency WHERE name = 'BDT'");
  ids['BDT'] = Number(bdt?.id);
  const second = await call('POST', '/api/v1/settings/companies', 'admin', {
    name: 'Meghna Mills',
    currency: bdt?.id,
  });
  expect(second.status, JSON.stringify(second.json)).toBe(201);
  ids['meghna'] = Number(second.json.id ?? second.json.company?.id);
  const users = (await call('GET', '/api/v1/models/res.users?fields=login&limit=50', 'admin')).json
    .items as { id: number; login: string }[];
  for (const u of users) ids[u.login] = u.id;
  // Sam sells for Meghna; Boss keeps the rules.
  for (const [who, group] of [
    ['sam', 'sales.manager'],
    ['boss', 'inter_company.manager'],
  ] as const) {
    const res = await call('PUT', `/api/v1/settings/people/${ids[who]}/roles`, 'admin', {
      assignments: [
        { group, company: ids['padma'] },
        { group, company: ids['meghna'] },
      ],
    });
    expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
  }
  const product = await call('POST', '/api/v1/models/product.product', 'maya', {
    name: 'Cotton yarn',
    kind: 'goods',
    tracking: 'lot',
    listPrice: '150',
  });
  expect(product.status, JSON.stringify(product.json)).toBe(201);
  ids['product'] = product.json.id;
  const [meghnaContact, padmaContact] = await inCompany(Number(ids['padma']), async (env) => {
    const partners = await env.model('res.partner' as never).create([
      { name: 'Meghna Mills Ltd', isCompany: true, company: null },
      { name: 'Padma Traders Ltd', isCompany: true, company: null },
    ] as never);
    const companies = env.model('res.company' as never) as unknown as {
      browse(ids: number[]): { write(v: unknown): Promise<void> };
    };
    const [m, p] = partners.ids as unknown as number[];
    await companies.browse([ids['padma'] as number]).write({ knownAs: { set: [p] } });
    await companies.browse([ids['meghna'] as number]).write({ knownAs: { set: [m] } });
    await env.flush();
    return [m, p];
  });
  ids['meghnaContact'] = Number(meghnaContact);
  ids['padmaContact'] = Number(padmaContact);
  const rule = await call('POST', '/api/v1/models/inter_company.rule', 'boss', {
    name: 'Padma buys from Meghna',
    targetCompany: ids['meghna'],
    kind: 'purchase_to_sale',
    user: ids['sam'],
    confirm: true,
  });
  expect(rule.status, JSON.stringify(rule.json)).toBe(201);
  // Meghna holds ten units in two lots: LOT-A expires first.
  await inCompany(Number(ids['meghna']), async (env) => {
    const at = await defaultLocations(env as never, 'receipt', null, ids['meghna'] as never);
    ids['meghnaStock'] = Number(at.destination);
    const made = await (
      env.model('stock.picking' as never) as unknown as {
        create(rows: unknown[]): Promise<{ ids: number[] }>;
      }
    ).create([
      {
        company: ids['meghna'],
        kind: 'receipt',
        source: at.source,
        destination: at.destination,
        moves: { create: [{ product: ids['product'], quantity: '10' }] },
        lotLines: {
          create: [
            { product: ids['product'], lotName: 'LOT-A', quantity: '6' },
            { product: ids['product'], lotName: 'LOT-B', quantity: '4' },
          ],
        },
      },
    ]);
    const id = made.ids[0] as number;
    await act(env, id, 'confirm');
    await act(env, id, 'validate');
    await env.sql`UPDATE stock_lot SET expiry_date = '2027-01-31' WHERE name = 'LOT-A'`;
    await env.sql`UPDATE stock_lot SET expiry_date = '2027-06-30' WHERE name = 'LOT-B'`;
    const types = await (
      env.model('stock.package.type' as never) as unknown as {
        create(rows: unknown[]): Promise<{ ids: number[] }>;
      }
    ).create([{ name: 'Carton' }]);
    ids['carton'] = types.ids[0] as number;
    await env.flush();
  });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a packed delivery of the sister is proposed on our receipt: its package, its lot with the expiry, nothing more', async () => {
  const made = await call('POST', '/api/v1/models/purchase.order', 'anna', {
    partner: ids['meghnaContact'],
    currency: ids['BDT'],
    lines: {
      create: [{ product: ids['product'], name: 'Cotton yarn', quantity: '10', priceUnit: '120' }],
    },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const po = made.json.id as number;
  ids['po'] = po;
  for (const step of ['submit', 'confirm']) {
    const res = await call(
      'POST',
      `/api/v1/models/purchase.order/${po}/transitions/${step}`,
      'anna',
    );
    expect(res.status, JSON.stringify(res.json)).toBe(200);
  }
  expect(await drain()).toBeGreaterThan(0);
  const [link] = await sql<{ target_id: number; state: string }>(
    "SELECT target_id, state FROM inter_company_link WHERE source_model = 'purchase.order' AND source_id = $1",
    [po],
  );
  expect(link?.state).toBe('made');
  const [delivery] = await sql<{ id: number; state: string }>(
    "SELECT id, state FROM stock_picking WHERE sale_order_id = $1 AND kind = 'delivery'",
    [link?.target_id],
  );
  expect(delivery?.state).toBe('confirmed');
  ids['delivery'] = Number(delivery?.id);
  const [receipt] = await receiptsOf(po);
  expect(receipt?.state).toBe('confirmed');
  ids['receipt'] = Number(receipt?.id);
  // Nothing delivered yet: nothing proposed.
  expect((await moves(ids['receipt'] as number)).map((m) => m.quantity_done)).toEqual([null]);

  // Meghna delivers six, packed into a carton; the four left wait on a backorder.
  await inCompany(Number(ids['meghna']), async (env) => {
    const id = ids['delivery'] as number;
    await act(env, id, 'reserve');
    const lines = (await (
      env.model('stock.move' as never) as unknown as {
        search(q: unknown): Promise<{ write(v: unknown): Promise<void> }>;
      }
    ).search({ where: { picking: id } })) as { write(v: unknown): Promise<void> };
    await lines.write({ quantityDone: '6' });
    await pickings(env).browse([id]).write({ packType: ids['carton'] });
    await act(env, id, 'pack');
    await act(env, id, 'validate');
  });
  expect(await drain()).toBeGreaterThan(0);
  const [theirs] = await sql<{ name: string }>(
    'SELECT p.name FROM stock_package p JOIN stock_move m ON m.result_package_id = p.id WHERE m.picking_id = $1',
    [ids['delivery']],
  );
  expect(theirs?.name).toMatch(/^PACK\/\d{7}$/);

  const shipped = await call(
    'GET',
    `/api/v1/models/inter_company.shipped?fields=deliveryName,quantity,lotName,expiryDate,packageName,receipt`,
    'anna',
  );
  expect(shipped.status, JSON.stringify(shipped.json)).toBe(200);
  expect(shipped.json.items).toHaveLength(1);
  expect(shipped.json.items[0]).toMatchObject({
    lotName: 'LOT-A',
    expiryDate: '2027-01-31',
    packageName: theirs?.name,
  });
  expect(Number(shipped.json.items[0].quantity)).toBe(6);

  // Our receipt: its line packed with the six done; the four left go to the backorder when it is validated.
  const lines = await moves(ids['receipt'] as number);
  expect(lines).toHaveLength(1);
  expect(Number(lines[0]?.quantity)).toBe(10);
  expect(Number(lines[0]?.quantity_done)).toBe(6);
  const ours = Number(lines[0]?.result_package_id);
  const [pkg] = await sql<{ shipped_as: string; company_id: number }>(
    'SELECT shipped_as, company_id FROM stock_package WHERE id = $1',
    [ours],
  );
  expect(pkg).toMatchObject({
    shipped_as: `${theirs?.name} · Meghna Mills`,
    company_id: ids['padma'],
  });
  const [lot] = await sql<{ name: string; expiry_date: string; company_id: number }>(
    "SELECT l.name, to_char(l.expiry_date, 'YYYY-MM-DD') AS expiry_date, l.company_id FROM stock_lot_line ll JOIN stock_lot l ON l.id = ll.lot_id WHERE ll.picking_id = $1",
    [ids['receipt']],
  );
  expect(lot).toMatchObject({
    name: 'LOT-A',
    expiry_date: '2027-01-31',
    company_id: ids['padma'],
  });

  // Written once, whatever the outbox does.
  expect(
    await inCompany(Number(ids['padma']), (env) =>
      recordDelivery(env as never, ids['delivery'] as number),
    ),
  ).toBe(0);
});

test('receiving more than the sister delivered is refused by the server; what came is received', async () => {
  const receipt = ids['receipt'] as number;
  const [rest] = await moves(receipt);
  // Anna claims the other four arrived too, with a lot.
  expect(
    (await call('PATCH', `/api/v1/models/stock.move/${rest?.id}`, 'anna', { quantityDone: '10' }))
      .status,
  ).toBe(200);
  const extra = await call('POST', '/api/v1/models/stock.lot.line', 'anna', {
    picking: receipt,
    product: ids['product'],
    lotName: 'LOT-X',
    quantity: '4',
  });
  expect(extra.status, JSON.stringify(extra.json)).toBe(201);
  const refused = await run(receipt, 'validate');
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(refused.json)).toContain('the sister company delivered 6');
  expect((await receiptsOf(ids['po'] as number))[0]?.state).toBe('confirmed');

  expect(
    (await call('PATCH', `/api/v1/models/stock.move/${rest?.id}`, 'anna', { quantityDone: '6' }))
      .status,
  ).toBe(200);
  expect(
    (await call('DELETE', `/api/v1/models/stock.lot.line/${extra.json.id}`, 'anna')).status,
  ).toBeLessThan(300);
  const done = await run(receipt, 'validate');
  expect(done.status, JSON.stringify(done.json)).toBe(200);
  const [quant] = await sql<{ quantity: string; package_id: number | null }>(
    'SELECT quantity::text, package_id FROM stock_quant WHERE company_id = $1 AND product_id = $2 AND quantity > 0',
    [ids['padma'], ids['product']],
  );
  expect(Number(quant?.quantity)).toBe(6);
  expect(quant?.package_id).not.toBeNull();
  const receipts = await receiptsOf(ids['po'] as number);
  expect(receipts.map((r) => r.state)).toEqual(['done', 'confirmed']);
  expect(await drain()).toBeGreaterThan(0); // our receipt's validation, served
  ids['backorder'] = Number(receipts[1]?.id);
});

test('the sister’s backorder is proposed on our backorder, loose with its lot, and received', async () => {
  const [left] = await sql<{ id: number }>(
    "SELECT id FROM stock_picking WHERE backorder_of_id = $1 AND state = 'confirmed'",
    [ids['delivery']],
  );
  expect(left).toBeDefined();
  await inCompany(Number(ids['meghna']), async (env) => {
    await act(env, Number(left?.id), 'reserve');
    await act(env, Number(left?.id), 'validate');
  });
  expect(await drain()).toBeGreaterThan(0);
  const lines = await moves(Number(ids['backorder']));
  expect(
    lines.map((l) => [Number(l.quantity), Number(l.quantity_done), l.result_package_id]),
  ).toEqual([[4, 4, null]]);
  const done = await run(Number(ids['backorder']), 'validate');
  expect(done.status, JSON.stringify(done.json)).toBe(200);
  const held = await sql<{ lot: string; quantity: string }>(
    'SELECT l.name AS lot, SUM(q.quantity)::text AS quantity FROM stock_quant q JOIN stock_lot l ON l.id = q.lot_id WHERE q.company_id = $1 AND q.product_id = $2 GROUP BY l.name ORDER BY l.name',
    [ids['padma'], ids['product']],
  );
  expect(held.map((h) => [h.lot, Number(h.quantity)])).toEqual([
    ['LOT-A', 6],
    ['LOT-B', 4],
  ]);
});

test('what was delivered is read by Stockroom users and written by nobody', async () => {
  expect((await call('GET', '/api/v1/models/inter_company.shipped', 'pia')).status).toBe(403);
  const write = await call('POST', '/api/v1/models/inter_company.shipped', 'anna', {
    order: ids['po'],
    fromCompany: ids['meghna'],
    deliveryId: 1,
    deliveryName: 'X',
    product: ids['product'],
    quantity: '1',
  });
  expect(write.status).toBe(403);
});
