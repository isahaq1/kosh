/**
 * Offers and email to candidates (RFC 0021, Hiring step 2) on real PostgreSQL: an offer kept by hiring managers
 * only, made once its dates hold, fixed once made, one at a time, declined with a reason, refused once lapsed;
 * Hire waits for an answer and takes an accepted offer's joining date and salary into the contract it drafts;
 * candidates written to from their application and sent their offer letter, without being contacts.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hr } from '@kosh/hr';
import { createMemoryMailer, mailModule } from '@kosh/mail';
import { reporting } from '@kosh/reporting';
import {
  type AppHost,
  applyApps,
  base,
  createAppHost,
  installBase,
  installDefaults,
  prepareApps,
  recordInstalledApps,
} from '@kosh/server';
import { type Driver, orm, pg } from '@kosh/server/orm';
import { type TestDatabase, testDatabase } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { recruitment } from '../src/index.js';

const PASSWORD = 'correct horse battery';
const mailer = createMemoryMailer();
const mail = mailModule({ mailer, workers: true });
const catalogue = [base, mail, reporting, hr, recruitment];
const A = '/api/v1/models/hiring.applicant';
const O = '/api/v1/models/hiring.offer';

let container: TestDatabase;
let driver: Driver;
let dir: string;
let files: string;
let host: AppHost;
let company: number;
let opening: number;
const tokens = new Map<string, string>();

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
async function call(
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  as: string,
  payload?: unknown,
): Promise<{ status: number; json: Json }> {
  let token = tokens.get(as);
  if (token === undefined) {
    const login = await host.server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { login: as, password: PASSWORD },
    });
    token = (login.json() as { token: string }).token;
    tokens.set(as, token);
  }
  const res = await host.server.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return { status: res.statusCode, json: res.body === '' ? null : res.json() };
}
const expectStatus = (r: { status: number; json: Json }, status: number) =>
  expect(r.status, JSON.stringify(r.json)).toBe(status);
/** The local date `days` from today, as `YYYY-MM-DD`. */
const day = (days: number): string => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const step = (id: number, transition: string, as = 'dina') =>
  call('POST', `${O}/${id}/transitions/${transition}`, as);

beforeAll(async () => {
  container = await testDatabase();
  driver = pg.createDriver({
    url: container.getConnectionUri(),
    max: 4,
    parseNumeric: orm.toDecimal,
  });
  dir = await mkdtemp(join(tmpdir(), 'kosh-offers-'));
  files = await mkdtemp(join(tmpdir(), 'kosh-offers-files-'));
  process.env['KOSH_STORAGE_DIR'] = files;
  await recordInstalledApps(driver, [], [], 'test');
  await applyApps(
    await prepareApps({
      driver,
      catalogue,
      change: { install: ['mail', 'reporting', 'hr', 'recruitment'] },
      dir,
    }),
    { driver, dir, actor: 'test' },
  );
  host = await createAppHost({
    databaseUrl: container.getConnectionUri(),
    catalogue,
    migrationsDir: dir,
    logger: false,
    listen: false,
    auth: { secureCookies: false, cacheMs: 0, loginLimit: 0 },
    rateLimit: { max: 0, timeWindow: '1 minute' },
  });
  const auth = host.server.auth;
  if (auth === undefined) throw new Error('base is installed');
  ({ company } = await installBase(host.server.shutro, auth, {
    company: { name: 'Padma Traders', currency: 'BDT' },
    admin: { login: 'admin', name: 'Administrator', password: PASSWORD },
  }));
  await installDefaults(host.server.shutro, host.server.registry.loaded.modules, { company });
  for (const [login, groups] of [
    ['hana', ['hr.manager']],
    ['dina', ['hiring.manager', 'reporting.user']],
    ['rahim', ['hiring.user']],
  ] as const)
    await auth.createUser({
      login,
      name: login,
      password: PASSWORD,
      company,
      companies: [company],
      groups: [...groups],
    });
  opening = (
    await call('POST', '/api/v1/models/hiring.opening', 'dina', {
      name: 'Accountant',
      headcount: 2,
    })
  ).json.id;
}, 240_000);

afterAll(async () => {
  await host?.close();
  await driver?.end();
  await container?.stop();
  delete process.env['KOSH_STORAGE_DIR'];
  await rm(dir, { recursive: true, force: true });
  await rm(files, { recursive: true, force: true });
});

