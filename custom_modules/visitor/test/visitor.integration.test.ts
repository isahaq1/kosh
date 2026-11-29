/**
 * Visitor management on real PostgreSQL, through the real server: a visit registered at reception, sent to the
 * host, approved by the host only, checked in on its day with a badge and checked out; a refusal says why; a
 * blocked visitor is kept out and only a manager blocks; a visitor is inside once at a time; and who may see and
 * do what — a host sees only their own visitors, someone without a role nothing.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { visitor } from '../src/index.js';

const VISITS = '/api/v1/models/visitor.visit';
const VISITORS = '/api/v1/models/visitor.visitor';
let erp: TestInstallation;
const users: Record<string, number> = {};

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
const make = async (url: string, as: string, values: Record<string, unknown>) => {
  const made = await call('POST', url, as, values);
  expect(made.status, `${url}: ${JSON.stringify(made.json)}`).toBe(201);
  return made.json.id as number;
};
const step = (id: number, name: string, as: string) =>
  call('POST', `${VISITS}/${id}/transitions/${name}`, as);
const ok = async (id: number, name: string, as: string) => {
  const done = await step(id, name, as);
  expect(done.status, `${name}: ${JSON.stringify(done.json)}`).toBe(200);
};
const visit = async (id: number, as = 'gina') =>
  (
    await call(
      'GET',
      `${VISITS}/${id}?fields=name,state,checkedInAt,checkedOutAt,minutesInside`,
      as,
    )
  ).json as Json;
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Dhaka' });

beforeAll(async () => {
  erp = await testInstallation({
    modules: [visitor],
    users: {
      mitu: ['visitor.manager'],
      gina: ['visitor.guard'],
      hasan: ['visitor.host'],
      rumi: ['visitor.host'],
      bob: ['base.user'],
    },
    company: { name: 'Padma Textiles', currency: 'BDT' },
  });
  for (const login of ['hasan', 'rumi']) {
    const found = await call(
      'GET',
      `/api/v1/models/res.users?filter=${encodeURIComponent(JSON.stringify({ login }))}&fields=id`,
      'admin',
    );
    users[login] = found.json.items[0].id;
  }
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('registered, sent to the host, approved by the host only, checked in with a badge, checked out', async () => {
  const guest = await make(VISITORS, 'gina', {
    name: 'Kamal Hossain',
    organization: 'Meghna Packaging Ltd',
    idType: 'nid',
    idNumber: '1990123456789',
  });
  const id = await make(VISITS, 'gina', {
    visitor: guest,
    host: users['hasan'],
    purpose: 'meeting',
    visitDate: today(),
  });
  expect((await visit(id)).name).toMatch(/^GP\/\d{4}\/\d{5}$/);
  await ok(id, 'request', 'gina');
  // The gate does not approve, nor does another host — they do not even see the visit.
  expect((await step(id, 'approve', 'gina')).status).toBe(409);
  expect((await call('GET', `${VISITS}/${id}`, 'rumi')).status).toBeGreaterThanOrEqual(403);
  await ok(id, 'approve', 'hasan');
  // Checked in with the badge handed over.
  expect((await step(id, 'arrive', 'gina')).status).toBe(409);
  expect((await call('PATCH', `${VISITS}/${id}`, 'gina', { badge: 'V-07' })).status).toBe(200);
  await ok(id, 'arrive', 'gina');
  expect((await visit(id)).checkedInAt).not.toBeNull();
  // Inside once at a time: another visit of the same visitor cannot be checked in meanwhile.
  const second = await make(VISITS, 'gina', {
    visitor: guest,
    host: users['hasan'],
    visitDate: today(),
    badge: 'V-08',
  });
  await ok(second, 'request', 'gina');
  await ok(second, 'approve', 'mitu'); // a Visitors manager decides any visit
  const twice = await step(second, 'arrive', 'gina');
  expect(twice.status).toBe(422);
  expect(JSON.stringify(twice.json)).toContain('inside already');
  await ok(id, 'depart', 'gina');
  const done = await visit(id);
  expect(done.state).toBe('left');
  expect(done.checkedOutAt).not.toBeNull();
  expect(done.minutesInside).toBeGreaterThanOrEqual(0);
  await ok(second, 'arrive', 'gina');
  // The times are the server's: nobody types them.
  expect(
    (await call('PATCH', `${VISITS}/${id}`, 'mitu', { checkedInAt: '2020-01-01T00:00:00Z' }))
      .status,
  ).toBeGreaterThanOrEqual(400);
});

test('a gate pass is good on its day only; a refusal says why', async () => {
  const guest = await make(VISITORS, 'gina', { name: 'Nusrat Jahan' });
  const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const early = await make(VISITS, 'gina', {
    visitor: guest,
    host: users['hasan'],
    visitDate: tomorrow,
    badge: 'V-09',
  });
  await ok(early, 'request', 'gina');
  await ok(early, 'approve', 'hasan');
  expect((await step(early, 'arrive', 'gina')).status).toBe(409);

  const unwanted = await make(VISITS, 'gina', {
    visitor: guest,
    host: users['hasan'],
    purpose: 'other',
  });
  await ok(unwanted, 'request', 'gina');
  expect((await step(unwanted, 'refuse', 'hasan')).status).toBe(409);
  expect(
    (await call('PATCH', `${VISITS}/${unwanted}`, 'hasan', { refuseReason: 'No appointment.' }))
      .status,
  ).toBe(200);
  await ok(unwanted, 'refuse', 'hasan');
  expect((await visit(unwanted)).state).toBe('refused');
});

test('a blocked visitor is kept out; only a manager blocks, saying why', async () => {
  const guest = await make(VISITORS, 'gina', { name: 'Habib Rahman' });
  // The gate does not block anyone.
  expect(
    (
      await call('PATCH', `${VISITORS}/${guest}`, 'gina', {
        blocked: true,
        blockedReason: 'x',
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  // A manager does, with the reason.
  expect((await call('PATCH', `${VISITORS}/${guest}`, 'mitu', { blocked: true })).status).toBe(422);
  expect(
    (
      await call('PATCH', `${VISITORS}/${guest}`, 'mitu', {
        blocked: true,
        blockedReason: 'Left with a laptop that was not his.',
      })
    ).status,
  ).toBe(200);
  const id = await make(VISITS, 'gina', { visitor: guest, host: users['hasan'] });
  const refused = await step(id, 'request', 'gina');
  expect(refused.status).toBe(409);
  expect(JSON.stringify(refused.json)).toContain('blocked');
});

test('who may do what: a host sees their own visitors and makes none; no role, nothing', async () => {
  const guest = await make(VISITORS, 'gina', { name: 'Rafiq Courier' });
  const mine = await make(VISITS, 'gina', { visitor: guest, host: users['rumi'] });
  const listed = await call('GET', `${VISITS}?fields=id,host`, 'rumi');
  expect(listed.status).toBe(200);
  expect((listed.json.items as Json[]).map((v) => v.id)).toEqual([mine]);
  // The visitor is seen by the host they come to see, and not by another host.
  expect((await call('GET', `${VISITORS}/${guest}`, 'rumi')).status).toBe(200);
  expect((await call('GET', `${VISITORS}/${guest}`, 'hasan')).status).toBeGreaterThanOrEqual(403);
  // A host does not register visits.
  expect((await call('POST', VISITS, 'rumi', { visitor: guest, host: users['rumi'] })).status).toBe(
    403,
  );
  // Without a Visitors role: nothing at all.
  expect((await call('GET', VISITS, 'bob')).status).toBe(403);
  expect((await call('GET', VISITORS, 'bob')).status).toBe(403);
});

test('the gate pass prints', async () => {
  const guest = await make(VISITORS, 'gina', { name: 'Printed Guest' });
  const id = await make(VISITS, 'gina', { visitor: guest, host: users['hasan'] });
  const templates = await call('GET', '/api/v1/models/visitor.visit/documents', 'gina');
  const pass = (templates.json.templates as Json[]).find((t) => t.key === 'visitor.gate_pass');
  expect(pass).toBeDefined();
  const printed = await erp.call(
    'POST',
    `/api/v1/models/visitor.visit/documents/${pass.id}?format=html`,
    'gina',
    { ids: [id] },
  );
  expect(printed.status).toBe(200);
});
