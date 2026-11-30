/**
 * Trade Finance with Accounting's demo data: the bank's charges on the issued LC, drafted to be posted to the bank
 * charges account.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from '@kosh/server/orm';

const DINA = {
  login: 'dina',
  name: 'Dina Rahman',
  groups: ['trade_finance.manager', 'account.manager'],
} as const;

type Model = {
  search(q: unknown): Promise<{ readonly ids: readonly number[] }>;
  create(rows: readonly unknown[]): Promise<{ readonly ids: readonly number[] }>;
  browse(ids: readonly number[]): {
    load(spec: unknown): Promise<Iterable<Record<string, unknown>>>;
  };
};
const model = (env: Env, name: string) => env.model(name as never) as unknown as Model;

export async function tradeFinanceAccountDemo(ctx: DemoContext): Promise<string> {
  return ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const [lc] = (await model(env, 'trade.lc').search({ where: { state: 'issued' }, limit: 1 }))
      .ids;
    if (lc === undefined) return 'Trade Finance with Accounting: no issued LC to charge';
    const [company] = [
      ...(await model(env, 'res.company')
        .browse([env.companyRef as unknown as number])
        .load({
          currency: true,
        })),
    ];
    const currency = (company?.['currency'] as { id?: number } | undefined)?.id;
    if (currency === undefined) return 'Trade Finance with Accounting: no company currency';
    await model(env, 'trade.lc.charge').create([
      { lc, date: ctx.date(-6), name: 'LC opening commission (0.40%)', currency, amount: '41000' },
      { lc, date: ctx.date(-1), name: 'Amendment charge', currency, amount: '2500' },
    ]);
    return 'Trade Finance with Accounting: the bank charges of the issued LC, drafted';
  });
}
