/**
 * Field service ↔ Stockroom on real PostgreSQL (RFC 0038): a visit's planned parts are reserved when it starts;
 * parts added on site are taken out too when it is done — refused while short —; from the technician's van when
 * the visit says so; released when it is cancelled; labour moves nothing; a technician needs no stock rights.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { fieldServiceStock } from '../src/index.js';

const V = '/api/v1/models/field.visit';
const T = '/api/v1/models/stock.picking';
const SIGNATURE = `data:image/png;base64,${'iVBORw0KGgo'.repeat(20)}`;
let erp: TestInstallation;
const ids: Record<string, number> = {};
const users: Record<string, number> = {};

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
const step = (id: number, name: string) => call('POST', `${V}/${id}/transitions/${name}`, 'tom');
/** `quantity` filters received into `to` (the main stock unless said). */
const receive = async (quantity: string, to = ids['stock']) => {
  const id = await make('stock.picking', 'maria', {
    kind: 'receipt',
    source: ids['vendors'],
    destination: to,
    moves: { create: [{ product: ids['filter'], quantity }] },
  });
  await call('POST', `${T}/${id}/transitions/confirm`, 'maria');
  expect((await call('POST', `${T}/${id}/transitions/validate`, 'maria')).status).toBe(200);
};
const filter = async () =>
  (
    await call(
      'GET',
      `/api/v1/models/product.product/${ids['filter']}?fields=qtyOnHand,qtyReserved`,
      'maria',
    )
  ).json as Json;
const part = (quantity: string) => ({
  kind: 'part',
  product: ids['filter'],
  name: 'AC filter',
  quantity,
  priceUnit: '450',
});
/** A visit for Tom with `parts` planned, started. */
const started = async (parts: unknown[], extra: Record<string, unknown> = {}) => {
  const id = await make('field.visit', 'maria', {
    partner: ids['customer'],
    technician: users['tom'],
    plannedStart: new Date(Date.now() + 3_600_000).toISOString(),
    problem: 'The AC drips.',
    signatureRequired: false,
    lines: { create: [...parts, { kind: 'labour', name: 'Cleaning', priceUnit: '600' }] },
    ...extra,
  });
  const begun = await step(id, 'begin');
  expect(begun.status, JSON.stringify(begun.json)).toBe(200);
  return id;
};
const report = (id: number) => call('PATCH', `${V}/${id}`, 'tom', { report: 'Filters changed.' });
const transferOf = async (id: number) => {
  const seen = (await call('GET', `${V}/${id}?fields=partsTransfer`, 'maria')).json as Json;
  const t = seen.partsTransfer?.id ?? seen.partsTransfer;
  return t === null
    ? null
    : ((await call('GET', `${T}/${t}?fields=state,source,moves`, 'maria')).json as Json);
};

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [fieldServiceStock],
    users: {
      maria: ['field_service.manager', 'stock.manager', 'product.manager'],
      tom: ['field_service_stock.user'],
    },
    company: { name: 'Padma Service', currency: 'BDT' },
  });
  for (const u of await erp.host.server.driver.query<{ id: number; login: string }>({
    text: 'SELECT id, login FROM res_users',
    params: [],
  }))
    users[u.login] = Number(u.id);
  const locations = (
    await call(
      'GET',
      '/api/v1/models/stock.location?fields=usage,name,warehouse&limit=100',
      'maria',
    )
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
  ids['van'] = await make('stock.location', 'maria', {
    name: 'Tom’s van',
    usage: 'internal',
    parent: ids['stock'],
    warehouse,
  });
  ids['customer'] = await make('res.partner', 'maria', { name: 'Gulshan Clinic' });
  ids['filter'] = await make('product.product', 'maria', {
    name: 'AC filter',
    listPrice: '450',
    standardPrice: '200',
  });
  await receive('1');
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('planned parts reserved at the start, taken out when done — not while short — with those added on site', async () => {
  const id = await started([part('1')]);
  expect(Number((await filter()).qtyReserved)).toBe(1);
  // On site Tom finds a second filter is needed: the visit cannot be done while it is not in stock.
  const added = await call('PATCH', `${V}/${id}`, 'tom', { lines: { create: [part('1')] } });
  expect(added.status, JSON.stringify(added.json)).toBe(200);
  await report(id);
  const short = await step(id, 'finish');
  expect(short.status).toBe(422);
  expect(JSON.stringify(short.json)).toContain(
    'Parts are short where they are taken from: AC filter (1)',
  );
  expect(Number((await filter()).qtyOnHand)).toBe(1);

  await receive('1');
  const done = await step(id, 'finish');
  expect(done.status, JSON.stringify(done.json)).toBe(200);
  expect(Number((await filter()).qtyOnHand)).toBe(0);
  const t = await transferOf(id);
  expect(t.state).toBe('done');
  expect(t.moves).toHaveLength(1);
  // Tom did all of it without a right on the stock.
  expect((await call('GET', T, 'tom')).status).toBe(403);
});

test('parts from the technician’s van when the visit says so', async () => {
  await receive('2', ids['van']);
  const id = await started([part('2')], { partsFrom: ids['van'] });
  await report(id);
  expect((await step(id, 'finish')).status).toBe(200);
  const t = await transferOf(id);
  expect(t.source?.id ?? t.source).toBe(ids['van']);
  expect(t.state).toBe('done');
});

test('parts are not taken from a place that holds no stock', async () => {
  const id = await make('field.visit', 'maria', {
    partner: ids['customer'],
    technician: users['tom'],
    plannedStart: new Date(Date.now() + 3_600_000).toISOString(),
    problem: 'The AC drips.',
    partsFrom: ids['vendors'],
    lines: { create: [part('1')] },
  });
  const refused = await step(id, 'begin');
  expect(refused.status).toBe(422);
  expect(JSON.stringify(refused.json)).toContain('Parts are taken from a place that holds stock');
});

test('cancelling the visit releases its parts; labour alone moves nothing', async () => {
  await receive('3');
  const id = await started([part('2')]);
  expect(Number((await filter()).qtyReserved)).toBe(2);
  expect((await step(id, 'cancel')).status).toBe(200);
  expect(Number((await filter()).qtyReserved)).toBe(0);

  const labour = await started([]);
  await report(labour);
  expect((await step(labour, 'finish')).status).toBe(200);
  expect(await transferOf(labour)).toBeNull();
});

test('the signature is still asked before the parts move', async () => {
  const id = await started([part('1')], { signatureRequired: true });
  await report(id);
  expect((await step(id, 'finish')).status).toBe(409);
  const before = Number((await filter()).qtyOnHand);
  await call('POST', `/api/v1/field-service/visits/${id}/sign`, 'tom', {
    name: 'Dr. Karim',
    image: SIGNATURE,
  });
  expect((await step(id, 'finish')).status).toBe(200);
  expect(Number((await filter()).qtyOnHand)).toBe(before - 1);
});
