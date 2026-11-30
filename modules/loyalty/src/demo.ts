/**
 * Loyalty's demo data (RFC 0008 §5.8): a running program — a point for every hundred, two tiers, points that
 * expire after a year — and two customers with cards and points given by hand, so the overview has something to
 * show before the first order is confirmed.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['loyalty.manager'] } as const;

export async function loyaltyDemo(ctx: DemoContext): Promise<string> {
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const [program] = (
      await env.model('loyalty.program').create([
        {
          name: 'Padma Rewards',
          pointValue: '1',
          expireMonths: 12,
          rules: { create: [{ name: 'A point for every 100', points: 1, amountPer: '100' }] },
          tiers: {
            create: [
              { name: 'Silver', minPoints: 500, multiplier: '1.25' },
              { name: 'Gold', minPoints: 2000, multiplier: '1.5' },
            ],
          },
        },
      ] as never)
    ).ids;
    if (program === undefined) return;
    await env.model('loyalty.program').browse([program]).launch();
    const customers = (
      await env
        .model('res.partner')
        .create([{ name: 'Rupali Stores' }, { name: 'Shapla Enterprise' }] as never)
    ).ids;
    const cards = (
      await env
        .model('loyalty.card')
        .create(customers.map((partner) => ({ program, partner })) as never)
    ).ids;
    await env.model('loyalty.entry').create([
      { card: cards[0], date: ctx.date(-40), points: 650, note: 'Points from the old card' },
      { card: cards[1], date: ctx.date(-10), points: 120, note: 'A welcome gift' },
    ] as never);
    // Promotions: a seasonal percentage from a minimum, and a code that gives one bag in ten free.
    const cement = (
      await env
        .model('product.product')
        .search({ where: { name: 'Cement bag 50 kg' } as never, limit: 1 })
    ).ids[0];
    const promotions = await env.model('loyalty.promotion').create([
      {
        name: 'Eid sale: 5% off',
        kind: 'percent',
        value: '5',
        minimumOrder: '5000',
        dateFrom: ctx.date(-3),
        dateTo: ctx.date(25),
      },
      ...(cement === undefined
        ? []
        : [
            {
              name: 'Buy 10 bags, get 1 free',
              kind: 'buy_get',
              product: cement,
              buy: 10,
              get: 1,
              code: 'BAG11',
            },
          ]),
    ] as never);
    await env.model('loyalty.promotion').browse(promotions.ids).launch();
    // A gift card sold to a customer for their staff, loaded and partly spent; a wallet with credit.
    const vouchers = await env.model('loyalty.voucher').create([
      { kind: 'gift_card', note: 'Eid gifts for Rupali Stores staff', dateExpiry: ctx.date(365) },
      { kind: 'wallet', partner: customers[1], note: 'Credit for a returned order' },
    ] as never);
    const [card, wallet] = vouchers.ids;
    // The ledger is the system's to write (a sale or a payment writes it), as here.
    await env.asSuperuser({ reason: 'demo: gift card and wallet movements' }, async (su) => {
      await su.model('loyalty.voucher.entry').create([
        {
          voucher: card,
          date: ctx.date(-20),
          kind: 'load',
          amount: '5000',
          note: 'Sold at the counter',
        },
        {
          voucher: card,
          date: ctx.date(-6),
          kind: 'spend',
          amount: '1200',
          note: 'Spent in the shop',
        },
        {
          voucher: wallet,
          date: ctx.date(-2),
          kind: 'load',
          amount: '850',
          note: 'Two bags returned',
        },
      ] as never);
      await su.flush();
    });
  });
  return '1 program (running), 2 cards with points, 2 promotions running, a gift card and a wallet with their ledgers';
}
