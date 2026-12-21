/**
 * Calls in the chat (RFC 0042 §2, step 1) on PostgreSQL and a real LiveKit server: tokens for one call's room only,
 * accepted by LiveKit; the other side of a direct conversation rung, nobody outside it; a second start joining the
 * call there; the last one out ending it with one note; missed by time and by everyone declining; a room everyone
 * left ended by the sweep, asking LiveKit; a public channel's call for its members; calls not set up without LiveKit.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type Authenticator, createServer, type KoshServer } from '@kosh/server';
import { type Env, orm } from '@kosh/server/orm';
import { type TestDatabase, testDatabase } from '@kosh/server/testing';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  type CallItem,
  type CallJoin,
  type ChannelItem,
  type ChatMessageItem,
  EMPTY_SECONDS,
  type LiveKitConfig,
  liveKitAnswers,
  liveKitConfig,
  RING_SECONDS,
  type RingingCall,
  roomParticipants,
  sweepCalls,
  verifyToken,
} from '../src/index.js';
import { crm } from './fixtures/crm.js';

const USERS: Record<string, { user: number; groups: string[] }> = {
  manager: { user: 1, groups: ['crm.manager', 'messaging.manager', 'messaging.user'] },
  alice: { user: 2, groups: ['crm.user', 'messaging.user'] },
  bob: { user: 3, groups: ['crm.user', 'messaging.user'] },
  carol: { user: 4, groups: ['crm.user'] }, // no Messaging access level
  dave: { user: 5, groups: ['crm.user', 'messaging.user'] },
};
const uid = (name: string): number => USERS[name]?.user as number;
const authenticate: Authenticator = async (request) => {
  const u = USERS[String(request.headers['x-test-user'])];
  return u === undefined
    ? null
    : { user: u.user, company: 1, companies: [1], groups: u.groups, lang: 'en_US', tz: 'UTC' };
};

let pg: TestDatabase;
let livekit: StartedTestContainer;
let config: LiveKitConfig;
let server: KoshServer;
let files: string;
type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
const call = (method: Method, url: string, as: string, body?: unknown) =>
  server.app.inject({
    method,
    url,
    headers: { 'x-test-user': as },
    ...(body === undefined ? {} : { payload: body as object }),
  });
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const ok = async (method: Method, url: string, as: string, body?: unknown): Promise<Json> => {
  const res = await call(method, url, as, body);
  expect([200, 201, 204], `${method} ${url}: ${res.statusCode} ${res.body}`).toContain(
    res.statusCode,
  );
  return res.body === '' ? null : res.json();
};
const ringing = async (as: string): Promise<RingingCall[]> =>
  (await ok('GET', '/api/v1/calls/ringing', as)).calls;
const messages = async (as: string, channel: number): Promise<ChatMessageItem[]> =>
  (await ok('GET', `/api/v1/chat/channels/${channel}/messages`, as)).items;
const sweep = (now: number) =>
  server.shutro.bootstrap({ reason: 'test: calls swept' }, (env) =>
    sweepCalls(env as unknown as Env, config, now),
  );
/** LiveKit itself says whether a join token is good. */
const accepted = async (joined: CallJoin): Promise<number> =>
  (await fetch(`${config.httpUrl}/rtc/validate?access_token=${encodeURIComponent(joined.token)}`))
    .status;

let direct: number;

