/**
 * Paying at the table (RFC 0041 item 10, part 2). With a payment method that has a provider, a table's guests pay
 * what their tab still owes from the table's page, on the provider's page. The payment is made in the tab's own
 * session and **held** for the tab once the provider confirms it; when the waiter pays the tab at the register,
 * the register counts it by its reference — the Counter proves it there, for the session, the amount and one sale.
 */
import { askProvider, settle } from '@kosh/payment';
import { posPaymentShutro } from '@kosh/pos_payment';
import { posSelfOrderShutro } from '@kosh/pos_self_order';
import { type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { defineModule, type Env, extendModel, f, type Records } from './.kosh/bindings.js';

/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;

export const TransactionTab = extendModel('payment.transaction', {
  fields: {
    selfTab: f.many2one('pos.tab', {
      ondelete: 'set null',
      label: 'Paid at the table for',
      help: 'The tab its guests paid from the table’s page: held for the waiter to count when the tab is paid at the register.',
      groups: { write: [...SYSTEM] },
    }),
  },
});

/** The method guests pay by at the table: the shop's first with a provider whose customers scan a code. */
export async function tableMethodOf(su: Env, shop: number): Promise<number | null> {
  const [m] = await su.model('pos.payment.method').search({
    where: { shop, provider: { isNull: false }, payWay: 'qr' } as never,
    order: ['sequence asc', 'id asc'],
    limit: 1,
  });
  return (m?.id as number | undefined) ?? null;
}

/**
 * The tab's payments still pending: the provider's own word settles them now, once (the callback then finds them
 * settled) — as the Counter does for a payment at the till. Asked whenever the tab is read (the guests' page every
 * twenty seconds, the register once), so no faster than that.
 */
export async function askPending(su: Env, tab: number): Promise<void> {
  const pending = await (
    await su.model('payment.transaction').search({
      where: { selfTab: tab, state: 'pending' } as never,
    })
  ).load({ provider: true });
  for (const t of pending) {
    const word = await askProvider({
      code: t.provider.code,
      mode: t.provider.state === 'live' ? 'live' : 'test',
      reference: t.reference,
      providerReference: t.providerReference ?? null,
    });
    if (word !== null && word.status !== 'pending') await settle(su as never, word);
  }
}

/** What is paid at the table for a tab and not counted by a sale yet: confirmed, or on its way (pending). */
export async function heldFor(
  su: Env,
  tab: number,
): Promise<{ done: number; pending: number; amount: string }> {
  await askPending(su, tab);
  const rows = await (
    await su.model('payment.transaction').search({
      where: {
        selfTab: tab,
        posOrder: { isNull: true },
        state: { in: ['done', 'pending'] },
      } as never,
    })
  ).load(['state', 'amount']);
  let amount = orm.toDecimal(0);
  let done = 0;
  let pending = 0;
  for (const t of rows) {
    if (t.state === 'done') {
      done += 1;
      amount = amount.plus(t.amount.amount);
    } else pending += 1;
  }
  return { done, pending, amount: amount.toFixed(2) };
}

export const ShopTablePayment = extendModel('pos.shop', {
  overrides: {
    // Guests pay at the table when the shop has a provider's method they scan a code for.
    selfPayment: async function (
      this: unknown,
      next: (tab: number | null) => Promise<{ readonly held: string } | null>,
      tab: number | null,
    ): Promise<{ readonly held: string } | null> {
      const shops = this as Records<'pos.shop'>;
      const su = shops.env as unknown as Env;
      const shop = shops.ids[0] as number | undefined;
      if (shop === undefined || (await tableMethodOf(su, shop)) === null) return next(tab);
      return { held: tab === null ? '0.00' : (await heldFor(su, tab)).amount };
    },
  },
});

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [posSelfOrderShutro, posPaymentShutro];
const MODELS = [] as const;
const EXTENSIONS = [TransactionTab, ShopTablePayment] as const;

export const posSelfOrderPaymentShutro: Module<
  typeof MODELS,
  readonly ModuleBase[],
  typeof EXTENSIONS
> = defineModule({
  name: 'pos_self_order_payment',
  version: '0.1.0',
  depends: DEPENDS,
  models: MODELS,
  extensions: EXTENSIONS,
});
