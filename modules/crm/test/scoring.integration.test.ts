/**
 * Lead scoring (RFC 0041 item 7, part 1) on real PostgreSQL through the HTTP API: a rule's comparison checked when
 * it is written; a deal scored within the subscriber's turn with one line per rule that gave or took points, never
 * below zero; scored again when the deal or a rule changes, and nothing written when nothing changed; a closed deal
 * keeping its score; a rule previewed on the deals already closed; nobody typing a score; who may.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { crm, crmWorker, ruleDomain } from '../src/index.js';

let erp: TestInstallation;
let drain: () => Promise<void>;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  as: string,
  payload?: unknown,
) => (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const make = async (model: string, as: string, values: Record<string, unknown>) => {
  const made = await call('POST', `/api/v1/models/${model}`, as, values);
  expect(made.status, `${model}: ${JSON.stringify(made.json)}`).toBe(201);
  return made.json.id as number;
};
const D = '/api/v1/models/crm.deal';
const R = '/api/v1/models/crm.score.rule';
const ids: Record<string, number> = {};
const scoreOf = async (deal: number | undefined) => {
  const [row] = await sql<{ score: number; why: string | null }>(
    'SELECT score, score_why AS why FROM crm_deal WHERE id = $1',
    [deal],
  );
  return { score: Number(row?.score), why: (row?.why ?? '').split('\n').filter((l) => l !== '') };
};

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [crm],
    users: { mona: ['crm.manager'], rahim: ['crm.user'] },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const worker = crmWorker({ shutro: erp.host.server.shutro });
  drain = async () => {
    for (let round = 0; round < 4; round += 1) if ((await worker.drain()) === 0) break;
  };
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a rule’s comparison: what each field can be asked', () => {
  expect(ruleDomain({ field: 'source', operator: 'is', value: 'website' })).toEqual({
    domain: { source: 'website' },
  });
  expect(ruleDomain({ field: 'revenue', operator: 'gte', value: '100000' })).toEqual({
    domain: { expectedRevenue: { gte: '100000' } },
  });
  expect(ruleDomain({ field: 'phone', operator: 'unset', value: null })).toEqual({
    domain: { or: [{ phone: { isNull: true } }, { phone: '' }] },
  });
  expect(ruleDomain({ field: 'partner', operator: 'set', value: null })).toEqual({
    domain: { partner: { isNull: false } },
  });
  // What does not fit says why.
  for (const rule of [
    { field: 'source', operator: 'gte', value: '5' },
    { field: 'revenue', operator: 'contains', value: '5' },
    { field: 'revenue', operator: 'gte', value: 'much' },
    { field: 'partner', operator: 'is', value: 'Acme' },
    { field: 'email', operator: 'is', value: '' },
  ] as const)
    expect(ruleDomain(rule)).toHaveProperty('problem');
});

test('a rule that cannot compare is refused when written; zero points too', async () => {
  const refused = await call('POST', R, 'mona', {
    name: 'Nonsense',
    field: 'source',
    operator: 'gte',
    value: '5',
    points: 10,
  });
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(
    (
      await call('POST', R, 'mona', {
        name: 'Nothing',
        field: 'source',
        operator: 'is',
        value: 'website',
        points: 0,
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
});

test('a deal is scored with one line per rule that gave or took points', async () => {
  ids['web'] = await make('crm.score.rule', 'mona', {
    name: 'Came from the website',
    field: 'source',
    operator: 'is',
    value: 'website',
    points: 20,
  });
  ids['big'] = await make('crm.score.rule', 'mona', {
    name: 'Worth 100 000 or more',
    field: 'revenue',
    operator: 'gte',
    value: '100000',
    points: 30,
  });
  ids['nophone'] = await make('crm.score.rule', 'mona', {
    name: 'No phone number',
    field: 'phone',
    operator: 'unset',
    points: -10,
  });
  ids['deal'] = await make('crm.deal', 'rahim', {
    name: 'Steel for the new depot',
    source: 'website',
    expectedRevenue: '250000',
  });
  await drain();
  expect(await scoreOf(ids['deal'])).toEqual({
    score: 40,
    why: ['+20 Came from the website', '+30 Worth 100 000 or more', '−10 No phone number'],
  });
  // A deal no rule gives points to: zero, never below.
  ids['cold'] = await make('crm.deal', 'rahim', { name: 'A cold call', source: 'phone' });
  await drain();
  expect(await scoreOf(ids['cold'])).toEqual({ score: 0, why: ['−10 No phone number'] });
});

test('scored again when the deal changes or a rule does; nothing written when nothing changed', async () => {
  expect(
    (await call('PATCH', `${D}/${ids['deal']}`, 'rahim', { phone: '01700000000' })).status,
  ).toBe(200);
  await drain();
  expect((await scoreOf(ids['deal'])).score).toBe(50);
  // A rule changed: every open deal follows.
  expect((await call('PATCH', `${R}/${ids['web']}`, 'mona', { points: 35 })).status).toBe(200);
  await drain();
  expect(await scoreOf(ids['deal'])).toEqual({
    score: 65,
    why: ['+35 Came from the website', '+30 Worth 100 000 or more'],
  });
  // Archived, a rule gives nothing.
  expect((await call('PATCH', `${R}/${ids['big']}`, 'mona', { active: false })).status).toBe(200);
  await drain();
  expect((await scoreOf(ids['deal'])).score).toBe(35);
  // Scored again with nothing changed: not written (its last change stays where it was).
  const stamp = async () =>
    String(
      (
        await sql<{ at: string }>('SELECT updated_at::text AS at FROM crm_deal WHERE id = $1', [
          ids['deal'],
        ])
      )[0]?.at,
    );
  const before = await stamp();
  expect((await call('PATCH', `${R}/${ids['nophone']}`, 'mona', { sequence: 5 })).status).toBe(200);
  await drain();
  expect(await stamp()).toBe(before);
});

test('a closed deal keeps the score it closed with; nobody types a score', async () => {
  expect((await call('PATCH', `${D}/${ids['deal']}`, 'rahim', { lost: true })).status).toBeLessThan(
    500,
  );
  const [row] = await sql<{ status: string }>('SELECT status FROM crm_deal WHERE id = $1', [
    ids['deal'],
  ]);
  if (row?.status !== 'lost')
    await sql("UPDATE crm_deal SET lost = true, status = 'lost' WHERE id = $1", [ids['deal']]);
  await drain();
  expect((await call('PATCH', `${R}/${ids['web']}`, 'mona', { points: 90 })).status).toBe(200);
  await drain();
  expect((await scoreOf(ids['deal'])).score).toBe(35);
  expect((await call('PATCH', `${D}/${ids['cold']}`, 'mona', { score: 99 })).status).toBe(403);
});

test('a rule previewed on the deals already closed: how many it matches, and how many of those were won', async () => {
  const won = (
    await sql<{ id: number }>('SELECT id FROM crm_stage WHERE won ORDER BY id LIMIT 1')
  )[0]?.id;
  for (const [name, source, stage] of [
    ['Won from the website 1', 'website', won],
    ['Won from the website 2', 'website', won],
    ['Won by a call', 'phone', won],
  ] as const)
    await make('crm.deal', 'mona', { name, source, stage, expectedRevenue: '1000' });
  await drain();
  const preview = await call('POST', '/api/v1/pipeline/score-rules/preview', 'mona', {
    field: 'source',
    operator: 'is',
    value: 'website',
  });
  expect(preview.status, JSON.stringify(preview.json)).toBe(200);
  // Closed: three won and the lost one. From the website: two won and the lost one.
  expect(preview.json).toMatchObject({ closed: 4, won: 3, matched: 3, matchedWon: 2 });
  // A comparison that does not fit is said; salespeople do not preview rules.
  const bad = await call('POST', '/api/v1/pipeline/score-rules/preview', 'mona', {
    field: 'source',
    operator: 'gte',
    value: '5',
  });
  expect(bad.status).toBe(422);
  expect(
    (
      await call('POST', '/api/v1/pipeline/score-rules/preview', 'rahim', {
        field: 'source',
        operator: 'is',
        value: 'website',
      })
    ).status,
  ).toBe(403);
  expect(
    (await call('POST', R, 'rahim', { name: 'Mine', field: 'email', operator: 'set', points: 5 }))
      .status,
  ).toBe(403);
});
