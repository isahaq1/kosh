/**
 * Mandatory training (RFC 0038 step 10, part 3b): an **assignment** makes a course mandatory for named people,
 * due so many days after it applies to each. Activating it enrols them at once; after that the server keeps it
 * true — a person added later, or one whose certificate lapsed, is enrolled again with a new due date —, tells
 * each person once when their training is overdue and once before their certificate lapses, and answers the
 * question an auditor asks: **the training matrix**, people × mandatory courses.
 */
import type { Env } from './.kosh/bindings.js';

/** Days before a certificate lapses at which its holder is reminded. */
export const EXPIRY_NOTICE_DAYS = 30;

const addDays = (date: string, days: number): string => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * Who an assignment is for, **as the system**: the active people it names and those another app adds through
 * `extraPeople` (a department's people, by the Workforce bridge), each once, with their names.
 */
export async function peopleOf(su: Env, assignment: number): Promise<Map<number, string>> {
  const [a] = await su
    .model('elearning.assignment')
    .browse([assignment] as never)
    .load({ users: true });
  const people = new Map<number, string>();
  if (a === undefined) return people;
  for (const u of a.users) if (u.active !== false) people.set(u.id as number, u.name);
  const others = (
    await su
      .model('elearning.assignment')
      .browse([assignment] as never)
      .extraPeople()
  ).filter((id) => !people.has(id));
  if (others.length > 0)
    for (const u of await su
      .model('res.users')
      .search({ where: { id: { in: others } } as never })
      .then((r) => r.load(['name'])))
      people.set(u.id as number, u.name);
  return people;
}

/**
 * Makes an active assignment true, **as the system**: each of its people without a current enrolment on the
 * course is enrolled, mandatory, due `dueDays` from today; one enrolled by themselves and not finished becomes
 * mandatory with that due date. Returns how many enrolments were made or made mandatory.
 */
export async function applyAssignment(su: Env, assignment: number): Promise<number> {
  const [a] = await su
    .model('elearning.assignment')
    .browse([assignment] as never)
    .load({ course: true });
  if (a === undefined || a.state !== 'active' || a.course.state !== 'published') return 0;
  const people = [...(await peopleOf(su, assignment)).keys()];
  if (people.length === 0) return 0;
  const course = a.course.id as number;
  const due = addDays(su.today(), a.dueDays ?? 0);
  const current = await su
    .model('elearning.enrolment')
    .search({ where: { course, user: { in: people }, current: true } as never })
    .then((r) => r.load({ user: true }));
  const byUser = new Map([...current].map((e) => [e.user.id as number, e]));
  const fresh = people.filter((u) => !byUser.has(u));
  if (fresh.length > 0)
    await su
      .model('elearning.enrolment')
      .create(
        fresh.map((user) => ({ course, user, mandatory: true, assignment, dueDate: due })) as never,
      );
  // Enrolled by themselves, not finished: mandatory from now, with the date.
  const optional = [...current].filter(
    (e) => e.mandatory !== true && (e.state === 'enrolled' || e.state === 'in_progress'),
  );
  if (optional.length > 0)
    await su
      .model('elearning.enrolment')
      .browse(optional.map((e) => e.id) as never)
      .write({ mandatory: true, assignment, dueDate: due } as never);
  // Completed by themselves: it counts, and is mandatory to keep.
  const done = [...current].filter((e) => e.mandatory !== true && e.state === 'completed');
  if (done.length > 0)
    await su
      .model('elearning.enrolment')
      .browse(done.map((e) => e.id) as never)
      .write({ mandatory: true, assignment } as never);
  await su.flush();
  return fresh.length + optional.length;
}

/** Every active assignment of the company made true. Returns how many enrolments changed. */
export async function applyAssignments(su: Env): Promise<number> {
  const active = await su
    .model('elearning.assignment')
    .search({ where: { state: 'active' } as never, limit: 1000 });
  let changed = 0;
  for (const id of active.ids) changed += await applyAssignment(su, id as number);
  return changed;
}

const NOTICES = {
  en: {
    overdue: (course: string, date: string) =>
      `Your mandatory training “${course}” was due on ${date}. Open Learning › My learning to finish it.`,
    expiring: (course: string, date: string) =>
      `Your certificate for “${course}” is valid until ${date}. When it lapses, the course is to be taken again.`,
  },
  bn: {
    overdue: (course: string, date: string) =>
      `আপনার বাধ্যতামূলক প্রশিক্ষণ “${course}” ${date} তারিখের মধ্যে শেষ করার কথা ছিল। শেষ করতে লার্নিং › আমার শেখা খুলুন।`,
    expiring: (course: string, date: string) =>
      `“${course}” কোর্সে আপনার সনদের মেয়াদ ${date} পর্যন্ত। মেয়াদ শেষ হলে কোর্সটি আবার করতে হবে।`,
  },
} as const;

/** The notice in the person's language (Bangla for `bn…`, English otherwise). */
export function trainingNotice(
  kind: 'overdue' | 'expiring',
  lang: string | null | undefined,
  course: string,
  date: string,
): string {
  return NOTICES[lang?.startsWith('bn') === true ? 'bn' : 'en'][kind](course, date);
}

/**
 * Tells people, **as the system**, once each: whose mandatory training is past its due date
 * (`elearning.training.overdue`), and whose certificate lapses within {@link EXPIRY_NOTICE_DAYS} days. Each gets
 * an in-app notification in their language. Returns how many were told of each.
 */
export async function tellPeople(su: Env): Promise<{ overdue: number; expiring: number }> {
  const today = su.today();
  const tell = async (
    kind: 'overdue' | 'expiring',
    where: Record<string, unknown>,
    told: 'overdueTold' | 'expiringTold',
    dateOf: (e: { dueDate?: string | null; validUntil?: string | null }) => string,
  ): Promise<number> => {
    const found = await su
      .model('elearning.enrolment')
      .search({ where: { ...where, current: true, [told]: null } as never, limit: 1000 })
      .then((r) => r.load({ user: true, course: true }));
    for (const e of found) {
      if (kind === 'overdue') await su.emit('elearning.training.overdue', { id: e.id });
      await su.emit('automation.notify', {
        model: 'elearning.enrolment',
        id: e.id,
        users: [e.user.id],
        text: trainingNotice(kind, e.user.lang, e.course.name, dateOf(e)),
      });
    }
    if (found.length > 0) await found.write({ [told]: su.now() } as never);
    return found.length;
  };
  const overdue = await tell(
    'overdue',
    { mandatory: true, state: { in: ['enrolled', 'in_progress'] }, dueDate: { lt: today } },
    'overdueTold',
    (e) => e.dueDate ?? today,
  );
  const expiring = await tell(
    'expiring',
    {
      state: 'completed',
      validUntil: { gte: today, lte: addDays(today, EXPIRY_NOTICE_DAYS) },
    },
    'expiringTold',
    (e) => e.validUntil ?? today,
  );
  await su.flush();
  return { overdue, expiring };
}

/** Where a person stands on a mandatory course. */
export type MatrixStatus = 'valid' | 'due' | 'overdue' | 'lapsed' | 'missing';

export interface MatrixCell {
  readonly status: MatrixStatus;
  /** The date that matters: until when it is valid, or by when it is due. */
  readonly date: string | null;
  readonly progress: number;
}
export interface Matrix {
  readonly courses: readonly { readonly id: number; readonly name: string }[];
  readonly people: readonly {
    readonly id: number;
    readonly name: string;
    /** By course id; a course not mandatory for the person is absent. */
    readonly cells: Readonly<Record<number, MatrixCell>>;
  }[];
  readonly totals: Readonly<Record<MatrixStatus, number>>;
}

/**
 * The training matrix, **as the system** (the caller is checked by the route): for every person an active
 * assignment names, where they stand on its course — valid (with until when), due, overdue, lapsed, or missing
 * when no enrolment exists yet.
 */
export async function trainingMatrix(su: Env): Promise<Matrix> {
  const today = su.today();
  const assignments = await su
    .model('elearning.assignment')
    .search({ where: { state: 'active' } as never, limit: 1000 })
    .then((r) => r.load({ course: true }));
  const courses = new Map<number, string>();
  const people = new Map<number, string>();
  const wanted = new Set<string>(); // `${user}:${course}`
  for (const a of assignments) {
    courses.set(a.course.id as number, a.course.name);
    for (const [id, name] of await peopleOf(su, a.id as number)) {
      people.set(id, name);
      wanted.add(`${id}:${a.course.id}`);
    }
  }
  const cells = new Map<string, MatrixCell>();
  if (wanted.size > 0) {
    const enrolments = await su
      .model('elearning.enrolment')
      .search({
        where: { course: { in: [...courses.keys()] }, user: { in: [...people.keys()] } } as never,
        order: ['id asc'] as never,
        limit: 100_000,
      })
      .then((r) => r.load({ user: true, course: true }));
    for (const e of enrolments) {
      const key = `${e.user.id}:${e.course.id}`;
      if (!wanted.has(key)) continue;
      const cell: MatrixCell =
        e.state === 'completed'
          ? e.validUntil !== null && e.validUntil !== undefined && e.validUntil < today
            ? { status: 'lapsed', date: e.validUntil, progress: 100 }
            : { status: 'valid', date: e.validUntil ?? null, progress: 100 }
          : e.state === 'lapsed'
            ? { status: 'lapsed', date: e.validUntil ?? null, progress: 100 }
            : {
                status:
                  e.dueDate !== null && e.dueDate !== undefined && e.dueDate < today
                    ? 'overdue'
                    : 'due',
                date: e.dueDate ?? null,
                progress: e.progress ?? 0,
              };
      // The current enrolment says where the person stands; a lapsed one only when there is no other.
      if (e.current === true || !cells.has(key)) cells.set(key, cell);
    }
  }
  const totals: Record<MatrixStatus, number> = {
    valid: 0,
    due: 0,
    overdue: 0,
    lapsed: 0,
    missing: 0,
  };
  const rows = [...people]
    .sort((a, b) => a[1].localeCompare(b[1]))
    .map(([id, name]) => {
      const mine: Record<number, MatrixCell> = {};
      for (const course of courses.keys()) {
        if (!wanted.has(`${id}:${course}`)) continue;
        const cell = cells.get(`${id}:${course}`) ?? { status: 'missing', date: null, progress: 0 };
        mine[course] = cell;
        totals[cell.status] += 1;
      }
      return { id, name, cells: mine };
    });
  return {
    courses: [...courses]
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([id, name]) => ({ id, name })),
    people: rows,
    totals,
  };
}
