/**
 * Engineering change orders (RFC 0041 item 5) on real PostgreSQL through the HTTP API: the change drafted once as
 * the bill's next version; the difference and the unit costs written by the server; an order not submitted without
 * a difference; the new version not used while its order waits; approved through the bill's own approval, in use
 * from the order's date with the old version ended the day before; sent back, the order is a draft again.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { production } from '../src/index.js';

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
const B = '/api/v1/models/production.bom';
const E = '/api/v1/models/production.eco';
const ids: Record<string, number> = {};
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const START = day(10);
const BEFORE = day(9);
/** The bill a new production order of that day would take. */
const proposed = async (date: string) =>
  (
    await call('POST', '/api/v1/models/production.order/onchange', 'rahim', {
      values: { product: ids['fixture'], date },
      changed: ['product'],
    })
  ).json.values.bom;
/** Every request waiting for Mona on that record, decided. */
const decide = async (model: string, id: number | undefined, how: 'approve' | 'reject') => {
  const inbox = (await call('GET', '/api/v1/approvals/inbox', 'mona')).json.requests as Json[];
  const mine = inbox.filter((r) => r.targetModel === model && r.targetId === id);
  expect(mine.length).toBe(1);
  for (const r of mine) {
    const done = await call('POST', `/api/v1/approvals/requests/${r.id}/${how}`, 'mona', {
      comment: 'The change is not costed yet',
    });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
  }
};
const eco = async (id: number | undefined) =>
  (await call('GET', `${E}/${id}?fields=state,newBom,costBefore,costAfter,openOrders`, 'rahim'))
    .json;
const changes = async (id: number | undefined) =>
  (
    await sql<{
      part: string;
      change: string;
      what: string;
      before: string | null;
      after: string | null;
    }>(
      'SELECT part, change, what, before, after FROM production_eco_change WHERE eco_id = $1 ORDER BY id',
      [id],
    )
  ).map((c) => [c.part, c.change, c.what, c.before, c.after]);

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [production],
    users: {
      maria: ['production.manager', 'stock.manager', 'product.manager'],
      mona: ['production.manager'],
      rahim: ['production.user'],
      karim: ['stock.user'],
    },
    company: { name: 'Padma Works', currency: 'BDT' },
  });
  for (const [key, name, cost] of [
    ['panel', 'Panel', '100'],
    ['cable', 'Cable', '10'],
    ['screw', 'Screw', '2'],
    ['fixture', 'Fixture', '0'],
  ] as const)
    ids[key] = await make('product.product', 'maria', { name, standardPrice: cost });
  ids['assembly'] = await make('production.workcenter', 'maria', {
    name: 'Assembly',
    costPerHour: '600',
  });
  ids['v1'] = await make('production.bom', 'maria', {
    product: ids['fixture'],
    lines: {
      create: [
        { product: ids['panel'], quantity: '1' },
        { product: ids['cable'], quantity: '3' },
      ],
    },
    operations: { create: [{ name: 'Assemble', workcenter: ids['assembly'], minutes: '20' }] },
  });
  expect((await call('POST', `${B}/${ids['v1']}/transitions/submit`, 'maria')).status).toBe(200);
  await decide('production.bom', ids['v1'], 'approve');
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('the change is drafted once as the bill’s next version; nothing to submit while nothing differs', async () => {
  ids['eco'] = await make('production.eco', 'rahim', {
    title: 'Shorter cable, screws instead of clips',
    reason: 'cost',
    bom: ids['v1'],
    effectiveDate: START,
  });
  const made = await eco(ids['eco']);
  expect(made.state).toBe('draft');
  // Without a new version there is nothing to submit.
  expect((await call('POST', `${E}/${ids['eco']}/transitions/submit`, 'rahim')).status).toBe(409);
  const prepared = await call('POST', `${E}/${ids['eco']}/transitions/prepare`, 'rahim');
  expect(prepared.status, JSON.stringify(prepared.json)).toBe(200);
  const now = await eco(ids['eco']);
  ids['v2'] = Number(now.newBom?.id ?? now.newBom);
  expect(ids['v2']).toBeGreaterThan(ids['v1'] ?? 0);
  const [bill] = await sql<{ version: string; state: string }>(
    'SELECT version, state FROM production_bom WHERE id = $1',
    [ids['v2']],
  );
  expect(bill).toMatchObject({ version: 'v2', state: 'draft' });
  // Once.
  expect((await call('POST', `${E}/${ids['eco']}/transitions/prepare`, 'rahim')).status).toBe(409);
  // The copy is the same bill: no difference, nothing to submit.
  expect(await changes(ids['eco'])).toEqual([]);
  expect((await call('POST', `${E}/${ids['eco']}/transitions/submit`, 'rahim')).status).toBe(409);
});

