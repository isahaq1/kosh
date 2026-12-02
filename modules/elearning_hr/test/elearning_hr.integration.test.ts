/**
 * Learning ↔ Workforce (RFC 0038 step 10, part 4) on real PostgreSQL: an assignment for a department and an
 * employment type enrols everyone employed in them — with nobody named —, and a new joiner when it is applied
 * again; a completed course gives the employee the skill it teaches, never lowering a higher level; a person's
 * manager is told once when their mandatory training is overdue.
 */
import { applyAssignments, elearning, elearningWorker, tellPeople } from '@kosh/elearning';
import { base } from '@kosh/server';
import type { Env } from '@kosh/server/orm';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { elearningHr, elearningHrWorkers, managerNotice } from '../src/index.js';

let erp: TestInstallation;
let drain: () => Promise<void>;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
type Loose = {
  create(v: unknown): Promise<{ ids: number[] }>;
  browse(ids: number[]): { start(): Promise<void> };
};
const system = <T>(fn: (env: Env) => Promise<T>) =>
  erp.host.server.shutro.bootstrap({ reason: 'test', company: erp.company }, (env) =>
    fn(env as unknown as Env),
  );
const model = (env: Env, name: string) => env.model(name as never) as unknown as Loose;
const userId = async (login: string): Promise<number> =>
  Number((await sql<{ id: number }>('SELECT id FROM res_users WHERE login = $1', [login]))[0]?.id);

const L = '/api/v1/learning';
const A = '/api/v1/models/elearning.assignment';
const E = '/api/v1/models/elearning.enrolment';
const ids: Record<string, number> = {};

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [base, settings, elearning, elearningHr],
    users: {
      nafisa: ['elearning.manager', 'hr.manager', 'hr_appraisal.manager'],
      karim: ['elearning.user', 'hr.user'],
      rahim: ['elearning.user', 'hr.user'],
      sumi: ['elearning.user', 'hr.user'],
      tania: ['elearning.user', 'hr.user'],
    },
  });
  for (const login of ['karim', 'rahim', 'sumi', 'tania']) ids[login] = await userId(login);
  const workers = [
    ...elearningHrWorkers({ shutro: erp.host.server.shutro }),
    elearningWorker({ shutro: erp.host.server.shutro }),
  ];
  drain = async () => {
    for (let round = 0; round < 2; round += 1) for (const w of workers) await w.drain();
  };
  await system(async (env) => {
    const [warehouse, office] = (
      await model(env, 'hr.department').create([{ name: 'Warehouse' }, { name: 'Office' }])
    ).ids;
    const [temporary] = (await model(env, 'hr.contract.type').create([{ name: 'Temporary' }])).ids;
    ids['warehouse'] = warehouse as number;
    ids['temporary'] = temporary as number;
    const [karim] = (
      await model(env, 'hr.employee').create([
        { name: 'Karim Hasan', user: ids['karim'], department: office },
      ])
    ).ids;
    const [, sumi] = (
      await model(env, 'hr.employee').create([
        { name: 'Rahim Uddin', user: ids['rahim'], department: warehouse, manager: karim },
        { name: 'Sumi Akter', user: ids['sumi'], department: office, manager: karim },
      ])
    ).ids;
    // Sumi is on a running temporary contract.
    const contract = (
      await model(env, 'hr.contract').create([
        {
          name: 'Sumi — temporary',
          employee: sumi,
          dateStart: '2026-01-01',
          wage: '20000',
          employmentType: temporary,
        },
      ])
    ).ids;
    await env.flush();
    await model(env, 'hr.contract').browse(contract).start();
    const [kind] = (await model(env, 'hr.skill.type').create([{ name: 'Safety' }])).ids;
    const [skill] = (await model(env, 'hr.skill').create([{ name: 'Fire safety', type: kind }]))
      .ids;
    const [basic, expert] = (
      await model(env, 'hr.skill.level').create([
        { name: 'Trained', type: kind, progress: 50 },
        { name: 'Trainer', type: kind, progress: 100 },
      ])
    ).ids;
    Object.assign(ids, { karimEmployee: karim, skill, basic, expert });
    await env.flush();
  });
  const made = await call('POST', '/api/v1/models/elearning.course', 'nafisa', {
    name: 'Fire safety at work',
    skill: ids['skill'],
    skillLevel: ids['basic'],
    lessons: { create: [{ name: 'When the alarm sounds', sequence: 1 }] },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  ids['course'] = made.json.id;
  await call(
    'POST',
    `/api/v1/models/elearning.course/${made.json.id}/transitions/publish`,
    'nafisa',
  );
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a manager’s notice is in their language', () => {
  expect(managerNotice('en_US', 'Rahim Uddin', 'Fire safety', '2026-12-01')).toBe(
    'Rahim Uddin’s mandatory training “Fire safety” was due on 2026-12-01 and is not completed.',
  );
  expect(managerNotice('bn_BD', 'রহিম', 'অগ্নি নিরাপত্তা', '2026-12-01')).toContain('এখনো সম্পন্ন হয়নি');
});

