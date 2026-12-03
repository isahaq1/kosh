/**
 * @packageDocumentation
 * `@kosh/hr_onboarding` (RFC 0041 item 6, part 1): onboarding and offboarding checklists on Workforce. Plans of
 * steps done by the right people; started by a contract that starts (or ends), or by HR; each step an activity.
 *
 * - `POST /api/v1/onboarding/start` `{ employee, plan, date? }`  HR managers: a plan started by hand
 */
import { contacts } from '@kosh/contacts';
import { hr } from '@kosh/hr';
import { messaging } from '@kosh/messaging';
import { type DemoContext, defineModule } from '@kosh/modules-sdk';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import type { Worker } from '@kosh/server/orm';
import { action, form, list, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import {
  hrOnboardingShutro,
  Onboarding,
  OnboardingPlan,
  OnboardingPlanStep,
  OnboardingStep,
  plansForContract,
  startPlan,
} from './module.js';

export {
  hrOnboardingShutro,
  Onboarding,
  OnboardingPlan,
  OnboardingPlanStep,
  OnboardingStep,
  plansForContract,
  startPlan,
} from './module.js';

/** The subscriber that starts plans as contracts start and end (tests drain it, the server starts it). */
export function hrOnboardingWorker(context: Pick<ModuleContext, 'shutro'>): Worker {
  return context.shutro.subscribe(
    'hr_onboarding.contracts',
    'record.changed',
    async (event, env) => {
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      if (payload['model'] !== 'hr.contract' || payload['action'] === 'unlink') return;
      const ids = (Array.isArray(payload['ids']) ? payload['ids'] : []).map(Number);
      await (env as unknown as Env).asSuperuser(
        { reason: 'onboarding plans of a contract' },
        async (su) => {
          for (const id of ids)
            if (Number.isSafeInteger(id) && id > 0)
              await plansForContract(su as unknown as Env, id);
        },
      );
    },
    { pollMs: 5000 },
  );
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function registerOnboardingRoutes(context: ModuleContext): void {
  context.app.post('/api/v1/onboarding/start', async (request) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const employee = Number(body['employee']);
    const plan = Number(body['plan']);
    const date = body['date'];
    if (
      !Number.isSafeInteger(employee) ||
      employee <= 0 ||
      !Number.isSafeInteger(plan) ||
      plan <= 0
    )
      throw new HttpProblem(
        400,
        'invalid-body',
        'Invalid request',
        'Give the employee and the plan.',
      );
    if (date !== undefined && (typeof date !== 'string' || !DAY.test(date)))
      throw new HttpProblem(400, 'invalid-date', 'Invalid request', 'date is a day: YYYY-MM-DD.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('hr.manager'))
          throw new HttpProblem(403, 'access', 'Forbidden', 'Plans are started by HR managers.');
        // Read as the person: their record rules decide what they may start a plan for.
        const [person] = await env
          .model('hr.employee')
          .search({ where: { id: employee as never }, limit: 1 });
        const [chosen] = await env
          .model('hr.onboarding.plan')
          .search({ where: { id: plan as never }, limit: 1 });
        if (person === undefined || chosen === undefined)
          throw new HttpProblem(404, 'not-found', 'Not found', 'No such employee or plan.');
        const [open] = await env.model('hr.onboarding').search({
          where: { employee, plan, status: 'open' } as never,
          limit: 1,
        });
        if (open !== undefined)
          throw new HttpProblem(
            409,
            'already-started',
            'Already started',
            'This plan is already under way for this employee.',
          );
        const id = await env.asSuperuser({ reason: 'an onboarding plan started by hand' }, (su) =>
          startPlan(su as unknown as Env, {
            employee,
            plan,
            startDate: typeof date === 'string' ? date : env.today().toString().slice(0, 10),
          }),
        );
        return { id };
      },
      { write: true },
    );
  });
}

