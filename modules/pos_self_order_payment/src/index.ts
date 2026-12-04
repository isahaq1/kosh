/**
 * @packageDocumentation
 * `@kosh/pos_self_order_payment` (RFC 0041 item 10, part 2): guests pay at their table — installed with
 * self-ordering and the Counter's payment providers.
 *
 * - `POST /api/v1/public/self-order/:key/pay`  a payment of what the tab still owes, on the provider's page
 * - `GET  /api/v1/counter/tabs/:id/prepaid`   what was paid at the table for a tab, held for the register
 */
import { defineModule } from '@kosh/modules-sdk';
import { paymentUrls, startPayment } from '@kosh/payment';
import { posPayment } from '@kosh/pos_payment';
import { posSelfOrder, tableOf } from '@kosh/pos_self_order';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import { askPending, heldFor, posSelfOrderPaymentShutro, tableMethodOf } from './module.js';

export {
  askPending,
  heldFor,
  posSelfOrderPaymentShutro,
  ShopTablePayment,
  TransactionTab,
  tableMethodOf,
} from './module.js';

const BASE = '/api/v1/public/self-order';
/** A payment started at a table and not finished: another is refused for this long. */
const PENDING_MS = 15 * 60_000;

/**
 * A payment of what a table's tab still owes, as the system: in the tab's own session, by the shop's method its
 * guests scan a code for, held for the tab once the provider confirms it. Refused while one is confirmed and not
 * counted yet, or one was started a moment ago.
 */
export async function payAtTable(
  su: Env,
  key: string,
  now: Date = new Date(),
): Promise<{ reference: string; url: string; amount: string }> {
  const table = await tableOf(su, key);
  if (table === null)
    throw new HttpProblem(
      404,
      'self-order-unknown',
      'Not found',
      'This code does not open a table.',
    );
  const method = await tableMethodOf(su, table.shop.id as number);
  if (method === null)
    throw new HttpProblem(
      409,
      'self-pay-off',
      'Not here',
      'This restaurant takes payment at the register.',
    );
  const [tab] = await (
    await su
      .model('pos.tab')
      .search({ where: { table: table.id, state: 'open' } as never, limit: 1 })
  ).load({ lines: true, session: true });
  if (tab === undefined)
    throw new HttpProblem(
      409,
      'self-pay-nothing',
      'Nothing to pay',
      'Nothing is ordered at this table yet.',
    );
  // One payment at a time per tab.
  await su.sql`SELECT pg_advisory_xact_lock(hashtext(${`pos.self.pay:${tab.id}`}))`;
  const held = await heldFor(su, tab.id as number);
  if (held.done > 0)
    throw new HttpProblem(
      409,
      'self-pay-held',
      'Already paid',
      'A payment is with your waiter already: they close the tab.',
    );
  const [recent] = await su.sql<{ n: number }>`
    SELECT count(*)::int AS n FROM payment_transaction
     WHERE self_tab_id = ${tab.id} AND state = 'pending' AND created_at > ${new Date(now.getTime() - PENDING_MS)}`;
  if (Number(recent?.n ?? 0) > 0)
    throw new HttpProblem(
      409,
      'self-pay-started',
      'Already started',
      'A payment was started a moment ago: finish it on its page, or ask your waiter.',
    );
  const owed = [...tab.lines]
    .filter((l) => l.order === null)
    .reduce(
      (sum, l) => sum.plus(orm.toDecimal(String(l.priceUnit)).times(String(l.quantity))),
      orm.toDecimal(0),
    );
  if (!owed.gt(0))
    throw new HttpProblem(
      409,
      'self-pay-nothing',
      'Nothing to pay',
      'Nothing is owed at this table.',
    );
  const [session] = await su
    .model('pos.session')
    .browse([tab.session.id] as never)
    .load({ company: { currency: true } });
  if (session === undefined || session.state !== 'open')
    throw new HttpProblem(
      409,
      'self-pay-closed',
      'Not now',
      'The tab’s session is closed: pay your waiter.',
    );
  const [m] = await su
    .model('pos.payment.method')
    .browse([method] as never)
    .load({ provider: true });
  const currency = session.company.currency;
  const api = paymentUrls()?.api ?? '';
  const started = await startPayment(su as never, {
    provider: m?.provider?.id as number,
    move: null,
    partner: null,
    currency: {
      id: currency.id as number,
      name: currency.name,
      decimalPlaces: currency.decimalPlaces ?? 2,
    },
    amount: owed,
    company: session.company.id as number,
    description: `${String(table.shop.name)} · ${table.name}`,
    // Back to the table's page, which says the payment is with the waiter.
    returnUrl: `${api}${BASE}/${encodeURIComponent(key)}/page?paid=1`,
    values: { posSession: session.id, posMethod: method, selfTab: tab.id },
  });
  const url = started.redirectUrl.startsWith('/')
    ? `${api}${started.redirectUrl}`
    : started.redirectUrl;
  return { reference: started.reference, url, amount: owed.toFixed(2) };
}

