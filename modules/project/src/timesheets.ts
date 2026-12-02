/**
 * The week's timesheet and the timer (RFC 0041, item 2).
 *
 * - `GET  /api/v1/timesheets/week?date=`     the week of that day: its days with what the person's working calendar
 *   expects, a row per task with its cells (hours, how many lines, locked), the totals, the running timer
 * - `PUT  /api/v1/timesheets/cell`           `{ task, date, hours }`: sets a cell — creates, changes or removes its
 *   one line; refused when the cell has several lines or a locked one
 * - `GET  /api/v1/timesheets/timer`          the person's running timer, with the seconds it has run
 * - `POST /api/v1/timesheets/timer`          `{ task, note? }`: starts it (a running one is stopped and logged first)
 * - `POST /api/v1/timesheets/timer/stop`     stops it and logs its hours on the day it started
 * - `POST /api/v1/timesheets/timer/discard`  drops it, logging nothing
 *
 * The grid reads and writes `project.timesheet` **as the person**, so every rule of timesheets applies unchanged.
 * The timer is the server's: it keeps when it started, so it survives a closed tab and is stopped from any device.
 */
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { dateIn, hoursOn, instantOf, minutesOn, type Schedule, scheduleOf } from '@kosh/worktime';
import type { Env } from './.kosh/bindings.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;
/** A timer nobody stopped counts at most this long when its day has no working hours left. */
export const TIMER_CAP_HOURS = 12;

export type TimesheetStep = 'none' | 'quarter' | 'half' | 'whole';
const STEP_HOURS: Readonly<Record<TimesheetStep, number>> = {
  none: 0.01,
  quarter: 0.25,
  half: 0.5,
  whole: 1,
};

/** Seconds as hours, rounded **up** to the company's timesheet step (a hundredth of an hour without one). */
export function roundUpHours(seconds: number, step: TimesheetStep): string {
  if (seconds <= 0) return '0.00';
  const unit = STEP_HOURS[step];
  // In hundredths of an hour, so that the arithmetic is whole numbers.
  const hundredths = Math.ceil((seconds / 36 - 1e-9) / (unit * 100)) * unit * 100;
  return (Math.max(unit * 100, hundredths) / 100).toFixed(2);
}

/**
 * When a timer started at `startedAt` ends, stopped at `now`. Stopped the same day within
 * {@link TIMER_CAP_HOURS}: at `now`. Otherwise it was **forgotten**, and counts until the end of the working day it
 * started on — by the person's calendar —, or, started after hours, until midnight or the cap, whichever is first.
 */
export function timerEnd(
  startedAt: Date,
  now: Date,
  schedule: Schedule,
): { readonly end: Date; readonly forgotten: boolean } {
  const day = dateIn(startedAt, schedule.tz);
  const sameDay = dateIn(now, schedule.tz) === day;
  const elapsed = now.getTime() - startedAt.getTime();
  if (sameDay && elapsed <= TIMER_CAP_HOURS * HOUR) return { end: now, forgotten: false };
  const windows = hoursOn(schedule, day);
  const last = windows[windows.length - 1];
  const dayEnd = last === undefined ? null : instantOf(day, last[1], schedule.tz);
  const cap = startedAt.getTime() + TIMER_CAP_HOURS * HOUR;
  if (dayEnd !== null && dayEnd > startedAt.getTime())
    return { end: new Date(Math.min(dayEnd, cap, now.getTime())), forgotten: true };
  const midnight = instantOf(day, 24 * 60, schedule.tz);
  return {
    end: new Date(Math.min(cap, midnight, now.getTime())),
    forgotten: true,
  };
}

/** `1.5`, `1,5` or `1:30` as hours with two decimals, or null when it is not an amount of hours in a day. */
export function parseHours(text: string): string | null {
  const said = text.trim().replace(',', '.');
  if (said === '') return '0.00';
  const clock = /^(\d{1,2}):([0-5]\d)$/.exec(said);
  const hours = clock === null ? Number(said) : Number(clock[1]) + Number(clock[2]) / 60;
  if (clock === null && !/^\d{1,2}(\.\d{1,2})?$/.test(said)) return null;
  if (!Number.isFinite(hours) || hours < 0 || hours > 24) return null;
  return hours.toFixed(2);
}

const mondayOf = (date: string): string => {
  const t = Date.parse(`${date}T00:00:00Z`);
  const weekday = (new Date(t).getUTCDay() + 6) % 7;
  return new Date(t - weekday * DAY).toISOString().slice(0, 10);
};
const plusDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const isDate = (value: unknown): value is string =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(value) &&
  !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
const idOf = (value: unknown, what: string): number => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0)
    throw new HttpProblem(400, 'invalid-id', 'Invalid request', `${what} is a record id.`);
  return n;
};

interface Cell {
  hours: string;
  /** The lines behind the cell: one is edited in place, several are opened. */
  lines: number;
  locked: boolean;
}
export interface WeekRow {
  readonly task: { readonly id: number; readonly name: string };
  readonly project: { readonly id: number; readonly name: string };
  /** By date. A day without hours is absent. */
  readonly cells: Readonly<Record<string, Cell>>;
  readonly total: string;
  /** Logged last week and not yet this one: proposed, with nothing in it. */
  readonly proposed: boolean;
}

