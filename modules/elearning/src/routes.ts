/**
 * Learning's routes (RFC 0038, step 10): the catalogue and a course as its learner sees them, enrolling, a lesson's
 * content, and marking a lesson done — the one place progress is written.
 *
 * - `GET  /api/v1/learning/catalogue`              the courses one may take, with one's own progress on each
 * - `GET  /api/v1/learning/courses/:id`            a course: its lessons, which are done, which are still locked
 * - `POST /api/v1/learning/courses/:id/enrol`      enrols oneself on an open, published course
 * - `POST /api/v1/learning/courses/:id/assign`     `{ users }`: a Learning manager enrols people
 * - `GET  /api/v1/learning/lessons/:id`            a lesson's content, for the enrolled, once it is open to them
 * - `POST /api/v1/learning/lessons/:id/done`       marks it done; the enrolment's progress and state follow
 * - `POST /api/v1/learning/lessons/:id/attempt`    starts a try at a quiz: a one-time link to its survey
 *
 * A quiz (part 2) is not marked done by hand: its survey's scored response, announced by Surveys
 * (`survey.response.received`), is recorded on the try by {@link recordQuizResponse}, and a try at or above the
 * course's pass mark does the lesson.
 *
 * Reads run as the person, so their record rules decide what exists for them. Progress is written as the system,
 * after the route has checked that the lesson is the person's to do.
 */

import { type Cell, workbook } from '@kosh/reporting';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { inviteAbout } from '@kosh/survey';
import type { Env } from './.kosh/bindings.js';
import {
  type CertificateLanguage,
  checkCertificate,
  issueCertificate,
  lapseCertificates,
  renderCertificate,
} from './certificates.js';
import {
  applyAssignment,
  applyAssignments,
  type MatrixStatus,
  tellPeople,
  trainingMatrix,
} from './training.js';

/** What a quiz's invitation says it is about: the try it belongs to. */
export const ATTEMPT_MODEL = 'elearning.attempt';
type Worker = ReturnType<ModuleContext['shutro']['subscribe']>;

const idOf = (value: unknown, what: string): number => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0)
    throw new HttpProblem(400, 'invalid-id', 'Invalid request', `${what} is a record id.`);
  return n;
};
const notFound = (what: string): never => {
  throw new HttpProblem(404, 'not-found', 'Not found', `There is no such ${what} for you.`);
};

interface LessonRow {
  readonly id: number;
  readonly name: string;
  readonly section: string | null;
  readonly kind: string;
  readonly minutes: number;
  readonly required: boolean;
}

/** The lessons a learner sees of a course, in order, with what is done and what is still locked. */
export function lessonsFor(
  lessons: readonly LessonRow[],
  done: ReadonlySet<number>,
  sequential: boolean,
): (LessonRow & { done: boolean; locked: boolean })[] {
  let open = true; // every required lesson so far is done
  return lessons.map((l) => {
    const isDone = done.has(l.id);
    const locked = sequential && !open && !isDone;
    if (l.required && !isDone) open = false;
    return { ...l, done: isDone, locked };
  });
}

/** The share of the required lessons that are done (of all lessons when none is required), in percent. */
export function progressOf(lessons: readonly LessonRow[], done: ReadonlySet<number>): number {
  const counted = lessons.some((l) => l.required) ? lessons.filter((l) => l.required) : lessons;
  if (counted.length === 0) return 0;
  return Math.floor((counted.filter((l) => done.has(l.id)).length * 100) / counted.length);
}

/**
 * Records a lesson as done on an enrolment, **as the system** (`su`): once per lesson, then the enrolment's
 * progress, its start and — with the last required lesson — its completion. The caller has checked that the
 * lesson is the person's to do.
 */
