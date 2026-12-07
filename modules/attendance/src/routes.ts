/**
 * Attendance's routes (RFC 0024 §2.2):
 *
 * - `GET  /api/v1/attendance/me`                   the user's employee, whether checked in and since when, today's day
 * - `POST /api/v1/attendance/punch`                `{ latitude?, longitude? }`: the user checks in or out from the
 *                                                  phone — inside a site's radius where its geofence is on
 * - `GET  /api/v1/attendance/kiosk/people`         kiosks: the people who check in there (names only)
 * - `POST /api/v1/attendance/kiosk/punch`          kiosks: `{ badge }` or `{ employee, pin }`; five wrong PINs lock
 *                                                  the person at the kiosks for 15 minutes
 * - `POST /api/v1/attendance/employees/:id/pin`    managers: `{ pin }` (4 to 8 digits), stored hashed
 * - `POST /api/v1/attendance/import`               managers: `{ format: 'zkteco' | 'csv', content }`
 * - `POST /api/v1/attendance/days/compute`         managers: `{ from, to, employees?, department? }` → `{ written, queued, people }`:
 *                                                  up to 5 000 person-days at once, more in the background
 * - `GET  /api/v1/attendance/days/batches/:batch`  managers: how far a computation in the background is
 *
 * Every night the days of yesterday are computed for everybody, in the background (`enqueueYesterday`).
 * - `GET  /api/v1/attendance/formats`              the device file formats
 */
import { audit, HttpProblem, hashPassword, type ModuleContext, verifyPassword } from '@kosh/server';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import {
  DEVICE_FORMATS,
  distanceMetres,
  importPunches,
  localDate,
  punch,
  recomputeDays,
  timeZoneOf,
} from './days.js';

type Row = Record<string, unknown>;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCK_AFTER = 5;
const LOCK_MS = 15 * 60_000;

/** Wrong PINs per employee at the kiosks of this node: `{ count, until }`. */
const failures = new Map<number, { count: number; until: number }>();

const isManager = (env: Env) => env.administrator || env.groups.has('attendance.manager');
const asProblem = (error: unknown): never => {
  if (error instanceof orm.ValidationError)
    throw new HttpProblem(422, 'invalid', 'Not possible', error.message);
  throw error;
};

/** The job that computes the days of one chunk of people (RFC 0039 §5b). */
export const DAYS_JOB = 'attendance.days';
/** Up to this many person-days are computed in the request; more go to the job, a chunk of people a job. */
export const INLINE_PERSON_DAYS = 5_000;
/** People a job. */
const JOB_PEOPLE = 500;

/** What `shutro.work` gives back: a worker tests drain and the server starts. */
interface Worker {
  drain(): Promise<number>;
  start(): void;
  stop(): Promise<void>;
}

/** The worker of the days computed in the background; tests `drain()` it, the server starts it. */
export function attendanceWorker(context: Pick<ModuleContext, 'shutro'>): Worker {
  return context.shutro.work(
    {
      [DAYS_JOB]: async (payload, raw) => {
        const { from, to, employees } = payload as {
          from: string;
          to: string;
          employees: number[];
        };
        await (raw as unknown as Env).asSuperuser({ reason: 'attendance days' }, async (su) => {
          await recomputeDays(su as unknown as Env, employees, from, to);
          await (su as unknown as Env).flush();
        });
      },
    },
    { pollMs: 1000 },
  ) as unknown as Worker;
}

/** Enqueues the days of `employees` from `from` to `to`, a job per chunk of people; returns the number of jobs. */
export async function enqueueDays(
  env: Env,
  employees: readonly number[],
  from: string,
  to: string,
  /** What makes the jobs' keys: the same batch is enqueued once. */
  batch: string,
): Promise<number> {
  let jobs = 0;
  for (let i = 0; i < employees.length; i += JOB_PEOPLE) {
    await env.enqueue(
      DAYS_JOB,
      { from, to, employees: employees.slice(i, i + JOB_PEOPLE) },
      { key: `${DAYS_JOB}:${batch}:${i / JOB_PEOPLE}` },
    );
    jobs += 1;
  }
  return jobs;
}

