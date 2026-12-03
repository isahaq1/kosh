/**
 * Referrals (RFC 0041 item 6, part 2) on real PostgreSQL through the HTTP API: a referred applicant hired makes a
 * referral once, due at the end of the company's probation; before it nothing is paid; on its day the bonus is a
 * payroll input of the referrer (`REFERRAL`), once; a hire who left before makes it lapse with the reason; an
 * opening without a bonus, or an applicant nobody referred, makes none; who reads.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { addMonths, hrReferral, hrReferralWorker } from '../src/index.js';

let erp: TestInstallation;
let drain: () => Promise<number>;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const make = async (model: string, as: string, values: Record<string, unknown>) => {
  const made = await call('POST', `/api/v1/models/${model}`, as, values);
  expect(made.status, `${model}: ${JSON.stringify(made.json)}`).toBe(201);
  return made.json.id as number;
};
const ids: Record<string, number> = {};
const referrals = () =>
  sql<{
    id: number;
    state: string;
    due: string;
    bonus: string;
    reason: string | null;
    referrer: number;
  }>(
    'SELECT id, state, due_date::text AS due, bonus::text, reason, referrer_id AS referrer FROM hr_referral ORDER BY id',
  );
const inputs = () =>
  sql<{ employee: number; code: string; amount: string }>(
    'SELECT employee_id AS employee, code, amount::text FROM payroll_input ORDER BY id',
  );
/** An applicant for `opening`, referred by `referrer` (or nobody), hired. Returns the employee made. */
const hire = async (name: string, opening: number | undefined, referrer: number | null) => {
  const applicant = await make('hiring.applicant', 'hana', {
    name,
    email: `${name.split(' ')[0]?.toLowerCase()}@example.com`,
    opening,
    ...(referrer === null ? {} : { referredBy: referrer }),
  });
  const hired = await call('POST', `/api/v1/hiring/applicants/${applicant}/hire`, 'hana');
  expect(hired.status, JSON.stringify(hired.json)).toBe(200);
  await drain();
  return hired.json.employee as number;
};
const today = new Date().toISOString().slice(0, 10);

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [hrReferral],
    users: {
      hana: ['hr.manager', 'hiring.manager', 'payroll.officer'],
      rafi: ['hr.user'],
      mona: ['hr.user'],
    },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const worker = hrReferralWorker({ shutro: erp.host.server.shutro });
  drain = async () => (await worker.drain()) + (await worker.drain());
  const user = async (login: string) =>
    Number(
      (await sql<{ id: number }>('SELECT id FROM res_users WHERE login = $1', [login]))[0]?.id,
    );
  ids['rafiE'] = await make('hr.employee', 'hana', {
    name: 'Rafi Ahmed',
    user: await user('rafi'),
  });
  ids['monaE'] = await make('hr.employee', 'hana', {
    name: 'Mona Karim',
    user: await user('mona'),
  });
  ids['bonus'] = await make('hiring.opening', 'hana', {
    name: 'Sales executive',
    headcount: 5,
    referralBonus: '10000',
  });
  ids['plain'] = await make('hiring.opening', 'hana', { name: 'Driver', headcount: 2 });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('months are added on the same day, or the month’s last', () => {
  expect(addMonths('2027-01-15', 3)).toBe('2027-04-15');
  expect(addMonths('2027-11-30', 3)).toBe('2028-02-29');
  expect(addMonths('2027-01-31', 1)).toBe('2027-02-28');
});

test('a referred applicant hired makes a referral, once, due at the end of the probation', async () => {
  ids['sabrina'] = await hire('Sabrina Haque', ids['bonus'], ids['rafiE'] ?? null);
  const [r, ...more] = await referrals();
  expect(more).toEqual([]);
  expect(r).toMatchObject({ state: 'waiting', due: addMonths(today, 3), referrer: ids['rafiE'] });
  expect(Number(r?.bonus)).toBe(10000);
  // Drained again: once.
  await drain();
  expect(await referrals()).toHaveLength(1);
  // Nobody referred, or no bonus: none.
  await hire('Tanvir Hasan', ids['bonus'], null);
  await hire('Joy Das', ids['plain'], ids['monaE'] ?? null);
  expect(await referrals()).toHaveLength(1);
});

test('before its day nothing is paid; on its day the bonus is a payroll input of the referrer, once', async () => {
  const before = await call('POST', '/api/v1/referrals/settle', 'hana', { date: today });
  expect(before.json).toEqual({ paid: [], lapsed: [] });
  expect(await inputs()).toEqual([]);
  const due = addMonths(today, 3);
  const settled = await call('POST', '/api/v1/referrals/settle', 'hana', { date: due });
  expect(settled.status, JSON.stringify(settled.json)).toBe(200);
  expect(settled.json.paid).toHaveLength(1);
  expect((await inputs()).map((i) => [Number(i.employee), i.code, Number(i.amount)])).toEqual([
    [ids['rafiE'], 'REFERRAL', 10000],
  ]);
  expect((await referrals())[0]?.state).toBe('paid');
  // Asked again: nothing more.
  expect((await call('POST', '/api/v1/referrals/settle', 'hana', { date: due })).json.paid).toEqual(
    [],
  );
  expect(await inputs()).toHaveLength(1);
});

test('a hire who left before the end of the probation: the referral lapses and says why', async () => {
  const left = await hire('Nadia Akter', ids['bonus'], ids['monaE'] ?? null);
  expect(
    (await call('PATCH', `/api/v1/models/hr.employee/${left}`, 'hana', { active: false })).status,
  ).toBe(200);
  const settled = await call('POST', '/api/v1/referrals/settle', 'hana', {
    date: addMonths(today, 4),
  });
  expect(settled.json.lapsed).toHaveLength(1);
  const lapsed = (await referrals()).find((r) => r.referrer === ids['monaE']);
  expect(lapsed?.state).toBe('lapsed');
  expect(lapsed?.reason).toContain('Nadia Akter left before the end of the probation');
  expect(await inputs()).toHaveLength(1);
});

test('who may: a referrer reads their own; nobody writes a referral; HR managers settle', async () => {
  const read = async (login: string) =>
    (
      (await call('GET', '/api/v1/models/hr.referral?fields=referrer', login)).json.items as Json[]
    ).map((r) => Number(r.referrer?.id ?? r.referrer));
  expect(await read('rafi')).toEqual([ids['rafiE']]);
  expect(await read('mona')).toEqual([ids['monaE']]);
  expect((await read('hana')).length).toBe(2);
  const [first] = await referrals();
  expect(
    (await call('PATCH', `/api/v1/models/hr.referral/${first?.id}`, 'hana', { state: 'waiting' }))
      .status,
  ).toBe(403);
  expect((await call('POST', '/api/v1/referrals/settle', 'rafi', {})).status).toBe(403);
  expect((await call('POST', '/api/v1/referrals/settle', 'hana', { date: 'soon' })).status).toBe(
    400,
  );
});
