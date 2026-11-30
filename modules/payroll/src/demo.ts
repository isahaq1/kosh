/**
 * Payroll's demo data (RFC 0008 §5.8): a Standard structure (basic 60% of the wage, house rent 40% of the basic,
 * the rest as other allowances, overtime from approved attendance at the hourly basic, absence on the basic, loan
 * instalments, a mobile allowance from each person's own value, leave paid out, the provident fund by a parameter
 * and the welfare fund by a slab table), Rahim's, Sumi's and Jamal's running
 * contracts on it, a loan for Rahim, last month's run computed and approved by Dina — which takes Rahim's first
 * instalment —, and Jamal's final settlement: he resigns, his unpaid days, gratuity and the notice he did not serve
 * worked out by the server and approved. The Bangladesh structure comes with `l10n_bd_payroll`.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';

const DINA = {
  login: 'dina',
  name: 'Dina Rahman',
  groups: ['payroll.manager', 'hr.manager'],
} as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['payroll.user'] } as const;
const SUMI = { login: 'sumi', name: 'Sumi Begum', groups: ['payroll.user'] } as const;

export const STANDARD_RULES = [
  {
    sequence: 10,
    code: 'BASIC',
    name: 'Basic',
    category: 'basic',
    formula: 'WAGE * 0.6 * CONTRACT_DAYS / PERIOD_DAYS',
  },
  {
    sequence: 20,
    code: 'HOUSE_RENT',
    name: 'House rent',
    category: 'allowance',
    formula: 'BASIC * 0.4',
  },
  {
    sequence: 30,
    code: 'OTHER',
    name: 'Other allowances',
    category: 'allowance',
    formula: 'WAGE * CONTRACT_DAYS / PERIOD_DAYS - BASIC - HOUSE_RENT',
  },
  {
    sequence: 40,
    code: 'OVERTIME',
    name: 'Overtime',
    category: 'allowance',
    formula: 'BASIC / 208 * OVERTIME_RATE * OVERTIME_HOURS',
    condition: 'OVERTIME_HOURS > 0',
  },
  {
    sequence: 50,
    code: 'BONUS',
    name: 'Bonus',
    category: 'allowance',
    formula: 'INPUT_BONUS',
    condition: 'INPUT_BONUS > 0',
  },
  {
    sequence: 60,
    code: 'ABSENCE',
    name: 'Absence',
    category: 'deduction',
    formula: 'BASIC / 30 * ABSENT_DAYS',
    condition: 'ABSENT_DAYS > 0',
  },
  {
    sequence: 70,
    code: 'LOAN',
    name: 'Loan instalment',
    category: 'deduction',
    formula: 'LOAN',
    condition: 'LOAN > 0',
  },
] as const;

/** Rules the demo's structure has beside the standard ones. */
const DEMO_RULES = [
  {
    sequence: 35,
    code: 'MOBILE',
    name: 'Mobile allowance',
    category: 'allowance',
    formula: 'E_MOBILE_ALLOWANCE',
    condition: 'E_MOBILE_ALLOWANCE > 0',
  },
  {
    sequence: 45,
    code: 'LEAVE_PAY',
    name: 'Leave paid out',
    category: 'allowance',
    formula: 'INPUT_LEAVE_ENCASH',
    condition: 'INPUT_LEAVE_ENCASH > 0',
  },
  {
    sequence: 62,
    code: 'PF',
    name: 'Provident fund',
    category: 'deduction',
    formula: 'BASIC * P_PF_RATE',
    condition: 'E_PF_MEMBER > 0',
  },
  {
    sequence: 64,
    code: 'WELFARE',
    name: 'Welfare fund',
    category: 'deduction',
    formula: "slab('WELFARE_FUND', GROSS)",
  },
] as const;

/**
 * Whether an approved run can be booked: without the Accounting bridge nothing is booked; with it, the company needs
 * its chart of accounts (Accounting's demo may install it after this one).
 */
async function canBook(ctx: DemoContext, env: Env): Promise<boolean> {
  if (!ctx.modules.some((m) => m.name === 'payroll_account')) return true;
  return env.asSuperuser({ reason: 'is there a chart of accounts' }, async (su) => {
    const rows = await su.sql<{ n: string | number }>`
      SELECT count(*) AS n FROM account_account WHERE company_id = ${ctx.company}`;
    return Number(rows[0]?.n ?? 0) > 0;
  });
}

