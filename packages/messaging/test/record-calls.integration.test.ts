/**
 * Calls on records (RFC 0042 step 2) on PostgreSQL, real sign-in and a real LiveKit server: whoever reads a record
 * starts a call there and gets a token LiveKit accepts; its followers who read it are rung, a follower who may not
 * read it is not; others who read it join, those who do not get nothing; the end leaves one note in the record's
 * chatter; LiveKit's webhooks count only when signed over their body, and only nudge the server to ask LiveKit.
 */
import { createHash, createHmac } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, installBase, type KoshServer } from '@kosh/server';
import { type Env, orm } from '@kosh/server/orm';
import { type TestDatabase, testDatabase } from '@kosh/server/testing';
import { GenericContainer, type StartedTestContainer, Wait } from 'testcontainers';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  type CallItem,
  type CallJoin,
  type LiveKitConfig,
  liveKitConfig,
  liveKitWebhook,
  NUDGE_SECONDS,
  nudgeCall,
  type RingingCall,
} from '../src/index.js';
import { crm } from './fixtures/crm.js';

const PASSWORD = 'correct horse battery';
let pg: TestDatabase;
let livekit: StartedTestContainer;
let config: LiveKitConfig;
let server: KoshServer;
let files: string;
let company: number;
let deal: number;
const users: Record<string, number> = {};
const tokens = new Map<string, string>();

type Method = 'GET' | 'POST';
async function call(method: Method, url: string, as: string, payload?: unknown) {
  let token = tokens.get(as);
  if (token === undefined) {
    const res = await server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { login: as, password: PASSWORD },
    });
    token = (res.json() as { token: string }).token;
    tokens.set(as, token);
  }
  const res = await server.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  // biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
  return { status: res.statusCode, json: res.body === '' ? null : (res.json() as any) };
}
const ringing = async (as: string): Promise<RingingCall[]> =>
  (await call('GET', '/api/v1/calls/ringing', as)).json.calls;
const recordUrl = (): string => `/api/v1/calls/records/crm.deal/${deal}`;
const accepted = async (joined: CallJoin): Promise<number> =>
  (await fetch(`${config.httpUrl}/rtc/validate?access_token=${encodeURIComponent(joined.token)}`))
    .status;
/** The deal's chatter notes of calls, newest first. */
const notes = async (as: string): Promise<CallItem[]> =>
  (
    (await call('GET', `/api/v1/chatter/crm.deal/${deal}`, as)).json.items as {
      call?: CallItem | null;
    }[]
  )
    .map((i) => i.call)
    .filter((c): c is CallItem => c != null);

/** A webhook as LiveKit signs it: a token whose `sha256` claim is the body's hash, with the API key as issuer. */
function signed(body: string, secret = config.apiSecret): string {
  const b64 = (value: string | Buffer) => Buffer.from(value).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64(
    JSON.stringify({
      iss: config.apiKey,
      nbf: now,
      exp: now + 300,
      sha256: createHash('sha256').update(body).digest('base64'),
    }),
  );
  const signature = createHmac('sha256', secret).update(`${header}.${payload}`).digest('base64url');
  return `${header}.${payload}.${signature}`;
}
const webhook = (body: string, authorization: string) =>
  server.app.inject({
    method: 'POST',
    url: '/api/v1/calls/livekit',
    headers: { authorization, 'content-type': 'application/webhook+json' },
    payload: body,
  });

