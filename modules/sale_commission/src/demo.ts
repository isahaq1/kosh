/**
 * Commissions' demo data (RFC 0008 §5.8): a plan with two tiers, counted when invoiced, given to Rahim; a sale of
 * his own — confirmed, invoiced and posted, so that there is something to count without touching the other apps'
 * drafts —; and this month's statement, made by the server.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';
import { computeStatements } from './statements.js';

const MONA = {
  login: 'mona',
  name: 'Mona Karim',
  groups: ['sale_commission.manager', 'account.manager'],
} as const;
const RAHIM = {
  login: 'rahim',
  name: 'Rahim Uddin',
  groups: ['sale_commission.user', 'sale_account.user'],
} as const;

export async function saleCommissionDemo(ctx: DemoContext): Promise<string> {
  // Rahim sells; the order is invoiced.
  const sale = await ctx.as(RAHIM, async (raw) => {
    const env = raw as Env;
    const [customer] = (await env.model('res.partner').search({ where: {}, limit: 1 })).ids;
    const [product] = (await env.model('product.product').search({ where: {}, limit: 1 })).ids;
    const [company] = await env
      .model('res.company')
      .browse([ctx.company] as never)
      .load({ currency: true });
    if (customer === undefined || product === undefined || company === undefined) return null;
    const orders = await env.model('sale.order').create([
      {
        partner: customer,
        currency: company.currency.id,
        lines: {
          create: [
            { product, name: 'Annual supply, first delivery', quantity: '1', priceUnit: '120000' },
          ],
        },
      },
    ] as never);
    await env.flush();
    await orders.confirm();
    await orders.invoice();
    await env.flush();
    return { user: env.uid as unknown as number, order: orders.ids[0] as number };
  });
  if (sale === null) return 'Commissions: no customer or product to sell';
  // The accountant posts the invoice; the manager writes the plan and gives it to Rahim.
  await ctx.as(MONA, async (raw) => {
    const env = raw as Env;
    const invoices = await env
      .model('account.move')
      .search({ where: { saleOrder: sale.order, state: 'draft' } as never });
    if (invoices.length > 0) await invoices.post();
    await env.model('commission.plan').create([
      {
        name: 'Field sales',
        basis: 'untaxed',
        counted: 'invoiced',
        period: 'month',
        tiersOn: 'amount',
        tiers: {
          create: [
            { from: '0', rate: '2' },
            { from: '100000', rate: '4' },
          ],
        },
        assignments: {
          create: [{ user: sale.user, target: '500000', dateFrom: ctx.date(-30) }],
        },
      },
    ] as never);
    await env.flush();
  });
  const made = await ctx.system('commission demo: this month’s statements', async (raw) => {
    const su = raw as Env;
    return computeStatements(su, su.today());
  });
  return `Commissions: a plan with two tiers given to Rahim, a sale of his invoiced and posted, and ${made.length} statement of this month`;
}
