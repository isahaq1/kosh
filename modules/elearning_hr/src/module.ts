/**
 * The data layer of the Learning ↔ Workforce bridge (RFC 0038 step 10, part 4):
 *
 * - an **assignment** also names departments and employment types: everyone employed in them is asked to take the
 *   course, a new joiner too, by the same rule that keeps an assignment true (`extraPeople`);
 * - a **course** may teach a skill at a level: completing it gives the employee that level, unless they hold a
 *   higher one;
 * - a person's **manager** is told once when their mandatory training is overdue.
 */
import { elearningShutro } from '@kosh/elearning';
import { hrShutro } from '@kosh/hr';
import { hrAppraisalShutro } from '@kosh/hr_appraisal';
import { orm } from '@kosh/server/orm';
import { defineModule, type Env, extendModel, f, type Records } from './.kosh/bindings.js';

export const AssignmentByOrganisation = extendModel('elearning.assignment', {
  fields: {
    departments: f.many2many('hr.department', {
      relation: 'elearning_assignment_department',
      label: 'Departments',
      help: 'Everyone employed in these departments must complete the course, those who join later too.',
    }),
    employmentTypes: f.many2many('hr.contract.type', {
      relation: 'elearning_assignment_contract_type',
      label: 'Employment types',
      help: 'Everyone with a running contract of these types must complete the course.',
    }),
  },
  overrides: {
    // The users of the active employees in the assignment's departments, or with a running contract of its
    // employment types. As the system, on one assignment.
    extraPeople: async function (this: unknown, next: () => Promise<number[]>): Promise<number[]> {
      const before = await next();
      const assignments = this as Records<'elearning.assignment'>;
      const su = assignments.env as unknown as Env;
      const [a] = await assignments.load({ departments: true, employmentTypes: true });
      if (a === undefined) return before;
      const departments = [...a.departments].map((d) => d.id as number);
      const types = [...a.employmentTypes].map((t) => t.id as number);
      if (departments.length === 0 && types.length === 0) return before;
      const found = await su.sql<{ user_id: number }>`
        SELECT DISTINCT e.user_id
          FROM hr_employee e
         WHERE e.active AND e.user_id IS NOT NULL
           AND (e.department_id = ANY(${departments}::bigint[])
                OR EXISTS (SELECT 1 FROM hr_contract c
                            WHERE c.employee_id = e.id AND c.state = 'running'
                              AND c.employment_type_id = ANY(${types}::bigint[])))`;
      return [...new Set([...before, ...found.map((r) => Number(r.user_id))])];
    },
  },
});

export const CourseSkill = extendModel('elearning.course', {
  fields: {
    skill: f.many2one('hr.skill', {
      ondelete: 'set null',
      label: 'Teaches the skill',
      help: 'Completing the course gives the employee this skill.',
    }),
    skillLevel: f.many2one('hr.skill.level', {
      ondelete: 'set null',
      label: 'At the level',
      help: 'The level the course gives. Someone who holds a higher one keeps it.',
    }),
  },
});

/**
 * A course was completed: its skill is given to the person's employee record at the course's level, unless they
 * hold that level or a higher one. **As the system.** Returns the employee skill's id, or null when nothing changed.
 */
export async function giveSkill(su: Env, enrolment: number): Promise<number | null> {
  const [e] = await su
    .model('elearning.enrolment')
    .browse([enrolment] as never)
    .load({ course: { skill: true, skillLevel: true }, user: true });
  const skill = e?.course.skill ?? null;
  const level = e?.course.skillLevel ?? null;
  if (e === undefined || e.state !== 'completed' || skill === null || level === null) return null;
  const [employee] = await su
    .model('hr.employee')
    .search({ where: { user: e.user.id } as never, limit: 1 });
  if (employee === undefined) return null;
  const [held] = await su
    .model('hr.employee.skill')
    .search({ where: { employee: employee.id, skill: skill.id } as never, limit: 1 })
    .then((r) => r.load({ level: true }));
  if (held === undefined) {
    const made = await su
      .model('hr.employee.skill')
      .create([{ employee: employee.id, skill: skill.id, level: level.id }] as never);
    await su.flush();
    return made.ids[0] as number;
  }
  if ((held.level.progress ?? 0) >= (level.progress ?? 0)) return null;
  await su
    .model('hr.employee.skill')
    .browse([held.id] as never)
    .write({ level: level.id } as never);
  await su.flush();
  return held.id as number;
}

const TEXTS = {
  en: (person: string, course: string, date: string) =>
    `${person}’s mandatory training “${course}” was due on ${date} and is not completed.`,
  bn: (person: string, course: string, date: string) =>
    `${person}-এর বাধ্যতামূলক প্রশিক্ষণ “${course}” ${date} তারিখের মধ্যে শেষ হওয়ার কথা ছিল, এখনো সম্পন্ন হয়নি।`,
} as const;

/** What a manager is told, in their language (Bangla for `bn…`, English otherwise). */
export const managerNotice = (
  lang: string | null | undefined,
  person: string,
  course: string,
  date: string,
): string => TEXTS[lang?.startsWith('bn') === true ? 'bn' : 'en'](person, course, date);

/**
 * Mandatory training is overdue: the person's manager — the user of their employee record's manager — is told.
 * **As the system**; the event is emitted once per enrolment, so the manager is told once. Returns the manager's
 * user, or null when the person has none.
 */
export async function tellManager(su: Env, enrolment: number): Promise<number | null> {
  const [e] = await su
    .model('elearning.enrolment')
    .browse([enrolment] as never)
    .load({ course: true, user: true });
  if (e === undefined) return null;
  const [employee] = await su
    .model('hr.employee')
    .search({ where: { user: e.user.id } as never, limit: 1 })
    .then((r) => r.load({ manager: { user: true } }));
  const manager = employee?.manager?.user ?? null;
  if (manager === null || manager === undefined || manager.id === e.user.id) return null;
  await su.emit('automation.notify', {
    model: 'elearning.enrolment',
    id: e.id,
    users: [manager.id],
    text: managerNotice(manager.lang, e.user.name, e.course.name, e.dueDate ?? su.today()),
  });
  return manager.id as number;
}

export const elearningHrShutro = defineModule({
  name: 'elearning_hr',
  version: '0.1.0',
  depends: [elearningShutro, hrShutro, hrAppraisalShutro],
  groups: [
    orm.defineGroup({
      code: 'elearning_hr.user',
      label: 'Training by department, skills from courses',
      implies: ['elearning.user', 'hr.user'],
    }),
  ],
  models: [],
  extensions: [AssignmentByOrganisation, CourseSkill],
});
