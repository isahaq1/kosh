/**
 * Twilio Voice on real PostgreSQL (RFC 0042 step 4), against a stubbed Twilio API and webhooks signed as Twilio signs
 * them: click-to-call creates one call to the person's own phone whose TwiML dials the number from the line, with
 * our webhook for each leg; what the legs report moves the call to its end, noted with Twilio's duration; Hang up
 * ends it at Twilio; the person's phone never answering fails the call. An incoming call is answered with TwiML
 * ringing every phone of its line at once, the caller's number shown — the same for a repeated webhook —; the phone
 * that answers takes the call; nobody answering, or a line without phones, makes it missed. Unsigned webhooks, or
 * ones signed for another address, are refused.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  registerVoipAdapter,
  signTwilioWebhook,
  TWILIO_WEBHOOK_PATH,
  twilioVoice,
  voip,
} from '../src/index.js';

const API = 'https://erp.example.test';
const TOKEN = 'twilio-auth-token-for-tests';
const SID = 'AC00000000000000000000000000000001';
let erp: TestInstallation;
const ids: Record<string, number> = {};
const sent: { url: string; auth: string; form: URLSearchParams }[] = [];
let next = 0;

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
const notes = async (id: number): Promise<string[]> =>
  ((await call('GET', `/api/v1/chatter/res.partner/${id}`, 'nafisa')).json.items as Json[])
    .filter((i) => i.type === 'message')
    .map((i) => String(i.body));
const one = async (id: number) => (await call('GET', `/api/v1/voip/calls/${id}`, 'nafisa')).json;

/** Twilio's stand-in: calls created and changed, a number it refuses. */
const twilioApi: typeof fetch = async (input, init) => {
  const url = String(input);
  const form = new URLSearchParams(String(init?.body ?? ''));
  sent.push({ url, auth: String(new Headers(init?.headers).get('authorization')), form });
  if ((form.get('Twiml') ?? '').includes('+8801711110000'))
    return new Response(JSON.stringify({ code: 21217, message: 'Phone number is not valid.' }), {
      status: 400,
    });
  const changed = /\/Calls\/(CA\w+)\.json$/.exec(url);
  next += 1;
  return new Response(
    JSON.stringify({
      sid: changed?.[1] ?? `CA${String(next).padStart(32, '0')}`,
      status: 'queued',
    }),
    { status: 201 },
  );
};