export async function payrollDemo(ctx: DemoContext): Promise<string> {
  const uid = async (user: typeof RAHIM | typeof SUMI) =>
    ctx.as(user, async (raw) => (raw as Env).userId);
  const users = { rahim: await uid(RAHIM), sumi: await uid(SUMI) };
  const approved = await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    // A parameter and a slab table the rules read: values as data, changed without touching a formula.
    await env.model('payroll.parameter').create([
      {
        code: 'PF_RATE',
        name: 'Provident fund: share of the basic',
        value: '0.10',
        note: 'Ten per cent of the basic, by the fund’s trust deed.',
      } as never,
    ]);
    await env.model('payroll.slab').create([
      {
        code: 'WELFARE_FUND',
        name: 'Staff welfare fund',
        note: 'Nothing on the first 40 000 of the gross, then half a per cent, then one per cent above 80 000.',
        bands: {
          create: [
            { sequence: 10, upTo: '40000', rate: '0' },
            { sequence: 20, upTo: '80000', rate: '0.5' },
            { sequence: 30, upTo: null, rate: '1' },
          ],
        },
      } as never,
    ]);
    const structure = (
      await env.model('payroll.structure').create([
        {
          name: 'Standard',
          // Thirty days of basic for each year of service, after five years.
          settleGratuity: 'if(SERVICE_YEARS >= 5, WAGE * 0.6 * SERVICE_YEARS, 0)',
          rules: { create: [...STANDARD_RULES.map((r) => ({ ...r })), ...DEMO_RULES] },
        } as never,
      ])
    ).ids[0];
    // Pay groups: the people paid together; a run may pay one group (the demo's run pays everybody).
    // A group that has the code already is used as it is.
    const groupOf = async (name: string, code: string) => {
      const found = await env.model('payroll.group').search({ where: { code }, limit: 1 });
      return (
        found.ids[0] ?? (await env.model('payroll.group').create([{ name, code } as never])).ids[0]
      );
    };
    const office = await groupOf('Head office', 'HO');
    const field = await groupOf('Field staff', 'FIELD');
    const start = ctx.date(-400);
    const people: Record<string, number> = {};
    for (const [key, name, user, wage, payGroup, from] of [
      ['rahim', 'Rahim Uddin', users.rahim, '45000', office, start],
      ['sumi', 'Sumi Begum', users.sumi, '60000', field, start],
      // Jamal has no sign-in: he is paid, and leaves this month.
      ['jamal', 'Jamal Hossain', null, '38000', field, ctx.date(-2200)],
    ] as const) {
      const found =
        user === null
          ? await env.model('hr.employee').search({ where: { name }, limit: 1 })
          : await env.model('hr.employee').search({ where: { user }, limit: 1 });
      const employee =
        found.ids[0] ??
        (
          await env
            .model('hr.employee')
            .create([{ name, user, hireDate: from, jobTitle: 'Driver' } as never])
        ).ids[0];
      if (employee === undefined) continue;
      people[key] = employee;
      const contract = await env.model('hr.contract').create([
        {
          name: `${name} — employment`,
          employee,
          dateStart: from,
          wage,
          structure,
          payGroup,
        } as never,
      ]);
      await env.model('hr.contract').browse(contract.ids).start();
    }
    // Each person's own values, read by the rules as E_<CODE>.
    await env.model('payroll.employee.value').create([
      {
        employee: people['rahim'],
        code: 'MOBILE_ALLOWANCE',
        value: '1500',
        dateFrom: start,
        note: 'Store phone',
      },
      {
        employee: people['sumi'],
        code: 'MOBILE_ALLOWANCE',
        value: '2500',
        dateFrom: start,
        note: 'Calls from the field',
      },
      {
        employee: people['sumi'],
        code: 'PF_MEMBER',
        value: '1',
        note: 'Joined the provident fund',
      },
    ] as never);
    // Last month, whole.
    const today = ctx.date(0);
    const [y, m] = today.split('-').map(Number) as [number, number];
    const first = new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
    const last = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
    const loan = await env.model('payroll.loan').create([
      {
        employee: people['rahim'],
        amount: '12000',
        installment: '2000',
        dateStart: first,
      } as never,
    ]);
    await env.model('payroll.loan').browse(loan.ids).start();
    await env.model('payroll.input').create([
      {
        employee: people['sumi'],
        date: last,
        code: 'BONUS',
        amount: '5000',
        note: 'Project delivered',
      } as never,
    ]);
    const run = await env
      .model('payroll.run')
      .create([{ title: 'Last month’s salaries', dateFrom: first, dateTo: last } as never]);
    await env.flush();
    await env.model('payroll.run').browse(run.ids).compute();
    // With Accounting, an approved run is booked: only once the company has its chart.
    if (!(await canBook(ctx, env))) return false;
    // Approved only when it paid somebody and is computed in full (an installation that paid the month already, or a
    // large one computed in the background, keeps it to approve by hand).
    await env.flush();
    const [computed] = await env
      .model('payroll.run')
      .browse(run.ids)
      .load(['slipCount', 'toCompute', 'computedCount']);
    if (
      computed === undefined ||
      (computed.slipCount ?? 0) === 0 ||
      (computed.computedCount ?? 0) < (computed.toCompute ?? 0)
    )
      return false;
    // Dina approves it: Rahim's first instalment is taken from his loan.
    await env.model('payroll.run').browse(run.ids).approve();
    // Jamal resigns; of 60 days of notice he serves 45. He is paid up to today.
    const settlement = await env.model('payroll.settlement').create([
      {
        employee: people['jamal'],
        lastDay: ctx.date(0),
        reason: 'resignation',
        noticeDays: 60,
        noticeServed: 45,
        note: 'Moving back to Rajshahi to run the family business.',
      } as never,
    ]);
    await env.flush();
    await env.model('payroll.settlement').browse(settlement.ids).compute();
    await env.flush();
    await env.model('payroll.settlement').browse(settlement.ids).approve();
    return true;
  });
  return approved
    ? 'Payroll: the Standard structure, two pay groups, three contracts on it, a parameter and a slab table, per-person values, a loan, a bonus, last month’s run approved with the loan’s first instalment, and a final settlement approved.'
    : 'Payroll: the Standard structure, two pay groups, three contracts on it, a parameter and a slab table, per-person values, a loan, a bonus, last month’s run computed to approve.';
}
