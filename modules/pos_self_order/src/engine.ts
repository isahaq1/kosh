/**
 * Self-ordering at the table (RFC 0041 item 10, part 1), **as the system**: a guest has no rights of their own, so
 * everything is found by the table's key. The menu is the shop's products on sale at the register's prices; an
 * order is repriced by the server, refused when it is not on the menu, empty, or one too many a minute, put on the
 * table's open tab — opened in the shop's open session when there is none — and taken once per the key the page
 * sent. The shop decides whether it goes to the kitchen at once or waits for the waiter.
 */
import { randomBytes } from 'node:crypto';
import { pricesFor } from '@kosh/product';
import { HttpProblem } from '@kosh/server';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

/** A new table key: what the QR code holds. */
export const newKey = (): string => randomBytes(18).toString('base64url');

const refuse = (status: number, code: string, detail: string): HttpProblem =>
  new HttpProblem(status, `self-order-${code}`, 'Not ordered', detail);

/** The table a key opens, with its shop; null when no table has it or its shop does not take guest orders. */
export async function tableOf(su: Env, key: string) {
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) return null;
  const [t] = await (
    await su
      .model('pos.table')
      .search({ where: { orderKey: key, active: true } as never, limit: 1 })
  ).load({ floor: { shop: true } });
  if (t === undefined) return null;
  const shop = t.floor.shop;
  if (shop.selfOrder === 'off' || shop.restaurant !== true) return null;
  return { id: t.id as number, name: t.name, shop };
}

/** The shop's open session the tabs are opened in, with its cashier: null when the shop is closed. */
async function openSession(su: Env, shop: number): Promise<{ id: number; cashier: number } | null> {
  const [s] = await (
    await su.model('pos.session').search({
      where: { shop, state: 'open' } as never,
      order: ['id asc'],
      limit: 1,
    })
  ).load({ cashier: true });
  return s === undefined ? null : { id: s.id as number, cashier: s.cashier.id as number };
}

export interface MenuItem {
  readonly id: number;
  readonly name: string;
  readonly category: string | null;
  readonly price: string;
}

/** The menu: the products on sale, at the shop's prices (its price list, as the register charges). */
export async function menuOf(su: Env, shopId: number): Promise<MenuItem[]> {
  const [shop] = await su
    .model('pos.shop')
    .browse([shopId] as never)
    .load({ pricelist: true });
  const products = await (
    await su.model('product.product').search({
      where: { saleOk: true } as never,
      order: ['name asc'],
      limit: 500,
    })
  ).load({ category: true });
  const list = (shop?.pricelist?.id as number | undefined) ?? null;
  const prices = await pricesFor(
    su as never,
    list,
    [...products].map((p) => p.id as number),
    '1',
    su.today(),
  );
  return [...products].map((p) => ({
    id: p.id as number,
    name: String(p.name),
    category: p.category === null ? null : String(p.category.name),
    price: orm.toDecimal(String(prices.get(p.id as number)?.price ?? p.listPrice)).toFixed(2),
  }));
}

export interface TabLine {
  readonly name: string;
  readonly quantity: string;
  readonly state: string;
  readonly byGuest: boolean;
}

/** The lines of the table's open tab, as the guests see them; none when the table has no open tab. */
export interface TabView {
  readonly total: string;
  /** What is not paid by a sale yet, less what was paid at the table and is held for the register. */
  readonly owed: string;
  /** Guests may pay at the table (the shop has a payment method with a provider). */
  readonly pay: boolean;
  readonly lines: TabLine[];
}

export async function tabOf(su: Env, table: number, shop?: number): Promise<TabView> {
  const [tab] = await (
    await su.model('pos.tab').search({ where: { table, state: 'open' } as never, limit: 1 })
  ).load({ lines: true });
  const payment =
    shop === undefined
      ? null
      : await su
          .model('pos.shop')
          .browse([shop] as never)
          .selfPayment(tab === undefined ? null : (tab.id as number));
  if (tab === undefined) return { total: '0.00', owed: '0.00', pay: payment !== null, lines: [] };
  const unpaid = [...tab.lines]
    .filter((l) => l.order === null)
    .reduce(
      (sum, l) => sum.plus(orm.toDecimal(String(l.priceUnit)).times(String(l.quantity))),
      orm.toDecimal(0),
    );
  const owed = unpaid.minus(orm.toDecimal(payment?.held ?? '0'));
  return {
    total: orm.toDecimal(String(tab.total ?? '0')).toFixed(2),
    owed: (owed.isNegative() ? orm.toDecimal(0) : owed).toFixed(2),
    pay: payment !== null,
    lines: [...tab.lines].map((l) => ({
      name: l.name,
      quantity: orm.toDecimal(String(l.quantity)).toString(),
      state: l.state,
      byGuest: l.byGuest === true,
    })),
  };
}

