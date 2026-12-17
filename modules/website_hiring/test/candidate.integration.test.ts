/**
 * The candidate's page on real PostgreSQL (RFC 0021, Hiring step 2): someone who applies gets a secret link to their
 * own application — its stage in words written for them, their interviews, the offer made to them —, accepts or
 * declines the offer, writes to the company and withdraws; a wrong link opens nothing, an interviewer never reads the
 * link, and nothing internal is on the page. The careers page itself is served with its form, in English and Bangla.
 */
import { createMemoryMailer } from '@kosh/mail';
import { recruitmentCalendar } from '@kosh/recruitment_calendar';
import { closeDocuments, installTemplates } from '@kosh/reporting';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { careersWorkers, websiteHiringModule } from '../src/index.js';

const A = '/api/v1/models/hiring.applicant';
const O = '/api/v1/models/hiring.offer';
const CAREERS = '/api/v1/public/sites/padma/careers';
const mailer = createMemoryMailer();
let erp: TestInstallation;
let opening: number;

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
/** A candidate: no sign-in. */
const visit = (method: 'GET' | 'POST', url: string, body?: unknown) =>
  erp.host.server.app.inject({
    method,
    url,
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });
const day = (offset: number): string =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const filter = (where: Record<string, unknown>) => encodeURIComponent(JSON.stringify(where));

/** Someone applies; their id in Hiring and the base of their page. */
async function applies(name: string, language = 'en') {
  const email = `${name.toLowerCase().replace(/\W+/g, '.')}@example.com`;
  const sent = await visit('POST', `${CAREERS}/${opening}/apply`, { name, email, language });
  expect(sent.statusCode, sent.body).toBe(201);
  const follow = (sent.json() as Json).follow as string;
  const found = await call('GET', `${A}?filter=${filter({ email })}&fields=name`, 'mona');
  return {
    id: found.json.items[0].id as number,
    page: follow,
    base: follow.replace(/\/page.*$/, ''),
  };
}
async function offered(applicant: number, values: Record<string, unknown> = {}) {
  const id = await make('hiring.offer', 'mona', {
    applicant,
    salary: '85000',
    joiningDate: day(40),
    validUntil: day(10),
    terms: 'Three months of probation.',
    ...values,
  });
  const done = await call('POST', `${O}/${id}/transitions/offer`, 'mona');
  expect(done.status, JSON.stringify(done.json)).toBe(200);
  return id;
}
const thread = async (model: string, id: number) =>
  (
    await erp.host.server.driver.query<{ text: string; author: string; by: string }>({
      text: `SELECT text, author_email AS author, author_name AS by FROM mail_message
              WHERE res_model = $1 AND res_id = $2 ORDER BY id`,
      params: [model, id],
    })
  ).map((m) => [m.by, m.author, m.text]);

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [websiteHiringModule({ mailer, workers: false }), recruitmentCalendar],
    users: {
      mona: [
        'hiring.manager',
        'website.manager',
        'hr.manager',
        'calendar.user',
        'messaging.user',
        'recruitment_calendar.user',
      ],
      ivan: ['hiring.user', 'messaging.user'],
    },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  // The print templates an installation gets from its apps' defaults.
  await erp.host.server.shutro.bootstrap({ reason: 'test' }, (env) =>
    installTemplates(env as never, erp.host.server.registry.loaded.modules),
  );
  await make('website.site', 'mona', { name: 'Padma Traders', key: 'padma' });
  opening = await make('hiring.opening', 'mona', {
    name: 'Accountant <senior>',
    description: 'Keeps the books.\nIn Dhaka.',
    published: true,
    location: 'Dhaka',
    headcount: 5,
  });
}, 300_000);

afterAll(async () => {
  await closeDocuments();
  await erp?.close();
});

