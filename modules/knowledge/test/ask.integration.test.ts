/**
 * Ask Knowledge on real PostgreSQL (RFC 0038): nothing asked until the assistant is switched on; then a question is
 * answered from the articles the person may read only — another person's private article is neither read nor
 * named —; nothing asked when no article has the question's words; logged under `knowledge`.
 */
import { createAssistant, fakeClient, type JsonRequest } from '@kosh/assistant';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { knowledge } from '../src/index.js';

const ASK = '/api/v1/knowledge/ask';
let erp: TestInstallation;
const ids: Record<string, number> = {};
/** What the fake model answers next. */
let next: unknown = null;
const client = fakeClient(() => next);
const asked = (): JsonRequest[] => client.requests as JsonRequest[];

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (as: string, method: 'GET' | 'POST' | 'PUT', url: string, body?: unknown) => {
  const res = await erp.call(method as 'GET', url, as, body);
  return { status: res.status, json: res.json as Json };
};
const article = async (as: string, values: Record<string, unknown>) => {
  const made = await call(as, 'POST', '/api/v1/models/knowledge.article', values);
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  return made.json.id as number;
};

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [createAssistant({ client, monthlyTokens: 100_000 }), knowledge],
    users: { ana: ['knowledge.user'], ben: ['knowledge.user'] },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  ids['travel'] = await article('ana', {
    name: 'Travel expenses',
    body: '<p>Claim travel expenses within <b>30 days</b>, with the receipts.</p>',
    visibility: 'company',
  });
  ids['leave'] = await article('ana', {
    name: 'Leave',
    body: '<p>Ask your manager two weeks ahead.</p>',
    visibility: 'company',
  });
  ids['secret'] = await article('ben', {
    name: 'My travel notes',
    body: '<p>Travel expenses secret: the hotel in Cox’s Bazar.</p>',
    visibility: 'private',
  });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('nothing asked while the assistant is off for the company', async () => {
  const r = await call('ana', 'POST', ASK, { question: 'How do I claim travel expenses?' });
  expect(r.status).toBe(200);
  expect(r.json).toMatchObject({ state: 'off', answer: null });
  expect(asked()).toHaveLength(0);
  expect((await call('ana', 'POST', ASK, { question: 'Hi' })).status).toBe(400);
});

test('answered from the articles one may read; another’s private article neither read nor named', async () => {
  expect((await call('admin', 'PUT', '/api/v1/assistant/config', { enabled: true })).status).toBe(
    200,
  );
  next = {
    answer: 'Claim them within 30 days, with the receipts.',
    found: true,
    sources: [ids['travel'], ids['secret'], 12345],
  };
  const r = await call('ana', 'POST', ASK, { question: 'How do I claim travel expenses?' });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  expect(r.json).toMatchObject({
    state: 'ok',
    found: true,
    answer: 'Claim them within 30 days, with the receipts.',
    sources: [{ id: ids['travel'], name: 'Travel expenses' }],
    read: 1,
  });
  const request = asked().at(-1) as JsonRequest;
  expect(request.system).toContain(`[${ids['travel']}] Travel expenses`);
  expect(request.system).toContain('Claim travel expenses within 30 days');
  expect(request.system).not.toContain('Cox’s Bazar');
  expect(request.system).not.toContain('Leave');
  expect(request.user).toContain('How do I claim travel expenses?');

  // Ben reads his own as well.
  next = { answer: 'See your notes.', found: true, sources: [ids['secret']] };
  const his = await call('ben', 'POST', ASK, { question: 'travel expenses' });
  expect(his.json.read).toBe(2);
  expect(his.json.sources).toEqual([{ id: ids['secret'], name: 'My travel notes', icon: null }]);
});

test('nothing asked when no article has the words; not found said as such; logged', async () => {
  const before = asked().length;
  const none = await call('ana', 'POST', ASK, { question: 'What is the wifi password?' });
  expect(none.json).toMatchObject({ state: 'ok', found: false, answer: null, read: 0 });
  expect(asked()).toHaveLength(before);

  next = { answer: 'The articles do not say.', found: false, sources: [ids['leave']] };
  const not = await call('ana', 'POST', ASK, { question: 'How long is maternity leave?' });
  expect(not.json).toMatchObject({ state: 'ok', found: false, sources: [] });

  const calls = (await call('admin', 'GET', '/api/v1/assistant/calls')).json.calls as Json[];
  expect(calls.filter((c) => c.feature === 'knowledge').length).toBeGreaterThanOrEqual(3);
});
