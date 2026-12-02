/**
 * Certificates (RFC 0038 step 10, part 3) on real PostgreSQL: a completed course gives a numbered certificate,
 * valid for the course's months, sealed and signed; anyone holding it checks it without a sign-in — what it says
 * comes from its seal, so a renamed course does not rewrite it and a changed one is said to be changed —; when
 * its validity has run out it lapses, once, by nobody's hand, and the course can be taken again.
 */
import { base } from '@kosh/server';
import type { Env } from '@kosh/server/orm';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { addMonths, elearning, lapseCertificates } from '../src/index.js';

let erp: TestInstallation;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
/** A visitor: no session at all. */
const visit = async (url: string, headers: Record<string, string> = {}) => {
  const res = await erp.host.server.app.inject({ method: 'GET', url, headers });
  const type = String(res.headers['content-type'] ?? '');
  return {
    status: res.statusCode,
    text: res.body,
    json: (type.includes('json') ? res.json() : null) as Json,
  };
};
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const lapse = () =>
  erp.host.server.shutro.bootstrap({ reason: 'test', company: erp.company }, (env) =>
    lapseCertificates(env as unknown as Env as never),
  );

const L = '/api/v1/learning';
const E = '/api/v1/models/elearning.enrolment';
let course = 0;
let lesson = 0;
let key = '';

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  process.env['KOSH_SIGNING_KEY'] = 'test-signing-key-for-learning-certificates';
  process.env['KOSH_API_URL'] = 'https://erp.example';
  erp = await testInstallation({
    modules: [base, settings, elearning],
    users: { nafisa: ['elearning.manager'], rahim: ['elearning.user'], sumi: ['elearning.user'] },
  });
  const made = await call('POST', '/api/v1/models/elearning.course', 'nafisa', {
    name: 'Fire safety at work',
    validMonths: 12,
    lessons: { create: [{ name: 'When the alarm sounds', sequence: 1 }] },
  });
  course = made.json.id;
  await call('POST', `/api/v1/models/elearning.course/${course}/transitions/publish`, 'nafisa');
}, 300_000);

afterAll(async () => {
  await erp?.close();
  delete process.env['KOSH_SIGNING_KEY'];
  delete process.env['KOSH_API_URL'];
});

test('months are added on the same day, or the month’s last', () => {
  expect(addMonths('2026-01-15', 12)).toBe('2027-01-15');
  expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
  expect(addMonths('2024-02-29', 12)).toBe('2025-02-28');
  expect(addMonths('2026-11-30', 3)).toBe('2027-02-28');
});

test('a completed course gives a numbered certificate, valid for the course’s months, sealed and signed', async () => {
  expect((await call('POST', `${L}/courses/${course}/enrol`, 'rahim', {})).status).toBe(201);
  const view = await call('GET', `${L}/courses/${course}`, 'rahim');
  lesson = view.json.lessons[0].id;
  // Not completed yet: no certificate.
  expect((await call('GET', E, 'rahim')).json.items[0].certificate ?? null).toBeNull();
  expect((await call('POST', `${L}/lessons/${lesson}/done`, 'rahim', {})).json.state).toBe(
    'completed',
  );
  const [mine] = (await call('GET', E, 'rahim')).json.items;
  expect(mine.certificate).toMatch(/^CERT\/\d{4}\/00001$/);
  const completedOn = String(mine.completedAt).slice(0, 10);
  expect(mine.validUntil).toBe(addMonths(completedOn, 12));
  expect(mine.verifyUrl).toMatch(
    /^https:\/\/erp\.example\/api\/v1\/public\/learning\/certificates\/[0-9a-f]{48}\/page$/,
  );
  expect(mine.seal).toMatch(/^[0-9a-f]{64}$/);
  expect(mine.signature).toMatch(/^[0-9a-f]{64}$/);
  key = /certificates\/([0-9a-f]{48})\/page$/.exec(mine.verifyUrl)?.[1] ?? '';
  // Nobody writes a certificate, not even a manager.
  for (const who of ['rahim', 'nafisa'])
    expect(
      (await call('PATCH', `${E}/${mine.id}`, who, { validUntil: '2099-01-01' })).status,
      who,
    ).toBe(403);
});