/** The running timer of the caller as the page shows it, or null. */
async function myTimer(env: Env) {
  const [timer] = await env
    .model('project.timer')
    .search({ where: { user: env.uid } as never, limit: 1 })
    .then((r) => r.load({ task: { project: true } }));
  if (timer === undefined) return null;
  return {
    id: timer.id as number,
    task: { id: timer.task.id as number, name: timer.task.name },
    project: { id: timer.task.project.id as number, name: timer.task.project.name },
    note: timer.note ?? '',
    startedAt: timer.startedAt.toISOString(),
    seconds: Math.max(0, Math.floor((env.now().getTime() - timer.startedAt.getTime()) / 1000)),
  };
}

/** The company's timesheet step (readable by everyone who logs time). */
async function stepOf(env: Env): Promise<TimesheetStep> {
  const [row] = await env.asSuperuser(
    { reason: 'timesheet step' },
    (su) =>
      su.sql<{ step: string | null }>`
      SELECT project_timesheet_step AS step FROM res_company WHERE id = ${env.companyId as number}`,
  );
  const step = row?.step ?? 'none';
  return step === 'quarter' || step === 'half' || step === 'whole' ? step : 'none';
}

/**
 * Stops the caller's timer and logs it: the hours from its start to its end ({@link timerEnd}), rounded up to the
 * company's step, on the day it started — added to that day's one line of the task, else a new line —, written
 * **as the person**, so that what they may not log is refused. Returns what was logged, or null without a timer.
 */
export async function stopTimer(env: Env): Promise<{
  readonly task: number;
  readonly date: string;
  readonly hours: string;
  readonly forgotten: boolean;
} | null> {
  const [timer] = await env
    .model('project.timer')
    .search({ where: { user: env.uid } as never, limit: 1 })
    .then((r) => r.load({ task: true }));
  if (timer === undefined) return null;
  // The person's working calendar, in its own time zone: the day the timer started on is a day of that calendar.
  const around = dateIn(timer.startedAt, 'UTC');
  const schedule = await scheduleOf(env as never, {
    from: plusDays(around, -1),
    to: plusDays(around, 1),
    user: env.uid as number,
  });
  const day = dateIn(timer.startedAt, schedule.tz);
  const { end, forgotten } = timerEnd(timer.startedAt, env.now(), schedule);
  const hours = roundUpHours((end.getTime() - timer.startedAt.getTime()) / 1000, await stepOf(env));
  const task = timer.task.id as number;
  const lines = await env
    .model('project.timesheet')
    .search({ where: { user: env.uid, task, date: day } as never })
    .then((r) => r.load(['hours']));
  const note = [timer.note ?? '', forgotten ? '(timer stopped by itself)' : '']
    .filter((s) => s !== '')
    .join(' ');
  const [only] = [...lines];
  if (lines.length === 1 && only !== undefined && note === '')
    await env
      .model('project.timesheet')
      .browse([only.id] as never)
      .write({ hours: only.hours.plus(hours).toFixed(2) } as never);
  else
    await env
      .model('project.timesheet')
      .create([{ task, date: day, hours, ...(note === '' ? {} : { description: note }) }] as never);
  await env.flush();
  await env.asSuperuser({ reason: 'timer stopped' }, async (su) => {
    await su
      .model('project.timer')
      .browse([timer.id] as never)
      .unlink();
    await su.flush();
  });
  return { task, date: day, hours, forgotten };
}