/** The demo: a joining plan and a leaving plan; the joining plan started for the first employee with a manager. */
async function hrOnboardingDemo(ctx: DemoContext): Promise<string> {
  return ctx.system('onboarding demo: plans and a checklist', async (raw) => {
    const su = raw as unknown as Env;
    const [owner] = await su
      .model('res.users')
      .search({ where: { login: 'admin' } as never, limit: 1 });
    const types = (await su.model('hr.contract.type').search({ limit: 2 })).ids;
    const departments = (await su.model('hr.department').search({ limit: 1 })).ids;
    const [employee] = await su
      .model('hr.employee')
      .search({ where: { manager: { isNull: false } } as never, order: ['id asc'], limit: 1 });
    if (owner === undefined || employee === undefined) return 'Onboarding: nobody to onboard';
    const plans = await su.model('hr.onboarding.plan').create([
      {
        name: 'New joiner',
        kind: 'onboarding',
        owner: owner.id,
        company: ctx.company,
        employmentTypes: { set: types },
        departments: { set: departments },
        steps: {
          create: [
            { sequence: 1, name: 'Order the laptop', assignTo: 'owner', dueDays: -5 },
            {
              sequence: 2,
              name: 'Welcome and a tour of the office',
              assignTo: 'manager',
              dueDays: 0,
            },
            {
              sequence: 3,
              name: 'Read the handbook and sign it',
              assignTo: 'employee',
              dueDays: 3,
            },
            { sequence: 4, name: 'First week review', assignTo: 'manager', dueDays: 7 },
          ],
        },
      },
      {
        name: 'Leaver',
        kind: 'offboarding',
        owner: owner.id,
        company: ctx.company,
        steps: {
          create: [
            { sequence: 1, name: 'Hand over the work', assignTo: 'manager', dueDays: -5 },
            {
              sequence: 2,
              name: 'Return the laptop and the badge',
              assignTo: 'employee',
              dueDays: 0,
            },
            { sequence: 3, name: 'Close the accounts', assignTo: 'owner', dueDays: 0 },
          ],
        },
      },
    ] as never);
    await su.flush();
    await startPlan(su, {
      employee: employee.id as number,
      plan: plans.ids[0] as number,
      startDate: ctx.date(3),
    });
    return 'Onboarding: a joining and a leaving plan, the joining one started for a new colleague';
  });
}