test('an offer: for hiring managers, made once its dates hold, fixed once made, one at a time; Hire takes it', async () => {
  const tania = (
    await call('POST', A, 'rahim', { name: 'Tania', email: 'tania@example.test', opening })
  ).json.id as number;
  const terms = {
    applicant: tania,
    salary: '65000',
    joiningDate: day(30),
    validUntil: day(10),
    terms: 'Six months of probation.',
  };
  // Interviewers neither make offers nor see them, nor get the button.
  expect((await call('POST', O, 'rahim', terms)).status).toBe(403);
  const asInterviewer = await call('GET', '/api/v1/views/hiring.applicant.form', 'rahim');
  expect(JSON.stringify(asInterviewer.json.view.header)).not.toContain('make_offer');
  expect(JSON.stringify(asInterviewer.json.view.sheet)).not.toContain('applicant_offers');
  const asManager = await call('GET', '/api/v1/views/hiring.applicant.form', 'dina');
  expect(JSON.stringify(asManager.json.view.header)).toContain('make_offer');
  expect(JSON.stringify(asManager.json.view.sheet)).toContain('applicant_offers');
  // The overview counts offers for those who read them.
  const ids = async (as: string) =>
    ((await call('GET', '/api/v1/reports/overview?app=hiring', as)).json.cards as Json[]).map(
      (c) => c.id,
    );
  expect(await ids('rahim')).not.toContain('offers_out');
  expect(await ids('dina')).toContain('offers_out');

  // Dates in order; then the offer, numbered, addressed to the candidate.
  expect((await call('POST', O, 'dina', { ...terms, validUntil: day(40) })).status).toBe(422);
  const made = await call('POST', O, 'dina', terms);
  expectStatus(made, 201);
  const offer = made.json.id as number;
  const read = (await call('GET', `${O}/${offer}`, 'dina')).json;
  expect(read).toMatchObject({ candidate: 'Tania', email: 'tania@example.test', state: 'draft' });
  expect(read.name).toMatch(/^OFFER\/\d{4}\/\d{4}$/);
  // One at a time.
  expect((await call('POST', O, 'dina', terms)).status).toBe(422);
  // Hire waits for the answer.
  const early = await call('POST', `/api/v1/hiring/applicants/${tania}/hire`, 'dina');
  expect(early.status).toBe(409);
  expect(early.json.type).toContain('offer-waiting');

  expectStatus(await step(offer, 'offer'), 200);
  // Fixed once made.
  expect((await call('PATCH', `${O}/${offer}`, 'dina', { salary: '70000' })).status).toBe(422);
  expectStatus(await step(offer, 'accept'), 200);

  const hired = await call('POST', `/api/v1/hiring/applicants/${tania}/hire`, 'dina');
  expectStatus(hired, 200);
  expect(hired.json.contract).toEqual(expect.any(Number));
  const employee = (
    await call('GET', `/api/v1/models/hr.employee/${hired.json.employee}?fields=hireDate`, 'hana')
  ).json;
  expect(employee.hireDate).toBe(terms.joiningDate);
  const contract = (
    await call(
      'GET',
      `/api/v1/models/hr.contract/${hired.json.contract}?fields=wage,dateStart,state,employee`,
      'hana',
    )
  ).json;
  expect(contract).toMatchObject({ dateStart: terms.joiningDate, state: 'draft' });
  expect(Number(contract.wage)).toBe(65000);

  // The offer's events, named.
  const events = await driver.query<{ topic: string }>({
    text: "SELECT topic FROM shutro_outbox WHERE topic LIKE 'hiring.offer.%' ORDER BY id",
    params: [],
  });
  expect(events.map((e) => e.topic)).toEqual(['hiring.offer.offered', 'hiring.offer.accepted']);
});