test('an assignment for a department enrols everyone employed in it, with nobody named', async () => {
  const made = await call('POST', A, 'nafisa', {
    name: 'Fire safety for the warehouse',
    course: ids['course'],
    dueDays: 14,
    departments: { set: [ids['warehouse']] },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  ids['assignment'] = made.json.id;
  const activated = await call('POST', `${A}/${made.json.id}/transitions/activate`, 'nafisa');
  expect(activated.status, JSON.stringify(activated.json)).toBe(200);
  expect((await call('GET', E, 'rahim')).json.items).toHaveLength(1);
  expect((await call('GET', E, 'rahim')).json.items[0]).toMatchObject({ mandatory: true });
  // Sumi and Karim are in the office: not asked.
  expect((await call('GET', E, 'sumi')).json.items).toEqual([]);
  expect((await call('GET', E, 'karim')).json.items).toEqual([]);
  // The matrix names the department's people.
  const matrix = await call('GET', `${L}/matrix`, 'nafisa');
  expect(matrix.json.people.map((p: Json) => p.name)).toEqual(['rahim']);
});

test('an employment type too; a new joiner is enrolled when the assignment is applied again', async () => {
  expect(
    (
      await call('PATCH', `${A}/${ids['assignment']}`, 'nafisa', {
        employmentTypes: { set: [ids['temporary']] },
      })
    ).status,
  ).toBe(200);
  expect(
    (await call('POST', `${L}/assignments/${ids['assignment']}/apply`, 'nafisa', {})).json,
  ).toEqual({ enrolled: 1 });
  expect((await call('GET', E, 'sumi')).json.items[0]).toMatchObject({ mandatory: true });
  // Tania joins the warehouse, reporting to Karim.
  await system(async (env) => {
    await model(env, 'hr.employee').create([
      {
        name: 'Tania Begum',
        user: ids['tania'],
        department: ids['warehouse'],
        manager: ids['karimEmployee'],
      },
    ]);
    await env.flush();
  });
  expect((await call('GET', E, 'tania')).json.items).toEqual([]);
  // The server's own round does it, as it would every few hours.
  expect(await system((env) => applyAssignments(env as never))).toBe(1);
  expect((await call('GET', E, 'tania')).json.items[0]).toMatchObject({ mandatory: true });
  expect(await system((env) => applyAssignments(env as never))).toBe(0);
});

test('a completed course gives the employee its skill; a higher level held is kept', async () => {
  const skills = () =>
    sql<{ employee: string; level: string }>(
      `SELECT e.name AS employee, l.name ->> 'en_US' AS level
         FROM hr_employee_skill s
         JOIN hr_employee e ON e.id = s.employee_id
         JOIN hr_skill_level l ON l.id = s.level_id
        ORDER BY e.name`,
    );
  // Sumi is a trainer already.
  await system(async (env) => {
    const [{ id } = { id: 0 }] = await env.sql<{ id: number }>`
      SELECT id FROM hr_employee WHERE user_id = ${ids['sumi'] ?? 0}`;
    await model(env, 'hr.employee.skill').create([
      { employee: Number(id), skill: ids['skill'], level: ids['expert'] },
    ]);
    await env.flush();
  });
  for (const who of ['rahim', 'sumi']) {
    const view = await call('GET', `${L}/courses/${ids['course']}`, who);
    const done = await call('POST', `${L}/lessons/${view.json.lessons[0].id}/done`, who, {});
    expect(done.json.state, who).toBe('completed');
  }
  await drain();
  const held = await skills();
  expect(held.map((s) => [s.employee, s.level ?? s['level']])).toEqual([
    ['Rahim Uddin', 'Trained'],
    ['Sumi Akter', 'Trainer'],
  ]);
  // Handled once.
  await drain();
  expect(await skills()).toHaveLength(2);
});

test('a person’s manager is told once when their mandatory training is overdue', async () => {
  await sql(
    "UPDATE elearning_enrolment SET due_date = CURRENT_DATE - 2 WHERE user_id = $1 AND state <> 'completed'",
    [ids['tania']],
  );
  expect(await system((env) => tellPeople(env as never))).toMatchObject({ overdue: 1 });
  await drain();
  const notices = await sql<{ payload: { users: number[]; text: string } }>(
    "SELECT payload FROM shutro_outbox WHERE topic = 'automation.notify' ORDER BY id",
  );
  // Tania herself, and Karim, her manager.
  expect(notices.map((n) => n.payload.users)).toEqual([[ids['tania']], [ids['karim']]]);
  expect(notices[1]?.payload.text).toBe(
    `tania’s mandatory training “Fire safety at work” was due on ${new Date(
      Date.now() - 2 * 86_400_000,
    )
      .toISOString()
      .slice(0, 10)} and is not completed.`,
  );
  // Nothing more on the next rounds.
  await system((env) => tellPeople(env as never));
  await drain();
  expect(await sql("SELECT 1 FROM shutro_outbox WHERE topic = 'automation.notify'")).toHaveLength(
    2,
  );
});
