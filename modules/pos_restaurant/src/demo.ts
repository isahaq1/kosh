/**
 * The Restaurant's demo (RFC 0038 step 9): the demo shop serves at tables — a dining room of four tables and a
 * terrace of two —, and table 1 has a tab: the starters sent to the kitchen and ready, a main course still to send.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['pos.manager'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['pos.cashier'] } as const;

export async function restaurantDemo(ctx: DemoContext): Promise<string> {
  let firstTable: number | undefined;
  let shop: number | undefined;
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const [s] = await env.model('pos.shop').search({ order: ['id asc'], limit: 1 });
    if (s === undefined) return;
    shop = s.id as number;
    await env
      .model('pos.shop')
      .browse([s.id])
      .write({ restaurant: true } as never);
    const floors = await env.model('pos.floor').create([
      {
        shop: s.id,
        name: 'Dining room',
        sequence: 1,
        tables: {
          create: [
            { name: 'T1', seats: 4, planX: 0, planY: 0 },
            { name: 'T2', seats: 4, planX: 2, planY: 0 },
            { name: 'T3', seats: 2, planX: 4, planY: 0 },
            { name: 'T4', seats: 6, planX: 0, planY: 2 },
          ],
        },
      },
      {
        shop: s.id,
        name: 'Terrace',
        sequence: 2,
        tables: {
          create: [
            { name: 'Terrace 1', seats: 4 },
            { name: 'Terrace 2', seats: 4 },
          ],
        },
      },
    ] as never);
    await env.flush();
    const [t1] = await env
      .model('pos.table')
      .search({ where: { floor: floors.ids[0] as never, name: 'T1' }, limit: 1 });
    firstTable = t1?.id as number | undefined;
  });
  if (shop === undefined || firstTable === undefined) return 'Restaurant: no shop';
  await ctx.as(RAHIM, async (raw) => {
    const env = raw as Env;
    const [session] = await env.model('pos.session').search({
      where: { shop: shop as never, cashier: env.userId as never, state: 'open' },
      limit: 1,
    });
    if (session === undefined) return;
    const products = await env
      .model('product.product')
      .search({ where: { saleOk: true, kind: 'goods' }, order: ['id asc'], limit: 2 });
    const [starter, main] = [...products];
    if (starter === undefined) return;
    await env.asSuperuser({ reason: 'demo tab' }, async (su) => {
      await su.model('pos.tab').create([
        {
          table: firstTable,
          session: session.id,
          guests: 3,
          waiter: env.userId,
          lines: {
            create: [
              {
                product: starter.id,
                name: starter.name,
                quantity: orm.toDecimal('2'),
                priceUnit: starter.listPrice,
                course: 1,
                note: 'No onion',
                state: 'ready',
                sentAt: new Date(Date.now() - 20 * 60_000),
                readyAt: new Date(Date.now() - 5 * 60_000),
              },
              ...(main === undefined
                ? []
                : [
                    {
                      product: main.id,
                      name: main.name,
                      quantity: orm.toDecimal('3'),
                      priceUnit: main.listPrice,
                      course: 2,
                      state: 'sent',
                      sentAt: new Date(Date.now() - 10 * 60_000),
                    },
                  ]),
            ],
          },
        } as never,
      ]);
      await su.flush();
    });
  });
  return 'Restaurant: two floors with six tables, a tab at T1 with a course ready and one in the kitchen';
}
