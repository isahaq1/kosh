/**
 * Demo data of Projects (RFC 0008 §5.8, RFC 0026): a programme with the plant extension in phases and work packages,
 * tasks with their dependencies, a team, a budget, the control register and status reports; plans approved by their
 * sponsor and a manager, one started into a project; the support desk; timesheets of two people.
 */

import type { DemoContext } from '@kosh/modules-sdk';
import { idByName } from '@kosh/modules-sdk';
import { decide, requestsOf } from '@kosh/permissions';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import { refreshProjects } from './routes.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['project.manager'] } as const;
/** The demo project member. */
export const SUMI = { login: 'sumi', name: 'Sumi Begum', groups: ['project.user'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['project.user'] } as const;

/** The support project's name: `sale_project` points the service products at it. */
export const SUPPORT_PROJECT = 'Customer support';

const TASKS: readonly {
  readonly project: string;
  readonly name: string;
  readonly stage: 'New' | 'In progress' | 'Done';
  readonly assignee: 'dina' | 'sumi' | 'rahim';
  readonly priority?: 'high';
  readonly deadlineInDays: number;
  readonly planned: string;
}[] = [
  {
    project: 'Bengal Steel plant extension',
    name: 'Survey the site',
    stage: 'Done',
    assignee: 'sumi',
    deadlineInDays: -20,
    planned: '16',
  },
  {
    project: 'Bengal Steel plant extension',
    name: 'Structural design',
    stage: 'In progress',
    assignee: 'dina',
    priority: 'high',
    deadlineInDays: 10,
    planned: '40',
  },
  {
    project: 'Bengal Steel plant extension',
    name: 'Order the beams',
    stage: 'In progress',
    assignee: 'rahim',
    deadlineInDays: 3,
    planned: '4',
  },
  {
    project: 'Bengal Steel plant extension',
    name: 'Install the beams',
    stage: 'New',
    assignee: 'sumi',
    deadlineInDays: 45,
    planned: '80',
  },
  {
    project: SUPPORT_PROJECT,
    name: 'Acme: delivery schedule questions',
    stage: 'In progress',
    assignee: 'sumi',
    deadlineInDays: 1,
    planned: '2',
  },
  {
    project: SUPPORT_PROJECT,
    name: 'Meghna: replace two faulty panels',
    stage: 'New',
    assignee: 'sumi',
    priority: 'high',
    deadlineInDays: 4,
    planned: '6',
  },
  {
    project: SUPPORT_PROJECT,
    name: 'Sylhet: quotation follow-up',
    stage: 'Done',
    assignee: 'rahim',
    deadlineInDays: -3,
    planned: '1',
  },
];

const userId = async (env: Env, login: string): Promise<number> => {
  const found = await env.model('res.users').search({ where: { login }, limit: 1 });
  const id = found.ids[0];
  if (id === undefined) throw new Error(`Demo data: no user "${login}".`);
  return id;
};

/** The sponsor of the plant extension and of the plans: decides them first (RFC 0026 step 2). */
const TAREK = { login: 'tarek', name: 'Tarek Aziz', groups: ['project.manager'] } as const;

const STEEL = 'Bengal Steel plant extension';
const PROGRAMME = 'Bengal Steel expansion programme';
/** The plan approved by its sponsor and a manager, from which a project starts. */
export const WAREHOUSE_PLAN = 'Meghna warehouse automation';

type ApprovalEnv = Parameters<typeof decide>[0];

/** Approves, as the demo user of `env`, whatever of the record waits for them; returns how many. */
const approveAll = async (
  env: ApprovalEnv,
  model: string,
  id: number,
  comment: string,
): Promise<number> => {
  const pending = (await requestsOf(env, model, id)).filter((r) => r.state === 'pending');
  let decided = 0;
  for (const r of pending) {
    try {
      await decide(env, r.id, 'approve', comment);
      decided++;
    } catch {
      // Not this person's turn or level: someone else decides it.
    }
  }
  return decided;
};

export async function projectDemo(context: DemoContext): Promise<string> {
  const tasks = new Map<string, number>();
  const ids: Record<string, number> = {};
  // The members and the sponsor exist before the tasks are assigned to them.
  for (const member of [SUMI, RAHIM, TAREK]) await context.as(member, async () => undefined);
  await context.as(DINA, async (raw) => {
    const env = raw as Env;
    const users = new Map<string, number>();
    for (const login of ['dina', 'sumi', 'rahim', 'tarek'])
      users.set(login, await userId(env, login));
    const user = (login: string) => orm.asId(users.get(login) as number, 'res.users');
    const partner = orm.asId(await idByName(env, 'res.partner', 'Bengal Steel Ltd'), 'res.partner');

    // Configuration: kinds of projects and tasks, tags, roles with their hourly cost.
    const types = await env.model('project.type').create([
      {
        name: 'Industrial build',
        code: 'BUILD',
        description: 'Plants, halls and warehouses built for our customers.',
      },
      { name: 'Customer service', code: 'SERVICE', sequence: 20 },
      { name: 'Automation rollout', code: 'AUTO', sequence: 30 },
    ] as never);
    const [build, service, automation] = types.ids as readonly number[];
    const categories = await env.model('project.task.category').create([
      { name: 'Civil works', code: 'CIV', type: build },
      { name: 'Engineering', code: 'ENG', sequence: 20 },
      { name: 'Procurement', code: 'PROC', sequence: 30 },
      { name: 'Travel', code: 'TRV', sequence: 40 },
    ] as never);
    const [civil, engineering, procurement, travel] = categories.ids as readonly number[];
    ids['engineering'] = engineering as number;
    ids['automation'] = automation as number;
    const tags = await env.model('project.tag').create([
      { name: 'Urgent', color: 'red' },
      { name: 'Customer-facing', color: 'blue' },
      { name: 'Safety', color: 'orange' },
    ] as never);
    const [urgent, facing, safety] = tags.ids as readonly number[];
    const roles = await env.model('project.role').create([
      { name: 'Project lead', code: 'LEAD', defaultHourlyCost: '1800' },
      { name: 'Engineer', code: 'ENG', sequence: 20, defaultHourlyCost: '1200' },
      { name: 'Site supervisor', code: 'SUP', sequence: 30, defaultHourlyCost: '800' },
    ] as never);
    const [lead, engineer, supervisor] = roles.ids as readonly number[];

    // The programme and its projects.
    const projects = env.model('project.project');
    const programme = await projects.create([
      {
        name: PROGRAMME,
        type: build,
        partner,
        sponsor: user('tarek'),
        owner: user('dina'),
        riskLevel: 'medium',
        priority: 'high',
        location: 'Chattogram',
        sequence: 5,
        dateStart: context.date(-30),
        dateEnd: context.date(300),
        scope: 'Every project of the Bengal Steel expansion: the new hall, then the rolling line.',
      },
    ] as never);
    const created = await projects.create([
      {
        name: STEEL,
        type: build,
        parentProject: programme.ids[0],
        partner,
        sponsor: user('tarek'),
        owner: user('dina'),
        riskLevel: 'high',
        priority: 'high',
        location: 'Chattogram',
        dateStart: context.date(-30),
        dateEnd: context.date(90),
        description: 'Beams, installation and commissioning of the new hall.',
        scope: 'Survey, structural design, steel frame and commissioning of a 4 000 m² hall.',
        assumptions: 'The customer clears the site before the frame goes up.',
        constraints: 'No crane work on the site during monsoon storms.',
      },
      {
        name: SUPPORT_PROJECT,
        type: service,
        sequence: 20,
        description: 'Questions and issues of our customers.',
      },
    ] as never);
    const steel = created.ids[0] as number;
    const support = created.ids[1] as number;
    const projectId = new Map([
      [STEEL, steel],
      [SUPPORT_PROJECT, support],
    ]);
    ids['steel'] = steel;
    // The baseline the plant extension was agreed on (managers alone set it).
    await projects.browse([orm.asId(steel, 'project.project')]).write({
      baselineStart: context.date(-30),
      baselineEnd: context.date(90),
      baselineBudget: '3600000',
    } as never);

    // Phases and work packages of the plant extension.
    const phases = await env.model('project.phase').create([
      {
        name: 'Design',
        code: 'DES',
        project: steel,
        responsible: user('dina'),
        status: 'in_progress',
        dateStart: context.date(-30),
        dateEnd: context.date(12),
      },
      {
        name: 'Construction',
        code: 'CON',
        sequence: 20,
        project: steel,
        responsible: user('rahim'),
        dateStart: context.date(5),
        dateEnd: context.date(75),
      },
      {
        name: 'Commissioning',
        code: 'COM',
        sequence: 30,
        project: steel,
        responsible: user('sumi'),
        dateStart: context.date(76),
        dateEnd: context.date(90),
      },
    ] as never);
    const [design, construction, commissioning] = phases.ids as readonly number[];
    const packages = await env.model('project.work.package').create([
      {
        name: 'Structural drawings',
        code: 'WP-1',
        project: steel,
        phase: design,
        manager: user('dina'),
        status: 'in_progress',
        dateStart: context.date(-30),
        dateEnd: context.date(12),
        deliverables: 'Site survey report, structural drawings signed off by the customer.',
      },
      {
        name: 'Steel frame',
        code: 'WP-2',
        sequence: 20,
        project: steel,
        phase: construction,
        manager: user('rahim'),
        dateStart: context.date(3),
        dateEnd: context.date(75),
        deliverables: '42 beams bought, delivered and erected.',
      },
    ] as never);
    const [drawings, frame] = packages.ids as readonly number[];

    const stages = new Map<string, number>();
    for (const name of ['New', 'In progress', 'Done'])
      stages.set(name, await idByName(env, 'project.task.stage', name));
    for (const t of TASKS) {
      const row = await env.model('project.task').create([
        {
          name: t.name,
          project: orm.asId(projectId.get(t.project) as number, 'project.project'),
          stage: orm.asId(stages.get(t.stage) as number, 'project.task.stage'),
          assignee: user(t.assignee),
          priority: t.priority ?? 'normal',
          deadline: context.date(t.deadlineInDays),
          plannedHours: t.planned,
        },
      ]);
      tasks.set(t.name, row.ids[0] as number);
    }
    // The plant extension's tasks in their phase and work package, with their kind, tags and people.
    const place: Record<string, Record<string, unknown>> = {
      'Survey the site': {
        phase: design,
        workPackage: drawings,
        category: travel,
        dateStart: context.date(-28),
        assignees: { set: [users.get('sumi'), users.get('rahim')] },
        tags: { set: [safety] },
      },
      'Structural design': {
        phase: design,
        workPackage: drawings,
        category: engineering,
        dateStart: context.date(-18),
        assignees: { set: [users.get('dina'), users.get('sumi')] },
        tags: { set: [facing] },
      },
      'Order the beams': {
        phase: construction,
        workPackage: frame,
        category: procurement,
        dateStart: context.date(-2),
        tags: { set: [urgent] },
      },
      'Install the beams': {
        phase: construction,
        workPackage: frame,
        category: civil,
        dateStart: context.date(10),
        assignees: { set: [users.get('sumi'), users.get('rahim')] },
        tags: { set: [safety] },
      },
      'Meghna: replace two faulty panels': { tags: { set: [urgent, facing] } },
      'Acme: delivery schedule questions': { tags: { set: [facing] } },
    };
    for (const [name, values] of Object.entries(place))
      await env
        .model('project.task')
        .browse([orm.asId(tasks.get(name) as number, 'project.task')])
        .write(values as never);
    const handover = await env.model('project.task').create([
      {
        name: 'Hall handed over',
        project: steel,
        phase: commissioning,
        stage: stages.get('New'),
        assignee: user('dina'),
        milestone: true,
        priority: 'high',
        dateStart: context.date(85),
        deadline: context.date(90),
        plannedHours: '4',
        tags: { set: [facing] },
      },
    ] as never);
    tasks.set('Hall handed over', handover.ids[0] as number);
    // The schedule: each waits for the one before it (the beams arrive a week after they are ordered).
    const chain: [string, string, number][] = [
      ['Survey the site', 'Structural design', 0],
      ['Structural design', 'Install the beams', 0],
      ['Order the beams', 'Install the beams', 7],
      ['Install the beams', 'Hall handed over', 2],
    ];
    await env.model('project.task.link').create(
      chain.map(([before, after, lag]) => ({
        predecessor: tasks.get(before),
        successor: tasks.get(after),
        lag,
      })) as never,
    );

    // The team: roles, allocation and hourly costs; Sumi is shared with the support desk, beyond her time.
    await env.model('project.member').create([
      {
        project: steel,
        user: user('dina'),
        role: lead,
        allocation: 40,
        hourlyCost: '2000',
        dateFrom: context.date(-30),
        dateTo: context.date(90),
      },
      {
        project: steel,
        user: user('sumi'),
        role: engineer,
        allocation: 80,
        dateFrom: context.date(-30),
        dateTo: context.date(90),
      },
      {
        project: steel,
        user: user('rahim'),
        role: supervisor,
        allocation: 60,
        dateFrom: context.date(-5),
        dateTo: context.date(90),
        notes: 'On site from the start of construction.',
      },
      {
        project: support,
        user: user('sumi'),
        role: engineer,
        allocation: 40,
        notes: 'Answers customers between site visits.',
      },
      { project: support, user: user('rahim'), role: supervisor, allocation: 20 },
    ] as never);

    // The budget of the plant extension, by kind of cost, phase and work package.
    await env.model('project.budget.line').create([
      {
        project: steel,
        name: 'Engineering hours',
        category: 'labour',
        phase: design,
        planned: '450000',
      },
      {
        project: steel,
        sequence: 20,
        name: 'Steel beams and bolts',
        category: 'materials',
        phase: construction,
        workPackage: frame,
        planned: '2400000',
      },
      {
        project: steel,
        sequence: 30,
        name: 'Crane hire',
        category: 'equipment',
        phase: construction,
        workPackage: frame,
        planned: '380000',
      },
      {
        project: steel,
        sequence: 40,
        name: 'Soil test and commissioning inspection',
        category: 'services',
        phase: commissioning,
        planned: '220000',
      },
      { project: steel, sequence: 50, name: 'Site office and transport', planned: '150000' },
    ] as never);

    // The control register: risks scored, issues with their owner.
    const risks = await env.model('project.risk').create([
      {
        project: steel,
        name: 'Monsoon storms stop crane work',
        category: 'schedule',
        probability: 4,
        impact: 4,
        owner: user('rahim'),
        mitigation: 'Erect the frame before mid-season; keep two weeks of float.',
        contingency: 'Night shifts once the weather clears.',
        dueDate: context.date(14),
      },
      {
        project: steel,
        name: 'Steel price rises before the order',
        category: 'cost',
        probability: 3,
        impact: 3,
        owner: user('dina'),
        mitigation: 'Price fixed with the supplier for 60 days.',
        status: 'mitigating',
        dueDate: context.date(7),
      },
      {
        project: steel,
        name: 'Fall from height during erection',
        category: 'safety',
        probability: 2,
        impact: 5,
        owner: user('sumi'),
        mitigation: 'Harnesses, nets and a daily safety briefing.',
      },
    ] as never);
    await env.model('project.issue').create([
      {
        project: steel,
        name: 'Beam supplier two weeks late',
        description: 'The mill in Chattogram moved our order behind an export shipment.',
        severity: 'high',
        owner: user('rahim'),
        status: 'in_progress',
        dueDate: context.date(5),
        risk: risks.ids[1],
      },
      {
        project: steel,
        name: 'Survey found a buried drain',
        severity: 'medium',
        owner: user('sumi'),
        status: 'resolved',
        resolution:
          'The customer moved the drain; the foundations shifted 2 m east in the drawings.',
      },
    ] as never);

    // Status reports: last week's sent to the project's followers, this week's a draft.
    const reports = await env.model('project.status.report').create([
      {
        project: steel,
        date: context.date(-7),
        health: 'at_risk',
        progress: '30',
        done: 'Site survey closed; structural design two thirds done.',
        next: 'Drawings to the customer; beams ordered.',
        risks: 'Beam supplier late; monsoon storms ahead.',
      },
      {
        project: steel,
        date: context.date(0),
        health: 'at_risk',
        progress: '35',
        done: 'Beams ordered from a second mill.',
        next: 'Customer sign-off of the drawings.',
      },
    ] as never);
    await env
      .model('project.status.report')
      .browse([orm.asId(reports.ids[0] as number, 'project.status.report')])
      .send();
  });
  const sheet = async (
    user: typeof SUMI | typeof RAHIM,
    lines: readonly { task: string; daysAgo: number; hours: string; description: string }[],
  ) =>
    context.as(user, async (raw) => {
      const env = raw as Env;
      await env.model('project.timesheet').create(
        lines.map((l) => ({
          task: orm.asId(tasks.get(l.task) as number, 'project.task'),
          date: context.date(-l.daysAgo),
          hours: l.hours,
          description: l.description,
        })),
      );
    });
  await sheet(SUMI, [
    { task: 'Survey the site', daysAgo: 22, hours: '8', description: 'Site visit, Chattogram' },
    { task: 'Survey the site', daysAgo: 21, hours: '6.5', description: 'Measurements and report' },
    { task: 'Structural design', daysAgo: 10, hours: '7', description: 'Frame calculations' },
    { task: 'Structural design', daysAgo: 4, hours: '6', description: 'Connection details' },
    { task: 'Acme: delivery schedule questions', daysAgo: 1, hours: '1.5', description: 'Call' },
  ]);
  await sheet(RAHIM, [
    { task: 'Order the beams', daysAgo: 2, hours: '2', description: 'Purchase order placed' },
    {
      task: 'Sylhet: quotation follow-up',
      daysAgo: 4,
      hours: '0.5',
      description: 'Follow-up call',
    },
  ]);

  // Plans (RFC 0026 step 2): Rahim writes them; the sponsor and, above 1 000 000, a manager approve.
  const plans = await context.as(RAHIM, async (raw) => {
    const env = raw as Env;
    const tarek = orm.asId(await userId(env, 'tarek'), 'res.users');
    const dina = orm.asId(await userId(env, 'dina'), 'res.users');
    const made = await env.model('project.plan').create([
      {
        title: WAREHOUSE_PLAN,
        type: ids['automation'],
        manager: dina,
        sponsor: tarek,
        priority: 'high',
        dateStart: context.date(7),
        dateEnd: context.date(180),
        objectives: 'Conveyors and barcode scanning in the Narayanganj warehouse.',
        expectedOutcome: 'Orders picked in half the time; stock counted without closing.',
        strategicGoal: 'Same-day delivery across Dhaka.',
        estimatedBudget: '1800000',
      },
      {
        title: 'Sylhet tea estate solar pumps',
        type: ids['automation'],
        manager: dina,
        sponsor: tarek,
        dateStart: context.date(30),
        dateEnd: context.date(120),
        objectives: 'Twelve solar irrigation pumps for the estate nursery.',
        expectedOutcome: 'Diesel for irrigation cut by 80 %.',
        estimatedBudget: '650000',
      },
      {
        title: 'Dhaka head office fit-out',
        manager: dina,
        sponsor: tarek,
        priority: 'low',
        objectives: 'A second floor for the sales team in Gulshan.',
      },
    ] as never);
    const [warehouse, solar] = made.ids as readonly number[];
    await env
      .model('project.plan')
      .browse([
        orm.asId(warehouse as number, 'project.plan'),
        orm.asId(solar as number, 'project.plan'),
      ])
      .submit();
    // Change requests on the plant extension: two more weeks for the late beams, and a draft.
    const changes = await env.model('project.change').create([
      {
        project: ids['steel'],
        title: 'Two more weeks for the beams',
        reason: 'The beam supplier is two weeks late; the second mill delivers in 30 days.',
        impact: 'Commissioning moves; the crane is hired two weeks longer.',
        newDateEnd: context.date(104),
      },
      {
        project: ids['steel'],
        title: 'Add a mezzanine floor',
        reason: 'The customer asks for office space above the loading bay.',
        newDateEnd: context.date(120),
      },
    ] as never);
    const change = changes.ids[0] as number;
    await env
      .model('project.change')
      .browse([orm.asId(change, 'project.change')])
      .submit();
    return { warehouse: warehouse as number, change };
  });
  // The sponsor approves the warehouse plan and the change request; the solar plan waits for him.
  await context.as(TAREK, async (raw) => {
    const env = raw as ApprovalEnv;
    await approveAll(env, 'project.plan', plans.warehouse, 'Worth it for same-day delivery.');
    await approveAll(env, 'project.change', plans.change, 'Agreed: safety first.');
  });
  // A Projects manager approves what is left, starts the project from the plan and staffs it.
  await context.as(DINA, async (raw) => {
    const env = raw as Env;
    await approveAll(raw as ApprovalEnv, 'project.plan', plans.warehouse, 'Budget approved.');
    await approveAll(raw as ApprovalEnv, 'project.change', plans.change, 'Approved.');
    const plan = env.model('project.plan').browse([orm.asId(plans.warehouse, 'project.plan')]);
    const [loaded] = await plan.load(['state']);
    if (loaded?.state === 'approved') {
      await plan.start();
      const [started] = (
        await env.model('project.project').search({ where: { plan: plans.warehouse } as never })
      ).ids;
      if (started !== undefined) {
        const sumi = orm.asId(await userId(env, 'sumi'), 'res.users');
        const engineer = await idByName(env, 'project.role', 'Engineer');
        await env.model('project.member').create([
          {
            project: started,
            user: sumi,
            role: engineer,
            allocation: 30,
            dateFrom: context.date(7),
            dateTo: context.date(180),
          },
        ] as never);
        await env.model('project.task').create([
          {
            name: 'Warehouse layout study',
            project: started,
            category: ids['engineering'],
            assignee: sumi,
            dateStart: context.date(7),
            deadline: context.date(21),
            plannedHours: '24',
          },
        ] as never);
      }
    }
    // The figures and the health of every project, as the hourly refresh would.
    await env.asSuperuser({ reason: 'demo project figures' }, async (su) => {
      await refreshProjects(su);
      await su.flush();
    });
  });
  return `a programme, 3 projects (one started from an approved plan), ${TASKS.length + 2} tasks with phases, work packages, dependencies and a milestone, teams, a budget, risks, issues, a change request applied, status reports, 3 plans and 7 timesheets`;
}
