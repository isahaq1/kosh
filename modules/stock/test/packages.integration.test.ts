/**
 * Packages on real PostgreSQL (RFC 0043 §3): package types kept by Stockroom managers; *Put in pack* puts a transfer's
 * lines done into a new package of the chosen type — refused beyond its weight or units, and when nothing is left
 * to pack —; validating a receipt puts its stock into the package where it lands; a delivery's package is shipped,
 * the package it was taken from left empty; *Unpack* joins the loose stock where it stands; a package holding
 * stock is not moved by hand away from it.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { stock } from '../src/index.js';

let erp: TestInstallation;
const ids: Record<string, number> = {};
const T = '/api/v1/models/stock.picking';

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  as: string,
  body?: unknown,
) => {
  const res = await erp.call(method, url, as, body);
  return { status: res.status, json: res.json as Json };
};
const sql = async <R>(text: string, params: unknown[] = []): Promise<R[]> =>
  (await erp.host.server.driver.query({ text, params })) as unknown as R[];
const run = (model: string, id: number, transition: string, as = 'rahim') =>
  call('POST', `/api/v1/models/${model}/${id}/transitions/${transition}`, as);
/** A confirmed transfer of `quantity` of the product. */
const transfer = async (kind: 'receipt' | 'delivery', quantity: string, packType?: number) => {
  const made = await call('POST', T, 'rahim', {
    kind,
    source: kind === 'receipt' ? ids['vendors'] : ids['stock'],
    destination: kind === 'receipt' ? ids['stock'] : ids['customers'],
    ...(packType === undefined ? {} : { packType }),
    moves: { create: [{ product: ids['product'], quantity }] },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const id = made.json.id as number;
  expect((await run('stock.picking', id, 'confirm')).status).toBe(200);
  return id;
};
const packagesOf = (picking: number) =>
  sql<{ id: number }>(
    'SELECT DISTINCT result_package_id AS id FROM stock_move WHERE picking_id = $1 AND result_package_id IS NOT NULL',
    [picking],
  ).then((r) => r.map((p) => Number(p.id)));
const quants = (where: string, params: unknown[]) =>
  sql<{ id: number; quantity: string; package_id: number | null; location_id: number }>(
    `SELECT id, quantity::text, package_id, location_id FROM stock_quant WHERE ${where} ORDER BY id`,
    params,
  );

beforeAll(async () => {
  erp = await testInstallation({
    modules: [stock],
    users: { rahim: ['stock.user'], maya: ['stock.manager', 'product.manager'] },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  for (const l of await sql<{ id: number; usage: string; name: string }>(
    'SELECT id, usage, name FROM stock_location ORDER BY id',
  )) {
    const key =
      l.usage === 'internal'
        ? 'stock'
        : l.usage === 'vendor'
          ? 'vendors'
          : l.usage === 'customer'
            ? 'customers'
            : null;
    if (key !== null && ids[key] === undefined) ids[key] = Number(l.id);
  }
  const product = await call('POST', '/api/v1/models/product.product', 'maya', {
    name: 'Tiles',
    kind: 'goods',
    weight: '2',
  });
  expect(product.status, JSON.stringify(product.json)).toBe(201);
  ids['product'] = product.json.id;
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('package types are kept by Stockroom managers', async () => {
  const type = { name: 'Carton', emptyWeight: '1', maxWeight: '25' };
  expect((await call('POST', '/api/v1/models/stock.package.type', 'rahim', type)).status).toBe(403);
  expect(
    (
      await call('POST', '/api/v1/models/stock.package.type', 'maya', {
        ...type,
        maxWeight: '0',
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  const made = await call('POST', '/api/v1/models/stock.package.type', 'maya', type);
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  ids['carton'] = made.json.id;
});

test('Put in pack: a new package of the type, refused beyond its weight or with nothing left; validated into it', async () => {
  // 20 tiles are 40 kg: more than a carton holds.
  const heavy = await transfer('receipt', '20', ids['carton']);
  const refused = await run('stock.picking', heavy, 'pack');
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(refused.json)).toContain('holds at most 25');
  expect(await packagesOf(heavy)).toEqual([]);

  const receipt = await transfer('receipt', '10', ids['carton']);
  expect((await run('stock.picking', receipt, 'pack')).status).toBe(200);
  const [pkg] = await packagesOf(receipt);
  expect(pkg).toBeGreaterThan(0);
  const again = await run('stock.picking', receipt, 'pack');
  expect(again.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(again.json)).toContain('left to pack');
  expect((await run('stock.picking', receipt, 'validate')).status).toBe(200);

  const [held] = await quants('package_id = $1', [pkg]);
  expect(held).toMatchObject({ package_id: pkg, location_id: ids['stock'] });
  expect(Number(held?.quantity)).toBe(10);
  const read = await call(
    'GET',
    `/api/v1/models/stock.package/${pkg}?fields=name,location,weight,contentWeight,state`,
    'rahim',
  );
  expect(read.json.name).toMatch(/^PACK\/\d{7}$/);
  expect(Number(read.json.contentWeight)).toBe(20);
  expect(Number(read.json.weight)).toBe(21);
  expect(read.json.state).toBe('open');
  ids['package'] = pkg as number;

  // A package holding stock is where its stock is: not moved away by hand.
  const moved = await call('PATCH', `/api/v1/models/stock.package/${pkg}`, 'maya', {
    location: ids['customers'],
  });
  expect(moved.status).toBeGreaterThanOrEqual(400);
  expect((await run('stock.package', pkg as number, 'close')).status).toBe(200);
});

test('a delivery packed: its package shipped, the one it was taken from left empty', async () => {
  const delivery = await transfer('delivery', '10');
  expect((await run('stock.picking', delivery, 'pack')).status).toBe(200);
  const [shipped] = await packagesOf(delivery);
  expect((await run('stock.picking', delivery, 'validate')).status).toBe(200);
  const [out] = await sql<{ state: string; location_id: number }>(
    'SELECT state, location_id FROM stock_package WHERE id = $1',
    [shipped],
  );
  expect(out).toMatchObject({ state: 'shipped', location_id: ids['customers'] });
  expect(await quants('package_id = $1', [ids['package']])).toEqual([]);
  expect(await quants('package_id = $1', [shipped])).toEqual([]);
});

test('Unpack: the contents join the loose stock where they stand, with what is reserved on them', async () => {
  const loose = await transfer('receipt', '3');
  expect((await run('stock.picking', loose, 'validate')).status).toBe(200);
  const packed = await transfer('receipt', '5', ids['carton']);
  expect((await run('stock.picking', packed, 'pack')).status).toBe(200);
  const [pkg] = await packagesOf(packed);
  expect((await run('stock.picking', packed, 'validate')).status).toBe(200);
  // Six reserved for a delivery: taken from the loose stock and the package.
  const delivery = await transfer('delivery', '6');
  const [reserved] = await sql<{ n: string }>(
    'SELECT COALESCE(SUM(r.quantity), 0)::text AS n FROM stock_reservation r JOIN stock_move m ON m.id = r.move_id WHERE m.picking_id = $1',
    [delivery],
  );
  expect(Number(reserved?.n)).toBe(6);

  expect((await run('stock.package', pkg as number, 'unpack')).status).toBe(200);
  expect(await quants('package_id = $1', [pkg])).toEqual([]);
  const [all] = await quants('product_id = $1 AND location_id = $2 AND package_id IS NULL', [
    ids['product'],
    ids['stock'],
  ]);
  expect(Number(all?.quantity)).toBe(8);
  // The delivery still holds its six, now all from the loose stock.
  const [still] = await sql<{ n: string; quants: string }>(
    `SELECT COALESCE(SUM(r.quantity), 0)::text AS n, COUNT(DISTINCT r.quant_id)::text AS quants
       FROM stock_reservation r JOIN stock_move m ON m.id = r.move_id WHERE m.picking_id = $1`,
    [delivery],
  );
  expect(Number(still?.n)).toBe(6);
  expect((await run('stock.picking', delivery, 'validate')).status).toBe(200);
  const [left] = await quants('product_id = $1 AND location_id = $2 AND package_id IS NULL', [
    ids['product'],
    ids['stock'],
  ]);
  expect(Number(left?.quantity)).toBe(2);
});

test('Add package: a package moved whole to a shelf, its stock with it; part of it is refused', async () => {
  const [wh] = await sql<{ id: number }>('SELECT id FROM stock_warehouse ORDER BY id LIMIT 1');
  const shelf = await call('POST', '/api/v1/models/stock.location', 'maya', {
    name: 'Shelf A',
    parent: ids['stock'],
    warehouse: wh?.id,
  });
  expect(shelf.status, JSON.stringify(shelf.json)).toBe(201);
  const receipt = await transfer('receipt', '4', ids['carton']);
  expect((await run('stock.picking', receipt, 'pack')).status).toBe(200);
  const [pkg] = await packagesOf(receipt);
  expect((await run('stock.picking', receipt, 'validate')).status).toBe(200);

  // Nobody sets where a package is by hand.
  expect(
    (
      await call('PATCH', `/api/v1/models/stock.package/${pkg}`, 'maya', {
        location: shelf.json.id,
      })
    ).status,
  ).toBe(403);

  const move = await call('POST', T, 'rahim', {
    kind: 'internal',
    source: ids['stock'],
    destination: shelf.json.id,
    packageToAdd: pkg,
  });
  expect(move.status, JSON.stringify(move.json)).toBe(201);
  const id = move.json.id as number;
  const carried = await run('stock.picking', id, 'carry');
  expect(carried.status, JSON.stringify(carried.json)).toBe(200);
  const lines = await sql<{
    quantity: string;
    restrict_package_id: number;
    result_package_id: number;
  }>(
    'SELECT quantity::text, restrict_package_id, result_package_id FROM stock_move WHERE picking_id = $1',
    [id],
  );
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ restrict_package_id: pkg, result_package_id: pkg });
  expect(Number(lines[0]?.quantity)).toBe(4);
  expect((await run('stock.picking', id, 'confirm')).status).toBe(200);
  expect((await run('stock.picking', id, 'validate')).status).toBe(200);
  const [there] = await sql<{ location_id: number }>(
    'SELECT location_id FROM stock_package WHERE id = $1',
    [pkg],
  );
  expect(there?.location_id).toBe(shelf.json.id);
  const held = await quants('package_id = $1', [pkg]);
  expect(held).toHaveLength(1);
  expect(held[0]).toMatchObject({ location_id: shelf.json.id });
  expect(Number(held[0]?.quantity)).toBe(4);

  // Half of it back to the stock, kept in the package: the package cannot be in two places.
  const half = await call('POST', T, 'rahim', {
    kind: 'internal',
    source: shelf.json.id,
    destination: ids['stock'],
    moves: {
      create: [
        { product: ids['product'], quantity: '2', restrictPackage: pkg, resultPackage: pkg },
      ],
    },
  });
  expect(half.status, JSON.stringify(half.json)).toBe(201);
  expect((await run('stock.picking', half.json.id, 'confirm')).status).toBe(200);
  const split = await run('stock.picking', half.json.id, 'validate');
  expect(split.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(split.json)).toContain('one location');
});

test('counted by package: a package scanned as a whole, what is missing taken from where it was missing', async () => {
  // Loose stock and a package of the same product, on their own shelf.
  const [wh] = await sql<{ id: number }>('SELECT id FROM stock_warehouse ORDER BY id LIMIT 1');
  const bin = await call('POST', '/api/v1/models/stock.location', 'maya', {
    name: 'Bin C',
    parent: ids['stock'],
    warehouse: wh?.id,
  });
  expect(bin.status, JSON.stringify(bin.json)).toBe(201);
  const into = async (quantity: string, packed: boolean) => {
    const made = await call('POST', T, 'rahim', {
      kind: 'receipt',
      source: ids['vendors'],
      destination: bin.json.id,
      ...(packed ? { packType: ids['carton'] } : {}),
      moves: { create: [{ product: ids['product'], quantity }] },
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    expect((await run('stock.picking', made.json.id, 'confirm')).status).toBe(200);
    if (packed) expect((await run('stock.picking', made.json.id, 'pack')).status).toBe(200);
    expect((await run('stock.picking', made.json.id, 'validate')).status).toBe(200);
    return made.json.id as number;
  };
  await into('5', false);
  const [pkg] = await packagesOf(await into('6', true));

  const count = await call('POST', '/api/v1/models/stock.count', 'maya', { location: bin.json.id });
  expect(count.status, JSON.stringify(count.json)).toBe(201);
  const C = count.json.id as number;
  expect((await run('stock.count', C, 'start', 'maya')).status).toBe(200);
  const lines = () =>
    sql<{ id: number; package_id: number | null; expected: string; counted: string | null }>(
      'SELECT id, package_id, expected::text, counted::text FROM stock_count_line WHERE count_id = $1 ORDER BY id',
      [C],
    );
  const listed = await lines();
  expect(listed).toHaveLength(2);
  const loose = listed.find((l) => l.package_id === null);
  const boxed = listed.find((l) => l.package_id === pkg);
  expect(Number(loose?.expected)).toBe(5);
  expect(Number(boxed?.expected)).toBe(6);

  // The package's number: everything in it counted as expected.
  const [named] = await sql<{ name: string }>('SELECT name FROM stock_package WHERE id = $1', [
    pkg,
  ]);
  const scanned = await call('POST', `/api/v1/stockroom/counts/${C}/scan`, 'rahim', {
    barcode: named?.name,
  });
  expect(scanned.status, JSON.stringify(scanned.json)).toBe(200);
  expect(scanned.json).toMatchObject({ package: named?.name, lines: 1 });
  // A product scanned counts the loose stock only.
  const product = await call('POST', `/api/v1/stockroom/counts/${C}/scan`, 'rahim', {
    barcode: 'TILE-1',
  });
  expect(product.status).toBe(404); // the product has no barcode yet
  expect(Number((await lines()).find((l) => l.package_id === pkg)?.counted)).toBe(6);

  // Two loose ones missing; the package then found one short.
  await call('PATCH', `/api/v1/models/stock.count.line/${loose?.id}`, 'maya', { counted: '3' });
  await call('PATCH', `/api/v1/models/stock.count.line/${boxed?.id}`, 'maya', { counted: '5' });
  const applied = await run('stock.count', C, 'apply', 'maya');
  expect(applied.status, JSON.stringify(applied.json)).toBe(200);
  const [left] = await quants('location_id = $1 AND package_id IS NULL', [bin.json.id]);
  expect(Number(left?.quantity)).toBe(3);
  const [inside] = await quants('package_id = $1', [pkg]);
  expect(Number(inside?.quantity)).toBe(5);
});
