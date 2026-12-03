/**
 * Onboarding and offboarding (RFC 0041 item 6, part 1) on real PostgreSQL through the HTTP API: a contract that
 * starts running starts the plan that fits its employment type, once — each step an activity of its person, due so
 * many days from the start, before it when negative —; a step done on its activity is done on the checklist; a
 * step whose person has no user goes to the plan's owner and says why; a contract that ends starts the leaving
 * plan; HR starts a plan by hand, once at a time; who may.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { hrOnboarding, hrOnboardingWorker } from '../src/index.js';

let erp: TestInstallation;
let drain: () => Promise<number>;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  url: string,
  as: string,
  payload?: unknown,
) => (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const make = async (model: string, as: string, values: Record<string, unknown>) => {
  const made = await call('POST', `/api/v1/models/${model}`, as, values);
  expect(made.status, `${model}: ${JSON.stringify(made.json)}`).toBe(201);
  return made.json.id as number;
};
const ids: Record<string, number> = {};
const START = '2027-01-11';
const checklists = async (employee: number | undefined) =>
  sql<{ id: number; plan: number; kind: string; progress: number; status: string }>(
    'SELECT id, plan_id AS plan, kind, progress, status FROM hr_onboarding WHERE employee_id = $1 ORDER BY id',
    [employee],
  );
const steps = async (checklist: number | undefined) =>
  (
    await sql<{
      name: string;
      login: string;
      deadline: string;
      done: boolean;
      why: string | null;
      activity: number;
    }>(
      `SELECT s.name, u.login, s.deadline::text AS deadline, s.done, s.why, s.activity_id AS activity
         FROM hr_onboarding_step s JOIN res_users u ON u.id = s.assignee_id
        WHERE s.onboarding_id = $1 ORDER BY s.deadline, s.id`,
      [checklist],
    )
  ).map((s) => ({ ...s, activity: Number(s.activity) }));

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [hrOnboarding],
    users: {
      hana: ['hr.manager'],
      mona: ['hr.user'],
      rafi: ['hr.user'],
      ida: ['hr.user'],
      karim: ['hr.user'],
      outsider: ['messaging.user'],
    },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const worker = hrOnboardingWorker({ shutro: erp.host.server.shutro });
  drain = async () => (await worker.drain()) + (await worker.drain());
  const user = async (login: string) =>
    Number(
      (await sql<{ id: number }>('SELECT id FROM res_users WHERE login = $1', [login]))[0]?.id,
    );
  for (const login of ['hana', 'mona', 'rafi', 'ida']) ids[login] = await user(login);
  ids['permanent'] = await make('hr.contract.type', 'hana', { name: 'Permanent' });
  ids['intern'] = await make('hr.contract.type', 'hana', { name: 'Intern' });
  ids['monaE'] = await make('hr.employee', 'hana', { name: 'Mona Karim', user: ids['mona'] });
  ids['rafiE'] = await make('hr.employee', 'hana', {
    name: 'Rafi Ahmed',
    user: ids['rafi'],
    manager: ids['monaE'],
  });
  ids['taniaE'] = await make('hr.employee', 'hana', {
    name: 'Tania Sultana',
    manager: ids['monaE'],
  });
  ids['joiner'] = await make('hr.onboarding.plan', 'hana', {
    name: 'Joiner, permanent',
    kind: 'onboarding',
    owner: ids['hana'],
    employmentTypes: { set: [ids['permanent']] },
    steps: {
      create: [
        { sequence: 1, name: 'Order the laptop', assignTo: 'owner', dueDays: -5 },
        { sequence: 2, name: 'Welcome', assignTo: 'manager', dueDays: 0 },
        { sequence: 3, name: 'Email account', assignTo: 'user', user: ids['ida'], dueDays: 1 },
        { sequence: 4, name: 'Read the handbook', assignTo: 'employee', dueDays: 3 },
      ],
    },
  });
  ids['leaver'] = await make('hr.onboarding.plan', 'hana', {
    name: 'Leaver',
    kind: 'offboarding',
    owner: ids['hana'],
    steps: { create: [{ name: 'Return the badge', assignTo: 'employee', dueDays: 0 }] },
  });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a step done by a named person names them', async () => {
  const refused = await call('POST', '/api/v1/models/hr.onboarding.plan.step', 'hana', {
    plan: ids['joiner'],
    name: 'Nobody',
    assignTo: 'user',
  });
  expect(refused.status).toBeGreaterThanOrEqual(400);
});

test('a contract that starts runs the plan of its type, once: each step an activity of its person', async () => {
  ids['contract'] = await make('hr.contract', 'hana', {
    name: 'Rafi, permanent',
    employee: ids['rafiE'],
    employmentType: ids['permanent'],
    dateStart: START,
    wage: '50000',
  });
  expect(await checklists(ids['rafiE'])).toEqual([]); // a draft starts nothing
  expect(
    (await call('POST', `/api/v1/models/hr.contract/${ids['contract']}/transitions/start`, 'hana'))
      .status,
  ).toBe(200);
  await drain();
  const [list, ...more] = await checklists(ids['rafiE']);
  expect(more).toEqual([]);
  expect(list).toMatchObject({
    plan: ids['joiner'],
    kind: 'onboarding',
    progress: 0,
    status: 'open',
  });
  ids['list'] = list?.id ?? 0;
  expect((await steps(ids['list'])).map((s) => [s.name, s.login, s.deadline, s.done])).toEqual([
    ['Order the laptop', 'hana', '2027-01-06', false],
    ['Welcome', 'mona', START, false],
    ['Email account', 'ida', '2027-01-12', false],
    ['Read the handbook', 'rafi', '2027-01-14', false],
  ]);
  // Each one an activity of its person, on Rafi's record.
  const activities = await sql<{ model: string; resid: number; login: string; deadline: string }>(
    `SELECT a.res_model AS model, a.res_id AS resid, u.login, a.deadline::text AS deadline
       FROM mail_activity a JOIN res_users u ON u.id = a.assignee_id ORDER BY a.deadline, a.id`,
  );
  expect(activities.map((a) => [a.model, Number(a.resid), a.login])).toEqual([
    ['hr.employee', ids['rafiE'], 'hana'],
    ['hr.employee', ids['rafiE'], 'mona'],
    ['hr.employee', ids['rafiE'], 'ida'],
    ['hr.employee', ids['rafiE'], 'rafi'],
  ]);
  // Saved again, drained again: still once.
  expect(
    (
      await call('PATCH', `/api/v1/models/hr.contract/${ids['contract']}`, 'hana', {
        wage: '52000',
      })
    ).status,
  ).toBe(200);
  await drain();
  expect(await checklists(ids['rafiE'])).toHaveLength(1);
});

test('done on its activity, done on the checklist', async () => {
  const handbook = (await steps(ids['list'])).find((s) => s.name === 'Read the handbook');
  const done = await call('POST', `/api/v1/activities/${handbook?.activity}/done`, 'rafi', {});
  expect(done.status, JSON.stringify(done.json)).toBe(200);
  const welcome = (await steps(ids['list'])).find((s) => s.name === 'Welcome');
  expect(
    (await call('POST', `/api/v1/activities/${welcome?.activity}/done`, 'mona', {})).status,
  ).toBe(200);
  expect((await steps(ids['list'])).map((s) => s.done)).toEqual([false, true, false, true]);
  const [list] = await checklists(ids['rafiE']);
  expect(list).toMatchObject({ progress: 50, status: 'open' });
  // Nobody else does somebody's step.
  const laptop = (await steps(ids['list'])).find((s) => s.name === 'Order the laptop');
  expect(
    (await call('POST', `/api/v1/activities/${laptop?.activity}/done`, 'karim', {})).status,
  ).toBeGreaterThanOrEqual(400);
  for (const s of await steps(ids['list']))
    if (!s.done)
      expect(
        (await call('POST', `/api/v1/activities/${s.activity}/done`, s.login, {})).status,
      ).toBe(200);
  expect((await checklists(ids['rafiE']))[0]).toMatchObject({ progress: 100, status: 'done' });
});

test('a contract of another type starts nothing; a step whose person has no user goes to the owner, saying why', async () => {
  const intern = await make('hr.contract', 'hana', {
    name: 'Tania, internship',
    employee: ids['taniaE'],
    employmentType: ids['intern'],
    dateStart: START,
    wage: '15000',
  });
  await call('POST', `/api/v1/models/hr.contract/${intern}/transitions/start`, 'hana');
  await drain();
  expect(await checklists(ids['taniaE'])).toEqual([]);
  // By hand: the leaving plan for Tania, who has no user.
  const started = await call('POST', '/api/v1/onboarding/start', 'hana', {
    employee: ids['taniaE'],
    plan: ids['leaver'],
    date: START,
  });
  expect(started.status, JSON.stringify(started.json)).toBe(200);
  const [badge] = await steps(started.json.id);
  expect(badge).toMatchObject({ login: 'hana', deadline: START });
  expect(badge?.why).toContain('Tania Sultana has no user');
  // Once at a time.
  expect(
    (
      await call('POST', '/api/v1/onboarding/start', 'hana', {
        employee: ids['taniaE'],
        plan: ids['leaver'],
      })
    ).status,
  ).toBe(409);
});

test('a contract that ends starts the leaving plan', async () => {
  expect(
    (
      await call('PATCH', `/api/v1/models/hr.contract/${ids['contract']}`, 'hana', {
        dateEnd: '2027-06-30',
      })
    ).status,
  ).toBe(200);
  expect(
    (await call('POST', `/api/v1/models/hr.contract/${ids['contract']}/transitions/end`, 'hana'))
      .status,
  ).toBe(200);
  await drain();
  const lists = await checklists(ids['rafiE']);
  expect(lists.map((l) => [l.kind, l.status])).toEqual([
    ['onboarding', 'done'],
    ['offboarding', 'open'],
  ]);
  const [badge] = await steps(lists[1]?.id);
  expect(badge).toMatchObject({ name: 'Return the badge', login: 'rafi', deadline: '2027-06-30' });
});

test('who may: a checklist is read by its people; HR managers start them; nobody writes them', async () => {
  const names = async (login: string) =>
    (
      (await call('GET', '/api/v1/models/hr.onboarding?fields=employee', login)).json
        .items as Json[]
    ).map((o) => Number(o.employee?.id ?? o.employee));
  // Rafi reads his own; Mona, his manager, his and Tania's; Ida the one she has a step on; Karim none.
  expect(await names('rafi')).toEqual([ids['rafiE'], ids['rafiE']]);
  expect((await names('mona')).sort()).toEqual([ids['rafiE'], ids['rafiE'], ids['taniaE']].sort());
  expect(await names('ida')).toEqual([ids['rafiE']]);
  expect(await names('karim')).toEqual([]);
  expect((await names('hana')).length).toBe(3);
  expect((await call('GET', '/api/v1/models/hr.onboarding', 'outsider')).status).toBe(403);
  expect(
    (
      await call('POST', '/api/v1/onboarding/start', 'mona', {
        employee: ids['rafiE'],
        plan: ids['joiner'],
      })
    ).status,
  ).toBe(403);
  // From the form: HR writes a draft and starts it; once at a time; started, it is no longer written.
  const draft = await make('hr.onboarding', 'hana', {
    employee: ids['taniaE'],
    plan: ids['joiner'],
    startDate: START,
  });
  expect((await steps(draft)).length).toBe(0);
  const begun = await call(
    'POST',
    `/api/v1/models/hr.onboarding/${draft}/transitions/begin`,
    'hana',
  );
  expect(begun.status, JSON.stringify(begun.json)).toBe(200);
  expect((await steps(draft)).map((s) => s.login)).toEqual(['hana', 'mona', 'ida', 'hana']);
  const twice = await make('hr.onboarding', 'hana', {
    employee: ids['taniaE'],
    plan: ids['joiner'],
    startDate: START,
  });
  expect(
    (await call('POST', `/api/v1/models/hr.onboarding/${twice}/transitions/begin`, 'hana')).status,
  ).toBe(409);
  expect((await call('DELETE', `/api/v1/models/hr.onboarding/${twice}`, 'hana')).status).toBe(200);
  expect(
    (
      await call('PATCH', `/api/v1/models/hr.onboarding/${draft}`, 'hana', {
        startDate: '2027-02-01',
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await call('POST', '/api/v1/models/hr.onboarding', 'karim', {
        employee: ids['rafiE'],
        plan: ids['joiner'],
        startDate: START,
      })
    ).status,
  ).toBe(403);
  expect(
    (await call('POST', '/api/v1/onboarding/start', 'hana', { employee: 0, plan: 1 })).status,
  ).toBe(400);
});