export interface OrderInput {
  readonly key: string;
  readonly lines: readonly {
    readonly product: number;
    readonly quantity: number;
    readonly note?: string;
  }[];
}

/**
 * A guest's order, as the system: on the table's open tab (opened if there is none), its lines repriced, sent to
 * the kitchen when the shop says so — once per order key, however often the page sends it.
 */
export async function placeOrder(
  su: Env,
  table: NonNullable<Awaited<ReturnType<typeof tableOf>>>,
  input: OrderInput,
  now: Date = new Date(),
): Promise<{ order: number; lines: number; sent: boolean; again: boolean }> {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(input.key))
    throw refuse(400, 'invalid', 'The order has no key from its page.');
  if (input.lines.length === 0)
    throw refuse(400, 'empty', 'Nothing to order: add something first.');
  if (input.lines.length > 50) throw refuse(400, 'too-long', 'At most 50 lines in one order.');
  for (const l of input.lines)
    if (
      !Number.isSafeInteger(l.product) ||
      !Number.isInteger(l.quantity) ||
      l.quantity < 1 ||
      l.quantity > 99
    )
      throw refuse(400, 'invalid', 'Each line is a product of the menu, 1 to 99 of it.');
  // One order at a time per table: what is counted and what is taken happen under the lock.
  await su.sql`SELECT pg_advisory_xact_lock(hashtext(${`pos.self.order:${table.id}`}))`;
  const [already] = await (
    await su
      .model('pos.self.order')
      .search({ where: { table: table.id, key: input.key } as never, limit: 1 })
  ).load({});
  if (already !== undefined)
    return {
      order: already.id as number,
      lines: already.lines,
      sent: already.sent === true,
      again: true,
    };
  const [recent] = await su.sql<{ n: number }>`
    SELECT count(*)::int AS n FROM pos_self_order
     WHERE table_id = ${table.id} AND at > ${new Date(now.getTime() - 60_000)}`;
  if (Number(recent?.n ?? 0) >= (table.shop.selfOrderPerMinute ?? 6))
    throw refuse(
      429,
      'too-many',
      'Many orders from this table this minute: wait a moment, or ask the staff.',
    );
  const session = await openSession(su, table.shop.id as number);
  if (session === null)
    throw refuse(409, 'closed', 'The restaurant is not taking orders now: ask the staff.');
  const menu = new Map((await menuOf(su, table.shop.id as number)).map((m) => [m.id, m]));
  for (const l of input.lines)
    if (!menu.has(l.product))
      throw refuse(409, 'not-on-menu', 'Something in the order is not on the menu any more.');
  const [open] = await su
    .model('pos.tab')
    .search({ where: { table: table.id, state: 'open' } as never, limit: 1 });
  let tab = open?.id as number | undefined;
  if (tab === undefined) {
    // Opened in the shop's open session, its cashier as the waiter until one takes the table.
    const made = await su
      .model('pos.tab')
      .create([
        { table: table.id, session: session.id, waiter: session.cashier, guests: 1 },
      ] as never);
    await su.flush();
    tab = made.ids[0] as number;
  }
  const sent = table.shop.selfOrder === 'kitchen';
  await su.model('pos.tab.line').create(
    input.lines.map((l) => {
      const item = menu.get(l.product) as MenuItem;
      const note = (l.note ?? '').trim().slice(0, 200);
      return {
        tab,
        product: l.product,
        name: item.name,
        quantity: orm.toDecimal(l.quantity),
        priceUnit: item.price,
        course: 1,
        byGuest: true,
        ...(note === '' ? {} : { note }),
        ...(sent ? { state: 'sent', sentAt: now } : {}),
      };
    }) as never,
  );
  const order = await su
    .model('pos.self.order')
    .create([
      { table: table.id, tab, key: input.key, lines: input.lines.length, sent, at: now },
    ] as never);
  await su.flush();
  if (sent)
    await su.emit('pos.tab.sent', {
      id: tab,
      course: null,
      lines: input.lines.length,
      byGuest: true,
    });
  return { order: order.ids[0] as number, lines: input.lines.length, sent, again: false };
}

/** Tables given a key (or a new one): a manager's, as the floor plan's QR sheet is printed. */
export async function giveKeys(
  su: Env,
  tables: readonly number[],
  renew: boolean,
): Promise<number> {
  let given = 0;
  for (const t of await su
    .model('pos.table')
    .browse(tables as never)
    .load({})) {
    if (!renew && (t.orderKey ?? '') !== '') continue;
    await su
      .model('pos.table')
      .browse([t.id])
      .write({ orderKey: newKey() } as never);
    given += 1;
  }
  await su.flush();
  return given;
}
