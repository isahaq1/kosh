/**
 * Workforce's demo data (RFC 0008 §5.8): two departments with their approvers, four positions, three employees with
 * their joining dates and tags — Dina heads Operations and manages Rahim and Sumi —, Rahim's casual leave waiting for
 * Dina's decision, his tour to Chattogram approved and Sumi's to Sylhet waiting, Sumi's day of home office approved
 * and Rahim's waiting, Rahim's passport and Sumi's work permit about to expire. People who are already employees are reused.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { idByName } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';
import { weekendOf, workingDays } from './module.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['hr.manager'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['hr.user'] } as const;
const SUMI = { login: 'sumi', name: 'Sumi Begum', groups: ['hr.user'] } as const;

/** The first working day (by the installation's week) `from` days from now, as an ISO date. */
async function workday(ctx: DemoContext, env: Env, from: number): Promise<string> {
  const weekend = await weekendOf(env);
  for (let d = from; ; d += 1)
    if (workingDays(ctx.date(d), ctx.date(d), weekend) === 1) return ctx.date(d);
}

export async function hrDemo(ctx: DemoContext): Promise<string> {
  const rahimUser = await ctx.as(RAHIM, async (raw) => (raw as Env).userId);
  const sumiUser = await ctx.as(SUMI, async (raw) => (raw as Env).userId);
  const people = await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    /** The user's employee: the existing one, else a new one with these details. */
    const employee = async (
      name: string,
      user: typeof env.userId,
      details: Record<string, unknown>,
    ) => {
      const found = await env.model('hr.employee').search({ where: { user }, limit: 1 });
      if (found.ids[0] !== undefined) {
        await found.write(details as never);
        return found.ids[0];
      }
      return (await env.model('hr.employee').create([{ name, user, ...details } as never])).ids[0];
    };
    // Dina approves for both departments when an approval level asks for the department's approvers.
    const ops =
      (
        await env
          .model('hr.department')
          .create([{ name: 'Operations', approvalUsers: { set: [env.userId] } } as never])
      ).ids[0] ?? null;
    const finance =
      (
        await env
          .model('hr.department')
          .create([{ name: 'Finance', approvalUsers: { set: [env.userId] } } as never])
      ).ids[0] ?? null;
    const job = async (name: string, department: number | null) =>
      (await env.model('hr.job').create([{ name, department } as never])).ids[0] ?? null;
    const jobs = {
      head: await job('Operations manager', ops),
      store: await job('Store officer', ops),
      field: await job('Field supervisor', ops),
    };
    await job('Accountant', finance);
    const tags = (
      await env.model('hr.employee.tag').create([
        { name: 'Key holder', color: 2 },
        { name: 'First aid', color: 4 },
        { name: 'Night shift', color: 6 },
      ] as never)
    ).ids;
    const [keyHolder, firstAid, night] = tags;
    const dina = await employee('Dina Rahman', env.userId, {
      department: ops,
      job: jobs.head,
      jobTitle: 'Head of Operations',
      workEmail: 'dina@example.test',
      hireDate: ctx.date(-1500),
      tags: { set: [keyHolder] },
    });
    const r = await employee('Rahim Uddin', rahimUser, {
      department: ops,
      manager: dina,
      job: jobs.store,
      jobTitle: 'Store officer',
      workPhone: '+880 2 5501 2234',
      hireDate: ctx.date(-400),
      tags: { set: [keyHolder, firstAid] },
    });
    const s = await employee('Sumi Begum', sumiUser, {
      department: ops,
      manager: dina,
      job: jobs.field,
      jobTitle: 'Field supervisor',
      mobile: '+880 1711 223344',
      hireDate: ctx.date(-700),
      tags: { set: [night] },
    });
    if (ops !== null)
      await env
        .model('hr.department')
        .browse([ops])
        .write({ head: dina ?? null });
    return { rahim: r, sumi: s };
  });
  const rahim = people.rahim;
  const sumi = people.sumi;
  // Their papers: Rahim's passport valid for years, Sumi's work permit expiring within its reminder days.
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    await env.model('hr.employee.document').create([
      {
        employee: rahim as never,
        kind: 'passport',
        name: 'A01234567',
        issuedBy: 'Bangladesh',
        issuedOn: ctx.date(-400),
        expiresOn: ctx.date(3000),
      },
      {
        employee: sumi as never,
        kind: 'work_permit',
        name: 'WP-2026-0418',
        issuedBy: 'BIDA',
        issuedOn: ctx.date(-330),
        expiresOn: ctx.date(35),
      },
    ] as never);
    // Sumi carried five days of earned leave over from last year.
    const earned = await idByName(env as never, 'hr.leave.type', 'Earned leave');
    await env.model('hr.leave.allocation').create([
      {
        employee: sumi as never,
        type: earned as never,
        year: Number(String(ctx.date(0)).slice(0, 4)),
        days: '5',
        note: 'Carried over from last year',
      },
    ] as never);
  });
  // Tours and home office: asked by the person, decided by Dina, their manager.
  const asked = await ctx.as(RAHIM, async (raw) => {
    const env = raw as Env;
    const tour = await env.model('hr.tour').create([
      {
        employee: rahim as never,
        dateFrom: await workday(ctx, env, -16),
        dateTo: await workday(ctx, env, -14),
        places: 'Chattogram depot, Feni warehouse',
        purpose: 'Quarterly stock count at the Chattogram depot and the Feni warehouse.',
        travelBy: 'rail',
        advanceAmount: '8000',
      } as never,
    ]);
    await env.model('hr.tour').browse(tour.ids).submit();
    const day = await workday(ctx, env, 12);
    const remote = await env.model('hr.remote').create([
      {
        employee: rahim as never,
        dateFrom: day,
        dateTo: day,
        reason: 'Waiting at home for the gas line to be repaired.',
      } as never,
    ]);
    await env.model('hr.remote').browse(remote.ids).submit();
    return { tour: tour.ids };
  });
  const sumiAsked = await ctx.as(SUMI, async (raw) => {
    const env = raw as Env;
    const tour = await env.model('hr.tour').create([
      {
        employee: sumi as never,
        dateFrom: await workday(ctx, env, 20),
        dateTo: await workday(ctx, env, 22),
        places: 'Sylhet, Moulvibazar',
        purpose: 'Visiting the tea garden customers before the new season.',
        travelBy: 'road',
        advanceAmount: '12000',
      } as never,
    ]);
    await env.model('hr.tour').browse(tour.ids).submit();
    const day = await workday(ctx, env, 6);
    const remote = await env.model('hr.remote').create([
      {
        employee: sumi as never,
        dateFrom: day,
        dateTo: day,
        reason: 'Writing the monthly field report without interruptions.',
      } as never,
    ]);
    await env.model('hr.remote').browse(remote.ids).submit();
    return { remote: remote.ids };
  });
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    await env.model('hr.tour').browse(asked.tour).approve();
    await env.model('hr.remote').browse(sumiAsked.remote).approve();
  });
  // Rahim asks for a day off; Dina decides.
  await ctx.as(RAHIM, async (raw) => {
    const env = raw as Env;
    const casual = await idByName(env as never, 'hr.leave.type', 'Casual leave');
    // A working day about a month ahead on which Rahim has no leave yet.
    let day = await workday(ctx, env, 30);
    for (let from = 31; ; from += 1) {
      const taken = await env.model('hr.leave').search({
        where: { employee: rahim as never, dateFrom: { lte: day }, dateTo: { gte: day } } as never,
        limit: 1,
      });
      if (taken.ids.length === 0) break;
      day = await workday(ctx, env, from);
    }
    const made = await env.model('hr.leave').create([
      {
        employee: rahim as never,
        type: casual as never,
        dateFrom: day,
        dateTo: day,
        days: 1,
        reason: 'Family visit',
      },
    ]);
    await env.model('hr.leave').browse(made.ids).submit();
  });
  return 'Workforce: 2 departments with their approvers, 4 positions, 3 tags, 3 employees, a leave request waiting, 2 tours and 2 home-office requests (one of each approved), 2 employee documents (a work permit expiring), a leave allocation.';
}
