/**
 * Counter's demo data (RFC 0008 §5.8): the shop with cash and card, a session opened by the cashier with the
 * drawer's cash, two sales paid — one by card, one in cash with change given — and a sale on hold.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import { freezeZ, hashPin } from './routes.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['pos.manager'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['pos.cashier'] } as const;

export async function posDemo(ctx: DemoContext): Promise<string> {
  let shop: number | undefined;
  let cash: number | undefined;
  let card: number | undefined;
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const [journal] = (
      await env.model('account.journal').search({ where: { type: 'sale' }, limit: 1 })
    ).ids;
    // Where each method's money goes when a session is booked: the cash journal, the bank's for the rest.
    const [cashJournal] = (
      await env.model('account.journal').search({ where: { type: 'cash' }, limit: 1 })
    ).ids;
    const [bankJournal] = (
      await env.model('account.journal').search({ where: { type: 'bank' }, limit: 1 })
    ).ids;
    const via = (id: unknown) => (id === undefined ? {} : { journal: id });
    // Quick keys: the goods sold most without a barcode, one tap at the register (RFC 0040).
    const quickKeys = (
      await env.model('product.product').search({
        where: { saleOk: true, kind: 'goods' },
        order: ['id asc'],
        limit: 4,
      })
    ).ids;
    const made = await env.model('pos.shop').create([
      {
        name: 'Padma Shop, Dhanmondi',
        quickKeys: { set: [...quickKeys] },
        pricesIncludeTax: true,
        receiptFooter: 'Thank you — exchanges within 7 days with this receipt.',
        displayMessage: 'Welcome to Padma Shop — fresh vegetables 10% off today',
        ...(journal === undefined ? {} : { salesJournal: journal }),
        methods: {
          create: [
            { name: 'Cash', kind: 'cash', sequence: 1, ...via(cashJournal) },
            { name: 'Card', kind: 'card', sequence: 2, ...via(bankJournal) },
            { name: 'bKash', kind: 'mobile', sequence: 3, ...via(bankJournal) },
          ],
        },
      },
    ]);
    shop = made.ids[0] as number | undefined;
    if (shop === undefined) return;
    // Dina's manager PIN, 2580 in the demo: typed at a register to allow a price, a discount or cash out.
    await env.asSuperuser({ reason: 'demo manager PIN' }, async (su) => {
      await su
        .model('pos.pin')
        .create([{ user: env.userId, pinHash: await hashPin('2580') } as never]);
      await su.flush();
    });
    const methods = await env
      .model('pos.payment.method')
      .search({ where: { shop: shop as never } });
    for (const m of methods) {
      if (m.kind === 'cash') cash = m.id;
      if (m.kind === 'card') card = m.id;
    }
    // Yesterday's session, Dina's: a sale, the drawer counted, closed with its Z report (RFC 0040 §7).
    const [goods] = await (
      await env.model('product.product').search({
        where: { saleOk: true, kind: 'goods' },
        order: ['id asc'],
        limit: 1,
      })
    ).load({ taxes: true });
    if (goods !== undefined && cash !== undefined) {
      const opened = await env.model('pos.session').create([
        {
          shop,
          openingCash: orm.toDecimal('2000'),
          openedAt: new Date(Date.now() - 86_400_000),
        } as never,
      ]);
      const [yesterday] = opened.ids;
      if (yesterday !== undefined) {
        const sale = await env.model('pos.order').create([
          {
            session: yesterday,
            clientId: 'demo-yesterday-1',
            lines: {
              create: [
                {
                  product: goods.id,
                  name: goods.name,
                  quantity: orm.toDecimal('3'),
                  priceUnit: goods.listPrice,
                  discount: orm.toDecimal(0),
                  taxes: { set: [...goods.taxes].map((t) => t.id) },
                },
              ],
            },
            payments: { create: [{ method: cash, amount: goods.listPrice.times(3) }] },
          } as never,
        ]);
        await env.flush();
        await sale.pay();
        await env.flush();
        const closing = env.model('pos.session').browse([yesterday]);
        const [counted] = await closing;
        await closing.write({
          closingCash: counted?.expectedCash ?? orm.toDecimal('2000'),
        } as never);
        await env.flush();
        await closing.close();
        await env.flush();
        await freezeZ(env, yesterday);
      }
    }
  });
  if (shop === undefined || cash === undefined || card === undefined) return 'Counter: no shop';
  await ctx.as(RAHIM, async (raw) => {
    const env = raw as Env;
    const session = await env
      .model('pos.session')
      .create([{ shop: shop as never, openingCash: orm.toDecimal('5000') } as never]);
    const [sessionId] = session.ids;
    if (sessionId === undefined) return;
    // With their taxes, which a sale line takes as the register's route gives them (prices include them).
    const products = await (
      await env
        .model('product.product')
        .search({ where: { saleOk: true, kind: 'goods' }, order: ['id asc'], limit: 2 })
    ).load({ taxes: true });
    const [first, second] = [...products];
    if (first === undefined) return;
    const sale = async (
      lines: readonly { product: typeof first; quantity: string }[],
      payments: readonly { method: number; amount: string }[],
      clientId: string,
    ): Promise<void> => {
      const made = await env.model('pos.order').create([
        {
          session: sessionId,
          clientId,
          lines: {
            create: lines.map((l) => ({
              product: l.product.id,
              name: l.product.name,
              quantity: orm.toDecimal(l.quantity),
              priceUnit: l.product.listPrice,
              discount: orm.toDecimal(0),
              taxes: { set: [...l.product.taxes].map((t) => t.id) },
            })),
          },
          payments: {
            create: payments.map((p) => ({ method: p.method, amount: orm.toDecimal(p.amount) })),
          },
        } as never,
      ]);
      await env.flush();
      await made.pay();
    };
    const price = (p: typeof first, qty: number) => p.listPrice.times(qty).toString();
    await sale(
      [{ product: first, quantity: '2' }],
      [{ method: card as number, amount: price(first, 2) }],
      'demo-1',
    );
    if (second !== undefined) {
      const due = second.listPrice.plus(first.listPrice);
      const given = due.plus(100);
      await sale(
        [
          { product: second, quantity: '1' },
          { product: first, quantity: '1' },
        ],
        [{ method: cash as number, amount: given.toString() }],
        'demo-2',
      );
      void due;
    }
    // The drawer: small notes put in, the milk supplier paid out with Dina's approval.
    await env.model('pos.cash.move').create([
      {
        session: sessionId,
        kind: 'in',
        amount: orm.toDecimal('1000'),
        reason: 'Small notes for change',
      } as never,
    ]);
    const dina = await env.asSuperuser({ reason: 'demo approval' }, async (su) => {
      const [manager] = await su
        .model('res.users')
        .search({ where: { login: DINA.login } as never, limit: 1 });
      if (manager === undefined) return null;
      const approval = await su.model('pos.approval').create([
        {
          session: sessionId,
          action: 'cash_out',
          reason: 'Milk supplier paid on delivery',
          manager: manager.id,
          cashier: env.userId,
          used: true,
        } as never,
      ]);
      await su.flush();
      return { manager: manager.id, approval: approval.ids[0] };
    });
    if (dina !== null)
      await env.model('pos.cash.move').create([
        {
          session: sessionId,
          kind: 'out',
          amount: orm.toDecimal('650'),
          reason: 'Milk supplier paid on delivery',
          approvedBy: dina.manager,
        } as never,
      ]);
    await env.flush();
    // A customer gone back for the rice: their sale waits on hold for any register (RFC 0040 §6).
    await env.model('pos.held').create([
      {
        shop: shop as never,
        session: sessionId,
        label: 'Customer in blue — back for rice',
        lines: [{ product: first.id, quantity: '3' }],
        total: first.listPrice.times(3),
      } as never,
    ]);
    await env.flush();
  });
  return 'Counter: a shop with 3 payment methods, yesterday’s session closed with its Z report, an open session, 2 sales, cash in and out, a sale on hold; Dina’s PIN 2580';
}