beforeAll(async () => {
  files = await mkdtemp(join(tmpdir(), 'kosh-calls-'));
  process.env['KOSH_STORAGE_DIR'] = files;
  process.env['KOSH_SCHEDULES'] = 'off';
  [pg, livekit] = (await Promise.all([
    testDatabase(),
    new GenericContainer('livekit/livekit-server:v1.9')
      .withCommand(['--dev', '--bind', '0.0.0.0'])
      .withExposedPorts(7880)
      .withWaitStrategy(Wait.forHttp('/', 7880))
      .start(),
  ])) as [TestDatabase, StartedTestContainer];
  // `--dev` keys: devkey / secret.
  process.env['KOSH_LIVEKIT_URL'] = `ws://${livekit.getHost()}:${livekit.getMappedPort(7880)}`;
  process.env['KOSH_LIVEKIT_API_KEY'] = 'devkey';
  process.env['KOSH_LIVEKIT_API_SECRET'] = 'secret';
  config = liveKitConfig() as LiveKitConfig;
  server = await createServer({
    databaseUrl: pg.getConnectionUri(),
    modules: [crm],
    authenticate,
    logger: { level: 'error' },
    rateLimit: { max: 0, timeWindow: '1 minute' },
  });
  for (const statement of orm.createTableStatements(server.registry.registry))
    await server.driver.query(statement);
  for (const statement of orm.eventTableStatements()) await server.driver.query(statement);
  for (const text of [
    "INSERT INTO res_users (login, name, company_id) VALUES ('manager', 'Mina Manager', NULL), ('alice', 'Alice Akter', NULL), ('bob', 'Bob Barua', NULL), ('carol', 'Carol Chowdhury', NULL), ('dave', 'Dave Das', NULL)",
    "INSERT INTO res_currency (name, decimal_places) VALUES ('BDT', 2)",
    "INSERT INTO res_company (name, currency_id) VALUES ('Dhaka Ltd', 1)",
    'UPDATE res_users SET company_id = 1',
  ])
    await server.driver.query({ text, params: [] });
  direct = (
    (await ok('POST', `/api/v1/chat/channels/direct/${uid('bob')}`, 'alice')) as ChannelItem
  ).id;
}, 300_000);

afterAll(async () => {
  await server?.close();
  await Promise.all([pg?.stop(), livekit?.stop()]);
  for (const key of [
    'KOSH_STORAGE_DIR',
    'KOSH_SCHEDULES',
    'KOSH_LIVEKIT_URL',
    'KOSH_LIVEKIT_API_KEY',
    'KOSH_LIVEKIT_API_SECRET',
  ])
    delete process.env[key];
  await rm(files, { recursive: true, force: true });
});

