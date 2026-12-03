/**
 * The data layer of onboarding and offboarding (RFC 0041 item 6, part 1). A **plan** is a checklist for joining or
 * leaving: steps, each done by somebody — the employee, their manager or coach, the plan's owner or a named
 * person — so many days from the start date. A **checklist** is a plan started for one employee: started by itself
 * when a contract starts running (or ends, for offboarding), or by HR by hand. Each of its steps is an **activity**
 * of the person who does it, on the employee's record; the checklist reads its steps' done state from those
 * activities, so nothing is ticked twice.
 */
import { hrShutro } from '@kosh/hr';
import { messagingShutro } from '@kosh/messaging';
import { emitting } from '@kosh/server';
import { type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { compute, defineModel, defineModule, type Env, f, records } from './.kosh/bindings.js';

const READ = ['read'] as const;
const me = { $env: 'uid' } as const;
const ALL = ['read', 'write', 'create', 'unlink'] as const;
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;
const KINDS = { onboarding: 'Onboarding', offboarding: 'Offboarding' } as const;
const WHO = {
  employee: 'The employee',
  manager: 'Their manager',
  coach: 'Their coach',
  owner: 'The plan’s owner',
  user: 'A named person',
} as const;

export const OnboardingPlan = defineModel('hr.onboarding.plan', {
  label: 'Onboarding plan',
  recName: 'name',
  order: ['kind asc', 'name asc'],
  archivable: true,
  companyScoped: { required: true },
  access: { 'hr.user': READ, 'hr.manager': [...ALL, 'export', 'import'] },
  fields: {
    name: f.char({ required: true, translate: true }),
    kind: f.selection(KINDS, {
      required: true,
      default: 'onboarding',
      label: 'For',
      help: 'Joining or leaving: an onboarding plan starts with a contract, an offboarding plan when it ends.',
    }),
    employmentTypes: f.many2many('hr.contract.type', {
      relation: 'hr_onboarding_plan_type',
      label: 'Employment types',
      help: 'The contracts it starts for; every type when none is chosen.',
    }),
    departments: f.many2many('hr.department', {
      relation: 'hr_onboarding_plan_department',
      label: 'Departments',
      help: 'The departments it starts for; every department when none is chosen.',
    }),
    owner: f.many2one('res.users', {
      required: true,
      ondelete: 'restrict',
      label: 'Owner',
      help: 'Who in HR answers for the plan: their steps, and any step whose person cannot be found.',
    }),
    steps: f.one2many('hr.onboarding.plan.step', 'plan', { label: 'Steps' }),
  },
});

export const OnboardingPlanStep = defineModel('hr.onboarding.plan.step', {
  label: 'Onboarding plan step',
  order: ['plan asc', 'sequence asc', 'id asc'],
  access: { 'hr.user': READ, 'hr.manager': [...ALL, 'export', 'import'] },
  fields: {
    plan: f.many2one('hr.onboarding.plan', { required: true, ondelete: 'cascade' }),
    sequence: f.integer({ default: 10 }),
    name: f.char({ required: true, translate: true, label: 'Step' }),
    note: f.text({ label: 'What to do' }),
    assignTo: f.selection(WHO, {
      required: true,
      default: 'owner',
      label: 'Done by',
      help: 'Who does the step: the employee, their manager or coach, the plan’s owner, or a named person.',
    }),
    user: f.many2one('res.users', {
      ondelete: 'restrict',
      label: 'Person',
      help: 'The named person, when the step is done by one (IT, the front desk).',
    }),
    dueDays: f.integer({
      required: true,
      default: 0,
      label: 'Due (days from the start)',
      help: 'Days after the start date the step is due; before it when negative (−5: five days before the first day).',
    }),
  },
  sqlConstraints: {
    namedPerson: {
      check: orm.sql`assign_to <> 'user' OR user_id IS NOT NULL`,
      message: 'A step done by a named person names them.',
    },
  },
});

export const Onboarding = defineModel('hr.onboarding', {
  label: 'Onboarding checklist',
  recName: 'name',
  order: ['startDate desc', 'id desc'],
  companyScoped: { required: true },
  access: { 'hr.user': READ, 'hr.manager': [...ALL, 'export'] },
  rules: {
    // A checklist is read by its employee, their manager and whoever has a step on it; HR managers read all.
    involved: {
      groups: ['hr.user'],
      perms: ['read'],
      domain: {
        or: [
          { 'employee.user': me },
          { 'employee.manager.user': me },
          { steps: { any: { assignee: me } } },
        ],
      },
    },
    all: { groups: ['hr.manager'], perms: ['read'], domain: {} },
    // Written, and given up, while it is a draft: once started, its steps are people's activities.
    drafts: {
      groups: ['hr.manager'],
      perms: ['create', 'write', 'unlink'],
      domain: { state: 'draft' },
    },
  },
  fields: {
    name: f.char({
      required: true,
      readonly: true,
      sequence: { code: 'hr.onboarding' },
      label: 'Reference',
    }),
    employee: f.many2one('hr.employee', { required: true, ondelete: 'cascade' }),
    plan: f.many2one('hr.onboarding.plan', { required: true, ondelete: 'restrict' }),
    kind: f.selection(KINDS, {
      store: true,
      label: 'For',
      help: 'Joining or leaving, as its plan.',
      ...compute('hr.onboarding', 'kind', ['plan.kind'], (lists) => {
        for (const o of lists) o.kind = o.plan.kind;
      }),
    }),
    contract: f.many2one('hr.contract', {
      ondelete: 'set null',
      label: 'Contract',
      help: 'The contract whose start (or end) started it; empty when HR started it by hand.',
      groups: { write: [...SYSTEM] },
    }),
    startDate: f.date({ required: true, label: 'Start date' }),
    steps: f.one2many('hr.onboarding.step', 'onboarding', { label: 'Steps' }),
    progress: f.integer({
      store: true,
      label: 'Progress (%)',
      help: 'The share of its steps done.',
      ...compute('hr.onboarding', 'progress', ['steps.done'], (lists) => {
        for (const o of lists) {
          const steps = [...o.steps];
          o.progress =
            steps.length === 0
              ? 100
              : Math.round((steps.filter((s) => s.done === true).length * 100) / steps.length);
        }
      }),
    }),
    status: f.selection(
      { draft: 'Not started', open: 'In progress', done: 'Done' },
      {
        store: true,
        label: 'Status',
        help: 'Not started while a draft; in progress once started; done once every step is.',
        ...compute('hr.onboarding', 'status', ['state', 'steps.done'], (lists) => {
          for (const o of lists)
            o.status =
              o.state === 'draft'
                ? 'draft'
                : [...o.steps].every((s) => s.done === true)
                  ? 'done'
                  : 'open';
        }),
      },
    ),
    state: f.state({
      states: { draft: 'Draft', started: 'Started' },
      initial: 'draft',
      help: 'A draft is written by HR; started, each step is an activity of its person.',
      transitions: {
        begin: emitting('hr.onboarding.started', {
          from: ['draft'],
          to: 'started',
          // A plan with steps, not already under way for this employee.
          guard: records('hr.onboarding', async (lists) => {
            const out: number[] = [];
            for (const o of await lists.load({ plan: { steps: true } })) {
              const [other] = await lists.env.model('hr.onboarding').search({
                where: {
                  employee: o.employee.id,
                  plan: o.plan.id,
                  status: 'open',
                  id: { ne: o.id },
                } as never,
                limit: 1,
              });
              if ([...o.plan.steps].length === 0 || other !== undefined) out.push(o.id as number);
            }
            return out as never;
          }),
          message:
            'A checklist starts from a plan with steps, and once at a time: this plan is already under way for this employee, or has no steps.',
          after: records('hr.onboarding', async (lists): Promise<void> => {
            await lists.env.asSuperuser(
              { reason: 'onboarding steps as activities' },
              async (su) => {
                for (const id of lists.ids) await makeSteps(su as unknown as Env, id as number);
                await su.flush();
              },
            );
          }),
        }),
      },
    }),
  },
  sqlConstraints: {
    oncePerContract: {
      unique: ['contract', 'plan'],
      where: orm.sql`contract_id IS NOT NULL`,
      message: 'A contract starts each plan once.',
    },
  },
});

export const OnboardingStep = defineModel('hr.onboarding.step', {
  label: 'Onboarding step',
  order: ['onboarding asc', 'deadline asc', 'id asc'],
  access: { 'hr.user': READ, 'hr.manager': [...READ, 'export'] },
  rules: {
    involved: {
      groups: ['hr.user'],
      perms: ['read'],
      domain: {
        or: [
          { assignee: me },
          { 'onboarding.employee.user': me },
          { 'onboarding.employee.manager.user': me },
        ],
      },
    },
    all: { groups: ['hr.manager'], perms: ['read'], domain: {} },
  },
  fields: {
    onboarding: f.many2one('hr.onboarding', { required: true, ondelete: 'cascade' }),
    name: f.char({ required: true, label: 'Step' }),
    note: f.text({ label: 'What to do' }),
    assignee: f.many2one('res.users', { ondelete: 'set null', label: 'Done by' }),
    why: f.char({
      label: 'Given to',
      help: 'Why the step went to its person, when it is not who the plan says (a manager without a user).',
    }),
    deadline: f.date({ required: true, label: 'Due' }),
    activity: f.many2one('mail.activity', {
      ondelete: 'set null',
      label: 'Activity',
      groups: { write: [...SYSTEM] },
    }),
    done: f.boolean({
      store: true,
      label: 'Done',
      help: 'Marked done by its person, on their activity.',
      ...compute('hr.onboarding.step', 'done', ['activity.done'], (steps) => {
        for (const s of steps) s.done = s.activity?.done === true;
      }),
    }),
  },
});

/** A date-only value as `YYYY-MM-DD`. */
function isoDay(v: unknown): string {
  if (!(v instanceof Date)) return String(v ?? '').slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
}
const plusDays = (day: string, days: number): string => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * A started checklist's steps, **as the system**: each step of its plan an activity of its person on the employee's
 * record, due so many days from the start. Made once.
 */
async function makeSteps(su: Env, id: number): Promise<void> {
  const [list] = await su
    .model('hr.onboarding')
    .browse([id as never])
    .load({
      plan: { steps: { user: true }, owner: true },
      employee: { user: true, manager: { user: true }, coach: { user: true } },
      steps: true,
    });
  if (list === undefined || [...list.steps].length > 0) return;
  const { plan, employee } = list;
  const start = isoDay(list.startDate);
  const [todo] = (
    await su
      .model('mail.activity.type')
      .search({ where: { key: 'messaging.todo' } as never, limit: 1 })
  ).ids;
  const type =
    todo ??
    (await su.model('mail.activity.type').search({ order: ['sequence asc'], limit: 1 })).ids[0];
  const steps = [...plan.steps].sort(
    (a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || a.id - b.id,
  );
  for (const step of steps) {
    const wanted =
      step.assignTo === 'employee'
        ? { user: employee.user?.id ?? null, who: `${employee.name} has no user` }
        : step.assignTo === 'manager'
          ? {
              user: employee.manager?.user?.id ?? null,
              who:
                employee.manager === null
                  ? `${employee.name} has no manager`
                  : `${employee.manager.name} has no user`,
            }
          : step.assignTo === 'coach'
            ? {
                user: employee.coach?.user?.id ?? null,
                who:
                  employee.coach === null
                    ? `${employee.name} has no coach`
                    : `${employee.coach.name} has no user`,
              }
            : step.assignTo === 'user'
              ? { user: step.user?.id ?? null, who: 'the step names nobody' }
              : { user: plan.owner.id, who: '' };
    const assignee = (wanted.user ?? plan.owner.id) as number;
    const why = wanted.user === null ? `Given to the plan’s owner: ${wanted.who}.` : null;
    const deadline = plusDays(start, step.dueDays);
    let activity: number | null = null;
    if (type !== undefined) {
      const act = await su.model('mail.activity').create([
        {
          resModel: 'hr.employee',
          resId: employee.id,
          type,
          summary: `${step.name} — ${employee.name}`,
          note: step.note ?? null,
          deadline,
          assignee,
        } as never,
      ]);
      activity = act.ids[0] as number;
      await su.emit('mail.activity.assigned', {
        model: 'hr.employee',
        id: employee.id,
        activity,
        assignee,
        deadline,
        by: plan.owner.id,
      });
    }
    await su.model('hr.onboarding.step').create([
      {
        onboarding: id,
        name: step.name,
        note: step.note ?? null,
        assignee,
        why,
        deadline,
        activity,
      } as never,
    ]);
  }
}

/**
 * A plan started for an employee from `startDate`, **as the system**: the checklist made and started — each step
 * an activity of its person. Returns the checklist.
 */
export async function startPlan(
  su: Env,
  input: { employee: number; plan: number; startDate: string; contract?: number | null },
): Promise<number> {
  const [plan] = await su
    .model('hr.onboarding.plan')
    .browse([input.plan as never])
    .load({ company: true });
  if (plan === undefined)
    throw new orm.ValidationError(
      'hr.onboarding',
      ['plan'],
      'No such plan.',
      'Choose a plan that exists.',
    );
  const made = await su.model('hr.onboarding').create([
    {
      employee: input.employee,
      plan: plan.id,
      contract: input.contract ?? null,
      startDate: input.startDate,
      company: plan.company.id,
    } as never,
  ]);
  await su.flush();
  await made.begin();
  await su.flush();
  return made.ids[0] as number;
}

/**
 * A contract that starts running starts the onboarding plans that fit it — its employment type and the employee's
 * department —; one that ends, the offboarding plans; each once per contract. **As the system.** Returns the
 * checklists started.
 */
export async function plansForContract(su: Env, contractId: number): Promise<number[]> {
  const [contract] = await su
    .model('hr.contract')
    .browse([contractId as never])
    .load({ employee: { department: true }, employmentType: true, company: true });
  if (contract === undefined) return [];
  const kind =
    contract.state === 'running' ? 'onboarding' : contract.state === 'ended' ? 'offboarding' : null;
  if (kind === null) return [];
  const plans = await (
    await su.model('hr.onboarding.plan').search({
      where: { kind, company: contract.company.id } as never,
    })
  ).load({ employmentTypes: true, departments: true });
  const department = contract.employee.department?.id ?? null;
  const type = contract.employmentType?.id ?? null;
  const started: number[] = [];
  for (const plan of plans) {
    const types = [...plan.employmentTypes].map((t) => t.id);
    const departments = [...plan.departments].map((d) => d.id);
    if (types.length > 0 && (type === null || !types.includes(type))) continue;
    if (departments.length > 0 && (department === null || !departments.includes(department)))
      continue;
    const [already] = await su.model('hr.onboarding').search({
      where: { contract: contract.id, plan: plan.id } as never,
      limit: 1,
    });
    if (already !== undefined) continue;
    const startDate =
      kind === 'onboarding'
        ? isoDay(contract.dateStart)
        : contract.dateEnd === null
          ? isoDay(su.today())
          : isoDay(contract.dateEnd);
    started.push(
      await startPlan(su, {
        employee: contract.employee.id as number,
        plan: plan.id as number,
        startDate,
        contract: contract.id as number,
      }),
    );
  }
  return started;
}

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [hrShutro, messagingShutro];
const MODELS = [OnboardingPlan, OnboardingPlanStep, Onboarding, OnboardingStep] as const;

export const hrOnboardingShutro: Module<typeof MODELS, readonly ModuleBase[], readonly []> =
  defineModule({
    name: 'hr_onboarding',
    version: '0.1.0',
    depends: DEPENDS,
    sequences: [
      orm.defineSequence({
        code: 'hr.onboarding',
        prefix: 'ONB/{year}/',
        padding: 5,
        reset: 'yearly',
      }),
    ],
    models: MODELS,
  });