test('the careers page and the form of an opening, in English and Bangla', async () => {
  const list = await visit('GET', `${CAREERS}/page`);
  expect(list.statusCode).toBe(200);
  expect(list.headers['content-type']).toContain('text/html');
  expect(list.headers['content-security-policy']).toContain("script-src 'none'");
  expect(list.body).toContain('Work with us');
  // What people typed is text, never markup.
  expect(list.body).toContain('Accountant &#60;senior&#62;');
  expect(list.body).not.toContain('<senior>');
  const page = await visit('GET', `${CAREERS}/${opening}/page?lang=bn`);
  expect(page.statusCode).toBe(200);
  expect(page.body).toContain('<html lang="bn">');
  expect(page.body).toContain('আবেদন পাঠান');
  expect(page.body).toContain(`data-post="${CAREERS}/${opening}/apply"`);
  expect((await visit('GET', `${CAREERS}/999999/page`)).statusCode).toBe(404);
});

test('a candidate follows their application: the words for them, their interviews, nothing internal', async () => {
  const rina = await applies('Rina Akter', 'bn');
  expect(rina.page).toMatch(/^\/api\/v1\/public\/applications\/[\w-]{32}\/page\?lang=bn$/);
  let page = await visit('GET', `${rina.base}/page?lang=en`);
  expect(page.statusCode).toBe(200);
  expect(page.headers['cache-control']).toBe('no-store');
  expect(page.headers['x-robots-tag']).toContain('noindex');
  expect(page.body).toContain('We are looking at your application.');
  expect(page.body).not.toContain('Our offer to you');
  expect((await visit('GET', rina.page)).body).toContain('আমরা আপনার আবেদনটি দেখছি।');

  // The stage in words for candidates; an interview booked; internal notes.
  const [stage] = (
    await call('GET', `/api/v1/models/hiring.stage?filter=${filter({ sequence: 3 })}`, 'mona')
  ).json.items as Json[];
  for (const [url, body] of [
    [`/api/v1/models/hiring.stage/${stage.id}`, { candidateText: 'We would like to meet you.' }],
    [`${A}/${rina.id}`, { stage: stage.id, notes: 'Asks for too much' }],
  ] as const)
    expect((await call('PATCH', url, 'mona', body)).status).toBe(200);
  const start = new Date(Date.now() + 3 * 86_400_000);
  const event = (offset: number, values: Record<string, unknown>) =>
    make('calendar.event', 'mona', {
      name: 'Interview: confidential title',
      start: new Date(start.getTime() + offset * 3_600_000).toISOString(),
      stop: new Date(start.getTime() + (offset + 1) * 3_600_000).toISOString(),
      applicant: rina.id,
      ...values,
    });
  await event(0, { location: 'Gulshan office', videoUrl: 'https://meet.example.com/rina' });
  const dropped = await event(2, { location: 'Cancelled place' });
  expect(
    (await call('POST', `/api/v1/models/calendar.event/${dropped}/transitions/cancel`, 'mona'))
      .status,
  ).toBe(200);
  await event(-24 * 5, { location: 'Past place' });
  page = await visit('GET', `${rina.base}/page?lang=en`);
  expect(page.body).toContain('We would like to meet you.');
  expect(page.body).toContain('Gulshan office');
  expect(page.body).toContain('https://meet.example.com/rina');
  expect(page.body).toContain(start.toISOString());
  for (const inside of ['Asks for too much', 'confidential', 'Cancelled place', 'Past place'])
    expect(page.body).not.toContain(inside);

  // The link is the hiring manager's to send, not an interviewer's: whoever has it can answer the offer.
  const mine = await call('GET', `${A}/${rina.id}?fields=name,candidateLink`, 'mona');
  expect(mine.json.candidateLink).toContain(rina.page);
  const theirs = await call('GET', `${A}/${rina.id}`, 'ivan');
  expect(theirs.status).toBe(200);
  expect(JSON.stringify(theirs.json)).not.toContain(rina.base.split('/').at(-1));
  expect((await call('PATCH', `${A}/${rina.id}`, 'mona', { followToken: 'x' })).status).toBe(403);
  // An applicant made by hand has a page too.
  const hand = await make('hiring.applicant', 'ivan', {
    name: 'By hand',
    email: 'hand@example.com',
    opening,
  });
  const link = (await call('GET', `${A}/${hand}?fields=candidateLink`, 'mona')).json.candidateLink;
  expect((await visit('GET', new URL(link).pathname)).statusCode).toBe(200);
  // A wrong link opens nothing, and does nothing.
  const wrong = `/api/v1/public/applications/${'x'.repeat(32)}`;
  expect((await visit('GET', `${wrong}/page`)).statusCode).toBe(404);
  expect((await visit('GET', `${wrong}/offer.pdf`)).statusCode).toBe(404);
  expect((await visit('POST', `${wrong}/accept`, { name: 'Anyone' })).statusCode).toBe(404);
});

