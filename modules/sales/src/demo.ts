/** Demo data of Sales (RFC 0008 §5.8): quotations and confirmed orders of a salesperson, with VAT. */

import type { DemoContext } from '@kosh/modules-sdk';
import { idByName, maybeIdByName } from '@kosh/modules-sdk';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

/** The demo salesperson. */
export const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['sales.user'] } as const;
const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['sales.manager'] } as const;

type Line = { readonly product: string; readonly quantity: string; readonly price: string };
const ORDERS: readonly {
  readonly partner: string;
  readonly daysAgo: number;
  readonly reference?: string;
  readonly state: 'draft' | 'sent' | 'sale';
  readonly lines: readonly Line[];
}[] = [
  {
    partner: 'Bengal Steel Ltd',
    daysAgo: 40,
    reference: 'BS-PO-2201',
    state: 'sale',
    lines: [
      { product: 'Steel beam IPE 200', quantity: '20', price: '85000' },
      { product: 'Installation hours', quantity: '16', price: '1500' },
    ],
  },
  {
    partner: 'Acme Trading',
    daysAgo: 25,
    state: 'sale',
    lines: [{ product: 'Cement bag 50 kg', quantity: '500', price: '540' }],
  },
  {
    partner: 'Meghna Electronics',
    daysAgo: 12,
    state: 'sale',
    lines: [
      { product: 'LED panel 40 W', quantity: '40', price: '2400' },
      { product: 'Copper cable 2.5 mm²', quantity: '200', price: '85' },
    ],
  },
  {
    partner: 'Sylhet Tea Estates',
    daysAgo: 5,
    state: 'sent',
    lines: [
      { product: 'Site audit', quantity: '2', price: '25000' },
      { product: 'Consulting day', quantity: '3', price: '40000' },
    ],
  },
  {
    partner: 'Khulna Shipyard',
    daysAgo: 1,
    state: 'draft',
    lines: [{ product: 'Rebar 12 mm', quantity: '3000', price: '95' }],
  },
];

export async function salesDemo(context: DemoContext): Promise<string> {
  // A quotation template, kept by a Sales manager: the usual lines and the products offered as options.
  const template = await context.as(DINA, async (raw) => {
    const env = raw as Env;
    const line = async (name: string, quantity: string, optional: boolean, sequence: number) => ({
      product: orm.asId(await idByName(env, 'product.product', name), 'product.product'),
      name,
      quantity,
      optional,
      sequence,
    });
    const made = await env.model('sale.order.template').create([
      {
        name: 'Office lighting fit-out',
        validityDays: 21,
        note: 'Prices include installation in Dhaka city; 50% advance, the rest on completion.',
        lines: {
          create: [
            await line('LED panel 40 W', '20', false, 1),
            await line('Installation hours', '6', false, 2),
            await line('Copper cable 2.5 mm²', '200', true, 3),
          ],
        },
      } as never,
    ]);
    return made.ids[0] as number;
  });
  return context.as(RAHIM, async (raw) => {
    const env = raw as Env;
    const [company] = await env
      .model('res.company')
      .browse([env.companyRef])
      .load({ currency: true });
    if (company === undefined) throw new Error('Demo data: no company.');
    const vat = await maybeIdByName(env, 'account.tax', 'VAT 15%');
    let confirmed = 0;
    for (const o of ORDERS) {
      const lines = [];
      for (const l of o.lines) {
        const product = await idByName(env, 'product.product', l.product);
        lines.push({
          product: orm.asId(product, 'product.product'),
          name: l.product,
          quantity: l.quantity,
          priceUnit: l.price,
          taxes: { set: vat === null ? [] : [orm.asId(vat, 'account.tax')] },
        });
      }
      const created = await env.model('sale.order').create([
        {
          partner: orm.asId(await idByName(env, 'res.partner', o.partner), 'res.partner'),
          currency: company.currency.id,
          dateOrder: context.date(-o.daysAgo),
          validityDate: context.date(30 - o.daysAgo),
          ...(o.reference === undefined ? {} : { clientReference: o.reference }),
          lines: { create: lines },
        },
      ]);
      const order = env.model('sale.order').browse(created.ids);
      if (o.state === 'sent') await order.send();
      if (o.state === 'sale') {
        await order.confirm();
        confirmed += 1;
      }
    }
    // A quotation started from the template: its lines filled in, its options waiting for the customer.
    const fitOut = await env.model('sale.order').create([
      {
        partner: orm.asId(await idByName(env, 'res.partner', 'Meghna Electronics'), 'res.partner'),
        currency: company.currency.id,
        dateOrder: context.date(0),
        template,
      } as never,
    ]);
    await env.model('sale.order').browse(fitOut.ids).fill();
    // Saved views as tabs: the team's open quotations by customer, and Rahim's own large orders.
    await env.model('kosh.saved_view' as never).create([
      {
        name: 'Quotations by customer',
        targetModel: 'sale.order',
        viewType: 'list',
        state: { filters: ['quotations'], groupBy: ['partner'] },
        shared: true,
      },
      {
        name: 'My big orders',
        targetModel: 'sale.order',
        viewType: 'list',
        state: {
          filters: ['orders'],
          custom: { amountTotal: { gte: '100000' } },
          customLabel: 'Total from 1 lakh',
          order: ['amountTotal desc'],
        },
      },
    ] as never);
    return `${ORDERS.length} orders, ${confirmed} confirmed; a quotation template with an option, a quotation filled from it, two saved views`;
  });
}