export const hrOnboarding: ReturnType<typeof defineModule> = defineModule({
  shutro: hrOnboardingShutro,
  kosh: '^0.1.0',
  hooks: { demo: hrOnboardingDemo },
  depends: [hr, messaging, contacts],
  // Installed with Workforce: joining and leaving are part of it.
  bridge: [hr],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  // Contracts followed as they start and end.
  changeEvents: ['hr.contract'],
  accessLevels: {
    user: { label: 'Onboarding (read the checklists)', groups: ['hr.user'] },
    manager: { label: 'Onboarding manager (plans, start them)', groups: ['hr.manager'] },
  },
  events: [{ topic: 'hr.onboarding.started', model: 'hr.onboarding', label: 'Onboarding started' }],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'hr.onboarding',
        reason: 'A checklist is a plan started by a contract or by HR, with its activities.',
      },
      {
        rule: 'I1',
        model: 'hr.onboarding.step',
        reason: 'A checklist’s steps come from its plan.',
      },
    ],
  },
  importTemplates: [
    {
      key: 'hr_onboarding_plans',
      model: 'hr.onboarding.plan',
      label: 'Onboarding plans',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'For', field: 'kind' },
        { header: 'Owner', field: 'owner' },
      ],
    },
    {
      key: 'hr_onboarding_plan_steps',
      model: 'hr.onboarding.plan.step',
      label: 'Onboarding plan steps',
      columns: [
        { header: 'Plan', field: 'plan' },
        { header: 'Step', field: 'name' },
        { header: 'Done by', field: 'assignTo' },
        { header: 'Person', field: 'user' },
        { header: 'Due (days from the start)', field: 'dueDays' },
      ],
    },
  ],
  documents: [
    {
      key: 'hr_onboarding',
      name: 'Onboarding checklist',
      model: 'hr.onboarding',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Checklist', level: 1 },
          {
            kind: 'fields',
            id: 'facts',
            items: [
              { label: 'Employee', bind: 'employee.name' },
              { label: 'Plan', bind: 'plan.name' },
              { label: 'For', bind: 'kind' },
              { label: 'Start date', bind: 'startDate' },
              { label: 'Progress (%)', bind: 'progress' },
            ],
          },
          {
            kind: 'table',
            id: 'steps',
            bind: 'steps',
            columns: [
              { label: 'Step', bind: 'name' },
              { label: 'Done by', bind: 'assignee.name' },
              { label: 'Due', bind: 'deadline' },
              { label: 'Done', bind: 'done' },
            ],
          },
        ],
      },
    },
  ],
  routes: (context: ModuleContext) => {
    registerOnboardingRoutes(context);
    if (process.env['KOSH_SCHEDULES'] === 'off') return;
    const worker = hrOnboardingWorker(context);
    worker.start();
    context.app.addHook('onClose', async () => worker.stop());
  },
  actions: {
    'workforce.action_onboardings': action(Onboarding, {
      label: 'Onboarding',
      views: ['list', 'form'],
      defaultFilters: ['open'],
    }),
    'workforce.action_onboarding_plans': action(OnboardingPlan, {
      label: 'Onboarding plans',
      views: ['list', 'form'],
    }),
    'workforce.action_onboarding_steps': action(OnboardingStep, {
      label: 'Onboarding steps',
      views: ['list', 'form'],
    }),
    'workforce.action_onboarding_plan_steps': action(OnboardingPlanStep, {
      label: 'Onboarding plan steps',
      views: ['list', 'form'],
    }),
  },
  menus: [
    {
      id: 'workforce.onboardings',
      parent: 'workforce.root',
      label: 'Onboarding',
      action: 'workforce.action_onboardings',
      sequence: 3.5,
    },
    {
      id: 'workforce.onboarding_plans',
      parent: 'workforce.root',
      label: 'Onboarding plans',
      action: 'workforce.action_onboarding_plans',
      sequence: 9.5,
      visibleTo: ['hr.manager'],
    },
  ],
  views: {
    'hr.onboarding.list': list(Onboarding, {
      columns: ['name', 'employee', 'plan', 'kind', 'startDate', 'progress', 'status'],
      decorations: { success: { status: 'done' } },
    }),
    'hr.onboarding.form': form(Onboarding, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [k.button('begin', { primary: true, label: 'Start' })],
      },
      sheet: [
        k.group(
          'main',
          ['employee', 'plan', 'kind', 'startDate', 'contract', 'progress', 'status'],
          {
            description:
              'Started, each step is an activity of the person who does it, on the employee’s record: done there, it is done here.',
          },
        ),
        k.lines('steps', [
          { field: 'name', id: 'step_name' },
          { field: 'assignee', id: 'step_assignee' },
          { field: 'deadline', id: 'step_deadline' },
          { field: 'done', id: 'step_done' },
          { field: 'why', id: 'step_why' },
        ]),
      ],
      chatter: true,
    })),
    'hr.onboarding.step.list': list(OnboardingStep, {
      columns: ['onboarding', 'name', 'assignee', 'deadline', 'done'],
    }),
    'hr.onboarding.step.form': form(OnboardingStep, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['onboarding', 'name', 'note', 'assignee', 'why', 'deadline', 'done']),
      ],
    })),
    'hr.onboarding.plan.list': list(OnboardingPlan, {
      columns: ['name', 'kind', 'owner'],
    }),
    'hr.onboarding.plan.form': form(OnboardingPlan, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'kind', 'owner', 'employmentTypes', 'departments'], {
          description:
            'Started by itself when a contract of these types, in these departments, starts (onboarding) or ends (offboarding).',
        }),
        k.lines('steps', [
          { field: 'sequence', id: 'plan_step_sequence' },
          { field: 'name', id: 'plan_step_name' },
          { field: 'assignTo', id: 'plan_step_assign_to' },
          { field: 'user', id: 'plan_step_user' },
          { field: 'dueDays', id: 'plan_step_due' },
        ]),
      ],
      chatter: true,
    })),
    'hr.onboarding.plan.step.list': list(OnboardingPlanStep, {
      columns: ['plan', 'sequence', 'name', 'assignTo', 'user', 'dueDays'],
    }),
    'hr.onboarding.plan.step.form': form(OnboardingPlanStep, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['plan', 'sequence', 'name', 'note', 'assignTo', 'user', 'dueDays'])],
    })),
  },
  search: {
    'hr.onboarding': search(Onboarding, {
      fields: ['name', 'employee.name', 'plan.name'],
      filters: {
        open: { label: 'In progress', domain: { status: 'open' }, group: 'status' },
        joining: { label: 'Joining', domain: { kind: 'onboarding' }, group: 'kind' },
        leaving: { label: 'Leaving', domain: { kind: 'offboarding' }, group: 'kind' },
      },
      groupBy: ['plan', 'kind', 'status', 'startDate:month'],
    }),
    'hr.onboarding.step': search(OnboardingStep, {
      fields: ['name', 'onboarding.employee.name'],
      filters: {
        mine: { label: 'Mine', domain: { assignee: { $env: 'uid' } }, group: 'who' },
        toDo: { label: 'To do', domain: { done: false }, group: 'done' },
      },
      groupBy: ['assignee', 'done'],
    }),
    'hr.onboarding.plan': search(OnboardingPlan, {
      fields: ['name'],
      groupBy: ['kind', 'owner'],
    }),
    'hr.onboarding.plan.step': search(OnboardingPlanStep, {
      fields: ['name', 'plan.name'],
      groupBy: ['plan', 'assignTo'],
    }),
  },
});
