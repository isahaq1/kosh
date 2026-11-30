/**
 * Reporting's demo data: a monthly report emailed as a workbook — customers by city — and a shared spreadsheet
 * of the quarter's targets with its sums and a live REPORT() figure.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from '@kosh/server/orm';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['reporting.user'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['reporting.user'] } as const;

type Model = { create(rows: readonly unknown[]): Promise<{ readonly ids: readonly number[] }> };
const model = (env: Env, name: string) => env.model(name as never) as unknown as Model;

export async function reportingDemo(ctx: DemoContext): Promise<string> {
  const rahim = await ctx.as(RAHIM, async (raw) => (raw as Env).userId as unknown as number);
  return ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    await model(env, 'report.schedule').create([
      {
        name: 'Customers by city',
        targetModel: 'res.partner',
        kind: 'pivot',
        query: { rows: ['city'], measures: { customers: 'count' } },
        format: 'xlsx',
        frequency: 'monthly',
        day: 1,
        hour: 8,
        tz: 'Asia/Dhaka',
        recipients: { set: [env.userId, rahim] },
        shared: true,
      },
    ]);
    await model(env, 'report.spreadsheet').create([
      {
        name: 'Quarter targets',
        shared: true,
        cells: {
          A1: 'Region',
          B1: 'Target (BDT)',
          C1: 'Done (BDT)',
          D1: 'Done %',
          A2: 'Dhaka',
          B2: '4500000',
          C2: '3120000',
          D2: '=ROUND(C2/B2*100, 1)',
          A3: 'Chattogram',
          B3: '2500000',
          C3: '1890000',
          D3: '=ROUND(C3/B3*100, 1)',
          A4: 'Total',
          B4: '=SUM(B2:B3)',
          C4: '=SUM(C2:C3)',
          D4: '=ROUND(C4/B4*100, 1)',
          A6: 'Contacts in the books',
          B6: '=REPORT("res.partner", "count")',
        },
      },
    ]);
    return 'Reporting: a monthly report emailed to two people, a shared spreadsheet with sums and a live figure';
  });
}
