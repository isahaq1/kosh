/**
 * Phone on real PostgreSQL (RFC 0042 step 3), with the test line: click-to-call from a contact rings the person's
 * phone and then the contact's number, written in international form; what the line reports moves the call forward
 * once and never back; the end is noted on the contact; a number that cannot be reached fails with the reason; an
 * incoming call finds the caller by their number and shows the card to the line's people only; nobody answering
 * makes it missed with a Call back activity; webhooks count only when signed; who may do what.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { signTestWebhook, type testLine, voip, voipAdapter } from '../src/index.js';

const SECRET = 'voip-test-webhook-secret';
let erp: TestInstallation;
const ids: Record<string, number> = {};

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
const make = async (model: string, as: string, values: Record<string, unknown>) => {
  const made = await call('POST', `/api/v1/models/${model}`, as, values);
  expect(made.status, `${model}: ${JSON.stringify(made.json)}`).toBe(201);
  return made.json.id as number;
};
const play = async (events: unknown[], as = 'nafisa') => {
  const res = await call('POST', '/api/v1/voip/test-line/events', as, { events });
  return res;
};
const externalId = async (id: number): Promise<string> =>
  (await call('GET', `/api/v1/models/voip.call/${id}?fields=externalId`, 'nafisa')).json.externalId;
const notes = async (model: string, id: number, as = 'nafisa'): Promise<string[]> =>
  (
    (await call('GET', `/api/v1/chatter/${model}/${id}`, as)).json.items as {
      type: string;
      body?: string;
    }[]
  )
    .filter((i) => i.type === 'message')
    .map((i) => String(i.body));
const webhook = (body: string, signature?: string) =>
  erp.host.server.app.inject({
    method: 'POST',
    url: '/api/v1/voip/webhooks/test',
    headers: {
      'content-type': 'application/json',
      ...(signature === undefined ? {} : { 'x-voip-test-signature': signature }),
    },
    payload: body,
  });

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  process.env['KOSH_VOIP_TEST_SECRET'] = SECRET;
  erp = await testInstallation({
    modules: [voip],
    users: {
      nafisa: ['voip.manager'],
      rakib: ['voip.user'],
      mitu: ['voip.user'],
      bob: ['base.user'],
    },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const users = (await call('GET', '/api/v1/models/res.users?fields=login&limit=50', 'admin')).json
    .items as { id: number; login: string }[];
  for (const u of users) ids[u.login] = u.id;
}, 300_000);

afterAll(async () => {
  await erp?.close();
  delete process.env['KOSH_VOIP_TEST_SECRET'];
});

test('lines and phone users: numbers in international form; calls need a phone and Phone', async () => {
  expect((await call('GET', '/api/v1/voip/me', 'rakib')).json).toEqual({
    enabled: false,
    phone: null,
    line: null,
  });
  expect((await call('GET', '/api/v1/voip/me', 'bob')).json.enabled).toBe(false);
  expect(
    (await call('POST', '/api/v1/voip/calls', 'bob', { number: '+8801711000000' })).status,
  ).toBe(403);
  expect(
    (await call('POST', '/api/v1/voip/calls', 'rakib', { number: '+8801711000000' })).json.type,
  ).toMatch(/no-phone$/);

  expect(
    (
      await call('POST', '/api/v1/models/voip.line', 'nafisa', {
        name: 'Wrong',
        provider: 'test',
        number: '9610',
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  // Only Phone managers set lines up.
  expect(
    (
      await call('POST', '/api/v1/models/voip.line', 'rakib', {
        name: 'Mine',
        provider: 'test',
        number: '+8809610000009',
      })
    ).status,
  ).toBe(403);
  ids['line'] = await make('voip.line', 'nafisa', {
    name: 'Front desk',
    provider: 'test',
    number: '+8809610000001',
    countryCode: '+880',
  });
  for (const [who, phone] of [
    ['rakib', '+8801711000102'],
    ['mitu', '+8801711000103'],
  ] as const)
    ids[`agent_${who}`] = await make('voip.agent', 'nafisa', {
      user: ids[who],
      line: ids['line'],
      phone,
    });
  expect((await call('GET', '/api/v1/voip/me', 'rakib')).json).toMatchObject({
    enabled: true,
    phone: '+8801711000102',
    line: { id: ids['line'], name: 'Front desk', number: '+8809610000001' },
  });
  // A phone user sees and changes their own phone only.
  const seen = (await call('GET', '/api/v1/models/voip.agent?fields=phone', 'rakib')).json.items;
  expect(seen.map((a: Json) => a.id)).toEqual([ids['agent_rakib']]);
  expect(
    (
      await call('PATCH', `/api/v1/models/voip.agent/${ids['agent_mitu']}`, 'rakib', {
        phone: '+8801711000999',
      })
    ).status,
  ).toBeGreaterThanOrEqual(403);
});

test('click-to-call from a contact: the person rung first, then the number; the end noted on the contact, once', async () => {
  ids['selina'] = await make('res.partner', 'rakib', {
    name: 'Selina Akter',
    phone: '01819-000222',
  });
  const res = await call('POST', '/api/v1/voip/calls', 'rakib', {
    model: 'res.partner',
    id: ids['selina'],
    reason: 'Her delivery date',
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  expect(res.json).toMatchObject({
    direction: 'outbound',
    state: 'dialing',
    number: '+8801819000222',
    partner: { id: ids['selina'], name: 'Selina Akter' },
    reason: 'Her delivery date',
  });
  const id = res.json.id as number;
  const line = voipAdapter('test') as ReturnType<typeof testLine>;
  const asked = line.dialed.at(-1);
  expect(asked).toMatchObject({
    line: '+8809610000001',
    agent: '+8801711000102',
    to: '+8801819000222',
  });
  const ext = await externalId(id);
  expect(ext).toBe(asked?.externalId);

  // Only Phone managers play the test line.
  expect((await play([{ kind: 'ringing', externalId: ext }], 'rakib')).status).toBe(403);
  expect((await play([{ kind: 'ringing', externalId: ext }])).status).toBe(200);
  expect((await call('GET', `/api/v1/voip/calls/${id}`, 'rakib')).json.state).toBe('ringing');
  await play([
    { kind: 'answered', externalId: ext },
    { kind: 'ended', externalId: ext, duration: 185 },
    // Late and repeated reports change nothing: a call goes forward once.
    { kind: 'ringing', externalId: ext },
    { kind: 'ended', externalId: ext, duration: 999 },
  ]);
  expect((await call('GET', `/api/v1/voip/calls/${id}`, 'rakib')).json).toMatchObject({
    state: 'ended',
    duration: 185,
  });
  const logged = await notes('res.partner', ids['selina'] as number, 'rakib');
  expect(logged.filter((n) => n.includes('Call made'))).toEqual([
    'Call made · 3 min · +8801819000222 · Her delivery date',
  ]);
  // Mitu does not see Rakib's call; Bob nothing at all.
  expect((await call('GET', `/api/v1/voip/calls/${id}`, 'mitu')).status).toBe(404);
  expect((await call('GET', `/api/v1/voip/calls/${id}`, 'bob')).status).toBe(403);
});

test('a number that cannot be reached fails with the reason; a number is a number', async () => {
  const res = await call('POST', '/api/v1/voip/calls', 'rakib', { number: '+8801711110000' });
  expect(res.json).toMatchObject({ state: 'failed', error: 'The number cannot be reached.' });
  expect((await call('POST', '/api/v1/voip/calls', 'rakib', { number: 'call me' })).status).toBe(
    400,
  );
  expect(
    (await call('POST', '/api/v1/voip/calls', 'rakib', { model: 'res.partner', id: 999_999 }))
      .status,
  ).toBe(404);
});

test('an incoming call: the caller found by their number, the card shown to the line’s people, missed as a Call back', async () => {
  expect(
    (
      await play([
        { kind: 'incoming', externalId: 'in-1', from: '+8809610000777', to: '+8809619999999' },
      ])
    ).status,
  ).toBe(400); // not a test line of this company
  const played = await play([
    { kind: 'incoming', externalId: 'in-1', from: '01819 000222', to: '+8809610000001' },
    { kind: 'incoming', externalId: 'in-1', from: '01819 000222', to: '+8809610000001' },
  ]);
  expect(played.json.changed).toHaveLength(1);
  const [ringing] = (await call('GET', '/api/v1/voip/incoming', 'mitu')).json.calls;
  expect(ringing).toMatchObject({
    line: 'Front desk',
    call: { direction: 'inbound', state: 'ringing', number: '+8801819000222' },
    contact: { id: ids['selina'], name: 'Selina Akter', phone: '01819-000222' },
  });
  expect((await call('GET', '/api/v1/voip/incoming', 'nafisa')).json.calls).toEqual([]); // not on the line
  expect((await call('GET', '/api/v1/voip/incoming', 'bob')).status).toBe(403);

  await play([{ kind: 'ended', externalId: 'in-1' }]);
  const missed = (await call('GET', `/api/v1/voip/calls/${ringing.call.id}`, 'mitu')).json;
  expect(missed.state).toBe('missed');
  expect(await notes('res.partner', ids['selina'] as number)).toContain(
    'Missed call from +8801819000222',
  );
  // Nobody is responsible on the line: its first phone user calls back.
  const page = (await call('GET', `/api/v1/chatter/res.partner/${ids['selina']}`, 'rakib')).json;
  expect(page.activities).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        summary: 'Call back +8801819000222',
        assignee: expect.objectContaining({ id: ids['rakib'] }),
      }),
    ]),
  );

  // Answered by Mitu's phone: the call is hers.
  await play([
    { kind: 'incoming', externalId: 'in-2', from: '+8801552000777', to: '+8809610000001' },
    { kind: 'answered', externalId: 'in-2', answeredBy: '+880 1711-000103' },
    { kind: 'ended', externalId: 'in-2', duration: 61 },
  ]);
  const mine = (
    await call(
      'GET',
      '/api/v1/models/voip.call?fields=externalId,user,state,partner&limit=10',
      'mitu',
    )
  ).json.items as Json[];
  expect(mine.find((c) => c.externalId === 'in-2')).toMatchObject({
    user: ids['mitu'],
    state: 'ended',
    partner: null,
  });
});

test('webhooks count only when signed over their body', async () => {
  const body = JSON.stringify({
    events: [
      { kind: 'incoming', externalId: 'hook-1', from: '+8801552000888', to: '+8809610000001' },
    ],
  });
  expect((await webhook(body)).statusCode).toBe(401);
  expect((await webhook(body, signTestWebhook(body, 'another secret'))).statusCode).toBe(401);
  expect((await webhook(`${body} `, signTestWebhook(body, SECRET))).statusCode).toBe(401);
  const res = await webhook(body, signTestWebhook(body, SECRET));
  expect(res.statusCode, res.body).toBe(204);
  expect((await webhook(body, signTestWebhook(body, SECRET))).statusCode).toBe(204); // again: nothing more
  const calls = (await call('GET', '/api/v1/models/voip.call?fields=externalId&limit=50', 'nafisa'))
    .json.items as Json[];
  expect(calls.filter((c) => c.externalId === 'hook-1')).toHaveLength(1);
  const unknown = await erp.host.server.app.inject({
    method: 'POST',
    url: '/api/v1/voip/webhooks/nobody',
    payload: body,
    headers: { 'content-type': 'application/json' },
  });
  expect(unknown.statusCode).toBe(404);
});