test('the offer read, downloaded and accepted on the page, once', async () => {
  const c = await applies('Tarek Hasan');
  expect((await visit('POST', `${c.base}/accept`, { name: 'Tarek' })).statusCode).toBe(409);
  // A draft is not the candidate's to see.
  const id = await make('hiring.offer', 'mona', {
    applicant: c.id,
    salary: '1285000.50',
    joiningDate: day(40),
    validUntil: day(10),
    terms: 'Three months of probation.',
  });
  expect((await visit('GET', c.page)).body).not.toContain('1,285,000.50');
  expect((await visit('GET', `${c.base}/offer.pdf`)).statusCode).toBe(404);
  expect((await call('POST', `${O}/${id}/transitions/offer`, 'mona')).status).toBe(200);
  const page = (await visit('GET', c.page)).body;
  expect(page).toContain('BDT 1,285,000.50');
  expect(page).toContain('Three months of probation.');
  const pdf = await visit('GET', `${c.base}/offer.pdf`);
  expect(pdf.statusCode, pdf.body.slice(0, 400)).toBe(200);
  expect(pdf.rawPayload.subarray(0, 4).toString()).toBe('%PDF');

  expect((await visit('POST', `${c.base}/accept`, { name: ' ' })).statusCode).toBe(422);
  const twice = await Promise.all([
    visit('POST', `${c.base}/accept`, { name: 'Tarek Hasan' }),
    visit('POST', `${c.base}/accept`, { name: 'Tarek Hasan' }),
  ]);
  expect(twice.map((r) => r.statusCode).sort()).toEqual([200, 409]);
  expect((await call('GET', `${O}/${id}?fields=state`, 'mona')).json.state).toBe('accepted');
  expect((await visit('GET', c.page)).body).toContain('You accepted this offer.');
  // On the offer's thread in their name — interviewers read no offer —, followed by the hiring manager, audited.
  expect(await thread('hiring.offer', id)).toEqual([
    [
      'Tarek Hasan',
      'tarek.hasan@example.com',
      'Offer accepted on the candidate’s page, signed as “Tarek Hasan”.',
    ],
  ]);
  expect(await thread('hiring.applicant', c.id)).toEqual([]);
  const followers = await erp.host.server.driver.query<{ login: string }>({
    text: `SELECT u.login FROM mail_follower f JOIN res_users u ON u.id = f.user_id
            WHERE f.res_model = 'hiring.offer' AND f.res_id = $1`,
    params: [id],
  });
  expect(followers.map((f) => f.login)).toEqual(['mona']);
  const audits = await erp.host.server.driver.query<{ summary: string; details: Json }>({
    text: `SELECT summary, details FROM audit_event WHERE kind = 'hiring.candidate' AND target_id = $1`,
    params: [id],
  });
  expect(audits).toHaveLength(1);
  expect(audits[0]?.details).toMatchObject({ action: 'accept', signed: 'Tarek Hasan' });
  expect(audits[0]?.details.documentHash).toMatch(/^[0-9a-f]{64}$/);
  // Accepted, it is not withdrawn from alone; hired, the page says so.
  expect((await visit('POST', `${c.base}/withdraw`, {})).statusCode).toBe(409);
  expect((await call('POST', `/api/v1/hiring/applicants/${c.id}/hire`, 'mona')).status).toBe(200);
  expect((await visit('GET', c.page)).body).toContain('You are hired. Welcome!');
});

