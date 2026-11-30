/**
 * Demo data of the Stockroom ↔ Accounting bridge (RFC 0008 §5.8): landed costs — the inland freight and customs duty
 * of Meghna Electronics' LED panels and cable added to their value, split by quantity and by value and posted once
 * (on hand to stock and its average cost, sold to the cost of sales); and the cement truck's freight drafted against
 * Padma Cement's receipt, to post when the transporter's bill comes.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { idByName } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';

const DINA = {
  login: 'dina',
  name: 'Dina Rahman',
  groups: ['account.manager', 'stock_account.user', 'product.manager', 'stock.manager'],
} as const;

export async function stockAccountDemo(ctx: DemoContext): Promise<string> {
  let posted = 0;
  let drafted = 0;
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const id = (model: string, name: string) =>
      idByName(env as never, model, name) as Promise<never>;
    const units = await id('uom.uom', 'Units');
    const [freight, duty] = (
      await env.model('product.product').create([
        {
          name: 'Inland freight',
          kind: 'service',
          uom: units,
          landedCost: true,
          landedSplit: 'quantity',
          standardPrice: '0',
        },
        {
          name: 'Customs duty',
          kind: 'service',
          uom: units,
          landedCost: true,
          landedSplit: 'value',
          standardPrice: '0',
        },
      ] as never)
    ).ids;
    if (freight === undefined || duty === undefined) return;
    const receiptOf = async (partner: string) =>
      (
        await env.model('stock.picking').search({
          where: {
            kind: 'receipt',
            state: 'done',
            partner: await id('res.partner', partner),
          } as never,
          order: ['id asc'],
          limit: 1,
        })
      ).ids[0];

    const electronics = await receiptOf('Meghna Electronics');
    if (electronics !== undefined) {
      const cost = await env.model('stock.landed.cost').create([
        {
          date: ctx.date(-2),
          pickings: { set: [electronics] },
          note: 'Chattogram port to Tejgaon warehouse; duty on the bill of entry.',
          lines: {
            create: [
              {
                product: freight,
                name: 'Covered van, Chattogram to Dhaka',
                amount: '6000',
                split: 'quantity',
              },
              {
                product: duty,
                name: 'Customs duty and port charges',
                amount: '18000',
                split: 'value',
              },
            ],
          },
        } as never,
      ]);
      await cost.post();
      posted += 1;
    }
    const cement = await receiptOf('Padma Cement');
    if (cement !== undefined) {
      await env.model('stock.landed.cost').create([
        {
          date: ctx.date(-1),
          pickings: { set: [cement] },
          note: 'Truck freight, waiting for the transporter’s bill.',
          lines: {
            create: [
              {
                product: freight,
                name: 'Truck from Munshiganj',
                amount: '9500',
                split: 'quantity',
              },
            ],
          },
        } as never,
      ]);
      drafted += 1;
    }
  });
  return `Stock valuation: ${posted} landed cost posted and ${drafted} drafted.`;
}