test('a direct call: a token for its room only, accepted by LiveKit; the other side rung, nobody else', async () => {
  expect(await ok('GET', '/api/v1/calls/config', 'alice')).toEqual({ enabled: true });
  // What `shutro-erp doctor` asks: LiveKit answers with the right secret, not with another.
  expect(await liveKitAnswers(config)).toBe(true);
  expect(await liveKitAnswers({ ...config, apiSecret: 'not-the-secret-0123456789abcdefgh' })).toBe(
    false,
  );
  const started: CallJoin = await ok('POST', `/api/v1/chat/channels/${direct}/call`, 'alice', {
    video: true,
  });
  expect(started.call).toMatchObject({
    channel: direct,
    video: true,
    state: 'ringing',
    startedBy: { id: uid('alice'), name: 'Alice Akter' },
    mine: 'joined',
  });
  expect(started.url).toBe(config.url);
  expect(started.identity).toBe(`u${uid('alice')}`);
  expect(started.room).toMatch(/-call-[0-9a-f-]{36}$/);
  expect(started.room).not.toContain('Alice');
  const claims = verifyToken(config, started.token);
  expect(claims).toMatchObject({
    sub: `u${uid('alice')}`,
    name: 'Alice Akter',
    video: { room: started.room, roomJoin: true },
  });
  expect(claims?.['video']).not.toHaveProperty('roomAdmin');
  expect(await accepted(started)).toBe(200);
  // A token signed with another secret is refused by LiveKit itself.
  const forged = { ...started, token: `${started.token.slice(0, -4)}AAAA` };
  expect(await accepted(forged)).not.toBe(200);

  const [rings] = await ringing('bob');
  expect(rings?.call.id).toBe(started.call.id);
  expect(rings?.channel).toMatchObject({ id: direct, kind: 'direct', name: 'Alice Akter' });
  expect(await ringing('alice')).toEqual([]);
  expect(await ringing('dave')).toEqual([]);
  expect((await call('GET', '/api/v1/calls/ringing', 'carol')).statusCode).toBe(403);
  // Outside the conversation the call does not exist.
  expect((await call('GET', `/api/v1/calls/${started.call.id}`, 'dave')).statusCode).toBe(404);
  expect((await call('GET', `/api/v1/calls/${started.call.id}`, 'carol')).statusCode).toBe(403);
  expect((await call('POST', `/api/v1/calls/${started.call.id}/join`, 'dave')).statusCode).toBe(
    404,
  );
  expect((await call('GET', `/api/v1/chat/channels/${direct}/call`, 'dave')).statusCode).toBe(404);

  // Bob answers: the call is under way; Alice starting again joins it.
  const answered: CallJoin = await ok('POST', `/api/v1/calls/${started.call.id}/join`, 'bob');
  expect(answered.call).toMatchObject({ state: 'active', mine: 'joined' });
  expect(answered.call.answeredAt).not.toBeNull();
  expect(answered.room).toBe(started.room);
  expect(verifyToken(config, answered.token)?.['sub']).toBe(`u${uid('bob')}`);
  expect(await ringing('bob')).toEqual([]);
  const again: CallJoin = await ok('POST', `/api/v1/chat/channels/${direct}/call`, 'alice');
  expect(again.call.id).toBe(started.call.id);
  expect((await ok('GET', `/api/v1/chat/channels/${direct}/call`, 'bob')).call.id).toBe(
    started.call.id,
  );

  // The last one out ends it, once, with one note in the conversation.
  const left: CallItem = await ok('POST', `/api/v1/calls/${started.call.id}/leave`, 'alice');
  expect(left).toMatchObject({ state: 'active', mine: 'left' });
  const ended: CallItem = await ok('POST', `/api/v1/calls/${started.call.id}/leave`, 'bob');
  expect(ended).toMatchObject({ state: 'ended', minutes: 1 });
  expect(ended.people.map((p) => [p.user.name, p.state])).toEqual([
    ['Alice Akter', 'left'],
    ['Bob Barua', 'left'],
  ]);
  await ok('POST', `/api/v1/calls/${started.call.id}/leave`, 'bob');
  expect((await ok('GET', `/api/v1/calls/${started.call.id}`, 'alice')).state).toBe('ended');
  const notes = (await messages('bob', direct)).filter((m) => m.call !== null);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({
    kind: 'system',
    author: { id: uid('alice') },
    body: 'Call · 1 min',
    call: { id: started.call.id, state: 'ended' },
  });
  // Unread for Bob, not for Alice who started it.
  const unread = async (as: string) =>
    ((await ok('GET', '/api/v1/chat/channels', as)).channels as ChannelItem[]).find(
      (c) => c.id === direct,
    )?.unread;
  expect(await unread('bob')).toBeGreaterThan(0);
  expect(await unread('alice')).toBe(0);
  expect((await call('POST', `/api/v1/calls/${started.call.id}/join`, 'alice')).statusCode).toBe(
    409,
  );
  expect((await ok('GET', `/api/v1/chat/channels/${direct}/call`, 'alice')).call).toBeNull();

  const [event] = await server.driver.query<{ payload: Record<string, unknown> }>({
    text: "SELECT payload FROM shutro_outbox WHERE topic = 'chat.call.started' ORDER BY id",
    params: [],
  });
  expect(event?.payload).toMatchObject({
    id: direct,
    call: started.call.id,
    by: uid('alice'),
    video: true,
    rung: [uid('bob')],
  });
});

test('nobody answering: missed by time, once; the caller hanging up first makes it missed too', async () => {
  const started: CallJoin = await ok('POST', `/api/v1/chat/channels/${direct}/call`, 'bob');
  const at = Date.parse(started.call.startedAt);
  expect(await sweep(at + (RING_SECONDS - 5) * 1000)).toEqual([]);
  expect(await sweep(at + (RING_SECONDS + 1) * 1000)).toEqual([
    { id: started.call.id, channel: direct },
  ]);
  expect(await sweep(at + (RING_SECONDS + 2) * 1000)).toEqual([]);
  const missed: CallItem = (await ok('GET', `/api/v1/chat/channels/${direct}/messages`, 'alice'))
    .items[0].call;
  expect(missed).toMatchObject({ id: started.call.id, state: 'missed', minutes: 0 });
  expect(missed.people.find((p) => p.user.id === uid('alice'))?.state).toBe('invited');
  expect(await ringing('alice')).toEqual([]);

  const cancelled: CallJoin = await ok('POST', `/api/v1/chat/channels/${direct}/call`, 'alice');
  const out: CallItem = await ok('POST', `/api/v1/calls/${cancelled.call.id}/leave`, 'alice');
  expect(out.state).toBe('missed');
  expect((await messages('bob', direct))[0]?.body).toBe('Missed call');
});

