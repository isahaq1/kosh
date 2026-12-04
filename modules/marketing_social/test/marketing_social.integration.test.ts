/**
 * Social posts (RFC 0041 item 9, part 3) on real PostgreSQL with the test network: a post sent now to two accounts,
 * each asked once however often its job runs; one refused, said on its line and retried by a manager; a scheduled
 * post published at its time, an unscheduled one taking back what waited; a publication left being sent called
 * unknown, never retried by itself; the figures read back; who may.
 */
import { marketing } from '@kosh/marketing';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Env } from '../src/.kosh/bindings.js';
import {
  marketingSocial,
  markUnknown,
  registerSocialAdapter,
  socialWorker,
  type TestNetwork,
  testSocialAdapter,
} from '../src/index.js';

let erp: TestInstallation;
let drain: () => Promise<void>;
const network: TestNetwork = testSocialAdapter();
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const P = '/api/v1/models/marketing.social.post';
const ids: Record<string, number> = {};
const lines = (post: number) =>
  sql<{ account: string; state: string; error: string | null; external: string | null }>(
    `SELECT a.name AS account, p.state, p.error, p.external_id AS external
       FROM marketing_social_publication p JOIN marketing_social_account a ON a.id = p.account_id
      WHERE p.post_id = $1 ORDER BY a.name`,
    [post],
  );

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  registerSocialAdapter(network);
  erp = await testInstallation({
    modules: [marketing, marketingSocial],
    users: { mia: ['marketing.manager'], uma: ['marketing.user'] },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const worker = socialWorker({ shutro: erp.host.server.shutro });
  drain = async () => {
    for (let round = 0; round < 10; round += 1) if ((await worker.drain()) === 0) break;
  };
  for (const [key, name, target] of [
    ['page', 'Padma page', 'padma'],
    ['shop', 'Padma shop', 'padma-shop'],
  ] as const) {
    const made = await call('POST', '/api/v1/models/marketing.social.account', 'mia', {
      name,
      network: 'test',
      target,
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    ids[key] = made.json.id;
  }
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('an account names its token’s variable, never the token; users do not keep accounts', async () => {
  expect(
    (
      await call('POST', '/api/v1/models/marketing.social.account', 'mia', {
        name: 'Bad',
        network: 'test',
        target: 'x',
        secretEnv: 'my token 123',
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  expect(
    (
      await call('POST', '/api/v1/models/marketing.social.account', 'uma', {
        name: 'Mine',
        network: 'test',
        target: 'x',
      })
    ).status,
  ).toBe(403);
});

test('posted now: each account asked once, however often the job runs', async () => {
  const made = await call('POST', P, 'uma', {
    name: 'Opening',
    text: 'We are open on Friday.',
    accounts: { set: [ids['page'], ids['shop']] },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  ids['opening'] = made.json.id;
  // Writing is a user's; sending a manager's.
  expect((await call('POST', `${P}/${ids['opening']}/transitions/publish`, 'uma')).status).toBe(
    403,
  );
  const sent = await call('POST', `${P}/${ids['opening']}/transitions/publish`, 'mia');
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  await drain();
  await drain();
  expect(await lines(ids['opening'] as number)).toEqual([
    {
      account: 'Padma page',
      state: 'posted',
      error: null,
      external: expect.stringMatching(/^test-/),
    },
    {
      account: 'Padma shop',
      state: 'posted',
      error: null,
      external: expect.stringMatching(/^test-/),
    },
  ]);
  expect(network.posts.filter((p) => p.text === 'We are open on Friday.')).toHaveLength(2);
  // A sent post is not rewritten.
  expect(
    (await call('PATCH', `${P}/${ids['opening']}`, 'mia', { text: 'Changed' })).status,
  ).toBeGreaterThanOrEqual(400);
});

test('refused by the network: said on its line, retried by a manager', async () => {
  const made = await call('POST', P, 'mia', {
    name: 'Refused',
    text: 'This one is #refuse.',
    accounts: { set: [ids['page']] },
  });
  expect((await call('POST', `${P}/${made.json.id}/transitions/publish`, 'mia')).status).toBe(200);
  await drain();
  const [line] = await lines(made.json.id);
  expect(line).toMatchObject({ state: 'failed', error: 'The network refused the post (#refuse).' });
  const [publication] = await sql<{ id: number }>(
    'SELECT id FROM marketing_social_publication WHERE post_id = $1',
    [made.json.id],
  );
  expect(
    (
      await call('POST', '/api/v1/marketing/social/publications/retry', 'uma', {
        ids: [publication?.id],
      })
    ).status,
  ).toBe(403);
  const retried = await call('POST', '/api/v1/marketing/social/publications/retry', 'mia', {
    ids: [publication?.id],
  });
  expect(retried.json).toEqual({ retried: 1 });
  await drain();
  // Still refused, asked once more.
  expect(network.posts.filter((p) => p.text.includes('#refuse'))).toHaveLength(0);
  expect((await lines(made.json.id))[0]).toMatchObject({ state: 'failed' });
});

test('scheduled: posted at its time; unscheduled, what waited is taken back', async () => {
  const at = new Date(Date.now() + 2_000);
  const made = await call('POST', P, 'mia', {
    name: 'Soon',
    text: 'In a moment.',
    accounts: { set: [ids['shop']] },
    scheduledAt: at.toISOString(),
  });
  expect((await call('POST', `${P}/${made.json.id}/transitions/schedule`, 'mia')).status).toBe(200);
  expect((await lines(made.json.id))[0]).toMatchObject({ state: 'pending' });
  await new Promise((r) => setTimeout(r, 2_500));
  await drain();
  expect((await lines(made.json.id))[0]).toMatchObject({ state: 'posted' });
  const [post] = await sql<{ state: string }>(
    'SELECT state FROM marketing_social_post WHERE id = $1',
    [made.json.id],
  );
  expect(post?.state).toBe('sent');
  // Another, unscheduled before its time: nothing waits, nothing is posted.
  const later = await call('POST', P, 'mia', {
    name: 'Later',
    text: 'Next month.',
    accounts: { set: [ids['shop']] },
    scheduledAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
  });
  expect((await call('POST', `${P}/${later.json.id}/transitions/schedule`, 'mia')).status).toBe(
    200,
  );
  expect((await call('POST', `${P}/${later.json.id}/transitions/unschedule`, 'mia')).status).toBe(
    200,
  );
  expect(await lines(later.json.id)).toEqual([]);
});

test('left being sent by a stopped server: unknown, retried only by hand', async () => {
  const made = await call('POST', P, 'mia', {
    name: 'Interrupted',
    text: 'Was it posted?',
    accounts: { set: [ids['page']] },
  });
  // As if the server stopped after marking it: being sent, a quarter of an hour ago.
  await erp.host.server.shutro.bootstrap({ reason: 'test', company: erp.company }, async (raw) => {
    const su = raw as unknown as Env;
    await su.model('marketing.social.publication').create([
      {
        post: made.json.id,
        account: ids['page'],
        company: erp.company,
        state: 'sending',
        at: new Date(),
      },
    ] as never);
  });
  const later = new Date(Date.now() + 15 * 60_000);
  const swept = await erp.host.server.shutro.bootstrap({ reason: 'test' }, (su) =>
    markUnknown(su as unknown as Env, later),
  );
  expect(swept).toBe(1);
  expect((await lines(made.json.id))[0]).toMatchObject({ state: 'unknown' });
  await drain();
  expect(network.posts.filter((p) => p.text === 'Was it posted?')).toHaveLength(0);
});

test('the figures read back from the network', async () => {
  const [first] = await sql<{ external: string }>(
    'SELECT external_id AS external FROM marketing_social_publication WHERE post_id = $1 ORDER BY id LIMIT 1',
    [ids['opening']],
  );
  network.setFigures(String(first?.external), { likes: 12, comments: 3, shares: 2 });
  const read = await call(
    'POST',
    `/api/v1/marketing/social/posts/${ids['opening']}/figures`,
    'uma',
  );
  expect(read.status, JSON.stringify(read.json)).toBe(200);
  expect(read.json.read).toBe(2);
  const [figures] = await sql<{ likes: number; comments: number; shares: number }>(
    'SELECT likes, comments, shares FROM marketing_social_publication WHERE external_id = $1',
    [first?.external],
  );
  expect(figures).toEqual({ likes: 12, comments: 3, shares: 2 });
});