/**
 * Every night, for every company: yesterday's days of everybody — so a person who did not come is absent
 * without anybody asking (a day is otherwise computed only when its person punches). Enqueued once per company
 * and date, whatever the number of servers and of ticks.
 */
export async function enqueueYesterday(
  context: Pick<ModuleContext, 'shutro'>,
  /** The moment "today" is read from (tests). */
  now: Date = new Date(),
): Promise<number> {
  const companies = await context.shutro.bootstrap(
    { reason: 'attendance days of yesterday' },
    async (env) => (await (env as unknown as Env).model('res.company').search({})).ids.map(Number),
  );
  let jobs = 0;
  for (const company of companies)
    jobs += await context.shutro.bootstrap(
      { reason: 'attendance days of yesterday', company },
      async (raw) => {
        const env = raw as unknown as Env;
        const tz = await timeZoneOf(env);
        const today = localDate(now, tz);
        const yesterday = new Date(`${today}T00:00:00Z`);
        yesterday.setUTCDate(yesterday.getUTCDate() - 1);
        const date = yesterday.toISOString().slice(0, 10);
        // Once per company and date: a job's key stops a second one only while the first waits, so the
        // night's first job — waiting, running or done — is looked for.
        const batch = `nightly:${company}:${date}`;
        const [done] = await env.sql<{ id: string | number }>`
          SELECT id FROM shutro_job WHERE key = ${`${DAYS_JOB}:${batch}:0`} LIMIT 1`;
        if (done !== undefined) return 0;
        const people = (
          await env.model('hr.employee').search({ where: { company: company as never } })
        ).ids.map(Number);
        return enqueueDays(env, people, date, date, batch);
      },
    );
  return jobs;
}