/** What was paid at the table for a tab, confirmed and not counted yet: what the register adds to the tab's sale. */
export async function prepaidOf(
  su: Env,
  tab: number,
): Promise<{ method: number; amount: string; reference: string }[]> {
  await askPending(su, tab);
  const rows = await (
    await su.model('payment.transaction').search({
      where: { selfTab: tab, posOrder: { isNull: true }, state: 'done' } as never,
      order: ['id asc'],
    })
  ).load({ posMethod: true });
  return [...rows]
    .filter((t) => t.posMethod !== null)
    .map((t) => ({
      method: t.posMethod?.id as number,
      amount: t.amount.amount.toFixed(2),
      reference: t.reference,
    }));
}

function registerTablePaymentRoutes(context: ModuleContext): void {
  const { app, shutro } = context;
  const pub = { config: { auth: false } };
  app.post(`${BASE}/:key/pay`, pub, async (request, reply) => {
    const key = String((request.params as { key?: unknown }).key ?? '');
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(key))
      throw new HttpProblem(
        404,
        'self-order-unknown',
        'Not found',
        'This code does not open a table.',
      );
    // The company first: a system scope without one finds no company's records.
    const company = await shutro.bootstrap({ reason: 'a payment at a table' }, async (raw) => {
      const [row] = await (raw as unknown as Env).sql<{ company: number }>`
        SELECT s.company_id AS company FROM pos_table t
          JOIN pos_floor f ON f.id = t.floor_id JOIN pos_shop s ON s.id = f.shop_id
         WHERE t.order_key = ${key} AND t.active`;
      return row === undefined ? null : Number(row.company);
    });
    if (company === null)
      throw new HttpProblem(
        404,
        'self-order-unknown',
        'Not found',
        'This code does not open a table.',
      );
    const started = await shutro.bootstrap({ reason: 'a payment at a table', company }, (raw) =>
      payAtTable(raw as unknown as Env, key),
    );
    return reply.code(201).send(started);
  });
  app.get('/api/v1/counter/tabs/:id/prepaid', async (request) => {
    const id = Number((request.params as { id?: unknown }).id);
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new HttpProblem(400, 'invalid-query', 'Invalid request', 'A tab id.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        // The tab as the cashier may read it.
        const [tab] = await env
          .model('pos.tab')
          .browse([id] as never)
          .load({});
        if (tab === undefined) throw new HttpProblem(404, 'not-found', 'Not found', 'No such tab.');
        const prepaid = await env.asSuperuser({ reason: 'payments made at a table' }, (su) =>
          prepaidOf(su as unknown as Env, id),
        );
        return { tab: id, prepaid };
      },
      // Read-write: reading past the record rules as the system is itself audited.
      { write: true },
    );
  });
}

export const posSelfOrderPayment: ReturnType<typeof defineModule> = defineModule({
  shutro: posSelfOrderPaymentShutro,
  kosh: '^0.1.0',
  depends: [posSelfOrder, posPayment],
  bridge: [posSelfOrder, posPayment],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Payments at the table (read)', groups: ['pos.cashier'] },
  },
  routes: (context: ModuleContext) => registerTablePaymentRoutes(context),
});