test('an offer declined with its reason, one lapsed, and an application withdrawn with its offer', async () => {
  const a = await applies('Mina Das');
  const first = await offered(a.id);
  expect((await visit('POST', `${a.base}/decline`, {})).statusCode).toBe(422);
  expect((await visit('POST', `${a.base}/decline`, { reason: 'Too far' })).statusCode).toBe(200);
  const one = (await call('GET', `${O}/${first}?fields=state,declineReason`, 'mona')).json;
  expect([one.state, one.declineReason]).toEqual(['declined', 'Too far']);
  expect((await visit('GET', a.page)).body).toContain('You declined this offer.');
  // A new one, whose last day passes.
  const second = await offered(a.id);
  await erp.host.server.driver.query({
    text: 'UPDATE hiring_offer SET valid_until = current_date - 2 WHERE id = $1',
    params: [second],
  });
  expect((await visit('GET', a.page)).body).toContain('The time to answer this offer has passed.');
  expect((await visit('POST', `${a.base}/accept`, { name: 'Mina Das' })).statusCode).toBe(409);

  const b = await applies('Joy Roy');
  const offer = await offered(b.id);
  // A message: on the application, in their name; a mention stays text.
  expect((await visit('POST', `${b.base}/message`, { text: '' })).statusCode).toBe(422);
  expect(
    (await visit('POST', `${b.base}/message`, { text: 'May I start later? @[Mona](user:1)' }))
      .statusCode,
  ).toBe(200);
  expect(await thread('hiring.applicant', b.id)).toEqual([
    ['Joy Roy', 'joy.roy@example.com', 'May I start later? @ [Mona](user:1)'],
  ]);
  expect((await visit('POST', `${b.base}/withdraw`, { reason: 'Found work' })).statusCode).toBe(
    200,
  );
  const left = (await call('GET', `${A}/${b.id}?fields=refused,refuseReason,status`, 'mona')).json;
  expect([left.refused, left.refuseReason, left.status]).toEqual([
    true,
    'Withdrawn by the candidate: Found work',
    'refused',
  ]);
  expect((await call('GET', `${O}/${offer}?fields=state`, 'mona')).json.state).toBe('declined');
  const page = (await visit('GET', b.page)).body;
  expect(page).toContain('This application is closed.');
  expect(page).not.toContain('Withdraw my application');
  expect((await visit('POST', `${b.base}/withdraw`, {})).statusCode).toBe(409);

  // Refused by the company while an offer is out: closed, the reason never told, the offer not answered.
  const d = await applies('Nila Sen');
  await offered(d.id);
  expect(
    (await call('PATCH', `${A}/${d.id}`, 'mona', { refused: true, refuseReason: 'Bad references' }))
      .status,
  ).toBe(200);
  const closed = (await visit('GET', d.page)).body;
  expect(closed).toContain('This application is closed.');
  expect(closed).not.toContain('Bad references');
  expect(closed).not.toContain('85,000.00');
  expect((await visit('POST', `${d.base}/accept`, { name: 'Nila Sen' })).statusCode).toBe(409);
});

test('each email carries the link to the candidate’s page, in the language they applied in', async () => {
  const [worker] = careersWorkers({ shutro: erp.host.server.shutro }, mailer);
  await worker?.drain();
  await worker?.drain();
  const to = (email: string) => mailer.sent.filter((m) => m.to === email);
  expect(to('rina.akter@example.com')).toHaveLength(1);
  expect(to('rina.akter@example.com')[0]?.subject).toContain('আপনার আবেদন পেয়েছি');
  expect(to('rina.akter@example.com')[0]?.html).toContain('page?lang=bn');
  // One made by hand did not apply on the page: nothing was promised, nothing is sent.
  expect(to('hand@example.com')).toHaveLength(0);
});
