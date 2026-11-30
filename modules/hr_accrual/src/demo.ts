/**
 * Leave accruals' demo data (RFC 0008 §5.8): earned leave as an accrual plan — a day and two thirds a month since a
 * year ago, capped at 40 days, 20 carried into a new year, paid out down to 5 —, Rahim's opening balance given by
 * Dina as an adjustment, the months that are over accrued for everybody with a joining date, and three days Sumi
 * asked to be paid for, approved by Dina and left for this month's payroll.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { maybeIdByName } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';
import { accrueLeave } from './module.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['hr.manager'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['hr_accrual.user'] } as const;
const SUMI = { login: 'sumi', name: 'Sumi Begum', groups: ['hr_accrual.user'] } as const;

export async function hrAccrualDemo(ctx: DemoContext): Promise<string> {
  const uid = async (user: typeof RAHIM | typeof SUMI) =>
    ctx.as(user, async (raw) => (raw as Env).userId);
  const users = { rahim: await uid(RAHIM), sumi: await uid(SUMI) };
  const plan = await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const earned =
      (await maybeIdByName(env as never, 'hr.leave.type', 'Earned leave')) ??
      (
        await env
          .model('hr.leave.type')
          .create([{ name: 'Earned leave', code: 'EL', daysPerYear: 20 } as never])
      ).ids[0];
    // A plan the installation has for earned leave already is used as it is.
    const found = await env
      .model('hr.accrual.plan')
      .search({ where: { type: earned, active: true } as never, limit: 1 });
    // A year back, from the first of that month: the months since are over and accrue.
    const since = `${ctx.date(-365).slice(0, 7)}-01`;
    const id =
      found.ids[0] ??
      (
        await env.model('hr.accrual.plan').create([
          {
            name: 'Earned leave: 20 days a year',
            type: earned,
            dateStart: since,
            formula: '20 / 12',
            probationMonths: 3,
            cap: '40',
            carryOver: '20',
            encashable: true,
            encashKeep: '5',
            encashFormula: 'WAGE / 30',
            encashCode: 'LEAVE_ENCASH',
            note: 'Bangladesh Labour Act §117 counts a day for every 18 days worked; here simply 20 a year.',
          } as never,
        ])
      ).ids[0];
    if (id === undefined) return undefined;
    // Rahim's days from before the plan, given by hand.
    const [rahim] = (await env.model('hr.employee').search({ where: { user: users.rahim } })).ids;
    if (rahim !== undefined)
      await env.model('hr.accrual.entry').create([
        {
          employee: rahim,
          plan: id,
          date: since,
          days: '4',
          note: 'Opening balance carried from the paper register',
        } as never,
      ]);
    await env.flush();
    // The months that are over go to the ledger, and every balance is brought up to date.
    await accrueLeave(env);
    return id;
  });
  if (plan === undefined) return 'Leave accruals: nothing (no earned leave plan).';
  // Sumi asks to be paid for three days she did not take; Dina approves.
  const payout = await ctx.as(SUMI, async (raw) => {
    const env = raw as Env;
    const [sumi] = (await env.model('hr.employee').search({ where: { user: users.sumi } })).ids;
    if (sumi === undefined) return [];
    const made = await env.model('hr.leave.encashment').create([
      {
        employee: sumi,
        plan,
        days: '3',
        date: ctx.date(0),
        note: 'For my brother’s admission fees',
      } as never,
    ]);
    await env.flush();
    await env.model('hr.leave.encashment').browse(made.ids).submit();
    return made.ids;
  });
  if (payout.length > 0)
    await ctx.as(DINA, async (raw) => {
      await (raw as Env).model('hr.leave.encashment').browse(payout).approve();
    });
  return 'Leave accruals: an earned leave plan, an opening balance, a year of accruals with every balance, and a leave payout approved for this month’s payroll.';
}
