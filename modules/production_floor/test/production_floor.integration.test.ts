/**
 * The shop floor (RFC 0043 step 3 part 1) on real PostgreSQL through the HTTP API: a tablet with the *Shop floor
 * screen* role sees a work centre's queue; operators named by badge or PIN start, join, pause with a reason, resume,
 * leave and finish a work order; three wrong PINs pause the PIN — counted even though each answer is a refusal —;
 * one place at a time; the minutes come from the operators' logs, with what was produced and scrapped; a person
 * with no floor role is refused.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { productionFloor } from '../src/index.js';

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
const ids: Record<string, number> = {};
const floor = (workorder: number | undefined, action: string, body: unknown, as = 'tab') =>
  call('POST', `/api/v1/floor/workorders/${workorder}/${action}`, as, body);
const badge = (b: string) => ({ operator: { badge: b } });

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [productionFloor],
    users: {
      maria: ['production.manager', 'product.manager', 'hr.manager', 'attendance.manager'],
      tab: ['production_floor.device'],
      karim: ['stock.user'],
    },
    company: { name: 'Padma Works', currency: 'BDT' },
  });
  ids['centre'] = await make('production.workcenter', 'maria', { name: 'Assembly' });
  const lamp = await make('product.product', 'maria', { name: 'Desk lamp' });
  const bom = await make('production.bom', 'maria', {
    product: lamp,
    operations: {
      create: [
        { name: 'Assemble', workcenter: ids['centre'], minutes: '60' },
        { name: 'Test', workcenter: ids['centre'], minutes: '30' },
      ],
    },
  });
  ids['order'] = await make('production.order', 'maria', { product: lamp, quantity: '10', bom });
  const confirmed = await call(
    'POST',
    `/api/v1/models/production.order/${ids['order']}/transitions/confirm`,
    'maria',
  );
  expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
  for (const [key, name, card] of [
    ['rina', 'Rina Akter', 'FL-1'],
    ['sohel', 'Sohel Rana', 'FL-2'],
  ] as const) {
    ids[key] = await make('hr.employee', 'maria', { name, attendanceBadge: card });
  }
  const pin = await call('POST', `/api/v1/attendance/employees/${ids['sohel']}/pin`, 'maria', {
    pin: '2468',
  });
  expect(pin.status, JSON.stringify(pin.json)).toBe(200);
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('the tablet sees the work centre’s queue in planned order, with what each waits for; others are refused', async () => {
  const centres = await call('GET', '/api/v1/floor/workcenters', 'tab');
  expect(centres.status, JSON.stringify(centres.json)).toBe(200);
  expect(centres.json.workcenters.map((w: Json) => w.name)).toEqual(['Assembly']);
  const queue = await call('GET', `/api/v1/floor/workcenters/${ids['centre']}/queue`, 'tab');
  expect(queue.status, JSON.stringify(queue.json)).toBe(200);
  const items = queue.json.queue as Json[];
  expect(items.map((w) => w.name)).toEqual(['Assemble', 'Test']);
  expect(items[0].waits).toEqual([]);
  expect(items[1].waits).toEqual(['previous']);
  ids['assemble'] = items[0].id;
  ids['test'] = items[1].id;
  expect(queue.json.reasons.map((r: Json) => r.name)).toContain('Waiting for material');
  const people = await call('GET', '/api/v1/floor/people', 'tab');
  expect(people.json.people.map((p: Json) => p.name)).toEqual(['Sohel Rana']);
  for (const url of [
    '/api/v1/floor/workcenters',
    `/api/v1/floor/workcenters/${ids['centre']}/queue`,
    '/api/v1/floor/people',
  ])
    expect((await call('GET', url, 'karim')).status).toBe(403);
  expect((await floor(ids['assemble'], 'start', badge('FL-1'), 'karim')).status).toBe(403);
});

test('operators start and join by badge or PIN, pause with a reason, resume and leave; one place at a time', async () => {
  const started = await floor(ids['assemble'], 'start', badge('FL-1'));
  expect(started.status, JSON.stringify(started.json)).toBe(200);
  expect(started.json.state).toBe('progress');
  expect(started.json.operator.name).toBe('Rina Akter');
  // A second tap changes nothing.
  await floor(ids['assemble'], 'start', badge('FL-1'));
  const joined = await floor(ids['assemble'], 'start', {
    operator: { employee: ids['sohel'], pin: '2468' },
  });
  expect(joined.status, JSON.stringify(joined.json)).toBe(200);
  expect(joined.json.operators.map((o: Json) => [o.name, o.kind]).sort()).toEqual([
    ['Rina Akter', 'work'],
    ['Sohel Rana', 'work'],
  ]);
  // Unknown badge; no reason for a pause.
  expect((await floor(ids['assemble'], 'start', badge('NOPE'))).status).toBe(404);
  expect((await floor(ids['assemble'], 'pause', badge('FL-1'))).status).toBe(422);
  const [reason] = await sql<{ id: number }>(
    "SELECT id FROM production_pause_reason WHERE code = 'machine'",
  );
  const paused = await floor(ids['assemble'], 'pause', { ...badge('FL-1'), reason: reason?.id });
  expect(paused.status, JSON.stringify(paused.json)).toBe(200);
  expect(paused.json.operators.find((o: Json) => o.name === 'Rina Akter')).toMatchObject({
    kind: 'pause',
    reason: 'Machine problem',
  });
  // Working on Assemble, Sohel cannot start Test too.
  const elsewhere = await floor(ids['test'], 'start', badge('FL-2'));
  expect(elsewhere.status).toBe(409);
  expect(elsewhere.json.detail).toContain('Assemble');
  expect((await floor(ids['assemble'], 'resume', badge('FL-1'))).status).toBe(200);
  const left = await floor(ids['assemble'], 'leave', badge('FL-2'));
  expect(left.json.operators.map((o: Json) => o.name)).toEqual(['Rina Akter']);
  expect((await floor(ids['assemble'], 'leave', badge('FL-2'))).status).toBe(409);
  // The logs: Rina worked, paused for the machine and works again; Sohel's one stretch is closed.
  const logs = await sql<{ who: string; kind: string; open: boolean; reason: string | null }>(
    `SELECT e.name AS who, t.kind, t.stop IS NULL AS open, r.code AS reason
       FROM production_workorder_time t JOIN hr_employee e ON e.id = t.employee_id
       LEFT JOIN production_pause_reason r ON r.id = t.reason_id
      WHERE t.workorder_id = $1 ORDER BY t.id`,
    [ids['assemble']],
  );
  expect(logs.map((l) => [l.who, l.kind, l.open, l.reason])).toEqual([
    ['Rina Akter', 'work', false, null],
    ['Sohel Rana', 'work', false, null],
    ['Rina Akter', 'pause', false, 'machine'],
    ['Rina Akter', 'work', true, null],
  ]);
  // The audit log names each action.
  const [audited] = await sql<{ n: number }>(
    "SELECT count(*)::int AS n FROM audit_event WHERE kind LIKE 'production_floor.%'",
  );
  expect(Number(audited?.n)).toBeGreaterThanOrEqual(6);
});

test('three wrong PINs pause the PIN, though each was refused; the badge still works', async () => {
  const wrong = { operator: { employee: ids['sohel'], pin: '0000' } };
  const first = await floor(ids['test'], 'start', wrong);
  expect(first.status).toBe(401);
  expect(first.json.triesLeft).toBe(2);
  expect((await floor(ids['test'], 'start', wrong)).json.triesLeft).toBe(1);
  expect((await floor(ids['test'], 'start', wrong)).json.triesLeft).toBe(0);
  const paused = await floor(ids['test'], 'start', {
    operator: { employee: ids['sohel'], pin: '2468' },
  });
  expect(paused.status).toBe(429);
  const [failed] = await sql<{ n: number }>(
    "SELECT count(*)::int AS n FROM audit_event WHERE kind = 'production_floor.pin_failed'",
  );
  expect(Number(failed?.n)).toBe(3);
  expect((await floor(ids['test'], 'start', badge('FL-2'))).status).toBe(200);
  expect((await floor(ids['test'], 'leave', badge('FL-2'))).status).toBe(200);
});

test('finishing closes every log; the minutes are the operators’ time, with what was produced and scrapped', async () => {
  // Moved back in time by hand, so their stored minutes with them. Rina's open stretch began an hour ago, Sohel's ended after 30 minutes: 90 minutes worked, the pause not counted.
  await sql(
    `UPDATE production_workorder_time SET start = now() - interval '60 minutes' WHERE workorder_id = $1 AND stop IS NULL`,
    [ids['assemble']],
  );
  await sql(
    `UPDATE production_workorder_time SET start = now() - interval '200 minutes', stop = now() - interval '170 minutes', minutes = 30
      WHERE workorder_id = $1 AND kind = 'work' AND stop IS NOT NULL`,
    [ids['assemble']],
  );
  await sql(
    `UPDATE production_workorder_time SET start = now() - interval '100 minutes', stop = now() - interval '90 minutes', minutes = 10
      WHERE workorder_id = $1 AND kind = 'pause'`,
    [ids['assemble']],
  );
  // Scrap needs its reason; quantities are numbers.
  expect(
    (await floor(ids['assemble'], 'finish', { ...badge('FL-1'), produced: '9', scrapped: '1' }))
      .status,
  ).toBe(422);
  expect(
    (await floor(ids['assemble'], 'finish', { ...badge('FL-1'), produced: 'ten' })).status,
  ).toBe(422);
  const done = await floor(ids['assemble'], 'finish', {
    ...badge('FL-1'),
    produced: '9',
    scrapped: '1',
    scrapReason: 'Cracked shade',
  });
  expect(done.status, JSON.stringify(done.json)).toBe(200);
  expect(done.json.state).toBe('done');
  expect(done.json.operators).toEqual([]);
  const w = (await call('GET', `/api/v1/models/production.workorder/${ids['assemble']}`, 'maria'))
    .json;
  // 30 + 30 (Rina's first stretch and Sohel's) + 60 now; a pause for a machine is not work.
  expect(Number(w.actualMinutes)).toBeGreaterThanOrEqual(119);
  expect(Number(w.actualMinutes)).toBeLessThanOrEqual(121);
  expect([Number(w.producedQty), Number(w.scrappedQty), w.scrapReason]).toEqual([
    9,
    1,
    'Cracked shade',
  ]);
  // Closed: nothing more is recorded on it; Test no longer waits.
  expect((await floor(ids['assemble'], 'start', badge('FL-1'))).status).toBe(409);
  const queue = await call('GET', `/api/v1/floor/workcenters/${ids['centre']}/queue`, 'tab');
  expect(queue.json.queue.map((q: Json) => [q.name, q.waits])).toEqual([['Test', []]]);
});
