/**
 * The Bangladesh localization's demo data: withholding at payment (RFC 0016 §5.1). Padma Cement withholds VDS on
 * the VAT and TDS on supplies; its bill is paid with both kept back, as the payment proposes them.
 */
import { proposeWithholdings, registerPayment } from '@kosh/accounting';
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from '@kosh/server/orm';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['account.manager'] } as const;

type Model = {
  search(q: unknown): Promise<{ readonly ids: readonly number[] }>;
  browse(ids: readonly number[]): { write(values: unknown): Promise<unknown> };
};
const model = (env: Env, name: string) => env.model(name as never) as unknown as Model;
type AccountingEnv = Parameters<typeof registerPayment>[0];

export async function l10nBdDemo(ctx: DemoContext): Promise<string> {
  return ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const [vendor] = (
      await model(env, 'res.partner').search({ where: { name: 'Padma Cement' }, limit: 1 })
    ).ids;
    if (vendor === undefined) return 'Bangladesh: no vendor to withhold from';
    const withholdings = (
      await model(env, 'account.withholding').search({
        where: { name: { in: ['VDS (the full VAT)', 'TDS 5% (supplies)'] } },
      })
    ).ids;
    await model(env, 'res.partner')
      .browse([vendor])
      .write({ withholdings: { set: withholdings } });
    const [bill] = (
      await model(env, 'account.move').search({
        where: { partner: vendor, kind: 'in_invoice', state: 'posted' },
        limit: 1,
        order: ['id'],
      })
    ).ids;
    const [bank] = (
      await model(env, 'account.journal').search({ where: { code: 'BNK' }, limit: 1 })
    ).ids;
    if (bill === undefined || bank === undefined)
      return 'Bangladesh: VDS and TDS set on a vendor (no bill to pay)';
    const proposal = await proposeWithholdings(env as unknown as AccountingEnv, [bill]);
    await registerPayment(env as unknown as AccountingEnv, {
      moves: [bill],
      journal: bank,
      date: ctx.date(-2),
      memo: 'PC/2026/0417 less VDS and TDS',
      withholdings: proposal.withholdings.map((w) => ({
        withholding: w.withholding,
        amount: w.amount,
      })),
    });
    return 'Bangladesh: VDS and TDS on a vendor, its bill paid with both withheld';
  });
}