test('the difference and the unit costs are the server’s; the new version is not used while its order waits', async () => {
  const lines = await sql<{ id: number; product: number }>(
    'SELECT id, product_id AS product FROM production_bom_line WHERE bom_id = $1',
    [ids['v2']],
  );
  const cable = lines.find((l) => Number(l.product) === ids['cable']);
  expect(
    (
      await call('PATCH', `/api/v1/models/production.bom.line/${cable?.id}`, 'maria', {
        quantity: '2',
      })
    ).status,
  ).toBe(200);
  await make('production.bom.line', 'maria', {
    bom: ids['v2'],
    product: ids['screw'],
    quantity: '4',
  });
  const [operation] = await sql<{ id: number }>(
    'SELECT id FROM production_bom_operation WHERE bom_id = $1',
    [ids['v2']],
  );
  expect(
    (
      await call('PATCH', `/api/v1/models/production.bom.operation/${operation?.id}`, 'maria', {
        minutes: '15',
      })
    ).status,
  ).toBe(200);
  const refreshed = await call('POST', `/api/v1/production/ecos/${ids['eco']}/refresh`, 'rahim');
  expect(refreshed.status, JSON.stringify(refreshed.json)).toBe(200);
  expect(await changes(ids['eco'])).toEqual([
    ['component', 'changed', 'Cable', '3', '2'],
    ['component', 'added', 'Screw', null, '4'],
    ['operation', 'changed', 'Assemble (Assembly)', '20 min', '15 min'],
  ]);
  const now = await eco(ids['eco']);
  // Now: a panel, 3 cables, 20 minutes at 600 an hour. After: a panel, 2 cables, 4 screws, 15 minutes.
  expect(Number(now.costBefore)).toBe(330);
  expect(Number(now.costAfter)).toBe(278);
  // Nobody types them.
  expect((await call('PATCH', `${E}/${ids['eco']}`, 'maria', { costAfter: '1' })).status).toBe(403);
  expect((await call('PATCH', `${E}/${ids['eco']}`, 'maria', { newBom: ids['v1'] })).status).toBe(
    403,
  );
  // The draft of a waiting order is not the bill of any day.
  expect(await proposed(day(0))).toBe(ids['v1']);
  expect(await proposed(day(30))).toBe(ids['v1']);
});

test('submitted, the new version goes to the bill’s review; approved there, it is in use from the date', async () => {
  const submitted = await call('POST', `${E}/${ids['eco']}/transitions/submit`, 'rahim');
  expect(submitted.status, JSON.stringify(submitted.json)).toBe(200);
  expect((await eco(ids['eco'])).state).toBe('review');
  const [bill] = await sql<{ state: string; from: string }>(
    'SELECT state, valid_from::text AS from FROM production_bom WHERE id = $1',
    [ids['v2']],
  );
  expect(bill).toMatchObject({ state: 'review', from: START });
  // The order is approved by approving the version, not by a click on the order.
  expect((await call('POST', `${E}/${ids['eco']}/transitions/approve`, 'maria')).status).toBe(409);
  expect(await proposed(day(30))).toBe(ids['v1']);

  await decide('production.bom', ids['v2'], 'approve');
  expect((await eco(ids['eco'])).state).toBe('approved');
  const bills = await sql<{ id: number; state: string; to: string | null }>(
    'SELECT id, state, valid_to::text AS to FROM production_bom WHERE id = ANY($1) ORDER BY id',
    [[ids['v1'], ids['v2']]],
  );
  expect(bills.map((b) => [Number(b.id), b.state, b.to])).toEqual([
    [ids['v1'], 'active', BEFORE],
    [ids['v2'], 'active', null],
  ]);
  // The day before: the old version. From the date: the new one.
  expect(await proposed(BEFORE)).toBe(ids['v1']);
  expect(await proposed(START)).toBe(ids['v2']);
  // An approved order does not go back, and is not cancelled.
  expect((await call('POST', `${E}/${ids['eco']}/transitions/cancel`, 'maria')).status).toBe(409);
});

test('sent back from review, the order is a draft again with its version', async () => {
  const second = await make('production.eco', 'rahim', {
    title: 'A cheaper panel',
    reason: 'supply',
    bom: ids['v2'],
    effectiveDate: day(40),
  });
  expect((await call('POST', `${E}/${second}/transitions/prepare`, 'rahim')).status).toBe(200);
  const v3 = Number(
    (
      await sql<{ id: number }>('SELECT new_bom_id AS id FROM production_eco WHERE id = $1', [
        second,
      ])
    )[0]?.id,
  );
  expect((await call('PATCH', `${B}/${v3}`, 'maria', { expectedLoss: '2' })).status).toBe(200);
  expect((await call('POST', `${E}/${second}/transitions/submit`, 'rahim')).status).toBe(200);
  expect(await changes(second)).toEqual([['bill', 'changed', 'Expected loss (%)', '0', '2']]);
  await decide('production.bom', v3, 'reject');
  expect((await eco(second)).state).toBe('draft');
  const [bill] = await sql<{ state: string }>('SELECT state FROM production_bom WHERE id = $1', [
    v3,
  ]);
  expect(bill?.state).toBe('draft');
  // Still waiting on its order: not the bill of any day.
  expect(await proposed(day(60))).toBe(ids['v2']);
  // Given up.
  expect((await call('POST', `${E}/${second}/transitions/cancel`, 'rahim')).status).toBe(200);
});

test('who may: Production users write change orders; others do not read them', async () => {
  expect((await call('GET', E, 'karim')).status).toBe(403);
  expect(
    (await call('POST', E, 'karim', { title: 'Mine', bom: ids['v2'], effectiveDate: START }))
      .status,
  ).toBe(403);
  expect(
    (await call('POST', `/api/v1/production/ecos/${ids['eco']}/refresh`, 'karim')).status,
  ).toBe(403);
  expect((await call('POST', '/api/v1/production/ecos/999999/refresh', 'rahim')).status).toBe(404);
  // The difference is not written by hand.
  expect(
    (
      await call('POST', '/api/v1/models/production.eco.change', 'maria', {
        eco: ids['eco'],
        part: 'bill',
        change: 'changed',
        what: 'Typed',
      })
    ).status,
  ).toBe(403);
});
