/**
 * Workforce on real PostgreSQL through the HTTP API (RFC 0021): the directory for every employee, personal details
 * and wages for HR managers only; a leave counts working days by the person's working calendar, holidays not charged, and the
 * server checks them; no overlaps; the year's balance is enforced; the line manager or HR decides, never the person
 * asking, and only waiting requests; one's own contract only; the demo data loads.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AppHost,
  applyApps,
  base,
  createAppHost,
  installBase,
  installDemo,
  prepareApps,
  recordInstalledApps,
} from '@kosh/server';
import { type Driver, orm, pg } from '@kosh/server/orm';
import { type TestDatabase, testDatabase } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { documentNotice, documentStatus, hr, workingDays } from '../src/index.js';

const PASSWORD = 'correct horse battery';
const catalogue = [base, settings, hr];
const L = '/api/v1/models/hr.leave';

let container: TestDatabase;
let driver: Driver;
let dir: string;
let host: AppHost;
let company: number;
const users: Record<string, number> = {};
const employees: Record<string, number> = {};
const types: Record<string, number> = {};
const tokens = new Map<string, string>();

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
async function call(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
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
const leave = (from: string, to: string, days: number, type = 'Casual leave') =>
  call('POST', L, 'rahim', {
    employee: employees['rahim'],
    type: types[type],
    dateFrom: from,
    dateTo: to,
    days,
  });

beforeAll(async () => {
  container = await testDatabase();
  driver = pg.createDriver({
    url: container.getConnectionUri(),
    max: 4,
    parseNumeric: orm.toDecimal,
  });
  dir = await mkdtemp(join(tmpdir(), 'kosh-hr-'));
  await recordInstalledApps(driver, [], [], 'test');
  await applyApps(
    await prepareApps({ driver, catalogue, change: { install: ['settings', 'hr'] }, dir }),
    {
      driver,
      dir,
      actor: 'test',
    },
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
  for (const [login, groups] of [
    ['hana', ['hr.manager']],
    ['dina', ['hr.user']],
    ['rahim', ['hr.user']],
    ['sumi', ['hr.user']],
    ['bob', ['base.user']],
  ] as const)
    users[login] = await auth.createUser({
      login,
      name: login,
      password: PASSWORD,
      company,
      companies: [company],
      groups: [...groups],
    });
  const E = '/api/v1/models/hr.employee';
  employees['dina'] = (
    await call('POST', E, 'hana', { name: 'Dina', user: users['dina'] })
  ).json.id;
  for (const who of ['rahim', 'sumi'])
    employees[who] = (
      await call('POST', E, 'hana', {
        name: who,
        user: users[who],
        manager: employees['dina'],
        birthday: '1990-05-01',
        nationalId: `NID-${who}`,
      })
    ).json.id;
  for (const t of (await call('GET', '/api/v1/models/hr.leave.type?fields=name', 'hana')).json
    .items as Json[])
    types[t.name] = t.id;
}, 240_000);

afterAll(async () => {
  await host?.close();
  await driver?.end();
  await container?.stop();
  await rm(dir, { recursive: true, force: true });
});

test('working days by the weekend', () => {
  // Sunday 1 to Saturday 7 November 2026.
  expect(workingDays('2026-11-01', '2026-11-07', [5, 6])).toBe(5);
  expect(workingDays('2026-11-01', '2026-11-07', [6, 0])).toBe(5);
  expect(workingDays('2026-11-06', '2026-11-07', [5, 6])).toBe(0);
});

test('the directory for everyone; personal details for HR managers only; a user is one employee', async () => {
  const seen = await call('GET', `/api/v1/models/hr.employee/${employees['rahim']}`, 'sumi');
  expect(seen.status).toBe(200);
  expect(JSON.stringify(seen.json)).not.toContain('NID-rahim');
  expect(
    JSON.stringify(
      (await call('GET', `/api/v1/models/hr.employee/${employees['rahim']}`, 'hana')).json,
    ),
  ).toContain('NID-rahim');
  expect(
    (
      await call('PATCH', `/api/v1/models/hr.employee/${employees['sumi']}`, 'sumi', {
        workPhone: '1',
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await call('POST', '/api/v1/models/hr.employee', 'hana', {
        name: 'Twin',
        user: users['rahim'],
      })
    ).status,
  ).toBe(422);
  expect((await call('GET', '/api/v1/models/hr.employee', 'bob')).status).toBe(403);
});

test('leave: working days checked, decided by the manager only, never by the person; no overlap; the balance', async () => {
  const onchange = await call('POST', `${L}/onchange`, 'rahim', {
    values: {
      employee: employees['rahim'],
      type: types['Casual leave'],
      dateFrom: '2026-11-01',
      dateTo: '2026-11-07',
    },
    changed: ['dateTo'],
  });
  expect(onchange.json.values.days).toBe(5);
  expect((await leave('2026-11-01', '2026-11-07', 7)).status).toBe(422); // the form cannot claim 7
  expect((await leave('2026-11-06', '2026-11-07', 0)).status).toBe(422); // a weekend only

  const made = await leave('2026-11-01', '2026-11-07', 5);
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const id = made.json.id as number;
  expect((await call('POST', `${L}/${id}/transitions/submit`, 'rahim')).status).toBe(200);
  // Not by himself, not by a colleague, through the route or the transition.
  const decide = (as: string, decision: string) =>
    call('POST', `/api/v1/workforce/leaves/${id}/decide`, as, { decision });
  expect((await decide('rahim', 'approve')).status).toBe(403);
  expect((await decide('sumi', 'approve')).status).toBe(403);
  expect((await call('POST', `${L}/${id}/transitions/approve`, 'rahim')).status).not.toBe(200);
  expect((await call('POST', `${L}/${id}/transitions/approve`, 'sumi')).status).not.toBe(200);
  // His manager sees it and approves it.
  expect((await call('GET', `${L}/${id}`, 'dina')).status).toBe(200);
  expect((await call('GET', `${L}/${id}`, 'sumi')).status).toBe(403);
  const approved = await decide('dina', 'approve');
  expect(approved.status, JSON.stringify(approved.json)).toBe(200);
  expect((await call('GET', `${L}/${id}?fields=state`, 'rahim')).json.state).toBe('approved');
  const [event] = await driver.query<{ actor: number }>({
    text: "SELECT actor_id AS actor FROM audit_event WHERE kind = 'hr.leave_approved' ORDER BY id DESC LIMIT 1",
    params: [],
  });
  expect(event?.actor).toBe(users['dina']); // decided by her, in the audit log
  expect((await decide('dina', 'refuse')).status).toBe(409);
  expect((await call('PATCH', `${L}/${id}`, 'rahim', { reason: 'changed' })).status).toBe(403); // no longer a draft

  expect((await leave('2026-11-05', '2026-11-08', 2)).status).toBe(422); // overlaps

  // 10 casual days a year: 5 taken, 6 more refused when submitted, 5 accepted.
  const more = await leave('2026-12-06', '2026-12-13', 6);
  expect(more.status, JSON.stringify(more.json)).toBe(201);
  const over = await call('POST', `${L}/${more.json.id}/transitions/submit`, 'rahim');
  expect(over.status).toBe(422);
  expect(JSON.stringify(over.json)).toContain('Not enough days');
  const balance = await call('GET', '/api/v1/workforce/balance?year=2026', 'rahim');
  expect(balance.status, JSON.stringify(balance.json)).toBe(200);
  expect(balance.json.types.find((t: Json) => t.name === 'Casual leave')).toMatchObject({
    allowed: 10,
    taken: 5,
    waiting: 0,
    left: 5,
  });
  expect(balance.json.types.find((t: Json) => t.name === 'Unpaid leave').left).toBeNull();
});

test('leave follows the working calendar: a person’s own week, holidays not charged; contracts; wages for HR', async () => {
  // HR sets a calendar with a Monday-to-Friday week and gives it to Sumi; someone who is not HR cannot.
  const week = (days: string[]) => ({
    create: days.map((weekday) => ({ weekday, fromTime: '09:00', toTime: '17:00' })),
  });
  const refused = await call('POST', '/api/v1/models/work.calendar', 'dina', {
    name: 'Mine',
    hours: week(['mon']),
  });
  expect(refused.status).toBe(403);
  const europe = await call('POST', '/api/v1/models/work.calendar', 'hana', {
    name: 'Europe desk',
    tz: 'Europe/London',
    hours: week(['mon', 'tue', 'wed', 'thu', 'fri']),
  });
  expect(europe.status, JSON.stringify(europe.json)).toBe(201);
  expect(
    (
      await call('PATCH', `/api/v1/models/hr.employee/${employees['sumi']}`, 'hana', {
        calendar: europe.json.id,
      })
    ).status,
  ).toBe(200);
  const days = async (who: string, dateFrom: string, dateTo: string) =>
    (
      await call('POST', `${L}/onchange`, who, {
        values: { employee: employees[who], type: types['Sick leave'], dateFrom, dateTo },
        changed: ['dateTo'],
      })
    ).json.values.days;
  // Friday 6 to Monday 9 November: two days for her, one (the Monday) on the company's Sunday-to-Thursday week.
  expect(await days('sumi', '2026-11-06', '2026-11-09')).toBe(2);
  expect(await days('rahim', '2026-11-06', '2026-11-09')).toBe(2); // Sunday and Monday

  // A holiday of the company is not charged to anyone's leave.
  expect(await days('rahim', '2026-11-22', '2026-11-26')).toBe(5);
  expect(
    (
      await call('POST', '/api/v1/models/work.holiday', 'hana', {
        name: 'Election day',
        dateFrom: '2026-11-24',
        dateTo: '2026-11-24',
      })
    ).status,
  ).toBe(201);
  expect(await days('rahim', '2026-11-22', '2026-11-26')).toBe(4);
  expect(await days('sumi', '2026-11-23', '2026-11-27')).toBe(4);
  // The server holds the form to it: five days are refused, four accepted.
  const claim = (n: number) =>
    call('POST', L, 'sumi', {
      employee: employees['sumi'],
      type: types['Sick leave'],
      dateFrom: '2026-11-23',
      dateTo: '2026-11-27',
      days: n,
    });
  expect((await claim(5)).status).toBe(422);
  expect((await claim(4)).status).toBe(201);

  const C = '/api/v1/models/hr.contract';
  const contract = await call('POST', C, 'hana', {
    name: 'CT-001',
    employee: employees['rahim'],
    dateStart: '2026-01-01',
    wage: '85000',
  });
  expect(contract.status, JSON.stringify(contract.json)).toBe(201);
  const own = await call('GET', `${C}/${contract.json.id}`, 'rahim');
  expect(own.status).toBe(200);
  expect(JSON.stringify(own.json)).not.toContain('85000');
  expect((await call('GET', `${C}/${contract.json.id}`, 'sumi')).status).toBe(403);
});

test('official tours: numbered, counted in working days, decided by the manager or HR, never by the traveller', async () => {
  const TOUR = '/api/v1/models/hr.tour';
  const tour = (
    who: string,
    dateFrom: string,
    dateTo: string,
    more: Record<string, unknown> = {},
  ) =>
    call('POST', TOUR, who, {
      employee: employees[who],
      dateFrom,
      dateTo,
      places: 'Bogura depot, Rangpur farm',
      purpose: 'Quarterly stock audit',
      ...more,
    });
  const step = (id: number, name: string, as: string) =>
    call('POST', `${TOUR}/${id}/transitions/${name}`, as);

  // Sunday 10 to Thursday 14 January 2027: five working days, numbered.
  const made = await tour('rahim', '2027-01-10', '2027-01-14', {
    travelBy: 'road',
    advanceAmount: '5000',
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const id = made.json.id as number;
  const read = async (fields: string, as = 'rahim') =>
    (await call('GET', `${TOUR}/${id}?fields=${fields}`, as)).json;
  expect(await read('name,days,state')).toMatchObject({ days: 5, state: 'draft' });
  expect((await read('name')).name).toMatch(/^TOUR\/\d{4}\/0001$/);
  // A tour over a weekend only is a tour all the same (travel on a weekend): no working day, not refused.
  const weekend = await tour('sumi', '2027-01-16', '2027-01-17'); // her week is Monday to Friday
  expect(weekend.status, JSON.stringify(weekend.json)).toBe(201);
  expect((await call('GET', `${TOUR}/${weekend.json.id}?fields=days`, 'sumi')).json.days).toBe(0);
  // Backwards, a negative advance, another tour on the same days, an approved leave on them: refused.
  expect((await tour('rahim', '2027-02-10', '2027-02-08')).status).toBe(422);
  expect((await tour('rahim', '2027-02-08', '2027-02-10', { advanceAmount: '-1' })).status).toBe(
    422,
  );
  expect((await tour('rahim', '2027-01-14', '2027-01-18')).status).toBe(422);
  expect((await tour('rahim', '2026-11-05', '2026-11-09')).status).toBe(422); // his approved leave
  // Someone else's tour is not his to ask for, nor to see.
  expect(
    (await tour('rahim', '2027-03-01', '2027-03-02', { employee: employees['sumi'] })).status,
  ).toBe(403);
  expect((await call('GET', `${TOUR}/${id}`, 'sumi')).status).toBe(403);

  expect((await step(id, 'submit', 'rahim')).status).toBe(200);
  // Not by himself, not by a colleague; by his manager (he has no leave approver), who sees it.
  expect((await step(id, 'approve', 'rahim')).status).toBeGreaterThanOrEqual(400);
  expect((await step(id, 'approve', 'sumi')).status).toBeGreaterThanOrEqual(400);
  expect((await read('state', 'dina')).state).toBe('submitted');
  const approved = await step(id, 'approve', 'dina');
  expect(approved.status, JSON.stringify(approved.json)).toBe(200);
  expect((await read('state')).state).toBe('approved');
  // No longer a draft: not his to change.
  expect((await call('PATCH', `${TOUR}/${id}`, 'rahim', { places: 'Elsewhere' })).status).toBe(403);

  // Cancelled only with the reason said, and not by the traveller.
  expect((await step(id, 'cancel', 'rahim')).status).toBeGreaterThanOrEqual(400);
  expect((await step(id, 'cancel', 'hana')).status).toBe(422); // no note
  expect(
    (await call('PATCH', `${TOUR}/${id}`, 'hana', { decisionNote: 'The audit moved to February' }))
      .status,
  ).toBe(200);
  expect((await step(id, 'cancel', 'hana')).status).toBe(200);
  expect((await read('state')).state).toBe('cancelled');
  // The days are free again: a new tour on them, refused with a reason by HR.
  const again = await tour('rahim', '2027-01-10', '2027-01-12');
  expect(again.status, JSON.stringify(again.json)).toBe(201);
  await step(again.json.id, 'submit', 'rahim');
  expect((await step(again.json.id, 'refuse', 'hana')).status).toBe(422);
  await call('PATCH', `${TOUR}/${again.json.id}`, 'hana', { decisionNote: 'Not this month' });
  expect((await step(again.json.id, 'refuse', 'hana')).status).toBe(200);
});

test('an HR manager does not approve their own leave, through the route or the transition', async () => {
  const self = await call('POST', '/api/v1/models/hr.employee', 'hana', {
    name: 'Hana',
    user: users['hana'],
  });
  expect(self.status).toBe(201);
  // Nor her own tour.
  const hers = await call('POST', '/api/v1/models/hr.tour', 'hana', {
    employee: self.json.id,
    dateFrom: '2027-04-04',
    dateTo: '2027-04-05',
    places: 'Chattogram office',
    purpose: 'Recruitment drive',
  });
  expect(hers.status, JSON.stringify(hers.json)).toBe(201);
  const T = `/api/v1/models/hr.tour/${hers.json.id}/transitions`;
  expect((await call('POST', `${T}/submit`, 'hana')).status).toBe(200);
  expect((await call('POST', `${T}/approve`, 'hana')).status).toBeGreaterThanOrEqual(400);
  const made = await call('POST', L, 'hana', {
    employee: self.json.id,
    type: types['Sick leave'],
    dateFrom: '2026-11-10',
    dateTo: '2026-11-10',
    days: 1,
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  expect((await call('POST', `${L}/${made.json.id}/transitions/submit`, 'hana')).status).toBe(200);
  expect((await call('POST', `${L}/${made.json.id}/transitions/approve`, 'hana')).status).toBe(409);
  expect(
    (
      await call('POST', `/api/v1/workforce/leaves/${made.json.id}/decide`, 'hana', {
        decision: 'approve',
      })
    ).status,
  ).toBe(403);
});

test('the group’s fields (RFC 0032 §3.2): unit head, property, approvers; a leave approver decides instead of the manager', async () => {
  const E = '/api/v1/models/hr.employee';
  const kinds = (await call('GET', '/api/v1/models/hr.contract.type?fields=name,code', 'hana')).json
    .items as Json[];
  expect(kinds.map((t) => t.code)).toContain('PERM');
  const set = await call('PATCH', `${E}/${employees['sumi']}`, 'hana', {
    unitHead: employees['dina'],
    property: 'Feed mill, Ashulia',
    jobTitle: 'Store officer',
    leaveApprover: users['rahim'],
  });
  expect(set.status, JSON.stringify(set.json)).toBe(200);
  const read = (
    await call('GET', `${E}/${employees['sumi']}?fields=unitHead,property,jobTitle`, 'rahim')
  ).json;
  expect(read).toMatchObject({ property: 'Feed mill, Ashulia', jobTitle: 'Store officer' });
  expect(read.unitHead?.id ?? read.unitHead).toBe(employees['dina']);
  // Sumi's leave: her manager Dina no longer decides it; Rahim, her leave approver, does.
  const made = await call('POST', L, 'sumi', {
    employee: employees['sumi'],
    type: types['Casual leave'],
    dateFrom: '2026-12-01',
    dateTo: '2026-12-01',
    days: 1,
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const id = made.json.id as number;
  expect((await call('POST', `${L}/${id}/transitions/submit`, 'sumi')).status).toBe(200);
  const decide = (as: string) =>
    call('POST', `/api/v1/workforce/leaves/${id}/decide`, as, { decision: 'approve' });
  expect((await decide('dina')).status).toBe(403);
  expect((await call('POST', `${L}/${id}/transitions/approve`, 'dina')).status).not.toBe(200);
  expect((await call('GET', `${L}/${id}`, 'rahim')).status).toBe(200);
  const approved = await decide('rahim');
  expect(approved.status, JSON.stringify(approved.json)).toBe(200);
  expect((await call('GET', `${L}/${id}?fields=state`, 'sumi')).json.state).toBe('approved');
});

test('the demo data loads', async () => {
  const auth = host.server.auth;
  if (auth === undefined) throw new Error('base is installed');
  const summary = await installDemo({
    shutro: host.server.shutro,
    auth,
    driver,
    modules: host.server.registry.loaded.modules,
    company,
  });
  expect(JSON.stringify(summary)).toContain('Workforce');
});

test('the Workforce overview (RFC 0022 step 2) to a user; the employee form has its tiles', async () => {
  const overview = await call('GET', '/api/v1/reports/overview?app=workforce', 'dina');
  expect(overview.status, JSON.stringify(overview.json)).toBe(200);
  expect(overview.json.cards.map((c: { id: string }) => c.id)).toContain('leave_waiting');
  const form = await call('GET', '/api/v1/views/hr.employee.form', 'dina');
  expect(form.json.view.sheet[0].children.map((c: { id: string }) => c.id)).toEqual([
    'employee_team',
    'employee_leave_days',
    'employee_contracts',
    'employee_documents_due',
  ]);
});

test('a document is valid, expiring within its reminder days or expired; one without an end stays valid', () => {
  expect(documentStatus(null, 60, '2026-12-13')).toBe('valid');
  expect(documentStatus('2027-06-01', 60, '2026-12-13')).toBe('valid');
  expect(documentStatus('2027-01-20', 60, '2026-12-13')).toBe('expiring');
  expect(documentStatus('2026-12-13', 0, '2026-12-13')).toBe('expiring');
  expect(documentStatus('2026-12-12', 60, '2026-12-13')).toBe('expired');
  expect(documentNotice('bn', 'visa', 'V-1', 'Rahim', '2027-01-20', true)).toContain('ভিসা');
  expect(documentNotice('en', 'work_permit', 'WP-1', 'Rahim', '2027-01-20', false)).toBe(
    'Rahim’s work permit (WP-1) expires on 2027-01-20.',
  );
});

test('employee documents: kept by HR, read by their person only, announced once per expiry to the person and their manager', async () => {
  const D = '/api/v1/models/hr.employee.document';
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const make = async (values: Record<string, unknown>) => {
    const made = await call('POST', D, 'hana', { employee: employees['rahim'], ...values });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    return made.json as Json;
  };
  const visa = await make({ kind: 'visa', name: 'V-1', expiresOn: day(20) });
  const permit = await make({ kind: 'work_permit', name: 'WP-1', expiresOn: day(-3) });
  const passport = await make({ kind: 'passport', name: 'P-1', expiresOn: day(900) });
  const nid = await make({ kind: 'national_id', name: 'NID-1' });
  expect([visa.status, permit.status, passport.status, nid.status]).toEqual([
    'expiring',
    'expired',
    'valid',
    'valid',
  ]);
  expect(
    (
      await call('POST', D, 'hana', {
        employee: employees['rahim'],
        name: 'X',
        issuedOn: day(5),
        expiresOn: day(1),
      })
    ).status,
  ).toBe(422);

  // Rahim reads his own and changes nothing; Sumi sees none of his; people outside Workforce are refused.
  const own = await call('GET', `${D}?fields=name`, 'rahim');
  // Beside the demo's passport of his.
  expect(own.json.items.map((d: Json) => d.name).sort()).toEqual([
    'A01234567',
    'NID-1',
    'P-1',
    'V-1',
    'WP-1',
  ]);
  expect((await call('PATCH', `${D}/${visa.id}`, 'rahim', { name: 'V-2' })).status).toBe(403);
  expect((await call('POST', D, 'rahim', { employee: employees['rahim'], name: 'Y' })).status).toBe(
    403,
  );
  // Sumi sees her own (the demo's work permit), none of his.
  expect(
    (await call('GET', `${D}?fields=name`, 'sumi')).json.items.map((d: Json) => d.name),
  ).toEqual(['WP-2026-0418']);
  expect((await call('GET', D, 'bob')).status).toBe(403);
  // The employee form's list is HR's only.
  const seen = await call('GET', `/api/v1/models/hr.employee/${employees['rahim']}`, 'dina');
  expect(seen.json).not.toHaveProperty('documents');

  // Only HR brings them up to date; the visa and the permit are announced once each (and the demo's work permit
  // of Sumi's, expiring too).
  const R = '/api/v1/workforce/documents/refresh';
  expect((await call('POST', R, 'rahim')).status).toBe(403);
  expect((await call('POST', R, 'hana')).json).toEqual({ announced: 3 });
  expect((await call('POST', R, 'hana')).json).toEqual({ announced: 0 });
  // Renewed to another date still within the reminder days: told again.
  await call('PATCH', `${D}/${visa.id}`, 'hana', { expiresOn: day(25) });
  expect((await call('POST', R, 'hana')).json).toEqual({ announced: 1 });

  const sql = (text: string) => driver.query({ text, params: [] });
  const events = await sql(
    "SELECT payload FROM shutro_outbox WHERE topic = 'hr.employee.document.expiring' ORDER BY id",
  );
  const ours = (id: unknown) => id === visa.id || id === permit.id;
  // The expired permit first (by its date), then the visa, then the renewed visa.
  expect((events as unknown as Json[]).map((r) => (r as Json).payload.id).filter(ours)).toEqual([
    permit.id,
    visa.id,
    visa.id,
  ]);
  const notices = (
    (await sql(
      "SELECT payload FROM shutro_outbox WHERE topic = 'automation.notify' ORDER BY id",
    )) as unknown as Json[]
  )
    .map((r) => (r as Json).payload)
    .filter((p: Json) => p.model === 'hr.employee.document' && ours(p.id));
  // Rahim and his manager Dina, for each announcement.
  expect(notices).toHaveLength(6);
  expect(notices[0]).toMatchObject({ users: [users['rahim']], id: permit.id });
  expect(notices[0].text).toContain('Your work permit (WP-1) expired on');
  expect(notices[1]).toMatchObject({ users: [users['dina']], id: permit.id });
  expect(notices[1].text).toContain('rahim’s work permit (WP-1) expired on');
  expect(notices[2]).toMatchObject({ users: [users['rahim']], id: visa.id });
  expect(notices[2].text).toContain('Your visa (V-1) expires on');
});

test('leave allocations add to a type’s days for one person and year; days left on the form; the line manager decides from it', async () => {
  const A = '/api/v1/models/hr.leave.allocation';
  const E = '/api/v1/models/hr.employee';
  // Kamal and his line manager Mira, both plain employees (the demo made Dina an HR manager).
  const auth = host.server.auth;
  if (auth === undefined) throw new Error('base is installed');
  for (const login of ['kamal', 'mira'])
    users[login] = await auth.createUser({
      login,
      name: login,
      password: PASSWORD,
      company,
      companies: [company],
      groups: ['hr.user'],
    });
  employees['mira'] = (
    await call('POST', E, 'hana', { name: 'Mira', user: users['mira'] })
  ).json.id;
  employees['kamal'] = (
    await call('POST', E, 'hana', {
      name: 'Kamal',
      user: users['kamal'],
      manager: employees['mira'],
    })
  ).json.id;
  const ask = (from: string, to: string, days: number) =>
    call('POST', L, 'kamal', {
      employee: employees['kamal'],
      type: types['Casual leave'],
      dateFrom: from,
      dateTo: to,
      days,
    });
  // A new form, before anything is chosen, has nothing to say.
  const blank = await call('POST', `${L}/onchange`, 'kamal', { values: {}, changed: [] });
  expect(blank.status, JSON.stringify(blank.json)).toBe(200);
  // Ten working days of casual leave in January 2028 (Sunday 2 to Thursday 13): the year's ten.
  const first = await ask('2028-01-02', '2028-01-13', 10);
  expect(first.status, JSON.stringify(first.json)).toBe(201);
  expect((await call('POST', `${L}/${first.json.id}/transitions/submit`, 'kamal')).status).toBe(
    200,
  );
  // The form being filled says it too.
  const filling = await call('POST', `${L}/onchange`, 'kamal', {
    values: { employee: employees['kamal'], type: types['Casual leave'], dateFrom: '2028-01-16' },
    changed: ['dateFrom'],
  });
  expect(filling.json.values).toMatchObject({ dateTo: '2028-01-16', days: 1 });
  expect(Number(filling.json.values.daysLeft)).toBe(0);
  const second = await ask('2028-01-16', '2028-01-16', 1);
  expect(second.status, JSON.stringify(second.json)).toBe(201);
  const daysLeft = async (id: number, as = 'kamal') =>
    (await call('GET', `${L}/${id}?fields=daysLeft`, as)).json.daysLeft;
  expect(Number(await daysLeft(first.json.id))).toBe(10);
  expect(Number(await daysLeft(second.json.id))).toBe(0);
  expect((await call('POST', `${L}/${second.json.id}/transitions/submit`, 'kamal')).status).toBe(
    422,
  );

  // Only HR gives days; three more for Kamal in 2028.
  const give = { employee: employees['kamal'], type: types['Casual leave'], year: 2028, days: 3 };
  expect((await call('POST', A, 'kamal', give)).status).toBe(403);
  expect((await call('POST', A, 'mira', give)).status).toBe(403);
  expect((await call('POST', A, 'hana', { ...give, days: 0 })).status).toBe(422);
  const allocation = await call('POST', A, 'hana', { ...give, note: 'Worked the fair' });
  expect(allocation.status, JSON.stringify(allocation.json)).toBe(201);
  // Read by the person and their manager, not by a colleague.
  expect((await call('GET', `${A}/${allocation.json.id}`, 'kamal')).status).toBe(200);
  expect((await call('GET', `${A}/${allocation.json.id}`, 'mira')).status).toBe(200);
  expect((await call('GET', `${A}/${allocation.json.id}`, 'sumi')).status).toBe(403);

  expect(Number(await daysLeft(second.json.id))).toBe(3);
  expect(Number(await daysLeft(second.json.id, 'mira'))).toBe(3); // the same to his manager
  expect((await call('POST', `${L}/${second.json.id}/transitions/submit`, 'kamal')).status).toBe(
    200,
  );
  const balance = await call('GET', '/api/v1/workforce/balance?year=2028', 'kamal');
  expect(balance.status, JSON.stringify(balance.json)).toBe(200);
  expect(balance.json.types.find((t: Json) => t.name === 'Casual leave')).toMatchObject({
    allowed: 13,
    waiting: 11,
    left: 2,
  });

  // Mira, his line manager (he has no leave approver), decides from the form's buttons; he does not.
  expect(
    (await call('POST', `${L}/${first.json.id}/transitions/approve`, 'kamal')).status,
  ).not.toBe(200);
  const approved = await call('POST', `${L}/${first.json.id}/transitions/approve`, 'mira');
  expect(approved.status, JSON.stringify(approved.json)).toBe(200);
  const refused = await call('POST', `${L}/${second.json.id}/transitions/refuse`, 'mira');
  expect(refused.status, JSON.stringify(refused.json)).toBe(200);
  expect((await call('GET', `${L}/${second.json.id}?fields=state`, 'kamal')).json.state).toBe(
    'refused',
  );

  // Archived, an allocation no longer counts.
  expect(
    (await call('PATCH', `${A}/${allocation.json.id}`, 'hana', { active: false })).status,
  ).toBe(200);
  const after = await call('GET', '/api/v1/workforce/balance?year=2028', 'kamal');
  expect(after.json.types.find((t: Json) => t.name === 'Casual leave').allowed).toBe(10);
});