export function registerTimesheetRoutes(context: ModuleContext): void {
  const { app } = context;

  app.get('/api/v1/timesheets/week', async (request) => {
    const asked = (request.query as { date?: unknown }).date;
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const from = mondayOf(isDate(asked) ? asked : env.today());
        const to = plusDays(from, 6);
        const days = Array.from({ length: 7 }, (_, i) => plusDays(from, i));
        const lines = await env
          .model('project.timesheet')
          .search({
            where: { user: env.uid, date: { gte: plusDays(from, -7), lte: to } } as never,
            order: ['date asc', 'id asc'] as never,
            limit: 5000,
          })
          .then((r) => r.load({ task: { project: true } }));
        const locked = new Set(
          lines.length === 0
            ? []
            : (await env.model('project.timesheet').browse(lines.ids).lockedLines()).map(Number),
        );
        const rows = new Map<
          number,
          {
            task: WeekRow['task'];
            project: WeekRow['project'];
            cells: Record<string, Cell>;
            before: boolean;
          }
        >();
        for (const l of lines) {
          const id = l.task.id as number;
          const row = rows.get(id) ?? {
            task: { id, name: l.task.name },
            project: { id: l.task.project.id as number, name: l.task.project.name },
            cells: {},
            before: false,
          };
          rows.set(id, row);
          const date = String(l.date);
          if (date < from) {
            row.before = true;
            continue;
          }
          const cell = row.cells[date] ?? { hours: '0.00', lines: 0, locked: false };
          cell.hours = (Number(cell.hours) + Number(l.hours)).toFixed(2);
          cell.lines += 1;
          cell.locked = cell.locked || locked.has(l.id as number);
          row.cells[date] = cell;
        }
        const schedule = await scheduleOf(env as never, { from, to, user: env.uid as number });
        const sum = (values: readonly string[]): string =>
          values.reduce((total, v) => total + Number(v), 0).toFixed(2);
        const out: WeekRow[] = [...rows.values()]
          .map((r) => ({
            task: r.task,
            project: r.project,
            cells: r.cells,
            total: sum(Object.values(r.cells).map((c) => c.hours)),
            proposed: Object.keys(r.cells).length === 0,
          }))
          .sort(
            (a, b) =>
              a.project.name.localeCompare(b.project.name) ||
              a.task.name.localeCompare(b.task.name),
          );
        return {
          from,
          to,
          today: env.today(),
          step: await stepOf(env),
          days: days.map((date) => ({
            date,
            expected: (minutesOn(schedule, date) / 60).toFixed(2),
            logged: sum(out.map((r) => r.cells[date]?.hours ?? '0')),
          })),
          rows: out,
          total: sum(out.map((r) => r.total)),
          expected: sum(days.map((d) => (minutesOn(schedule, d) / 60).toFixed(2))),
          timer: await myTimer(env),
        };
      },
      // The working calendar and the company's step are read as the system, which a read-only request cannot do.
      { write: true },
    );
  });

  app.put('/api/v1/timesheets/cell', async (request) => {
    const body = (request.body ?? {}) as { task?: unknown; date?: unknown; hours?: unknown };
    const task = idOf(body.task, 'task');
    if (!isDate(body.date))
      throw new HttpProblem(400, 'invalid-date', 'Invalid request', 'date is a day: YYYY-MM-DD.');
    const date = body.date;
    const hours = parseHours(String(body.hours ?? ''));
    if (hours === null)
      throw new HttpProblem(
        422,
        'invalid-hours',
        'Not hours',
        'Hours are a number from 0 to 24: 1.5, or 1:30.',
      );
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const lines = await env
          .model('project.timesheet')
          .search({ where: { user: env.uid, task, date } as never });
        if (lines.length > 1)
          throw new HttpProblem(
            409,
            'several-lines',
            'Several entries',
            'This day has several entries on the task, each with its own note: open them to change one.',
          );
        if (
          lines.length === 1 &&
          (await env.model('project.timesheet').browse(lines.ids).lockedLines()).length > 0
        )
          throw new HttpProblem(
            409,
            'locked',
            'Locked',
            'These hours are submitted or approved: they are no longer changed here.',
          );
        if (Number(hours) === 0) {
          if (lines.length === 1) await lines.unlink();
        } else if (lines.length === 1) await lines.write({ hours } as never);
        else await env.model('project.timesheet').create([{ task, date, hours }] as never);
        await env.flush();
        return { task, date, hours };
      },
      { write: true },
    );
  });

  app.get('/api/v1/timesheets/timer', async (request) =>
    request.env(async (raw) => ({ timer: await myTimer(raw as unknown as Env) })),
  );

  app.post('/api/v1/timesheets/timer', async (request, reply) => {
    const body = (request.body ?? {}) as { task?: unknown; note?: unknown };
    const task = idOf(body.task, 'task');
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) : '';
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        // A task the person may read: one they may not log on is refused when the hours are written.
        const [found] = await env
          .model('project.task')
          .search({ where: { id: task } as never, limit: 1 });
        if (found === undefined)
          throw new HttpProblem(404, 'not-found', 'Not found', 'There is no such task for you.');
        // One timer a person: a running one is stopped and logged first.
        const stopped = await stopTimer(env);
        await env.asSuperuser({ reason: 'timer started' }, async (su) => {
          await su
            .model('project.timer')
            .create([{ user: env.uid, task, startedAt: su.now(), note }] as never);
          await su.flush();
        });
        void reply.code(201);
        return { timer: await myTimer(env), stopped };
      },
      { write: true },
    );
  });

  app.post('/api/v1/timesheets/timer/stop', async (request) =>
    request.env(
      async (raw) => {
        const logged = await stopTimer(raw as unknown as Env);
        if (logged === null)
          throw new HttpProblem(409, 'no-timer', 'No timer', 'No timer is running.');
        return { logged };
      },
      { write: true },
    ),
  );

  app.post('/api/v1/timesheets/timer/discard', async (request) =>
    request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const mine = await env
          .model('project.timer')
          .search({ where: { user: env.uid } as never, limit: 1 });
        if (mine.length === 0)
          throw new HttpProblem(409, 'no-timer', 'No timer', 'No timer is running.');
        await env.asSuperuser({ reason: 'timer discarded' }, async (su) => {
          await su.model('project.timer').browse(mine.ids).unlink();
          await su.flush();
        });
        return { discarded: true };
      },
      { write: true },
    ),
  );
}
