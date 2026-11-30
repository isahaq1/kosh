/**
 * Demo data of project billing (RFC 0034 §2.5): the plant extension billed to Bengal Steel at a rate card, hours
 * submitted by their authors and approved by a Projects manager (one refused with its reason, one still waiting),
 * fixed-price milestones, a billing statement invoiced and a second one in draft, and revenue recognised for the
 * work not invoiced yet.
 */

import type { DemoContext } from '@kosh/modules-sdk';
import { idByName, maybeIdByName } from '@kosh/modules-sdk';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

const DINA = {
  login: 'dina',
  name: 'Dina Rahman',
  groups: ['project_billing.manager', 'account.manager'],
} as const;
const SUMI = { login: 'sumi', name: 'Sumi Begum', groups: ['project.user'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['project.user'] } as const;

const STEEL = 'Bengal Steel plant extension';
const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);

/** The service the project is invoiced as: one of the product demo's, else made here. */
async function serviceProduct(env: Env): Promise<number> {
  for (const name of ['Installation hours', 'Site audit']) {
    const found = await maybeIdByName(env, 'product.product', name);
    if (found !== null) return found;
  }
  return env.asSuperuser({ reason: 'demo billing service' }, async (su) => {
    const made = await su
      .model('product.product')
      .create([{ name: 'Engineering services', kind: 'service', listPrice: '2500' } as never]);
    await su.flush();
    return made.ids[0] as number;
  });
}

export async function projectBillingDemo(context: DemoContext): Promise<string> {
  const steel = await context.as(DINA, async (raw) => {
    const env = raw as Env;
    const project = await idByName(env, 'project.project', STEEL);
    const role = (name: string) => maybeIdByName(env, 'project.role', name);
    const travel = await maybeIdByName(env, 'project.task.category', 'Travel');
    const lines = [
      { name: 'Project lead', rate: '3500' },
      { name: 'Engineer', rate: '2500' },
      { name: 'Site supervisor', rate: '1200' },
    ];
    const create: Record<string, unknown>[] = [];
    for (const [i, l] of lines.entries()) {
      const id = await role(l.name);
      if (id !== null) create.push({ sequence: (i + 1) * 10, role: id, rate: l.rate });
    }
    if (travel !== null) create.push({ sequence: 40, category: travel, rate: '900' });
    const card = await env
      .model('project.rate.card')
      .create([{ name: 'Standard 2026', defaultRate: '1500', lines: { create } }] as never);
    await env
      .model('project.project')
      .browse([orm.asId(project, 'project.project')])
      .write({
        billable: true,
        rateCard: card.ids[0],
        billingProduct: await serviceProduct(env),
      } as never);
    // Fixed prices beside the hours, each reached when its task is done.
    const task = (name: string) => maybeIdByName(env, 'project.task', name);
    const milestones = await env.model('project.billing.milestone').create([
      {
        project,
        name: 'Site survey and soil report',
        amount: '450000',
        dateDue: context.date(-20),
        task: await task('Survey the site'),
      },
      {
        project,
        sequence: 20,
        name: 'Steel frame erected',
        amount: '1500000',
        dateDue: context.date(75),
        task: await task('Install the beams'),
      },
      {
        project,
        sequence: 30,
        name: 'Hall handed over',
        amount: '600000',
        dateDue: context.date(90),
        task: await task('Hall handed over'),
      },
    ] as never);
    await env
      .model('project.billing.milestone')
      .browse([orm.asId(milestones.ids[0] as number, 'project.billing.milestone')])
      .reach();
    return project;
  });

  // The authors submit their hours (Sumi's last day still waits for approval).
  for (const author of [SUMI, RAHIM])
    await context.as(author, async (raw) => {
      const env = raw as Env;
      const mine = await env
        .model('project.timesheet')
        .search({ where: { user: env.userId, approval: 'draft' } as never, order: ['date asc'] })
        .then((r) => r.load(['id']));
      const ids = [...mine].map((l) => l.id as number);
      if (ids.length > 0)
        await env
          .model('project.timesheet')
          .browse(ids.map((id) => orm.asId(id, 'project.timesheet')))
          .submit();
    });

  return context.as(DINA, async (raw) => {
    const env = raw as Env;
    const sheets = env.model('project.timesheet');
    const lines = await sheets
      .search({ where: { approval: 'submitted' } as never, order: ['date asc'] })
      .then((r) => r.load({ project: true, task: true, user: true }));
    const today = context.date(0);
    let approved = 0;
    let refused = 0;
    for (const l of lines) {
      const id = orm.asId(l.id as number, 'project.timesheet');
      // Too long for a follow-up call: refused with the reason.
      if (l.task.name === 'Sylhet: quotation follow-up') {
        await sheets.browse([id]).write({ refuseReason: 'Put the call on the quotation itself.' });
        await sheets.browse([id]).refuse();
        refused++;
        continue;
      }
      // Sumi's last day on the design waits for the manager.
      if (l.user.login === 'sumi' && l.project?.id === steel && iso(l.date) === context.date(-4))
        continue;
      await sheets.browse([id]).approve();
      approved++;
    }
    // The survey month invoiced: its approved hours and the reached milestone, on a posted invoice.
    const statements = await env.model('project.statement').create([
      {
        project: steel,
        dateTo: context.date(-15),
        note: 'Site survey and the soil report.',
      },
    ] as never);
    const statement = env
      .model('project.statement')
      .browse([orm.asId(statements.ids[0] as number, 'project.statement')]);
    await statement.bill();
    const [billed] = await statement.load({ invoice: true });
    if (billed?.invoice !== null && billed?.invoice !== undefined)
      await env
        .model('account.move')
        .browse([orm.asId(billed.invoice.id as number, 'account.move')])
        .post();
    // The next one, still a draft.
    await env
      .model('project.statement')
      .create([{ project: steel, dateTo: today, note: 'Structural design hours.' }] as never);
    // Yesterday's work in progress recognised: the approved design hours not invoiced yet.
    const recognition = await env
      .model('project.recognition')
      .create([{ date: context.date(-1), note: 'Month-end work in progress.' }] as never);
    await env
      .model('project.recognition')
      .browse([orm.asId(recognition.ids[0] as number, 'project.recognition')])
      .recognise();
    return `a rate card, the plant extension billed with 3 milestones, ${approved} hours approved and ${refused} refused, a statement invoiced and one in draft, revenue recognised`;
  });
}