beforeAll(async () => {
  files = await mkdtemp(join(tmpdir(), 'kosh-record-calls-'));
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
  process.env['KOSH_LIVEKIT_URL'] = `ws://${livekit.getHost()}:${livekit.getMappedPort(7880)}`;
  process.env['KOSH_LIVEKIT_API_KEY'] = 'devkey';
  process.env['KOSH_LIVEKIT_API_SECRET'] = 'secret';
  config = liveKitConfig() as LiveKitConfig;
  server = await createServer({
    databaseUrl: pg.getConnectionUri(),
    modules: [crm],
    auth: { secureCookies: false, cacheMs: 0, loginLimit: 0 },
    rateLimit: { max: 0, timeWindow: '1 minute' },
    logger: { level: 'error' },
  });
  for (const statement of orm.createTableStatements(server.registry.registry))
    await server.driver.query(statement);
  for (const statement of orm.eventTableStatements()) await server.driver.query(statement);
  const auth = server.auth;
  if (auth === undefined) throw new Error('the server signs people in');
  const installed = await installBase(server.shutro, auth, {
    company: { name: 'Dhaka Ltd', currency: 'BDT' },
    admin: { login: 'admin', name: 'Administrator', password: PASSWORD },
  });
  company = installed.company;
  for (const [login, name, groups] of [
    ['alice', 'Alice Akter', ['crm.user', 'messaging.user']],
    ['bob', 'Bob Barua', ['crm.user', 'messaging.user']], // reads only his own deals
    ['mina', 'Mina Manager', ['crm.manager', 'messaging.user']],
    ['carol', 'Carol Chowdhury', ['crm.manager']], // no Messaging access level
  ] as const)
    users[login] = await auth.createUser({
      login,
      name,
      password: PASSWORD,
      company,
      companies: [company],
      groups: [...groups],
    });
  deal = await server.shutro.run(
    { user: users['alice'] as number, company, groups: ['crm.user', 'messaging.user'] },
    async (env: Env) => {
      const created = await (
        env.model('crm.deal' as never) as unknown as {
          create(r: unknown[]): Promise<{ ids: number[] }>;
        }
      ).create([{ name: 'Padma bridge cement' }]);
      return created.ids[0] as number;
    },
  );
  // Mina follows the deal; Alice adds Bob, who may not read it.
  for (const [as, body] of [
    ['mina', { follow: true }],
    ['alice', { follow: true, user: users['bob'] }],
  ] as const) {
    const res = await call('POST', `/api/v1/chatter/crm.deal/${deal}/followers`, as, body);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
  }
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

test('a call on a record: its readers start and join it, followers who read it are rung, the end is noted in its chatter', async () => {
  expect((await call('GET', recordUrl(), 'alice')).json).toEqual({ call: null });
  // Bob cannot read Alice's deal (as with its chatter); Carol has no Messaging access level.
  expect((await call('GET', recordUrl(), 'bob')).status).toBe(403);
  expect((await call('GET', recordUrl(), 'carol')).status).toBe(403);
  expect((await call('POST', recordUrl(), 'bob', { video: true })).status).toBe(403);
  expect((await call('GET', '/api/v1/calls/records/no.such/1', 'alice')).status).toBe(404);

  const started = await call('POST', recordUrl(), 'alice', { video: true });
  expect(started.status, JSON.stringify(started.json)).toBe(201);
  const joined = started.json as CallJoin;
  expect(joined.call).toMatchObject({
    channel: null,
    record: { model: 'crm.deal', id: deal },
    video: true,
    state: 'ringing',
    mine: 'joined',
  });
  expect(await accepted(joined)).toBe(200);
  // Mina follows and reads it: rung, with the deal's name. Bob follows but may not read it: not rung.
  expect(joined.call.people.map((p) => [p.user.name, p.state]).sort()).toEqual([
    ['Alice Akter', 'joined'],
    ['Mina Manager', 'invited'],
  ]);
  const [ring] = await ringing('mina');
  expect(ring).toMatchObject({
    call: { id: joined.call.id },
    channel: null,
    record: { model: 'crm.deal', id: deal, name: 'Padma bridge cement' },
  });
  expect(await ringing('bob')).toEqual([]);
  // Bob may not read the call or join it either.
  expect((await call('GET', `/api/v1/calls/${joined.call.id}`, 'bob')).status).toBe(404);
  expect((await call('POST', `/api/v1/calls/${joined.call.id}/join`, 'bob')).status).toBe(404);

  // A second start on the record joins the call there.
  const again = (await call('POST', recordUrl(), 'mina', { video: false })).json as CallJoin;
  expect(again.call).toMatchObject({ id: joined.call.id, state: 'active', mine: 'joined' });
  expect(await accepted(again)).toBe(200);
  expect((await call('GET', recordUrl(), 'alice')).json.call).toMatchObject({
    id: joined.call.id,
    state: 'active',
  });

  for (const as of ['mina', 'alice'])
    expect((await call('POST', `/api/v1/calls/${joined.call.id}/leave`, as)).status).toBe(200);
  const [note] = await notes('alice');
  expect(note).toMatchObject({ id: joined.call.id, state: 'ended', minutes: 1, video: true });
  expect((await notes('mina'))[0]?.id).toBe(joined.call.id);
  expect((await call('GET', recordUrl(), 'alice')).json).toEqual({ call: null });
}, 120_000);

test('a call on a record declined by the one rung is missed, noted in the chatter', async () => {
  const started = (await call('POST', recordUrl(), 'mina', {})).json as CallJoin;
  // Alice did not follow the deal: nobody is rung (the call shows on the record for whoever opens it).
  expect(started.call.people.map((p) => p.user.name)).toEqual(['Mina Manager']);
  const res = await call('POST', `/api/v1/chatter/crm.deal/${deal}/followers`, 'alice', {
    follow: true,
  });
  expect(res.status).toBe(200);
  await call('POST', `/api/v1/calls/${started.call.id}/leave`, 'mina');
  expect((await notes('alice'))[0]).toMatchObject({ id: started.call.id, state: 'missed' });

  const second = (await call('POST', recordUrl(), 'mina', {})).json as CallJoin;
  expect((await ringing('alice')).map((r) => r.call.id)).toEqual([second.call.id]);
  const declined = await call('POST', `/api/v1/calls/${second.call.id}/decline`, 'alice');
  expect(declined.json).toMatchObject({ state: 'missed' });
  expect((await notes('alice'))[0]).toMatchObject({ id: second.call.id, state: 'missed' });
}, 120_000);

test("LiveKit's webhooks: refused unsigned or changed; a signed one only nudges the server to ask LiveKit", async () => {
  const started = (await call('POST', recordUrl(), 'alice', {})).json as CallJoin;
  await call('POST', `/api/v1/calls/${started.call.id}/join`, 'mina');
  const body = JSON.stringify({ event: 'participant_left', room: { name: started.room } });

  expect(liveKitWebhook(config, signed(body), body)).toEqual({ room: started.room });
  expect(liveKitWebhook(config, `Bearer ${signed(body)}`, body)).toEqual({ room: started.room });
  // Another secret, another body, nothing at all: not LiveKit's.
  expect((await webhook(body, signed(body, 'not-the-secret'))).statusCode).toBe(401);
  expect((await webhook(`${body} `, signed(body))).statusCode).toBe(401);
  expect((await webhook(body, '')).statusCode).toBe(401);
  // An event of no interest is taken and left.
  const joinedEvent = JSON.stringify({ event: 'participant_joined', room: { name: started.room } });
  expect((await webhook(joinedEvent, signed(joinedEvent))).statusCode).toBe(204);
  // Signed, but someone joined a moment ago: the room is given time to be rejoined.
  expect((await webhook(body, signed(body))).statusCode).toBe(204);
  expect((await call('GET', `/api/v1/calls/${started.call.id}`, 'alice')).json.state).toBe(
    'active',
  );
  // Later, LiveKit says the room is empty (nobody ever connected in this test): the call ends, once.
  const later = Date.now() + (NUDGE_SECONDS + 5) * 1000;
  const nudge = () =>
    server.shutro.bootstrap({ reason: 'test: nudged' }, (env) =>
      nudgeCall(env as unknown as Env, config, started.room, later),
    );
  expect(await nudge()).toEqual({ id: started.call.id, channel: null });
  expect(await nudge()).toBeNull();
  expect((await notes('mina'))[0]).toMatchObject({ id: started.call.id, state: 'ended' });
  // A room the server does not know (another database on the same LiveKit) is left alone.
  const other = JSON.stringify({ event: 'room_finished', room: { name: 'elsewhere-call-1' } });
  expect((await webhook(other, signed(other))).statusCode).toBe(204);
}, 120_000);
