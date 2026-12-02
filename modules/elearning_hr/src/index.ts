/**
 * @packageDocumentation
 * `@kosh/elearning_hr` (RFC 0038 step 10, part 4): the bridge between Learning and Workforce, proposed whenever
 * both apps are installed. Training is made mandatory for departments and employment types — new joiners
 * included —, a person's manager is told when it is overdue, and a completed course gives the employee the skill
 * it teaches.
 */
import { elearning } from '@kosh/elearning';
import { hr } from '@kosh/hr';
import { hrAppraisal } from '@kosh/hr_appraisal';
import { type DemoContext, defineModule } from '@kosh/modules-sdk';
import type { ModuleContext } from '@kosh/server';
import type { Env, Worker } from '@kosh/server/orm';
import { field } from '@kosh/views';
import { elearningHrShutro, giveSkill, tellManager } from './module.js';

export {
  AssignmentByOrganisation,
  CourseSkill,
  elearningHrShutro,
  giveSkill,
  managerNotice,
  tellManager,
} from './module.js';

/** The subscribers that give skills and tell managers (tests drain them, the server starts them). */
export function elearningHrWorkers(context: Pick<ModuleContext, 'shutro'>): Worker[] {
  const idOf = (payload: unknown): number | null => {
    const id = Number((payload as { id?: unknown } | null)?.id);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  };
  return [
    context.shutro.subscribe(
      'elearning_hr.skills',
      'elearning.course.completed',
      async (event, env) => {
        const id = idOf(event.payload);
        if (id !== null)
          await (env as unknown as Env).asSuperuser(
            { reason: 'a skill given by a completed course' },
            (su) => giveSkill(su as never, id).then(() => undefined),
          );
      },
      { pollMs: 5000 },
    ),
    context.shutro.subscribe(
      'elearning_hr.managers',
      'elearning.training.overdue',
      async (event, env) => {
        const id = idOf(event.payload);
        if (id !== null)
          await (env as unknown as Env).asSuperuser(
            { reason: 'a manager told of overdue training' },
            (su) => tellManager(su as never, id).then(() => undefined),
          );
      },
      { pollMs: 5000 },
    ),
  ];
}

/**
 * The demo's fire safety training becomes mandatory for a whole department and an employment type, and teaches a
 * skill — when Workforce's demo made them.
 */
async function elearningHrDemo(ctx: DemoContext): Promise<string> {
  const NAFISA = {
    login: 'nafisa',
    name: 'Nafisa Haque',
    groups: ['elearning.manager', 'hr.manager', 'hr_appraisal.manager'],
  } as const;
  return ctx.as(NAFISA, async (raw) => {
    const env = raw as Env;
    const first = async (model: string, where: unknown = {}): Promise<number | undefined> =>
      (
        await (
          env.model(model as never) as unknown as {
            search(q: unknown): Promise<{ ids: number[] }>;
          }
        ).search({ where, limit: 1 })
      ).ids[0];
    const writes = (model: string) =>
      env.model(model as never) as unknown as {
        browse(ids: number[]): { write(values: unknown): Promise<void> };
      };
    const assignment = await first('elearning.assignment');
    const department = await first('hr.department');
    const type = await first('hr.contract.type');
    if (assignment === undefined || department === undefined || type === undefined)
      return 'Learning ↔ Workforce: nothing to link';
    await writes('elearning.assignment')
      .browse([assignment])
      .write({ departments: { set: [department] }, employmentTypes: { set: [type] } });
    const course = await first('elearning.course', { name: 'Fire safety at work' });
    const skill = await first('hr.skill');
    const level = await first('hr.skill.level');
    if (course !== undefined && skill !== undefined && level !== undefined)
      await writes('elearning.course').browse([course]).write({ skill, skillLevel: level });
    await env.flush();
    return 'Learning ↔ Workforce: the fire safety training mandatory for a department and an employment type, teaching a skill';
  });
}

export const elearningHr: ReturnType<typeof defineModule> = defineModule({
  shutro: elearningHrShutro,
  kosh: '^0.1.0',
  hooks: { demo: elearningHrDemo },
  depends: [elearning, hr, hrAppraisal],
  bridge: [elearning, hr, hrAppraisal],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: {
      label: 'Training by department, skills from courses',
      groups: ['elearning_hr.user'],
    },
  },
  viewExtensions: [
    {
      view: 'elearning.assignment.form',
      operations: [
        {
          append: 'who',
          nodes: [
            field({ field: 'departments', id: 'assignment_departments' }),
            field({ field: 'employmentTypes', id: 'assignment_employment_types' }),
          ],
        },
      ],
    },
    {
      view: 'elearning.course.form',
      operations: [
        {
          append: 'taking',
          nodes: [
            field({ field: 'skill', id: 'course_skill' }),
            field({ field: 'skillLevel', id: 'course_skill_level' }),
          ],
        },
      ],
    },
  ],
  routes: (context: ModuleContext) => {
    if (process.env['KOSH_SCHEDULES'] === 'off') return;
    const workers = elearningHrWorkers(context);
    for (const w of workers) w.start();
    context.app.addHook('onClose', async () => {
      for (const w of workers) await w.stop();
    });
  },
});
