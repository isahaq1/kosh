/**
 * The week's timesheet and the timer (RFC 0041 item 2) on real PostgreSQL: hours rounded up to the step, a
 * forgotten timer ending with its working day; the week as a grid with what the calendar expects; a cell that
 * creates, changes and removes its one line and never overwrites several; a timer kept by the server — one a
 * person, started on one "device" and stopped on another, private to its person.
 */
import { base } from '@kosh/server';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { scheduleOfWeek } from '@kosh/worktime';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { parseHours, project, roundUpHours, timerEnd } from '../src/index.js';

let erp: TestInstallation;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT',
  url: string,
  as: string,
  payload?: unknown,
) => (await erp.call(method as 'GET', url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });

const T = '/api/v1/timesheets';
const today = new Date().toISOString().slice(0, 10);
const monday = (() => {
  const t = Date.parse(`${today}T00:00:00Z`);
  return new Date(t - ((new Date(t).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
})();
const day = (offset: number): string =>
  new Date(Date.parse(`${monday}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
let design = 0;
let build = 0;

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [base, project],
    users: { dina: ['project.manager'], rahim: ['project.user'], sumi: ['project.user'] },
  });
  const made = await call('POST', '/api/v1/models/project.project', 'dina', { name: 'Website' });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  for (const name of ['Design', 'Build']) {
    const task = await call('POST', '/api/v1/models/project.task', 'dina', {
      name,
      project: made.json.id,
    });
    expect(task.status, JSON.stringify(task.json)).toBe(201);
    if (name === 'Design') design = task.json.id;
    else build = task.json.id;
  }
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('hours are read as typed, and a timer rounds up to the step', () => {
  expect(parseHours('1.5')).toBe('1.50');
  expect(parseHours('1,25')).toBe('1.25');
  expect(parseHours('1:30')).toBe('1.50');
  expect(parseHours('')).toBe('0.00');
  for (const bad of ['abc', '25', '-1', '1:75', '1.234']) expect(parseHours(bad), bad).toBeNull();
  // 50 minutes.
  expect(roundUpHours(3000, 'none')).toBe('0.84');
  expect(roundUpHours(3000, 'quarter')).toBe('1.00');
  expect(roundUpHours(3000, 'half')).toBe('1.00');
  expect(roundUpHours(3601, 'whole')).toBe('2.00');
  // Exactly on a step: not pushed to the next.
  expect(roundUpHours(900, 'quarter')).toBe('0.25');
  expect(roundUpHours(1, 'quarter')).toBe('0.25');
  expect(roundUpHours(0, 'quarter')).toBe('0.00');
});

test('a timer stopped the same day ends when stopped; a forgotten one ends with its working day', () => {
  // Monday to Friday, 09:00–17:00, in UTC.
  const week = Object.fromEntries([1, 2, 3, 4, 5].map((d) => [d, [[540, 1020]] as const]));
  const schedule = scheduleOfWeek(week, 'UTC');
  const at = (text: string) => new Date(`${text}Z`);
  // Monday 2026-11-30, started 15:00.
  expect(timerEnd(at('2026-11-30T15:00:00'), at('2026-11-30T16:10:00'), schedule)).toEqual({
    end: at('2026-11-30T16:10:00'),
    forgotten: false,
  });
  // Working late the same day is theirs to log.
  expect(timerEnd(at('2026-11-30T15:00:00'), at('2026-11-30T21:00:00'), schedule).forgotten).toBe(
    false,
  );
  // Found the next morning: it counted until 17:00.
  expect(timerEnd(at('2026-11-30T15:00:00'), at('2026-12-01T09:30:00'), schedule)).toEqual({
    end: at('2026-11-30T17:00:00'),
    forgotten: true,
  });
  // Started after hours and forgotten: until midnight, not through the night.
  expect(timerEnd(at('2026-11-30T22:00:00'), at('2026-12-01T09:30:00'), schedule)).toEqual({
    end: at('2026-12-01T00:00:00'),
    forgotten: true,
  });
  // On a day off, forgotten for days: the cap.
  expect(timerEnd(at('2026-11-28T08:00:00'), at('2026-12-01T09:30:00'), schedule)).toEqual({
    end: at('2026-11-28T20:00:00'),
    forgotten: true,
  });
});

test('a cell creates, changes and removes its one line; the week shows it with what is expected', async () => {
  const empty = await call('GET', `${T}/week?date=${today}`, 'rahim');
  expect(empty.status, JSON.stringify(empty.json)).toBe(200);
  expect(empty.json).toMatchObject({
    from: monday,
    to: day(6),
    rows: [],
    total: '0.00',
    timer: null,
  });
  expect(empty.json.days.map((d: Json) => d.date)).toEqual([0, 1, 2, 3, 4, 5, 6].map(day));
  // The company's calendar expects hours on some days of the week.
  expect(Number(empty.json.expected)).toBeGreaterThan(0);

  const set = (task: number, date: string, hours: string, as = 'rahim') =>
    call('PUT', `${T}/cell`, as, { task, date, hours });
  expect((await set(design, day(0), '2')).json).toEqual({
    task: design,
    date: day(0),
    hours: '2.00',
  });
  expect((await set(design, day(1), '1:30')).status).toBe(200);
  expect((await set(build, day(0), '3,5')).status).toBe(200);
  // Changed in place: still one line.
  expect((await set(design, day(0), '2.5')).status).toBe(200);
  const week = await call('GET', `${T}/week?date=${day(3)}`, 'rahim');
  expect(week.json.rows.map((r: Json) => [r.task.name, r.project.name, r.total])).toEqual([
    ['Build', 'Website', '3.50'],
    ['Design', 'Website', '4.00'],
  ]);
  const designRow = week.json.rows[1];
  expect(designRow.cells).toEqual({
    [day(0)]: { hours: '2.50', lines: 1, locked: false },
    [day(1)]: { hours: '1.50', lines: 1, locked: false },
  });
  expect(week.json.days[0]).toMatchObject({ date: day(0), logged: '6.00' });
  expect(week.json.total).toBe('7.50');
  // Emptied: the line goes.
  expect((await set(design, day(1), '')).status).toBe(200);
  expect(
    await sql('SELECT 1 FROM project_timesheet WHERE task_id = $1 AND date = $2', [design, day(1)]),
  ).toHaveLength(0);
  // Not hours, not a day, not a task.
  expect((await set(design, day(0), 'lots')).status).toBe(422);
  expect(
    (await call('PUT', `${T}/cell`, 'rahim', { task: design, date: 'x', hours: '1' })).status,
  ).toBe(400);
  expect((await set(999_999, day(0), '1')).status).toBeGreaterThanOrEqual(400);
});

test('a day with several entries on a task shows their sum and is not overwritten', async () => {
  for (const description of ['Wireframes', 'Review'])
    expect(
      (
        await call('POST', '/api/v1/models/project.timesheet', 'rahim', {
          task: build,
          date: day(2),
          hours: '1',
          description,
        })
      ).status,
    ).toBe(201);
  const week = await call('GET', `${T}/week?date=${today}`, 'rahim');
  const row = week.json.rows.find((r: Json) => r.task.name === 'Build');
  expect(row.cells[day(2)]).toEqual({ hours: '2.00', lines: 2, locked: false });
  const refused = await call('PUT', `${T}/cell`, 'rahim', {
    task: build,
    date: day(2),
    hours: '5',
  });
  expect(refused.status).toBe(409);
  expect(refused.json.type).toContain('several-lines');
});

test('a person’s week is theirs; last week’s tasks are proposed', async () => {
  const hers = await call('GET', `${T}/week?date=${today}`, 'sumi');
  expect(hers.json.rows).toEqual([]);
  // Next week: Rahim's tasks of this week are proposed, with nothing in them.
  const next = await call('GET', `${T}/week?date=${day(7)}`, 'rahim');
  expect(next.json.rows.map((r: Json) => [r.task.name, r.proposed, r.total])).toEqual([
    ['Build', true, '0.00'],
    ['Design', true, '0.00'],
  ]);
});

test('the timer is the server’s: one a person, stopped from anywhere, logged on its day', async () => {
  expect((await call('GET', `${T}/timer`, 'rahim')).json).toEqual({ timer: null });
  expect((await call('POST', `${T}/timer/stop`, 'rahim', {})).status).toBe(409);
  const started = await call('POST', `${T}/timer`, 'rahim', { task: design, note: 'Sketches' });
  expect(started.status, JSON.stringify(started.json)).toBe(201);
  expect(started.json.timer).toMatchObject({
    task: { id: design, name: 'Design' },
    project: { name: 'Website' },
    note: 'Sketches',
  });
  expect(started.json.stopped).toBeNull();
  // Private to its person.
  expect((await call('GET', `${T}/timer`, 'sumi')).json).toEqual({ timer: null });
  // It has run 50 minutes (the server's clock: moved back in the database).
  await sql("UPDATE project_timer SET started_at = now() - interval '50 minutes'");
  const running = await call('GET', `${T}/timer`, 'rahim');
  expect(running.json.timer.seconds).toBeGreaterThanOrEqual(3000);
  expect((await call('GET', `${T}/week?date=${today}`, 'rahim')).json.timer).not.toBeNull();

  // Another timer started: the first is stopped and logged, with its note.
  const second = await call('POST', `${T}/timer`, 'rahim', { task: build });
  expect(second.status).toBe(201);
  expect(second.json.stopped).toMatchObject({ task: design, forgotten: false });
  expect(Number(second.json.stopped.hours)).toBeGreaterThanOrEqual(0.84);
  expect(Number(second.json.stopped.hours)).toBeLessThan(0.9);
  expect(await sql('SELECT 1 FROM project_timer')).toHaveLength(1);
  const [logged] = await sql<{ hours: string; description: string }>(
    "SELECT hours, description FROM project_timesheet WHERE description = 'Sketches'",
  );
  expect(Number(logged?.hours)).toBeGreaterThanOrEqual(0.84);

  // Dropped: nothing is logged.
  const before = (await sql('SELECT 1 FROM project_timesheet')).length;
  expect((await call('POST', `${T}/timer/discard`, 'rahim', {})).json).toEqual({ discarded: true });
  expect((await sql('SELECT 1 FROM project_timesheet')).length).toBe(before);
  expect((await call('GET', `${T}/timer`, 'rahim')).json).toEqual({ timer: null });
  // A task that is not there.
  expect((await call('POST', `${T}/timer`, 'rahim', { task: 999_999 })).status).toBe(404);
});

test('a forgotten timer does not log a night', async () => {
  expect((await call('POST', `${T}/timer`, 'sumi', { task: design })).status).toBe(201);
  await sql("UPDATE project_timer SET started_at = now() - interval '30 hours'");
  const stopped = await call('POST', `${T}/timer/stop`, 'sumi', {});
  expect(stopped.status, JSON.stringify(stopped.json)).toBe(200);
  expect(stopped.json.logged.forgotten).toBe(true);
  expect(Number(stopped.json.logged.hours)).toBeLessThanOrEqual(12);
  expect(Number(stopped.json.logged.hours)).toBeGreaterThan(0);
  const [line] = await sql<{ description: string; date: string }>(
    'SELECT description, date::text FROM project_timesheet WHERE user_id = (SELECT id FROM res_users WHERE login = $1)',
    ['sumi'],
  );
  expect(line?.description).toContain('timer stopped by itself');
  // On the day it started — in the working calendar's time zone, so that day in UTC or the one after —, not now.
  const day = (hoursAgo: number) =>
    new Date(Date.now() - hoursAgo * 3_600_000).toISOString().slice(0, 10);
  expect([day(30), day(6)]).toContain(line?.date);
});

test('the step of the company is kept: a timer rounds up to it, a cell off it is refused', async () => {
  await sql("UPDATE res_company SET project_timesheet_step = 'quarter'");
  expect((await call('POST', `${T}/timer`, 'rahim', { task: build })).status).toBe(201);
  await sql("UPDATE project_timer SET started_at = now() - interval '10 minutes'");
  const stopped = await call('POST', `${T}/timer/stop`, 'rahim', {});
  expect(stopped.json.logged.hours).toBe('0.25');
  const off = await call('PUT', `${T}/cell`, 'rahim', { task: design, date: day(4), hours: '1.1' });
  expect(off.status).toBe(422);
  expect(JSON.stringify(off.json)).toContain('steps');
});
