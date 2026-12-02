/**
 * Mandatory training (RFC 0038 step 10, part 3b) on real PostgreSQL: activating an assignment enrols its people
 * with a due date; a person added later is enrolled when it is applied; overdue training is told once, in the
 * person's language; a lapsed certificate is enrolled again; and the training matrix says where everyone stands —
 * to Learning managers only, on screen and as a workbook.
 */
import { base } from '@kosh/server';
import type { Env } from '@kosh/server/orm';
import { TEST_PASSWORD, type TestInstallation, testInstallation } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  applyAssignments,
  elearning,
  lapseCertificates,
  tellPeople,
  trainingNotice,
} from '../src/index.js';

let erp: TestInstallation;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const system = <T>(fn: (su: never) => Promise<T>) =>
  erp.host.server.shutro.bootstrap({ reason: 'test', company: erp.company }, (env) =>
    fn(env as unknown as Env as never),
  );
const userId = async (login: string): Promise<number> =>
  Number((await sql<{ id: number }>('SELECT id FROM res_users WHERE login = $1', [login]))[0]?.id);
const today = new Date().toISOString().slice(0, 10);
const inDays = (days: number): string => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const L = '/api/v1/learning';
const A = '/api/v1/models/elearning.assignment';
const E = '/api/v1/models/elearning.enrolment';
let course = 0;
let lesson = 0;
let assignment = 0;
let rahim = 0;
let sumi = 0;
let tania = 0;

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [base, settings, elearning],
    users: {
      nafisa: ['elearning.manager'],
      rahim: ['elearning.user'],
      sumi: ['elearning.user'],
      tania: ['elearning.user'],
    },
  });
  rahim = await userId('rahim');
  sumi = await userId('sumi');
  tania = await userId('tania');
  const made = await call('POST', '/api/v1/models/elearning.course', 'nafisa', {
    name: 'Fire safety at work',
    validMonths: 12,
    lessons: { create: [{ name: 'When the alarm sounds', sequence: 1 }] },
  });
  course = made.json.id;
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a notice is in the person’s language', () => {
  expect(trainingNotice('overdue', 'en_US', 'Fire safety', '2026-12-01')).toBe(
    'Your mandatory training “Fire safety” was due on 2026-12-01. Open Learning › My learning to finish it.',
  );
  expect(trainingNotice('expiring', 'bn_BD', 'অগ্নি নিরাপত্তা', '2026-12-31')).toContain(
    'সনদের মেয়াদ 2026-12-31 পর্যন্ত',
  );
});

test('an assignment is the managers’; it is activated for a published course and at least one person', async () => {
  expect((await call('POST', A, 'rahim', { name: 'Mine', course })).status).toBe(403);
  expect((await call('GET', A, 'rahim')).status).toBe(403);
  const made = await call('POST', A, 'nafisa', {
    name: 'Fire safety for the warehouse',
    course,
    dueDays: 14,
    users: { set: [rahim, sumi] },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  assignment = made.json.id;
  // The course is still a draft.
  const early = await call('POST', `${A}/${assignment}/transitions/activate`, 'nafisa');
  expect(early.status).toBe(409);
  expect(JSON.stringify(early.json)).toContain('a published course and at least one person');
  await call('POST', `/api/v1/models/elearning.course/${course}/transitions/publish`, 'nafisa');
  // Nobody named.
  const empty = await call('POST', A, 'nafisa', { name: 'Nobody', course });
  expect((await call('POST', `${A}/${empty.json.id}/transitions/activate`, 'nafisa')).status).toBe(
    409,
  );
});

test('activating enrols its people at once, mandatory, with the due date; one enrolled already becomes mandatory', async () => {
  // Sumi enrolled by herself first.
  expect((await call('POST', `${L}/courses/${course}/enrol`, 'sumi', {})).status).toBe(201);
  const activated = await call('POST', `${A}/${assignment}/transitions/activate`, 'nafisa');
  expect(activated.status, JSON.stringify(activated.json)).toBe(200);
  for (const who of ['rahim', 'sumi']) {
    const [mine] = (await call('GET', E, who)).json.items;
    expect(mine, who).toMatchObject({ mandatory: true, dueDate: inDays(14), state: 'enrolled' });
  }
  expect((await call('GET', E, 'sumi')).json.items).toHaveLength(1); // not enrolled twice
  // The learner sees it on their course.
  const catalogue = await call('GET', `${L}/catalogue`, 'rahim');
  expect(catalogue.json.courses[0].enrolment).toMatchObject({
    mandatory: true,
    dueDate: inDays(14),
  });
  // Nobody moves their own due date.
  const [mine] = (await call('GET', E, 'rahim')).json.items;
  for (const who of ['rahim', 'nafisa'])
    expect(
      (await call('PATCH', `${E}/${mine.id}`, who, { dueDate: inDays(400) })).status,
      who,
    ).toBe(403);
});

test('a person added later is enrolled when the assignment is applied; only a manager applies it', async () => {
  expect(
    (await call('PATCH', `${A}/${assignment}`, 'nafisa', { users: { link: [tania] } })).status,
  ).toBe(200);
  expect((await call('GET', E, 'tania')).json.items).toEqual([]);
  expect((await call('POST', `${L}/assignments/${assignment}/apply`, 'rahim', {})).status).toBe(
    403,
  );
  const applied = await call('POST', `${L}/assignments/${assignment}/apply`, 'nafisa', {});
  expect(applied.status, JSON.stringify(applied.json)).toBe(200);
  expect(applied.json).toEqual({ enrolled: 1 });
  expect((await call('GET', E, 'tania')).json.items[0]).toMatchObject({
    mandatory: true,
    dueDate: inDays(14),
  });
  // Applied again: nothing more.
  expect((await call('POST', `${L}/assignments/${assignment}/apply`, 'nafisa', {})).json).toEqual({
    enrolled: 0,
  });
});

test('the matrix says where everyone stands: to managers, on screen and as a workbook', async () => {
  expect((await call('GET', `${L}/matrix`, 'rahim')).status).toBe(403);
  // Rahim completes; Sumi is past her date.
  const view = await call('GET', `${L}/courses/${course}`, 'rahim');
  lesson = view.json.lessons[0].id;
  expect((await call('POST', `${L}/lessons/${lesson}/done`, 'rahim', {})).json.state).toBe(
    'completed',
  );
  await sql('UPDATE elearning_enrolment SET due_date = $1 WHERE user_id = $2', [inDays(-3), sumi]);
  const matrix = await call('GET', `${L}/matrix`, 'nafisa');
  expect(matrix.status, JSON.stringify(matrix.json)).toBe(200);
  expect(matrix.json.courses).toEqual([{ id: course, name: 'Fire safety at work' }]);
  const cell = (login: string) =>
    matrix.json.people.find((p: Json) => p.name === login)?.cells[course];
  expect(cell('rahim')).toMatchObject({ status: 'valid', progress: 100 });
  expect(cell('rahim').date).toMatch(/^\d{4}-\d{2}-\d{2}$/); // valid until
  expect(cell('sumi')).toEqual({ status: 'overdue', date: inDays(-3), progress: 0 });
  expect(cell('tania')).toEqual({ status: 'due', date: inDays(14), progress: 0 });
  expect(matrix.json.totals).toEqual({ valid: 1, due: 1, overdue: 1, lapsed: 0, missing: 0 });
  // The manager, who is not asked to take it, is not in it.
  expect(matrix.json.people.map((p: Json) => p.name).sort()).toEqual(['rahim', 'sumi', 'tania']);

  // As a workbook.
  const signedIn = await erp.host.server.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { login: 'nafisa', password: TEST_PASSWORD },
  });
  const sheet = await erp.host.server.app.inject({
    method: 'GET',
    url: `${L}/matrix?format=xlsx`,
    headers: { authorization: `Bearer ${(signedIn.json() as { token: string }).token}` },
  });
  expect(sheet.statusCode).toBe(200);
  expect(String(sheet.headers['content-type'])).toContain('spreadsheetml');
  expect(sheet.rawPayload.subarray(0, 2).toString()).toBe('PK'); // a zip: an .xlsx
});