export async function recordLessonDone(
  su: Env,
  enrolment: number,
  lesson: number,
  rows: readonly LessonRow[],
): Promise<{ done: true; progress: number; state: string; next: number | null }> {
  // One at a time per enrolment: two lessons finished at once both count.
  await su.sql`SELECT id FROM elearning_enrolment WHERE id = ${enrolment} FOR UPDATE`;
  const already = await su
    .model('elearning.progress')
    .search({ where: { enrolment } as never })
    .then((r) => r.load({ lesson: true }));
  const done = new Set([...already].map((p) => p.lesson.id as number));
  if (!done.has(lesson)) {
    await su.model('elearning.progress').create([{ enrolment, lesson, doneAt: su.now() }] as never);
    done.add(lesson);
  }
  const progress = progressOf(rows, done);
  const records = su.model('elearning.enrolment').browse([enrolment] as never);
  const [current] = await records.load(['state']);
  const state = current?.state ?? 'enrolled';
  if (state !== 'completed') {
    const finished = progress === 100;
    await records.write({
      progress,
      ...(state === 'enrolled' ? { startedAt: su.now() } : {}),
      ...(finished ? { completedAt: su.now() } : {}),
    } as never);
    if (finished) {
      await records.complete();
      await su.flush();
      // Completed: its certificate, numbered, sealed and signed (part 3).
      await issueCertificate(su, enrolment);
    } else if (state === 'enrolled') await records.start();
  }
  await su.flush();
  const [after] = await records.load(['state', 'progress']);
  return {
    done: true,
    progress: after?.progress ?? progress,
    state: after?.state ?? state,
    // The next lesson still to do, in order.
    next: rows.find((l) => !done.has(l.id))?.id ?? null,
  };
}

/**
 * A survey response is in (part 2): when it answers a try at a quiz, the try takes its score and its result
 * against the course's pass mark — a quiz whose questions give no points is passed by answering —, once; a passed
 * try does the lesson. **As the system.** Returns the try's id, or null when the response is not a quiz's.
 */
export async function recordQuizResponse(su: Env, response: number): Promise<number | null> {
  const [answered] = await su
    .model('survey.response')
    .browse([response] as never)
    .load({ invitation: true });
  const invitation = answered?.invitation ?? null;
  if (answered === undefined || invitation === null || invitation.resModel !== ATTEMPT_MODEL)
    return null;
  const id = Number(invitation.resId);
  await su.sql`SELECT id FROM elearning_attempt WHERE id = ${id} FOR UPDATE`;
  const [attempt] = await su
    .model('elearning.attempt')
    .search({ where: { id } as never, limit: 1 })
    .then((r) => r.load({ enrolment: { course: true }, lesson: true }));
  if (attempt === undefined || attempt.result !== 'open') return null; // recorded already
  const percent = answered.percent ?? null;
  const passMark = attempt.enrolment.course.passMark ?? 0;
  const passed = percent === null || Number(percent) >= passMark;
  await su
    .model('elearning.attempt')
    .browse([id] as never)
    .write({
      response,
      percent,
      result: passed ? 'passed' : 'failed',
      finishedAt: su.now(),
    } as never);
  await su.flush();
  if (passed)
    await recordLessonDone(
      su,
      attempt.enrolment.id as number,
      attempt.lesson.id as number,
      await lessonRows(su, attempt.enrolment.course.id as number),
    );
  return id;
}

/**
 * Starts a try at a quiz, **as the system**: the try, and a one-time invitation to the quiz's survey that says it
 * is about this try — nothing is emailed, the link is answered from the lesson's page. Returns the try and its link.
 */
export async function startAttempt(
  su: Env,
  to: {
    readonly enrolment: number;
    readonly lesson: number;
    readonly quiz: number;
    readonly course: number;
    readonly user: number;
    readonly number: number;
    readonly lang: 'en' | 'bn';
  },
): Promise<{ attempt: number; number: number; link: string | null }> {
  const [person] = await su
    .model('res.users')
    .browse([to.user] as never)
    .load(['name']);
  const [course] = await su
    .model('elearning.course')
    .browse([to.course] as never)
    .load({ company: true });
  const attempts = await su.model('elearning.attempt').create([
    {
      enrolment: to.enrolment,
      lesson: to.lesson,
      number: to.number,
      startedAt: su.now(),
    },
  ] as never);
  await su.flush();
  const attempt = attempts.ids[0] as number;
  const invited = await inviteAbout(su as never, {
    survey: to.quiz,
    company: Number((course?.company as { id: number } | undefined)?.id ?? su.companyId),
    name: person?.name ?? 'Learner',
    email: null,
    lang: to.lang,
    resModel: ATTEMPT_MODEL,
    resId: attempt,
  });
  const [invitation] = await su
    .model('survey.invitation')
    .browse([invited.id] as never)
    .load(['link']);
  const link = invitation?.link ?? null;
  await su
    .model('elearning.attempt')
    .browse([attempt] as never)
    .write({ invitation: invited.id, link } as never);
  await su.flush();
  return { attempt, number: to.number, link };
}

