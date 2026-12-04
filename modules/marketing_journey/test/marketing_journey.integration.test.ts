/**
 * Journeys (RFC 0041 item 9, part 1) on real PostgreSQL: a list journey started by a Campaigns manager — its step
 * campaigns sending —; subscribers entering once, the one on the never-email list leaving with the reason, a later
 * subscriber entering too; the welcome sent through Campaigns, the wait, the second message when its time comes,
 * the end; an event journey taking only events after it started, each contact once; pause and stop; who may.
 */
import { createMemoryMailer } from '@kosh/mail';
import { campaignWorker, configureCampaigns, marketing } from '@kosh/marketing';
import { createMemoryMessenger } from '@kosh/notify';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Env } from '../src/.kosh/bindings.js';
import { marketingJourney, runJourneys, setEventCatalogue } from '../src/index.js';

const BASE = 'https://erp.test';
const memory = createMemoryMailer();
const messenger = createMemoryMessenger(['sms'], () => null);
let erp: TestInstallation;
let drain: () => Promise<void>;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const J = '/api/v1/models/marketing.journey';
const ids: Record<string, number> = {};
const run = () => call('POST', '/api/v1/marketing/journeys/run', 'mia');
/** A run as the server would make it at another time. */
const runAt = (now: Date) =>
  erp.host.server.shutro.bootstrap({ reason: 'test', company: erp.company }, (env) =>
    (env as unknown as Env).asSuperuser({ reason: 'test' }, (su) =>
      runJourneys(su as unknown as Env, erp.company, now),
    ),
  );
const people = (journey: number) =>
  sql<{ email: string | null; state: string; reason: string | null; step: string | null }>(
    `SELECT p.email, p.state, p.reason, s.name AS step FROM marketing_journey_participant p
       LEFT JOIN marketing_journey_step s ON s.id = p.step_id
      WHERE p.journey_id = $1 ORDER BY p.id`,
    [journey],
  );