test('overdue training is told once, with its event; a certificate about to lapse is told once', async () => {
  const told = await system((su) => tellPeople(su));
  expect(told).toEqual({ overdue: 1, expiring: 0 });
  expect(await system((su) => tellPeople(su))).toEqual({ overdue: 0, expiring: 0 });
  expect(
    await sql("SELECT 1 FROM shutro_outbox WHERE topic = 'elearning.training.overdue'"),
  ).toHaveLength(1);
  const notices = await sql<{ payload: { users: number[]; text: string } }>(
    "SELECT payload FROM shutro_outbox WHERE topic = 'automation.notify' ORDER BY id",
  );
  expect(notices).toHaveLength(1);
  expect(notices[0]?.payload).toMatchObject({ users: [sumi] });
  expect(notices[0]?.payload.text).toContain('“Fire safety at work” was due on');
  // Rahim's certificate, twenty days from its end.
  await sql(
    "UPDATE elearning_enrolment SET valid_until = $1 WHERE user_id = $2 AND state = 'completed'",
    [inDays(20), rahim],
  );
  expect(await system((su) => tellPeople(su))).toEqual({ overdue: 0, expiring: 1 });
  expect(await system((su) => tellPeople(su))).toEqual({ overdue: 0, expiring: 0 });
});

test('a lapsed certificate shows as lapsed, and the person is enrolled again with a new due date', async () => {
  await sql(
    "UPDATE elearning_enrolment SET valid_until = $1 WHERE user_id = $2 AND state = 'completed'",
    [inDays(-1), rahim],
  );
  // Before the job: lapsed by its date.
  let matrix = await call('GET', `${L}/matrix`, 'nafisa');
  expect(matrix.json.people.find((p: Json) => p.name === 'rahim').cells[course]).toMatchObject({
    status: 'lapsed',
    date: inDays(-1),
  });
  expect(await system((su) => lapseCertificates(su))).toBe(1);
  // Enrolled again by the assignment.
  expect(await system((su) => applyAssignments(su))).toBe(1);
  const all = (await call('GET', E, 'rahim')).json.items as Json[];
  expect(all).toHaveLength(2);
  expect(all.find((e) => e.current)).toMatchObject({
    state: 'enrolled',
    mandatory: true,
    dueDate: inDays(14),
  });
  matrix = await call('GET', `${L}/matrix`, 'nafisa');
  expect(matrix.json.people.find((p: Json) => p.name === 'rahim').cells[course]).toEqual({
    status: 'due',
    date: inDays(14),
    progress: 0,
  });
  // A closed assignment asks for nothing more.
  expect((await call('POST', `${A}/${assignment}/transitions/close`, 'nafisa')).status).toBe(200);
  expect((await call('GET', `${L}/matrix`, 'nafisa')).json.people).toEqual([]);
});