/** The subscriber that scores quizzes from Surveys' responses; tests `drain()` it, the server starts it. */
export function elearningWorker(context: Pick<ModuleContext, 'shutro'>): Worker {
  return context.shutro.subscribe(
    'elearning.quiz_responses',
    'survey.response.received',
    async (event, env) => {
      const id = Number((event.payload as { id?: unknown } | null)?.id);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      await (env as unknown as Env).asSuperuser({ reason: 'learning: a quiz answered' }, (su) =>
        recordQuizResponse(su as unknown as Env, id).then(() => undefined),
      );
    },
    { pollMs: 3000 },
  );
}

/** A course's lessons as the caller may read them (their rules), in order. */
export async function lessonRows(env: Env, course: number): Promise<LessonRow[]> {
  const found = await env
    .model('elearning.lesson')
    .search({ where: { course } as never, order: ['sequence asc', 'id asc'] as never })
    .then((r) => r.load(['name', 'section', 'kind', 'minutes', 'required']));
  return [...found].map((l) => ({
    id: l.id as number,
    name: l.name,
    section: l.section ?? null,
    kind: l.kind,
    minutes: l.minutes ?? 0,
    required: l.required === true,
  }));
}

/** The caller's enrolment on a course with the lessons it has done, or null. */
async function myEnrolment(
  env: Env,
  course: number,
): Promise<{
  id: number;
  state: string;
  progress: number;
  mandatory: boolean;
  dueDate: string | null;
  certificate: { number: string; validUntil: string | null; verifyUrl: string | null } | null;
  done: Set<number>;
} | null> {
  const [enrolment] = await env
    .model('elearning.enrolment')
    .search({ where: { course, user: env.uid, current: true } as never, limit: 1 })
    .then((r) =>
      r.load([
        'state',
        'progress',
        'certificate',
        'validUntil',
        'verifyUrl',
        'mandatory',
        'dueDate',
      ]),
    );
  if (enrolment === undefined) return null;
  const done = await env
    .model('elearning.progress')
    .search({ where: { enrolment: enrolment.id } as never })
    .then((r) => r.load({ lesson: true }));
  return {
    id: enrolment.id as number,
    state: enrolment.state,
    progress: enrolment.progress ?? 0,
    mandatory: enrolment.mandatory === true,
    dueDate: enrolment.dueDate ?? null,
    certificate:
      (enrolment.certificate ?? '') === ''
        ? null
        : {
            number: enrolment.certificate as string,
            validUntil: enrolment.validUntil ?? null,
            verifyUrl: enrolment.verifyUrl ?? null,
          },
    done: new Set([...done].map((p) => p.lesson.id as number)),
  };
}