export function registerAttendanceRoutes(context: ModuleContext): void {
  const { app } = context;
  // Background work is off in the CLI and in the tests that drive the worker themselves.
  if (process.env['KOSH_SCHEDULES'] !== 'off') {
    const running = attendanceWorker(context);
    running.start();
    const nightly = () =>
      void enqueueYesterday(context).catch((error) =>
        app.log.error({ err: error }, 'attendance days of yesterday'),
      );
    // Hourly: the first tick after midnight enqueues the day; the others find it enqueued already.
    const timer = setInterval(nightly, 3_600_000);
    timer.unref();
    app.addHook('onClose', async () => {
      clearInterval(timer);
      await running.stop();
    });
  }
  const managers = (env: Env) => {
    if (!isManager(env))
      throw new HttpProblem(
        403,
        'access',
        'Attendance managers',
        'This needs the Attendance manager role.',
      );
  };
  /** The user's own employee. @throws {HttpProblem} 404 without one */
  const ownEmployee = async (su: Env, uid: number) => {
    const [e] = await (
      await su.model('hr.employee').search({ where: { user: uid as never }, limit: 1 })
    ).load({ company: true });
    if (e === undefined)
      throw new HttpProblem(
        404,
        'no-employee',
        'Not an employee',
        'Ask HR to add you as an employee.',
      );
    return e;
  };

  app.get('/api/v1/attendance/me', async (request) =>
    request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        return env.asSuperuser({ reason: 'own attendance' }, async (su) => {
          // Not an employee yet: the page says so and how to become one (an answer, not an error; a punch still
          // refuses).
          const [own] = await su
            .model('hr.employee')
            .search({ where: { user: env.uid as never }, limit: 1 });
          if (own === undefined) return { employee: null, checkedInSince: null, today: null };
          const e = await ownEmployee(su, env.uid);
          const [open] = await (
            await su
              .model('attendance.record')
              .search({ where: { employee: e.id, checkOut: { isNull: true } }, limit: 1 })
          ).load(['checkIn']);
          const tz = await timeZoneOf(su);
          const [today] = await (
            await su
              .model('attendance.day')
              .search({ where: { employee: e.id, date: localDate(new Date(), tz) }, limit: 1 })
          ).load(['status', 'workedHours', 'lateMinutes', 'overtimeHours']);
          return {
            employee: { id: e.id, name: e.name },
            checkedInSince: open === undefined ? null : open.checkIn.toISOString(),
            today:
              today === undefined
                ? null
                : {
                    status: today.status,
                    workedHours: today.workedHours.toString(),
                    lateMinutes: today.lateMinutes,
                    overtimeHours: today.overtimeHours.toString(),
                  },
          };
        });
      },
      { write: true },
    ),
  );

  app.post('/api/v1/attendance/punch', async (request) => {
    const body = (request.body ?? {}) as Row;
    const lat = typeof body['latitude'] === 'number' ? body['latitude'] : null;
    const lon = typeof body['longitude'] === 'number' ? body['longitude'] : null;
    if (
      (lat === null) !== (lon === null) ||
      (lat !== null && (Math.abs(lat) > 90 || Math.abs(lon as number) > 180))
    )
      throw new HttpProblem(
        422,
        'invalid-location',
        'Invalid location',
        'Send latitude and longitude together.',
      );
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('attendance.user'))
          throw new HttpProblem(403, 'access', 'Attendance', 'This needs access to Attendance.');
        return env.asSuperuser({ reason: 'check in from the phone' }, async (su) => {
          const e = await ownEmployee(su, env.uid);
          // The nearest site with coordinates; its geofence decides.
          const sites = [
            ...(await (
              await su.model('attendance.site').search({
                where: { company: e.company.id, latitude: { isNull: false } },
              })
            ).load(['latitude', 'longitude', 'radius', 'geofence', 'name'])),
          ];
          let site: number | null = null;
          let inside: boolean | null = null;
          let distance: number | null = null;
          // On approved home office today (RFC 0039 §3) the person is not asked to be at a site.
          const today = su.today();
          const atHome =
            (
              await su.model('hr.remote').search({
                where: {
                  employee: e.id,
                  state: 'approved',
                  dateFrom: { lte: today },
                  dateTo: { gte: today },
                },
                limit: 1,
              })
            ).length > 0;
          if (sites.length > 0 && !atHome) {
            const fenced = sites.some((s) => s.geofence);
            if (lat === null || lon === null) {
              if (fenced)
                throw new HttpProblem(
                  422,
                  'location-needed',
                  'Location needed',
                  'Allow the location so the check-in is on site.',
                );
            } else {
              const measured = sites
                .map((s) => ({
                  s,
                  d: distanceMetres(
                    { lat, lon },
                    { lat: Number(s.latitude), lon: Number(s.longitude) },
                  ),
                }))
                .sort((a, b) => a.d - b.d);
              const nearest = measured[0] as (typeof measured)[number];
              site = nearest.s.id;
              distance = nearest.d;
              inside = nearest.d <= nearest.s.radius;
              if (!inside && nearest.s.geofence)
                throw new HttpProblem(
                  422,
                  'outside-site',
                  'Not on site',
                  `You are ${nearest.d} m from ${nearest.s.name}; check in within ${nearest.s.radius} m.`,
                );
            }
          }
          const out = await punch(su, e.id, new Date(), {
            source: 'phone',
            site,
            inside,
            distance,
          }).catch(asProblem);
          return out;
        });
      },
      { write: true },
    );
  });

  app.get('/api/v1/attendance/kiosk/people', async (request) =>
    request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('attendance.kiosk') && !isManager(env))
          throw new HttpProblem(403, 'access', 'Kiosk', 'This needs the kiosk role.');
        return env.asSuperuser({ reason: 'kiosk people' }, async (su) => ({
          people: [
            ...(await (
              await su.model('hr.employee').search({
                where: { company: env.companyId as never, attendancePin: { isNull: false } },
              })
            ).load(['name'])),
          ]
            .map((e) => ({ id: e.id, name: e.name }))
            .sort((a, b) => a.name.localeCompare(b.name)),
        }));
      },
      { write: true }, // the system read is audited
    ),
  );

  app.post('/api/v1/attendance/kiosk/punch', async (request) => {
    const body = (request.body ?? {}) as Row;
    const badge = typeof body['badge'] === 'string' ? body['badge'].trim() : '';
    const pin = typeof body['pin'] === 'string' ? body['pin'] : '';
    const employee = Number(body['employee']);
    const site = body['site'] === undefined || body['site'] === null ? null : Number(body['site']);
    if (badge === '' && (!Number.isSafeInteger(employee) || pin === ''))
      throw new HttpProblem(
        422,
        'who',
        'Who is it?',
        'Scan the badge, or choose your name and type your PIN.',
      );
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('attendance.kiosk') && !isManager(env))
          throw new HttpProblem(403, 'access', 'Kiosk', 'This needs the kiosk role.');
        return env.asSuperuser({ reason: 'kiosk check-in' }, async (su) => {
          let who: { id: number; name: string } | undefined;
          if (badge !== '') {
            const [e] = await (
              await su.model('hr.employee').search({
                where: { attendanceBadge: badge, company: env.companyId as never },
                limit: 1,
              })
            ).load(['name']);
            if (e === undefined)
              throw new HttpProblem(
                404,
                'unknown-badge',
                'Unknown badge',
                'This badge belongs to nobody here.',
              );
            who = { id: e.id, name: e.name };
          } else {
            const lock = failures.get(employee);
            if (lock !== undefined && lock.until > Date.now())
              throw new HttpProblem(
                429,
                'locked',
                'Locked',
                'Too many wrong PINs: try again in 15 minutes.',
              );
            const [e] = await (
              await su.model('hr.employee').search({
                where: { id: employee as never, company: env.companyId as never },
                limit: 1,
              })
            ).load(['name', 'attendancePin']);
            const ok = e?.attendancePin != null && (await verifyPassword(pin, e.attendancePin));
            if (e === undefined || !ok) {
              const count = (lock?.until ?? 0) > Date.now() ? 0 : (lock?.count ?? 0) + 1;
              failures.set(employee, {
                count: count >= LOCK_AFTER ? 0 : count,
                until: count >= LOCK_AFTER ? Date.now() + LOCK_MS : 0,
              });
              await audit(env, {
                kind: 'attendance.kiosk_pin_failed',
                summary: `A wrong kiosk PIN for employee ${employee}.`,
                targetModel: 'hr.employee',
                targetId: employee,
                ip: request.ip,
              });
              throw new HttpProblem(401, 'wrong-pin', 'Wrong PIN', 'The PIN does not match.');
            }
            failures.delete(employee);
            who = { id: e.id, name: e.name };
          }
          const out = await punch(su, who.id, new Date(), { source: 'kiosk', site }).catch(
            asProblem,
          );
          return { ...out, employee: who };
        });
      },
      { write: true },
    );
  });

  app.post('/api/v1/attendance/employees/:id/pin', async (request) => {
    const id = Number((request.params as { id?: string }).id);
    const pin = (request.body as Row | null)?.['pin'];
    if (typeof pin !== 'string' || !/^\d{4,8}$/.test(pin))
      throw new HttpProblem(422, 'invalid-pin', 'Invalid PIN', 'A PIN is 4 to 8 digits.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        managers(env);
        const hashed = await hashPassword(pin);
        return env.asSuperuser({ reason: 'kiosk PIN' }, async (su) => {
          const found = await su
            .model('hr.employee')
            .search({ where: { id: id as never }, limit: 1 });
          if (found.length === 0)
            throw new HttpProblem(
              404,
              'missing-record',
              'Not found',
              `There is no employee ${id}.`,
            );
          await found.write({ attendancePin: hashed } as never);
          await audit(env, {
            kind: 'attendance.pin_set',
            summary: `Kiosk PIN set for employee ${id}.`,
            targetModel: 'hr.employee',
            targetId: id,
            ip: request.ip,
          });
          await su.flush();
          return { id, pin: true };
        });
      },
      { write: true },
    );
  });

  app.get('/api/v1/attendance/formats', async () => ({
    formats: DEVICE_FORMATS.map((f) => ({ key: f.key, label: f.label })),
  }));

  app.post('/api/v1/attendance/import', async (request) => {
    const body = (request.body ?? {}) as Row;
    const format = DEVICE_FORMATS.find((f) => f.key === body['format']);
    const content = body['content'];
    if (format === undefined || typeof content !== 'string' || content.length > 5_000_000)
      throw new HttpProblem(
        422,
        'invalid-file',
        'Invalid file',
        `Give the format (${DEVICE_FORMATS.map((f) => f.key).join(', ')}) and the file's text.`,
      );
    const punches = format.parse(content);
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        managers(env);
        return env.asSuperuser({ reason: 'device import' }, async (su) => {
          const result = await importPunches(su, punches).catch(asProblem);
          await audit(env, {
            kind: 'attendance.imported',
            summary: `${result.imported} punches imported from a ${format.label} file.`,
            details: { ...result },
            ip: request.ip,
          });
          return { read: punches.length, ...result };
        });
      },
      { write: true },
    );
  });

  // How far a computation in the background is (RFC 0039): its jobs by state — waiting, at work, done, given up.
  app.get('/api/v1/attendance/days/batches/:batch', async (request) => {
    const batch = String((request.params as { batch?: unknown }).batch ?? '');
    if (!/^asked:\d+:\d{4}-\d{2}-\d{2}:\d{4}-\d{2}-\d{2}:\d+$/.test(batch))
      throw new HttpProblem(
        400,
        'invalid-batch',
        'Which computation',
        'Give the batch the computation returned.',
      );
    return request.env(async (raw) => {
      const env = raw as unknown as Env;
      managers(env);
      const rows = await env.sql<{ state: string; n: string | number }>`
        SELECT state, count(*) AS n FROM shutro_job
         WHERE name = ${DAYS_JOB} AND company_id = ${env.companyId as number}
           AND key LIKE ${`${DAYS_JOB}:${batch}:%`}
         GROUP BY state`;
      const of = (state: string) => Number(rows.find((r) => r.state === state)?.n ?? 0);
      const jobs = rows.reduce((sum, r) => sum + Number(r.n), 0);
      return {
        jobs,
        waiting: of('pending'),
        running: of('running'),
        done: of('done'),
        failed: of('dead'),
      };
    });
  });

  app.post('/api/v1/attendance/days/compute', async (request) => {
    const body = (request.body ?? {}) as Row;
    const from = body['from'];
    const to = body['to'];
    if (
      typeof from !== 'string' ||
      typeof to !== 'string' ||
      !DATE.test(from) ||
      !DATE.test(to) ||
      to < from
    )
      throw new HttpProblem(
        422,
        'invalid-dates',
        'Invalid dates',
        'Give from and to as YYYY-MM-DD, in order.',
      );
    if (Date.parse(to) - Date.parse(from) > 92 * 86_400_000)
      throw new HttpProblem(422, 'too-long', 'Too long', 'Compute at most three months at a time.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        managers(env);
        return env.asSuperuser({ reason: 'attendance days' }, async (su) => {
          // Everybody of the company, the people given, or one department's (a department of thousands is
          // computed on its own, without the rest of the company).
          const department = Number(body['department']);
          const ids = Array.isArray(body['employees'])
            ? (body['employees'] as unknown[]).map(Number)
            : (
                await su.model('hr.employee').search({
                  where: {
                    company: env.companyId as never,
                    ...(Number.isInteger(department) && department > 0
                      ? { department: department as never }
                      : {}),
                  },
                })
              ).ids.map(Number);
          // A day for a few thousand people is computed here; more — a month for a large company — in the
          // background, a job per 500 people, and the answer says how many jobs were made.
          const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
          if (ids.length * days > INLINE_PERSON_DAYS) {
            const batch = `asked:${env.uid}:${from}:${to}:${Date.now()}`;
            const queued = await enqueueDays(env, ids, from, to, batch);
            return { written: 0, queued, people: ids.length, batch };
          }
          const written = await recomputeDays(su, ids, from, to);
          await su.flush();
          return { written, queued: 0, people: ids.length };
        });
      },
      { write: true },
    );
  });
}