test('anyone holding it checks it without a sign-in; an unknown address says so', async () => {
  const checked = await visit(`/api/v1/public/learning/certificates/${key}`);
  expect(checked.status, checked.text).toBe(200);
  expect(checked.json).toMatchObject({
    person: 'rahim',
    course: 'Fire safety at work',
    status: 'valid',
    intact: true,
    signed: true,
  });
  expect(checked.json.certificate).toMatch(/^CERT\//);
  const page = await visit(`/api/v1/public/learning/certificates/${key}/page`);
  expect(page.status).toBe(200);
  expect(page.text).toContain('This certificate is genuine and valid.');
  expect(page.text).toContain('Fire safety at work');
  expect(page.text).not.toContain('<script');
  const bangla = await visit(`/api/v1/public/learning/certificates/${key}/page?lang=bn`);
  expect(bangla.text).toContain('এই সনদটি আসল এবং বৈধ।');
  // A wrong key, a malformed one: nothing is told.
  const wrong = `${key.slice(0, 47)}${key.endsWith('0') ? '1' : '0'}`;
  expect((await visit(`/api/v1/public/learning/certificates/${wrong}`)).status).toBe(404);
  const none = await visit(`/api/v1/public/learning/certificates/nonsense/page`);
  expect(none.status).toBe(404);
  expect(none.text).toContain('No certificate has this address.');
});

test('it says what was sealed: a renamed course does not rewrite it, a changed one is said to be changed', async () => {
  expect(
    (
      await call('PATCH', `/api/v1/models/elearning.course/${course}`, 'nafisa', {
        name: 'Fire safety (2027 edition)',
      })
    ).status,
  ).toBe(200);
  expect((await visit(`/api/v1/public/learning/certificates/${key}`)).json).toMatchObject({
    course: 'Fire safety at work',
    intact: true,
    signed: true,
  });
  // Someone with the database changes what it says: the seal no longer fits, nor the signature.
  const [{ sealed } = { sealed: '' }] = await sql<{ sealed: string }>(
    'SELECT sealed FROM elearning_enrolment WHERE certificate_key = $1',
    [key],
  );
  await sql('UPDATE elearning_enrolment SET sealed = $1 WHERE certificate_key = $2', [
    String(sealed).replace('rahim', 'someone else'),
    key,
  ]);
  const forged = await visit(`/api/v1/public/learning/certificates/${key}`);
  expect(forged.json).toMatchObject({ person: 'someone else', intact: false, signed: false });
  expect((await visit(`/api/v1/public/learning/certificates/${key}/page`)).text).toContain(
    'was changed after it was issued',
  );
  await sql('UPDATE elearning_enrolment SET sealed = $1 WHERE certificate_key = $2', [sealed, key]);
  expect((await visit(`/api/v1/public/learning/certificates/${key}`)).json.intact).toBe(true);
});

test('its validity run out, it lapses once, by nobody’s hand; the course is taken again with a new certificate', async () => {
  const [{ id } = { id: 0 }] = await sql<{ id: number }>(
    'SELECT id FROM elearning_enrolment WHERE certificate_key = $1',
    [key],
  );
  // Not by hand.
  for (const who of ['rahim', 'nafisa']) {
    const forced = await call('POST', `${E}/${id}/transitions/lapse`, who);
    expect([403, 409], who).toContain(forced.status);
  }
  // Still valid: the job finds nothing.
  expect(await lapse()).toBe(0);
  // The date passes. Checked before the job ran, it is lapsed already: by its date.
  // (The seal says the date it was issued with, so the test moves the record and the seal together.)
  const [{ sealed } = { sealed: '' }] = await sql<{ sealed: string }>(
    'SELECT sealed FROM elearning_enrolment WHERE id = $1',
    [id],
  );
  const said = JSON.parse(String(sealed)) as { validUntil: string };
  await sql("UPDATE elearning_enrolment SET valid_until = DATE '2020-01-01' WHERE id = $1", [id]);
  expect(said.validUntil > '2026-01-01').toBe(true);
  expect(await lapse()).toBe(1);
  expect(await lapse()).toBe(0);
  const [row] = await sql<{ state: string; current: boolean }>(
    'SELECT state, current FROM elearning_enrolment WHERE id = $1',
    [id],
  );
  expect(row).toMatchObject({ state: 'lapsed', current: false });
  expect(
    await sql("SELECT 1 FROM shutro_outbox WHERE topic = 'elearning.certificate.lapsed'"),
  ).toHaveLength(1);
  expect((await visit(`/api/v1/public/learning/certificates/${key}`)).json.status).toBe('lapsed');
  expect((await visit(`/api/v1/public/learning/certificates/${key}/page`)).text).toContain(
    'has lapsed',
  );

  // The course again: not his any more in the catalogue, enrolled anew, completed, a new number.
  const catalogue = await call('GET', `${L}/catalogue`, 'rahim');
  expect(catalogue.json.courses[0].enrolment).toBeNull();
  expect((await call('POST', `${L}/courses/${course}/enrol`, 'rahim', {})).status).toBe(201);
  expect((await call('POST', `${L}/lessons/${lesson}/done`, 'rahim', {})).json.state).toBe(
    'completed',
  );
  const all = (await call('GET', E, 'rahim')).json.items as Json[];
  expect(all.map((e) => [e.state, e.current]).sort()).toEqual(
    [
      ['completed', true],
      ['lapsed', false],
    ].sort(),
  );
  const numbers = all.map((e) => e.certificate).sort();
  expect(numbers[0]).toMatch(/00001$/);
  expect(numbers[1]).toMatch(/00002$/);
});