const subscribe = async (email: string, name: string) => {
  const made = await call('POST', '/api/v1/models/marketing.subscriber', 'mia', {
    list: ids['list'],
    email,
    name,
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
};
const mailsWith = (subject: string) => memory.sent.filter((m) => m.subject === subject);

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  configureCampaigns({ mailer: memory, messenger, baseUrl: `${BASE}/`, workers: false });
  erp = await testInstallation({
    modules: [marketing, marketingJourney],
    users: { mia: ['marketing.manager', 'contacts.manager'], uma: ['marketing.user'] },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const worker = campaignWorker(
    { shutro: erp.host.server.shutro },
    { mailer: memory, messenger, baseUrl: BASE },
  );
  drain = async () => {
    for (let round = 0; round < 20; round += 1) if ((await worker.drain()) === 0) break;
  };
  const list = await call('POST', '/api/v1/models/marketing.list', 'mia', { name: 'Newsletter' });
  expect(list.status, JSON.stringify(list.json)).toBe(201);
  ids['list'] = list.json.id;
  await subscribe('asha@example.com', 'Asha Roy');
  await subscribe('babul@example.com', 'Babul Das');
  await subscribe('chitra@example.com', 'Chitra Sen');
  const never = await call('POST', '/api/v1/models/marketing.suppression', 'mia', {
    email: 'chitra@example.com',
  });
  expect(never.status, JSON.stringify(never.json)).toBe(201);
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a journey is written by a Campaigns manager; a step says what it needs', async () => {
  expect((await call('POST', J, 'uma', { name: 'Mine', list: ids['list'] })).status).toBe(403);
  const made = await call('POST', J, 'mia', {
    name: 'Welcome',
    entry: 'list',
    list: ids['list'],
    steps: {
      create: [
        {
          sequence: 10,
          name: 'Welcome',
          kind: 'send',
          channel: 'email',
          subject: 'Welcome, {{first_name}}',
          body: '<p>Dear {{name}}, <a href="https://shop.test/start">start here</a>.</p>',
        },
        { sequence: 20, name: 'Two days', kind: 'wait', waitDays: 2 },
        {
          sequence: 30,
          name: 'Follow-up',
          kind: 'send',
          channel: 'email',
          subject: 'How is it going?',
          body: '<p>Dear {{name}}, tell us.</p>',
        },
        { sequence: 40, name: 'Done', kind: 'end' },
      ],
    },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  ids['welcome'] = made.json.id;
  // A wait that waits nothing is refused.
  expect(
    (
      await call('POST', '/api/v1/models/marketing.journey.step', 'mia', {
        journey: ids['welcome'],
        name: 'Nothing',
        kind: 'wait',
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  // A user does not start it.
  expect((await call('POST', `${J}/${ids['welcome']}/transitions/start`, 'uma')).status).toBe(403);
});

test('started: each subscriber enters once, the welcome goes out through Campaigns, the never-email list is honoured', async () => {
  const started = await call('POST', `${J}/${ids['welcome']}/transitions/start`, 'mia');
  expect(started.status, JSON.stringify(started.json)).toBe(200);
  const campaigns = await sql<{ name: string; state: string; journey: boolean }>(
    `SELECT c.name, c.state, c.journey FROM marketing_campaign c
       JOIN marketing_journey_step s ON s.campaign_id = c.id WHERE s.journey_id = $1 ORDER BY s.sequence`,
    [ids['welcome']],
  );
  expect(campaigns).toEqual([
    { name: 'Welcome · Welcome', state: 'sending', journey: true },
    { name: 'Welcome · Follow-up', state: 'sending', journey: true },
  ]);
  const first = await run();
  expect(first.status, JSON.stringify(first.json)).toBe(200);
  expect(first.json).toMatchObject({ entered: 3, moved: 3, sent: 2 });
  await drain();
  expect(mailsWith('Welcome, Asha')).toHaveLength(1);
  expect(mailsWith('Welcome, Babul')).toHaveLength(1);
  expect(memory.sent.some((m) => m.to === 'chitra@example.com')).toBe(false);
  expect(await people(ids['welcome'] as number)).toEqual([
    { email: 'asha@example.com', state: 'active', reason: null, step: 'Follow-up' },
    { email: 'babul@example.com', state: 'active', reason: null, step: 'Follow-up' },
    {
      email: 'chitra@example.com',
      state: 'left',
      reason: 'On the never-email list.',
      step: 'Welcome',
    },
  ]);
  // The step's campaign keeps sending: the next person to reach it is queued on it.
  const [welcome] = await sql<{ state: string; sent: number }>(
    `SELECT c.state, c.sent FROM marketing_campaign c WHERE c.name = 'Welcome · Welcome'`,
  );
  expect(welcome).toMatchObject({ state: 'sending', sent: 2 });
  // Run again: nobody enters twice, nobody is due.
  expect((await run()).json).toEqual({ entered: 0, moved: 0, sent: 0 });
  // Someone who joins later enters and is welcomed.
  await subscribe('dipu@example.com', 'Dipu Khan');
  expect((await run()).json).toMatchObject({ entered: 1, sent: 1 });
  await drain();
  expect(mailsWith('Welcome, Dipu')).toHaveLength(1);
});

test('when the wait is over the second message goes, then the journey ends for them; every move is on record', async () => {
  const later = new Date(Date.now() + 3 * 86_400_000);
  const moved = await runAt(later);
  expect(moved).toMatchObject({ entered: 0, moved: 3, sent: 3 });
  await drain();
  expect(mailsWith('How is it going?')).toHaveLength(3);
  const states = (await people(ids['welcome'] as number)).map((p) => p.state);
  expect(states).toEqual(['done', 'done', 'left', 'done']);
  const moves = await sql<{ what: string }>(
    `SELECT m.what FROM marketing_journey_move m JOIN marketing_journey_participant p ON p.id = m.participant_id
      WHERE p.email = 'asha@example.com' ORDER BY m.id`,
  );
  expect(moves.map((m) => m.what)).toEqual([
    'Entered: on the list Newsletter.',
    'Sent “Welcome”.',
    expect.stringMatching(/^Waits until \d{4}-/),
    'Sent “Follow-up”.',
    'Ended at “Done”.',
  ]);
});

test('an event journey: only events after it started, each contact once', async () => {
  setEventCatalogue(new Map([['test.contact.met', 'res.partner']]));
  const emit = (partner: number) =>
    erp.host.server.shutro.bootstrap({ reason: 'test', company: erp.company }, async (env) => {
      await (env as unknown as Env).emit('test.contact.met', { id: partner });
    });
  const contacts = await call('POST', '/api/v1/models/res.partner', 'mia', {
    name: 'Ela Paul',
    email: 'ela@example.com',
  });
  expect(contacts.status, JSON.stringify(contacts.json)).toBe(201);
  ids['ela'] = contacts.json.id;
  // An event before the journey starts does not count.
  await emit(ids['ela'] as number);
  const unknown = await call('POST', J, 'mia', {
    name: 'Nowhere',
    entry: 'event',
    topic: 'no.such.event',
    steps: { create: [{ name: 'Done', kind: 'end' }] },
  });
  expect((await call('POST', `${J}/${unknown.json.id}/transitions/start`, 'mia')).status).toBe(409);
  const made = await call('POST', J, 'mia', {
    name: 'Met',
    entry: 'event',
    topic: 'test.contact.met',
    steps: {
      create: [
        {
          sequence: 10,
          name: 'Nice to meet you',
          kind: 'send',
          channel: 'email',
          subject: 'Nice to meet you',
          body: '<p>Dear {{name}}.</p>',
        },
      ],
    },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  ids['met'] = made.json.id;
  expect((await call('POST', `${J}/${ids['met']}/transitions/start`, 'mia')).status).toBe(200);
  expect((await run()).json).toMatchObject({ entered: 0 });
  // Twice after it started, in one run: entered once.
  await emit(ids['ela'] as number);
  await emit(ids['ela'] as number);
  expect((await run()).json).toMatchObject({ entered: 1, sent: 1 });
  await drain();
  expect(mailsWith('Nice to meet you')).toHaveLength(1);
  await emit(ids['ela'] as number);
  expect((await run()).json).toMatchObject({ entered: 0 });
  const said = await sql<{ what: string }>(
    `SELECT m.what FROM marketing_journey_move m JOIN marketing_journey_participant p ON p.id = m.participant_id
      WHERE p.journey_id = $1 ORDER BY m.id`,
    [ids['met']],
  );
  // Again in a later run: said on their record, not entered twice.
  expect(said.filter((m) => m.what.includes('not entered twice'))).toHaveLength(1);
});

test('paused, nobody moves; stopped, whoever is in it leaves and its campaigns finish', async () => {
  // A journey with a long wait: its people are in it when it stops.
  const made = await call('POST', J, 'mia', {
    name: 'Slow',
    entry: 'once',
    list: ids['list'],
    steps: {
      create: [
        { sequence: 10, name: 'A week', kind: 'wait', waitDays: 7 },
        {
          sequence: 20,
          name: 'Hello',
          kind: 'send',
          channel: 'email',
          subject: 'Hello after a week',
          body: '<p>Hello.</p>',
        },
      ],
    },
  });
  const slow = made.json.id as number;
  expect((await call('POST', `${J}/${slow}/transitions/start`, 'mia')).status).toBe(200);
  expect((await run()).json.entered).toBe(4);
  expect((await call('POST', `${J}/${slow}/transitions/pause`, 'mia')).status).toBe(200);
  expect((await runAt(new Date(Date.now() + 8 * 86_400_000))).sent).toBe(0);
  expect((await call('POST', `${J}/${slow}/transitions/resume`, 'mia')).status).toBe(200);
  expect((await call('POST', `${J}/${slow}/transitions/stop`, 'mia')).status).toBe(200);
  const left = await people(slow);
  expect(left.every((p) => p.state === 'left')).toBe(true);
  // Nobody reached the send step: all four, Chitra too, leave because it stopped.
  expect(left.filter((p) => p.reason === 'The journey was stopped.').length).toBe(4);
  const [campaign] = await sql<{ state: string; journey: boolean }>(
    `SELECT c.state, c.journey FROM marketing_campaign c WHERE c.name = 'Slow · Hello'`,
  );
  expect(campaign).toEqual({ state: 'sent', journey: false });
  // Users read journeys and their people; they do not run them.
  expect((await call('GET', `${J}/${slow}?fields=name`, 'uma')).status).toBe(200);
  expect((await call('POST', '/api/v1/marketing/journeys/run', 'uma')).status).toBe(403);
});

/** The tracking pixel of a mail to someone, opened as their mail client would — once it has gone out. */
const openMail = async (to: string, subject: string) => {
  await expect
    .poll(() => memory.sent.some((m) => m.to === to && m.subject === subject), { timeout: 10_000 })
    .toBe(true);
  const mail = [...memory.sent].reverse().find((m) => m.to === to && m.subject === subject);
  const found = new RegExp(`${BASE}/api/v1/public/campaigns/o/[^"\\s]+`).exec(mail?.html ?? '');
  expect(found, `an open pixel in the mail to ${to}`).not.toBeNull();
  const res = await erp.host.server.app.inject({
    method: 'GET',
    url: (found as RegExpExecArray)[0].replace(BASE, ''),
  });
  expect(res.statusCode).toBeLessThan(400);
};

test('a branch on opened: who opened is thanked at once, the others are reminded when the days are over', async () => {
  const made = await call('POST', J, 'mia', {
    name: 'Offer',
    entry: 'list',
    list: ids['list'],
    steps: {
      create: [
        {
          sequence: 10,
          name: 'Offer',
          kind: 'send',
          channel: 'email',
          subject: 'Our offer',
          body: '<p>Dear {{name}}, <a href="https://shop.test/offer">see it</a>.</p>',
        },
        { sequence: 20, name: 'Opened?', kind: 'branch', condition: 'opened', withinDays: 2 },
        {
          sequence: 30,
          name: 'Thanks',
          kind: 'send',
          channel: 'email',
          subject: 'Thanks for reading',
          body: '<p>Dear {{name}}, thank you.</p>',
        },
        {
          sequence: 40,
          name: 'Reminder',
          kind: 'send',
          channel: 'email',
          subject: 'Did you see it?',
          body: '<p>Dear {{name}}, in case you missed it.</p>',
        },
        { sequence: 50, name: 'Done', kind: 'end' },
      ],
    },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const offer = made.json.id as number;
  const steps = Object.fromEntries(
    (
      await sql<{ id: number; name: string }>(
        'SELECT id, name FROM marketing_journey_step WHERE journey_id = $1',
        [offer],
      )
    ).map((s) => [s.name, Number(s.id)]),
  ) as Record<string, number>;
  const S = '/api/v1/models/marketing.journey.step';
  // A jump only leads forward: back to the offer is refused.
  expect(
    (
      await call('PATCH', `${S}/${steps['Opened?']}`, 'mia', {
        about: steps['Offer'],
        ifNo: steps['Offer'],
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  // Opened: thanks, then straight to the end; not: the reminder.
  expect(
    (
      await call('PATCH', `${S}/${steps['Opened?']}`, 'mia', {
        about: steps['Offer'],
        ifNo: steps['Reminder'],
      })
    ).status,
  ).toBe(200);
  expect(
    (await call('PATCH', `${S}/${steps['Thanks']}`, 'mia', { goTo: steps['Done'] })).status,
  ).toBe(200);
  expect((await call('POST', `${J}/${offer}/transitions/start`, 'mia')).status).toBe(200);
  expect((await run()).json).toMatchObject({ entered: 4, sent: 3 });
  await drain();
  // Asha opens the offer; an hour later she is thanked and done, the others still wait.
  await openMail('asha@example.com', 'Our offer');
  const hour = await runAt(new Date(Date.now() + 61 * 60_000));
  expect(hour).toMatchObject({ moved: 3, sent: 1 });
  await drain();
  expect(memory.sent.filter((m) => m.subject === 'Thanks for reading').map((m) => m.to)).toEqual([
    'asha@example.com',
  ]);
  // The days are over: the others are reminded.
  const later = await runAt(new Date(Date.now() + 3 * 86_400_000));
  expect(later).toMatchObject({ moved: 2, sent: 2 });
  await drain();
  expect(
    mailsWith('Did you see it?')
      .map((m) => m.to)
      .sort(),
  ).toEqual(['babul@example.com', 'dipu@example.com']);
  const asha = await sql<{ what: string }>(
    `SELECT m.what FROM marketing_journey_move m JOIN marketing_journey_participant p ON p.id = m.participant_id
      WHERE p.journey_id = $1 AND p.email = 'asha@example.com' ORDER BY m.id`,
    [offer],
  );
  expect(asha.map((m) => m.what)).toEqual([
    'Entered: on the list Newsletter.',
    'Sent “Offer”.',
    expect.stringMatching(/^Waits to see, until /),
    'Opened “Offer”: so.',
    'Sent “Thanks”.',
    'Ended at “Done”.',
  ]);
  // What each step has seen, on the form.
  const counts = await call(
    'GET',
    `${S}?filter=${encodeURIComponent(JSON.stringify({ journey: offer }))}&fields=name,reached,waiting,opened&order=sequence+asc`,
    'mia',
  );
  expect(counts.json.items.map((s: Json) => [s.name, s.reached, s.opened])).toEqual([
    ['Offer', 4, 1],
    ['Opened?', 3, 0],
    ['Thanks', 1, 0],
    ['Reminder', 2, 0],
    ['Done', 3, 0],
  ]);
  ids['offer'] = offer;
});

test('a branch on what was bought needs Sales and its bridge to Campaigns', async () => {
  const made = await call('POST', J, 'mia', {
    name: 'Bought?',
    entry: 'list',
    list: ids['list'],
    steps: {
      create: [
        {
          sequence: 10,
          name: 'Offer',
          kind: 'send',
          channel: 'email',
          subject: 'Buy',
          body: '<p>Buy.</p>',
        },
      ],
    },
  });
  const [offer] = await sql<{ id: number }>(
    'SELECT id FROM marketing_journey_step WHERE journey_id = $1',
    [made.json.id],
  );
  expect(
    (
      await call('POST', '/api/v1/models/marketing.journey.step', 'mia', {
        journey: made.json.id,
        sequence: 20,
        name: 'Bought?',
        kind: 'branch',
        condition: 'bought',
        about: offer?.id,
        withinDays: 7,
      })
    ).status,
  ).toBe(201);
  const refused = await call('POST', `${J}/${made.json.id}/transitions/start`, 'mia');
  expect(refused.status).toBe(409);
  expect(JSON.stringify(refused.json)).toContain('marketing_sale');
});

test('the preview: who would have entered, who would have been left out, how each branch went', async () => {
  const welcome = await call(
    'GET',
    `/api/v1/marketing/journeys/${ids['welcome']}/preview?days=30`,
    'uma',
  );
  expect(welcome.status, JSON.stringify(welcome.json)).toBe(200);
  expect(welcome.json).toMatchObject({ entered: 3, leftOut: { neverEmail: 1, noAddress: 0 } });
  const met = await call('GET', `/api/v1/marketing/journeys/${ids['met']}/preview?days=30`, 'mia');
  expect(met.json).toMatchObject({ events: 4, entered: 1 });
  const offer = await call(
    'GET',
    `/api/v1/marketing/journeys/${ids['offer']}/preview?days=30`,
    'mia',
  );
  expect(offer.json.branches).toEqual([
    { step: 'Opened?', condition: 'opened', sent: 3, did: 1, share: '33.3' },
  ]);
  expect(
    (await call('GET', `/api/v1/marketing/journeys/${ids['offer']}/preview?days=0`, 'mia')).status,
  ).toBe(400);
});