test('declined only with a reason, then a new offer; one lapsed is not accepted; none to a refused applicant', async () => {
  const kamal = (
    await call('POST', A, 'rahim', { name: 'Kamal', email: 'kamal@example.test', opening })
  ).json.id as number;
  const first = (
    await call('POST', O, 'dina', {
      applicant: kamal,
      salary: '50000',
      joiningDate: day(20),
      validUntil: day(5),
    })
  ).json.id as number;
  expectStatus(await step(first, 'offer'), 200);
  expect((await step(first, 'decline')).status).toBe(422); // no reason
  expectStatus(
    await call('PATCH', `${O}/${first}`, 'dina', { declineReason: 'Took another job' }),
    200,
  );
  expectStatus(await step(first, 'decline'), 200);

  // A second offer, made while it held and accepted only once the day passed: lapsed.
  const second = await call('POST', O, 'dina', {
    applicant: kamal,
    salary: '55000',
    joiningDate: day(20),
    validUntil: day(0),
  });
  expectStatus(second, 201);
  expectStatus(await step(second.json.id, 'offer'), 200);
  await host.server.shutro.bootstrap(
    { reason: 'test: the offer lapses', company },
    (env) => env.sql`UPDATE hiring_offer SET valid_until = ${day(-1)} WHERE id = ${second.json.id}`,
  );
  const late = await step(second.json.id, 'accept');
  expect(late.status).toBe(409);
  expect(JSON.stringify(late.json)).toContain('lapsed');
  expectStatus(await step(second.json.id, 'withdraw'), 200);

  // Refused applicants get none.
  expectStatus(
    await call('PATCH', `${A}/${kamal}`, 'dina', { refused: true, refuseReason: 'Declined' }),
    200,
  );
  const third = (
    await call('POST', O, 'dina', {
      applicant: kamal,
      salary: '55000',
      joiningDate: day(20),
      validUntil: day(5),
    })
  ).json.id as number;
  expect((await step(third, 'offer')).status).toBe(409);
});

test('candidates written to from their application and sent their offer letter, without being contacts', async () => {
  const sendable = await call('GET', '/api/v1/mail/sendable', 'dina');
  expect(sendable.json.models).toEqual(
    expect.arrayContaining(['hiring.applicant', 'hiring.offer']),
  );
  const rina = (
    await call('POST', A, 'dina', { name: 'Rina', email: 'rina@example.test', opening })
  ).json.id as number;
  const composed = await call('GET', `/api/v1/mail/compose/hiring.applicant/${rina}`, 'dina');
  expectStatus(composed, 200);
  expect(composed.json).toMatchObject({
    to: [{ name: 'Rina', email: 'rina@example.test' }],
    subject: 'Padma Traders: your application for Accountant',
    attachment: null,
  });
  expectStatus(
    await call('POST', `/api/v1/mail/send/hiring.applicant/${rina}`, 'dina', {
      to: 'rina@example.test',
      subject: composed.json.subject,
      body: 'Could you come for an interview on Sunday at ten?',
    }),
    200,
  );

  // A draft offer is not sent; a made one goes with its letter.
  const offer = (
    await call('POST', O, 'dina', {
      applicant: rina,
      salary: '60000',
      joiningDate: day(30),
      validUntil: day(10),
    })
  ).json.id as number;
  expect((await call('GET', `/api/v1/mail/compose/hiring.offer/${offer}`, 'dina')).status).toBe(
    409,
  );
  expectStatus(await step(offer, 'offer'), 200);
  const letter = await call('GET', `/api/v1/mail/compose/hiring.offer/${offer}`, 'dina');
  expectStatus(letter, 200);
  expect(letter.json.to).toEqual([{ name: 'Rina', email: 'rina@example.test' }]);
  expect(letter.json.attachment).toMatch(/^OFFER-\d{4}-\d{4}\.pdf$/);
  expect(letter.json.body).toContain('Dear Rina');
  expectStatus(
    await call('POST', `/api/v1/mail/send/hiring.offer/${offer}`, 'dina', {
      to: 'rina@example.test',
      subject: letter.json.subject,
      body: letter.json.body,
    }),
    200,
  );

  const deadline = Date.now() + 20_000;
  while (mailer.sent.length < 2 && Date.now() < deadline)
    await new Promise((r) => setTimeout(r, 200));
  expect(mailer.sent.map((m) => m.to)).toEqual(['rina@example.test', 'rina@example.test']);
  expect(mailer.sent[0]?.text).toContain('interview on Sunday');
  expect(mailer.sent[1]?.attachments?.[0]?.filename).toBe(letter.json.attachment);
  expect(
    Buffer.from(mailer.sent[1]?.attachments?.[0]?.content ?? [])
      .subarray(0, 4)
      .toString(),
  ).toBe('%PDF');
}, 60_000);