/** A webhook as Twilio sends it: a form, signed over the address it was given and the fields. */
const hook = (leg: string | null, fields: Record<string, string>, sign: string | false = API) => {
  const path = leg === null ? TWILIO_WEBHOOK_PATH : `${TWILIO_WEBHOOK_PATH}?leg=${leg}`;
  return erp.host.server.app.inject({
    method: 'POST',
    url: path,
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      ...(sign === false
        ? {}
        : { 'x-twilio-signature': signTwilioWebhook(`${sign}${path}`, fields, TOKEN) }),
    },
    payload: new URLSearchParams(fields).toString(),
  });
};

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  registerVoipAdapter(
    twilioVoice({ accountSid: SID, authToken: TOKEN, apiUrl: API, fetch: twilioApi }),
  );
  erp = await testInstallation({
    modules: [voip],
    users: { nafisa: ['voip.manager'], rakib: ['voip.user'], mitu: ['voip.user'] },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const users = (await call('GET', '/api/v1/models/res.users?fields=login&limit=50', 'admin')).json
    .items as { id: number; login: string }[];
  for (const u of users) ids[u.login] = u.id;
  ids['line'] = await make('voip.line', 'nafisa', {
    name: 'Sales line',
    provider: 'twilio',
    number: '+8809610000002',
    countryCode: '+880',
  });
  ids['empty'] = await make('voip.line', 'nafisa', {
    name: 'Night line',
    provider: 'twilio',
    number: '+8809610000003',
    countryCode: '+880',
  });
  for (const [who, phone] of [
    ['rakib', '+8801711000102'],
    ['mitu', '+8801711000103'],
  ] as const)
    await make('voip.agent', 'nafisa', { user: ids[who], line: ids['line'], phone });
  ids['selina'] = await make('res.partner', 'nafisa', {
    name: 'Selina Akter',
    phone: '01819-000222',
  });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('click-to-call through Twilio: the person’s phone first, the number dialled from the line, followed to its end', async () => {
  const res = await call('POST', '/api/v1/voip/calls', 'rakib', {
    model: 'res.partner',
    id: ids['selina'],
    reason: 'Delivery date',
  });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const created = sent.at(-1);
  expect(created?.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Calls.json`);
  expect(created?.auth).toBe(`Basic ${Buffer.from(`${SID}:${TOKEN}`).toString('base64')}`);
  expect(Object.fromEntries(created?.form ?? [])).toMatchObject({
    To: '+8801711000102',
    From: '+8809610000002',
    StatusCallback: `${API}${TWILIO_WEBHOOK_PATH}?leg=agent`,
    StatusCallbackEvent: 'completed',
  });
  const twiml = created?.form.get('Twiml') ?? '';
  expect(twiml).toContain('<Dial callerId="+8809610000002"');
  expect(twiml).toContain(`action="${API}${TWILIO_WEBHOOK_PATH}?leg=dial"`);
  expect(twiml).toContain('>+8801819000222</Number>');
  const id = res.json.id as number;
  const sid = (await call('GET', `/api/v1/models/voip.call/${id}?fields=externalId`, 'nafisa')).json
    .externalId as string;
  expect(sid).toMatch(/^CA\d{32}$/);

  // The dialled side rings and answers; the dial ends after 95 s.
  const ringing = await hook('number', {
    CallSid: 'CAchild1',
    ParentCallSid: sid,
    CallStatus: 'ringing',
    To: '+8801819000222',
  });
  expect(ringing.statusCode, ringing.body).toBe(200);
  expect(ringing.headers['content-type']).toMatch(/^text\/xml/);
  expect(ringing.body).toBe('<Response/>');
  expect((await one(id)).state).toBe('ringing');
  await hook('number', { CallSid: 'CAchild1', ParentCallSid: sid, CallStatus: 'in-progress' });
  expect((await one(id)).state).toBe('answered');
  await hook('dial', { CallSid: sid, DialCallStatus: 'completed', DialCallDuration: '95' });
  expect(await one(id)).toMatchObject({ state: 'ended', duration: 95 });
  expect(await notes(ids['selina'] as number)).toContain(
    'Call made · 2 min · +8801819000222 · Delivery date',
  );
  // The person's leg ending afterwards changes nothing.
  await hook('agent', { CallSid: sid, CallStatus: 'completed' });
  expect((await one(id)).state).toBe('ended');
});

test('Hang up ends the call at Twilio; the person’s phone not answering fails it; a number Twilio refuses fails at once', async () => {
  const made = (await call('POST', '/api/v1/voip/calls', 'mitu', { number: '+8801552000111' }))
    .json;
  const sid = (await call('GET', `/api/v1/models/voip.call/${made.id}?fields=externalId`, 'nafisa'))
    .json.externalId as string;
  await call('POST', `/api/v1/voip/calls/${made.id}/hangup`, 'mitu');
  const hung = sent.at(-1);
  expect(hung?.url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Calls/${sid}.json`);
  expect(hung?.form.get('Status')).toBe('completed');

  const other = (await call('POST', '/api/v1/voip/calls', 'mitu', { number: '+8801552000112' }))
    .json;
  const otherSid = (
    await call('GET', `/api/v1/models/voip.call/${other.id}?fields=externalId`, 'nafisa')
  ).json.externalId as string;
  await hook('agent', { CallSid: otherSid, CallStatus: 'no-answer' });
  expect(await one(other.id)).toMatchObject({
    state: 'failed',
    error: 'Your phone did not answer.',
  });

  const refused = await call('POST', '/api/v1/voip/calls', 'mitu', { number: '+8801711110000' });
  expect(refused.json).toMatchObject({
    state: 'failed',
    error: 'Twilio: Phone number is not valid.',
  });
});

test('an incoming call rings every phone of its line at once; the one that answers takes it; nobody answering is missed', async () => {
  const fields = {
    CallSid: 'CAincoming1',
    From: '+8801819000222',
    To: '+8809610000002',
    Direction: 'inbound',
    CallStatus: 'ringing',
  };
  const first = await hook(null, fields);
  expect(first.statusCode, first.body).toBe(200);
  expect(first.headers['content-type']).toMatch(/^text\/xml/);
  expect(first.body).toContain('<Dial callerId="+8801819000222"');
  expect(first.body).toContain('>+8801711000102</Number>');
  expect(first.body).toContain('>+8801711000103</Number>');
  // Twilio asking again gets the same answer, and the call is there once.
  expect((await hook(null, fields)).body).toBe(first.body);
  const ringing = (await call('GET', '/api/v1/voip/incoming', 'mitu')).json.calls as Json[];
  expect(ringing).toHaveLength(1);
  expect(ringing[0]).toMatchObject({ contact: { id: ids['selina'] } });
  const id = ringing[0].call.id as number;

  await hook('number', {
    CallSid: 'CAleg2',
    ParentCallSid: 'CAincoming1',
    CallStatus: 'in-progress',
    To: '+8801711000103',
  });
  expect((await one(id)).state).toBe('answered');
  await hook('dial', {
    CallSid: 'CAincoming1',
    DialCallStatus: 'completed',
    DialCallDuration: '30',
  });
  const done = (
    await call('GET', `/api/v1/models/voip.call/${id}?fields=user,state,duration`, 'nafisa')
  ).json;
  expect(done).toMatchObject({ user: ids['mitu'], state: 'ended', duration: 30 });

  // Nobody answers the next one.
  await hook(null, { ...fields, CallSid: 'CAincoming2' });
  await hook('dial', { CallSid: 'CAincoming2', DialCallStatus: 'no-answer' });
  expect(await notes(ids['selina'] as number)).toContain('Missed call from +8801819000222');
});

test('a line without phones hangs up and the call is missed at once; webhooks count only when signed for our address', async () => {
  const fields = {
    CallSid: 'CAnight1',
    From: '+8801552000999',
    To: '+8809610000003',
    Direction: 'inbound',
    CallStatus: 'ringing',
  };
  expect((await hook(null, fields, false)).statusCode).toBe(401);
  expect((await hook(null, fields, 'https://elsewhere.example.test')).statusCode).toBe(401);
  const tampered = await erp.host.server.app.inject({
    method: 'POST',
    url: TWILIO_WEBHOOK_PATH,
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': signTwilioWebhook(`${API}${TWILIO_WEBHOOK_PATH}`, fields, TOKEN),
    },
    payload: new URLSearchParams({ ...fields, From: '+8801000000000' }).toString(),
  });
  expect(tampered.statusCode).toBe(401);

  const res = await hook(null, fields);
  expect(res.statusCode).toBe(200);
  expect(res.body).toBe('<Response><Hangup/></Response>');
  const calls = (
    await call('GET', '/api/v1/models/voip.call?fields=externalId,state&limit=50', 'nafisa')
  ).json.items as Json[];
  expect(calls.find((c) => c.externalId === 'CAnight1')).toMatchObject({ state: 'missed' });
});
