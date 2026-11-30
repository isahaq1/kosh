/**
 * Demo data of the Production ↔ Accounting bridge (RFC 0008 §5.8): a costing master for LED fixtures — a set-up
 * charge per order, factory overhead as a share of the materials and power per fixture, absorbed into Manufacturing
 * overhead —; an order for 5 fixtures produced with its overheads applied and posted; the month's factory rent booked
 * on the overhead account; and the month-end allocation spreading what was under-absorbed over the month's done
 * orders by quantity, posted once.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { maybeIdByName } from '@kosh/modules-sdk';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

const DINA = {
  login: 'dina',
  name: 'Dina Rahman',
  groups: ['production.manager', 'account.manager', 'stock.manager'],
} as const;

export async function productionAccountDemo(ctx: DemoContext): Promise<string> {
  let state = 'not made';
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const fixture = await maybeIdByName(env as never, 'product.product', 'LED fixture');
    if (fixture === null) return;
    const [bom] = (
      await env
        .model('production.bom')
        .search({ where: { product: fixture as never, version: 'v1' }, limit: 1 })
    ).ids;
    if (bom === undefined) return;
    // The overhead account (credited with what orders absorb) and where the rent is accrued.
    const account = async (code: string, name: string, type: string) =>
      (await env.model('account.account').search({ where: { code } as never, limit: 1 })).ids[0] ??
      ((await env.model('account.account').create([{ code, name, type } as never]))
        .ids[0] as never);
    const overhead = await account('5210', 'Manufacturing overhead', 'expense_direct_cost');
    const accrued = await account('2210', 'Accrued expenses', 'liability_current');
    await env.model('production.costing').create([
      {
        name: 'LED fixtures',
        product: fixture as never,
        validFrom: ctx.date(-30),
        note: 'Rates of the 2026-27 budget.',
        lines: {
          create: [
            {
              sequence: 10,
              name: 'Line set-up',
              account: overhead,
              method: 'fixed',
              amount: '150',
            },
            {
              sequence: 20,
              name: 'Factory overhead',
              account: overhead,
              method: 'percent',
              amount: '8',
            },
            { sequence: 30, name: 'Power', account: overhead, method: 'unit', amount: '12' },
          ],
        },
      } as never,
    ]);

    // An order for 5 fixtures produced: its overheads applied from the master and posted.
    const order = await env
      .model('production.order')
      .create([{ product: fixture as never, quantity: '5', bom, date: ctx.date(0) }]);
    await order.confirm();
    const [o] = await order.load({});
    if (o?.status === 'ready') await order.produce();

    // The month's factory rent, booked on the overhead account.
    const journal =
      (await env.model('account.journal').search({ where: { type: 'general' } as never, limit: 1 }))
        .ids[0] ?? (await env.model('account.journal').search({ limit: 1 })).ids[0];
    const [company] = await env
      .model('res.company')
      .browse([env.companyId as never])
      .load({ currency: true });
    if (journal === undefined || company === undefined) return;
    const rent = await env.model('account.move').create([
      {
        kind: 'entry',
        journal,
        date: ctx.date(0),
        ref: 'Factory rent, Tongi shed',
        currency: company.currency.id,
        lines: {
          create: [
            { account: overhead, debit: '2500', credit: '0', name: 'Factory rent' },
            { account: accrued, debit: '0', credit: '2500', name: 'Factory rent' },
          ],
        },
      } as never,
    ]);
    await rent.post();

    // Month end: actual against absorbed, the difference spread over the month's done orders by quantity.
    const allocation = await env.model('production.overhead.allocation').create([
      {
        month: ctx.date(0),
        distribution: 'quantity',
        note: 'Rent and power beyond the budgeted rates.',
      } as never,
    ]);
    await allocation.reckon();
    const [a] = await allocation.load({ shares: true });
    state = 'worked out';
    if (a !== undefined && a.shares.length > 0 && !(a.difference ?? orm.toDecimal(0)).eq(0)) {
      await allocation.post();
      state = 'posted';
    }
  });
  return `Production costing: a costing master for LED fixtures, an order produced with its overheads, and the month's overhead allocation ${state}.`;
}