export function registerLearningRoutes(context: ModuleContext): void {
  const { app } = context;

  // A certificate checked by whoever holds it (part 3): no sign-in, the key in the address is all it takes; read
  // as the system, since a visitor has no rights. A page for people, the same as data for programs.
  const pub = { config: { auth: false } };
  const keyOf = (params: unknown): string => String((params as { key?: unknown }).key ?? '');
  const checked = (key: string) =>
    context.shutro.bootstrap({ reason: 'a certificate checked' }, (env) =>
      checkCertificate(env as unknown as Env, key),
    );
  app.get('/api/v1/public/learning/certificates/:key', pub, async (request, reply) => {
    const found = await checked(keyOf(request.params));
    void reply.header('cache-control', 'no-store');
    if (found === null)
      throw new HttpProblem(
        404,
        'unknown-certificate',
        'Not found',
        'No certificate has this address.',
      );
    return found;
  });
  app.get('/api/v1/public/learning/certificates/:key/page', pub, async (request, reply) => {
    const asked = String((request.query as { lang?: unknown }).lang ?? '');
    const language: CertificateLanguage =
      asked === 'bn' ||
      (asked === '' && String(request.headers['accept-language'] ?? '').startsWith('bn'))
        ? 'bn'
        : 'en';
    const found = await checked(keyOf(request.params));
    void reply
      .code(found === null ? 404 : 200)
      .type('text/html; charset=utf-8')
      .headers({
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      });
    return reply.send(renderCertificate(found, language));
  });

  // Every six hours, each company's certificates whose validity has run out lapse: done once, so a second server
  // finds nothing left.
  if (process.env['KOSH_SCHEDULES'] !== 'off') {
    const due = async (): Promise<void> => {
      try {
        const companies = await context.shutro.bootstrap(
          { reason: 'certificates lapsing' },
          (env) =>
            (env as unknown as Env)
              .model('res.company')
              .search({ where: {} })
              .then((found) => found.ids.map(Number)),
        );
        for (const company of companies)
          await context.shutro.bootstrap(
            { reason: 'certificates lapsing', company },
            async (env) => {
              const su = env as unknown as Env;
              await lapseCertificates(su);
              // Mandatory training kept true (a lapsed certificate is enrolled again), then people told.
              await applyAssignments(su);
              await tellPeople(su);
            },
          );
      } catch (error) {
        app.log.warn({ err: error }, 'certificates were not checked for their validity');
      }
    };
    const timer = setInterval(() => void due(), 6 * 60 * 60 * 1000);
    timer.unref();
    const first = setTimeout(() => void due(), 3 * 60 * 1000);
    first.unref();
    app.addHook('onClose', async () => {
      clearInterval(timer);
      clearTimeout(first);
    });
  }

  app.get('/api/v1/learning/catalogue', async (request) =>
    request.env(async (raw) => {
      const env = raw as unknown as Env;
      const courses = await env
        .model('elearning.course')
        // Published, or retired: a retired course stays for those enrolled on it (kept below).
        .search({
          where: { state: { in: ['published', 'archived'] } } as never,
          order: ['topic asc', 'name asc'] as never,
        })
        .then((r) =>
          r.load(['name', 'summary', 'topic', 'level', 'minutes', 'lessonCount', 'enrol', 'state']),
        );
      const mine = await env
        .model('elearning.enrolment')
        .search({ where: { user: env.uid, current: true } as never })
        .then((r) => r.load({ course: true }));
      const byCourse = new Map(
        [...mine].map((e) => [
          e.course.id as number,
          {
            state: e.state,
            progress: e.progress ?? 0,
            mandatory: e.mandatory === true,
            dueDate: e.dueDate ?? null,
          },
        ]),
      );
      return {
        courses: [...courses]
          .filter((c) => c.state === 'published' || byCourse.has(c.id as number))
          .map((c) => ({
            id: c.id,
            name: c.name,
            summary: c.summary ?? '',
            topic: c.topic ?? '',
            level: c.level,
            minutes: c.minutes ?? 0,
            lessons: c.lessonCount ?? 0,
            enrol: c.enrol,
            enrolment: byCourse.get(c.id as number) ?? null,
          })),
      };
    }),
  );

  app.get('/api/v1/learning/courses/:id', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    return request.env(async (raw) => {
      const env = raw as unknown as Env;
      const [course] = await env
        .model('elearning.course')
        .search({ where: { id, state: { in: ['published', 'archived'] } } as never, limit: 1 })
        .then((r) =>
          r.load([
            'state',
            'name',
            'summary',
            'description',
            'topic',
            'level',
            'minutes',
            'enrol',
            'sequential',
          ]),
        );
      if (course === undefined) return notFound('course');
      const enrolment = await myEnrolment(env, id);
      // A retired course is there only for those enrolled on it.
      if (course.state !== 'published' && enrolment === null) return notFound('course');
      const lessons = lessonsFor(
        await lessonRows(env, id),
        enrolment?.done ?? new Set(),
        course.sequential === true,
      );
      return {
        course: {
          id: course.id,
          name: course.name,
          summary: course.summary ?? '',
          description: course.description ?? '',
          topic: course.topic ?? '',
          level: course.level,
          minutes: course.minutes ?? 0,
          enrol: course.enrol,
          sequential: course.sequential === true,
        },
        enrolment:
          enrolment === null
            ? null
            : {
                id: enrolment.id,
                state: enrolment.state,
                progress: enrolment.progress,
                mandatory: enrolment.mandatory,
                dueDate: enrolment.dueDate,
                certificate: enrolment.certificate,
              },
        // Before enrolling one sees the plan, not what is open.
        lessons: lessons.map((l) => ({ ...l, locked: enrolment === null ? true : l.locked })),
      };
    });
  });

  /** Enrols `users` on a published course, skipping those enrolled already; returns how many were. */
  const enrolAll = async (env: Env, course: number, users: readonly number[]): Promise<number> =>
    env.asSuperuser({ reason: 'learning: enrol' }, async (su) => {
      const had = await su
        .model('elearning.enrolment')
        .search({ where: { course, user: { in: [...users] }, current: true } as never })
        .then((r) => r.load({ user: true }));
      const enrolled = new Set([...had].map((e) => e.user.id as number));
      const fresh = [...new Set(users)].filter((u) => !enrolled.has(u));
      if (fresh.length > 0)
        await su
          .model('elearning.enrolment')
          .create(fresh.map((user) => ({ course, user })) as never);
      await su.flush();
      return fresh.length;
    });

  app.post('/api/v1/learning/courses/:id/enrol', async (request, reply) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        // As the person: a course that is not theirs to see does not exist.
        const [course] = await env
          .model('elearning.course')
          .search({ where: { id, state: 'published' } as never, limit: 1 })
          .then((r) => r.load(['enrol']));
        if (course === undefined) return notFound('course');
        if (course.enrol !== 'open')
          throw new HttpProblem(
            403,
            'not-open',
            'Not open',
            'This course is given by a Learning manager: one does not enrol oneself.',
          );
        const made = await enrolAll(env, id, [env.uid as number]);
        void reply.code(made > 0 ? 201 : 200);
        return { enrolled: true, fresh: made > 0 };
      },
      { write: true },
    );
  });

  app.post('/api/v1/learning/courses/:id/assign', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    const body = (request.body ?? {}) as { users?: unknown };
    const users = Array.isArray(body.users) ? body.users.map((u) => idOf(u, 'users')) : [];
    if (users.length === 0 || users.length > 500)
      throw new HttpProblem(400, 'invalid-body', 'Invalid request', 'Give 1 to 500 people.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('elearning.manager'))
          throw new HttpProblem(
            403,
            'access',
            'Forbidden',
            'Only a Learning manager enrols other people.',
          );
        const [course] = await env
          .model('elearning.course')
          .search({ where: { id, state: 'published' } as never, limit: 1 });
        if (course === undefined)
          throw new HttpProblem(
            409,
            'not-published',
            'Not published',
            'People are enrolled on a published course.',
          );
        // People who exist and are active.
        const people = await env.asSuperuser(
          { reason: 'learning: people to enrol' },
          (su) =>
            su.sql<{ id: number }>`
            SELECT id FROM res_users WHERE id = ANY(${users}::bigint[]) AND active`,
        );
        if (people.length !== new Set(users).size)
          throw new HttpProblem(
            422,
            'unknown-user',
            'Unknown person',
            'One of the people is not an active user.',
          );
        return { enrolled: await enrolAll(env, id, users) };
      },
      { write: true },
    );
  });

  const managerOnly = (env: Env): void => {
    if (!env.administrator && !env.groups.has('elearning.manager'))
      throw new HttpProblem(
        403,
        'access',
        'Forbidden',
        'Mandatory training is managed by Learning managers.',
      );
  };

  // An active assignment made true now (a person was added): the server does it by itself within hours.
  app.post('/api/v1/learning/assignments/:id/apply', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        managerOnly(env);
        const [mine] = await env
          .model('elearning.assignment')
          .search({ where: { id } as never, limit: 1 });
        if (mine === undefined) return notFound('assignment');
        return {
          enrolled: await env.asSuperuser({ reason: 'learning: an assignment applied' }, (su) =>
            applyAssignment(su as unknown as Env, id),
          ),
        };
      },
      { write: true },
    );
  });

  // The training matrix: people × mandatory courses, on screen or as a workbook (`?format=xlsx`).
  app.get('/api/v1/learning/matrix', async (request, reply) => {
    const format = String((request.query as { format?: unknown }).format ?? '');
    const matrix = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        managerOnly(env);
        return env.asSuperuser({ reason: 'learning: the training matrix' }, (su) =>
          trainingMatrix(su as unknown as Env),
        );
      },
      { write: true },
    );
    if (format !== 'xlsx') return matrix;
    const said: Readonly<Record<MatrixStatus, string>> = {
      valid: 'Valid',
      due: 'Due',
      overdue: 'Overdue',
      lapsed: 'Lapsed',
      missing: 'Not enrolled',
    };
    const rows: Cell[][] = [
      ['Person', ...matrix.courses.map((c) => c.name)],
      ...matrix.people.map((person) => [
        person.name,
        ...matrix.courses.map((c): Cell => {
          const cell = person.cells[c.id];
          if (cell === undefined) return null;
          return cell.date === null ? said[cell.status] : `${said[cell.status]} ${cell.date}`;
        }),
      ]),
    ];
    void reply
      .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', 'attachment; filename="training-matrix.xlsx"');
    return reply.send(workbook([{ name: 'Training matrix', rows }]));
  });

  /** A lesson the caller may take now: readable, of a course they are enrolled on, not locked. */
  const myLesson = async (env: Env, id: number) => {
    const [lesson] = await env
      .model('elearning.lesson')
      .search({ where: { id } as never, limit: 1 })
      .then((r) => r.load({ course: true }));
    if (lesson === undefined) return notFound('lesson');
    const course = lesson.course.id as number;
    const enrolment = await myEnrolment(env, course);
    if (enrolment === null)
      throw new HttpProblem(
        403,
        'not-enrolled',
        'Not enrolled',
        'Enrol on the course to take its lessons.',
      );
    const rows = lessonsFor(
      await lessonRows(env, course),
      enrolment.done,
      lesson.course.sequential === true,
    );
    const row = rows.find((l) => l.id === id);
    if (row === undefined) return notFound('lesson');
    if (row.locked)
      throw new HttpProblem(
        409,
        'lesson-locked',
        'Not open yet',
        'This course is taken in order: finish the required lessons before this one.',
      );
    return { lesson, course, enrolment, rows, row };
  };

  /** The caller's tries at a quiz lesson, oldest first (their own, by their rules). */
  const myAttempts = async (env: Env, enrolment: number, lesson: number) =>
    [
      ...(await env
        .model('elearning.attempt')
        .search({ where: { enrolment, lesson } as never, order: ['number asc'] as never })
        .then((r) => r.load(['number', 'result', 'percent', 'link']))),
    ].map((a) => ({
      id: a.id as number,
      number: a.number ?? 1,
      result: a.result,
      percent: a.percent === null || a.percent === undefined ? null : Number(a.percent),
      // The link of a try not answered yet: where it is answered, once.
      link: a.result === 'open' ? (a.link ?? null) : null,
    }));

  app.get('/api/v1/learning/lessons/:id', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    return request.env(async (raw) => {
      const env = raw as unknown as Env;
      const { lesson, course, enrolment, rows, row } = await myLesson(env, id);
      const at = rows.findIndex((l) => l.id === id);
      return {
        id: lesson.id,
        course,
        name: lesson.name,
        kind: lesson.kind,
        body: lesson.body ?? '',
        videoUrl: lesson.videoUrl ?? '',
        minutes: lesson.minutes ?? 0,
        ...(lesson.kind === 'quiz'
          ? {
              quiz: {
                passMark: lesson.course.passMark ?? 0,
                attempts: await myAttempts(env, enrolment.id, id),
              },
            }
          : {}),
        done: row.done,
        previous: rows[at - 1]?.id ?? null,
        next: rows[at + 1]?.id ?? null,
      };
    });
  });

  app.post('/api/v1/learning/lessons/:id/done', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const { lesson, course, enrolment, rows } = await myLesson(env, id);
        if (lesson.kind === 'quiz')
          throw new HttpProblem(
            409,
            'quiz',
            'A quiz',
            'A quiz is done by passing it: start a try and answer its questions.',
          );
        const result = await env.asSuperuser({ reason: 'learning: lesson done' }, (su) =>
          recordLessonDone(su as unknown as Env, enrolment.id, id, rows),
        );
        return { course, ...result };
      },
      { write: true },
    );
  });

  app.post('/api/v1/learning/lessons/:id/attempt', async (request, reply) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const { lesson, enrolment, row } = await myLesson(env, id);
        if (lesson.kind !== 'quiz' || lesson.quiz === null || lesson.quiz === undefined)
          throw new HttpProblem(409, 'not-a-quiz', 'Not a quiz', 'This lesson is not a quiz.');
        if (row.done)
          throw new HttpProblem(409, 'quiz-passed', 'Passed', 'You have passed this quiz already.');
        const before = await myAttempts(env, enrolment.id, id);
        const open = before.find((a) => a.result === 'open');
        // A try started and not answered: the same link again, not a second try.
        if (open !== undefined) return { attempt: open.id, number: open.number, link: open.link };
        const quiz = (lesson.quiz as { id: number }).id;
        const made = await env.asSuperuser({ reason: 'learning: a quiz started' }, (su) =>
          startAttempt(su as unknown as Env, {
            enrolment: enrolment.id,
            lesson: id,
            quiz,
            course: lesson.course.id as number,
            user: env.uid as number,
            number: before.length + 1,
            lang: String(env.lang ?? '').startsWith('bn') ? 'bn' : 'en',
          }),
        );
        void reply.code(201);
        return made;
      },
      { write: true },
    );
  });
}