test('a group: everyone rung; declined by all is missed, by some still rings', async () => {
  const group: ChannelItem = await ok('POST', '/api/v1/chat/channels', 'alice', {
    name: 'Site visit',
    members: [uid('bob'), uid('dave')],
  });
  const started: CallJoin = await ok('POST', `/api/v1/chat/channels/${group.id}/call`, 'alice');
  expect((await ringing('bob')).map((r) => r.call.id)).toEqual([started.call.id]);
  expect((await ringing('dave')).map((r) => r.call.id)).toEqual([started.call.id]);
  const declined: CallItem = await ok('POST', `/api/v1/calls/${started.call.id}/decline`, 'bob');
  expect(declined).toMatchObject({ state: 'ringing', mine: 'declined' });
  expect(await ringing('bob')).toEqual([]);
  const last: CallItem = await ok('POST', `/api/v1/calls/${started.call.id}/decline`, 'dave');
  expect(last.state).toBe('missed');
  expect((await messages('alice', group.id))[0]?.body).toBe('Missed call');
});

test('a room everyone left without saying so is ended by the sweep, which asks LiveKit', async () => {
  const started: CallJoin = await ok('POST', `/api/v1/chat/channels/${direct}/call`, 'alice');
  const answered: CallJoin = await ok('POST', `/api/v1/calls/${started.call.id}/join`, 'bob');
  // Nobody connected to the room in LiveKit (both browsers closed).
  expect(await roomParticipants(config, started.room)).toEqual([]);
  const at = Date.parse(answered.call.answeredAt as string);
  expect(await sweep(at + (EMPTY_SECONDS - 10) * 1000)).toEqual([]);
  expect(await sweep(at + (EMPTY_SECONDS + 1) * 1000)).toEqual([
    { id: started.call.id, channel: direct },
  ]);
  const note = (await messages('alice', direct))[0];
  expect(note?.call).toMatchObject({ id: started.call.id, state: 'ended' });
  expect(note?.call?.people.every((p) => p.state === 'left')).toBe(true);
});

test("a public channel's call: nobody rung, joined by its members only", async () => {
  const general: ChannelItem = await ok('POST', '/api/v1/chat/channels', 'manager', {
    kind: 'channel',
    name: 'General',
    public: true,
  });
  const started: CallJoin = await ok('POST', `/api/v1/chat/channels/${general.id}/call`, 'manager');
  expect(started.call.people).toHaveLength(1);
  expect(await ringing('alice')).toEqual([]);
  // A colleague who has not joined the channel sees the call, but joins the channel first.
  expect((await ok('GET', `/api/v1/chat/channels/${general.id}/call`, 'alice')).call.id).toBe(
    started.call.id,
  );
  expect((await call('POST', `/api/v1/calls/${started.call.id}/join`, 'alice')).statusCode).toBe(
    403,
  );
  await ok('POST', `/api/v1/chat/channels/${general.id}/join`, 'alice');
  const joined: CallJoin = await ok('POST', `/api/v1/calls/${started.call.id}/join`, 'alice');
  expect(joined.call.state).toBe('active');
  await ok('POST', `/api/v1/calls/${started.call.id}/leave`, 'alice');
  await ok('POST', `/api/v1/calls/${started.call.id}/leave`, 'manager');
});

test('without LiveKit, calls are not set up', async () => {
  const saved = process.env['KOSH_LIVEKIT_URL'];
  delete process.env['KOSH_LIVEKIT_URL'];
  try {
    expect(await ok('GET', '/api/v1/calls/config', 'alice')).toEqual({ enabled: false });
    const res = await call('POST', `/api/v1/chat/channels/${direct}/call`, 'alice');
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ type: expect.stringContaining('calls-not-set-up') });
  } finally {
    process.env['KOSH_LIVEKIT_URL'] = saved;
  }
});
