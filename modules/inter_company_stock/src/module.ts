/**
 * The data layer of Inter-company ↔ Stockroom (RFC 0043 §2.3): a sister company's delivery and our receipt of the
 * same order are linked. When the sister validates the delivery of the sales order that one of our purchase orders
 * made — or that made one of ours —, what it delivered is written down once on our side: each product with its
 * quantity, lot or serial number and expiry, and the package it travelled in. Our open receipt of that purchase order
 * is then proposed with it: done quantities equal to what was delivered (nothing more is received by default), the
 * lots made in our company with their expiry, and a package of ours for each of the sister's, named after it. A
 * receipt made later — the purchase order confirmed after the delivery — is proposed when it is confirmed. Receiving
 * more of a product than the sister company has delivered is refused in the validation itself.
 */

import { interCompanyShutro } from '@kosh/inter_company';
import { productShutro } from '@kosh/product';
import { purchaseStockShutro } from '@kosh/purchase_stock';
import { saleStockShutro } from '@kosh/sale_stock';
import { type Decimal, type Id, type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { stockShutro } from '@kosh/stock';
import {
  defineModel,
  defineModule,
  type Env,
  extendModel,
  f,
  type Records,
} from './.kosh/bindings.js';

const zero = orm.toDecimal(0);
const READ = ['read'] as const;

/** What a sister company delivered against one of our purchase orders: written by the server alone, once. */
export const InterCompanyShipped = defineModel('inter_company.shipped', {
  label: 'Delivered by a sister company',
  order: ['id asc'],
  companyScoped: { required: true },
  access: { 'stock.user': [...READ], 'stock.manager': [...READ, 'export'] },
  fields: {
    order: f.many2one('purchase.order', {
      required: true,
      ondelete: 'cascade',
      label: 'Purchase order',
    }),
    receipt: f.many2one('stock.picking', {
      ondelete: 'set null',
      label: 'Receipt',
      help: 'The receipt it was proposed on; empty while the purchase order has no open receipt.',
    }),
    fromCompany: f.many2one('res.company', {
      required: true,
      ondelete: 'cascade',
      label: 'Delivered by',
    }),
    deliveryId: f.integer({ required: true, label: 'Delivery id' }),
    deliveryName: f.char({ required: true, label: 'Their delivery' }),
    product: f.many2one('product.product', { required: true, ondelete: 'restrict' }),
    quantity: f.decimal({
      scale: 4,
      required: true,
      label: 'Delivered',
      help: 'In the product’s unit: what left the sister company’s stock on this delivery.',
    }),
    lotName: f.char({ label: 'Lot / serial number' }),
    expiryDate: f.date({ label: 'Expires on' }),
    packageName: f.char({ label: 'Their package' }),
  },
  sqlConstraints: {
    positive: {
      check: orm.sql`quantity > 0`,
      message: 'What was delivered is a positive quantity.',
    },
  },
});

export const PickingShipped = extendModel('stock.picking', {
  fields: {
    shipped: f.one2many('inter_company.shipped', 'receipt', {
      label: 'Delivered by the sister company',
    }),
  },
  overrides: {
    // A receipt confirmed after the sister's delivery is proposed with what was delivered.
    routing: async function (this: unknown, next: () => Promise<void>): Promise<void> {
      await next();
      const pickings = this as Records<'stock.picking'>;
      const env = pickings.env as unknown as Env;
      await env.asSuperuser({ reason: 'inter-company: a receipt proposed' }, async (su) => {
        const orders = new Set<number>();
        for (const p of await su
          .model('stock.picking')
          .browse(pickings.ids)
          .load({ purchaseOrder: true }))
          if (p.kind === 'receipt' && p.purchaseOrder !== null) orders.add(p.purchaseOrder.id);
        for (const order of orders) await proposeWaiting(su as unknown as Env, order);
      });
    },
    // In the validation: never more of a product than the sister company delivered.
    validated: async function (this: unknown, next: () => Promise<void>): Promise<void> {
      const pickings = this as Records<'stock.picking'>;
      const env = pickings.env as unknown as Env;
      await env.asSuperuser({ reason: 'inter-company: what was delivered' }, async (su) => {
        const s = su as unknown as Env;
        for (const p of await su
          .model('stock.picking')
          .browse(pickings.ids)
          .load({ purchaseOrder: true })) {
          if (p.kind !== 'receipt' || p.purchaseOrder === null) continue;
          const over = await receivedBeyond(s, p.purchaseOrder.id, p.id);
          if (over.length === 0) continue;
          throw new orm.ValidationError(
            'stock.picking',
            ['state'],
            over
              .map(
                (o) =>
                  `${o.name}: receiving ${o.received.toString()}, the sister company delivered ${o.delivered.toString()}.`,
              )
              .join(' '),
            'Lower the done quantities to what was delivered, or wait for the sister company to validate its next delivery.',
          );
        }
      });
      await next();
    },
  },
});

export const PackageShipped = extendModel('stock.package', {
  fields: {
    shippedAs: f.char({
      groups: { write: ['base.admin'] },
      label: 'Shipped as',
      help: 'The sister company’s package this one came in, as their delivery named it.',
    }),
  },
});

type Raw = { create(rows: readonly Record<string, unknown>[]): Promise<{ ids: number[] }> };
const raw = (env: Env, model: string) => env.model(model as never) as unknown as Raw;

/**
 * The purchase order of ours on the other side of a sister's sales order, with our company: the order the sales
 * order was made from, or the one it made. Null when the sales order is no sister's.
 */
async function ourOrderOf(
  env: Env,
  saleOrder: number,
): Promise<{ order: number; company: number } | null> {
  const [row] = await (env as unknown as { sql: Env['sql'] }).sql<{
    order_id: number;
    company_id: number;
  }>`
    SELECT po.id AS order_id, po.company_id
    FROM inter_company_link l
    JOIN purchase_order po
      ON po.id = CASE WHEN l.source_model = 'purchase.order' THEN l.source_id ELSE l.target_id END
    WHERE l.state = 'made'
      AND ((l.source_model = 'purchase.order' AND l.target_model = 'sale.order' AND l.target_id = ${saleOrder}::int)
        OR (l.source_model = 'sale.order' AND l.source_id = ${saleOrder}::int AND l.target_model = 'purchase.order'))
    ORDER BY l.id
    LIMIT 1`;
  return row === undefined ? null : { order: row.order_id, company: row.company_id };
}

/**
 * Writes down what a sister's validated delivery carried against our purchase order and proposes it on our open
 * receipt — once per delivery, whatever the outbox does. Returns how many lines it wrote (0 when the delivery is no
 * sister's, or was written down before). As the system.
 */
export async function recordDelivery(env: Env, deliveryId: number): Promise<number> {
  const su = (env as unknown as { withFlags(f: object): Env }).withFlags({ checkCompany: false });
  const [d] = await su
    .model('stock.picking')
    .browse([deliveryId] as never)
    .load({
      company: true,
      saleOrder: true,
      moves: { product: true, resultPackage: true },
      lotLines: { product: true, lot: true },
    });
  if (d === undefined || d.state !== 'done' || d.kind !== 'delivery' || d.saleOrder === null)
    return 0;
  const ours = await ourOrderOf(su, d.saleOrder.id);
  if (ours === null) return 0;
  const before = await su
    .model('inter_company.shipped')
    .search({ where: { deliveryId }, limit: 1 });
  if (before.length > 0) return 0;
  // What left, per product: by package (packages first) and by lot, paired in order.
  type Part = { name: string | null; quantity: Decimal; expiry?: string | null };
  const byPackage = new Map<number, Part[]>();
  const byLot = new Map<number, Part[]>();
  const push = (m: Map<number, Part[]>, product: number, part: Part) => {
    const list = m.get(product) ?? [];
    const same = list.find((x) => x.name === part.name);
    if (same !== undefined) same.quantity = same.quantity.plus(part.quantity);
    else list.push(part);
    m.set(product, list);
  };
  for (const m of d.moves) {
    const done = m.doneQty ?? zero;
    if (done.lte(0)) continue;
    push(byPackage, m.product.id, { name: m.resultPackage?.name ?? null, quantity: done });
  }
  for (const l of d.lotLines)
    if (l.lot !== null)
      push(byLot, l.product.id, {
        name: l.lot.name,
        quantity: l.quantity,
        expiry: l.lot.expiryDate ?? null,
      });
  const rows: Record<string, unknown>[] = [];
  for (const [product, parts] of byPackage) {
    const packages = [...parts].sort((a, b) => (a.name === null ? 1 : b.name === null ? -1 : 0));
    const lots = (byLot.get(product) ?? []).map((l) => ({ ...l }));
    for (const pkg of packages) {
      let left = pkg.quantity;
      while (left.gt(0)) {
        const lot = lots.find((l) => l.quantity.gt(0));
        const take = lot === undefined ? left : lot.quantity.lt(left) ? lot.quantity : left;
        if (lot !== undefined) lot.quantity = lot.quantity.minus(take);
        rows.push({
          company: ours.company,
          order: ours.order,
          fromCompany: d.company.id,
          deliveryId,
          deliveryName: d.name,
          product,
          quantity: take,
          lotName: lot?.name ?? null,
          expiryDate: lot?.expiry ?? null,
          packageName: pkg.name,
        });
        left = left.minus(take);
      }
    }
  }
  if (rows.length === 0) return 0;
  await raw(su, 'inter_company.shipped').create(rows);
  await proposeWaiting(su, ours.order);
  return rows.length;
}

/**
 * A transfer validated: a sister's delivery is written down and proposed; one of our receipts validated leaves its
 * backorder to receive what still waits. As the system.
 */
export async function pickingDone(env: Env, id: number): Promise<number> {
  const made = await recordDelivery(env, id);
  const su = (env as unknown as { withFlags(f: object): Env }).withFlags({ checkCompany: false });
  const [p] = await su
    .model('stock.picking')
    .browse([id] as never)
    .load({ purchaseOrder: true });
  if (p !== undefined && p.kind === 'receipt' && p.purchaseOrder !== null)
    await proposeWaiting(su, p.purchaseOrder.id);
  return made;
}

/**
 * Proposes what was delivered and not proposed yet on the purchase order's open receipt: done quantities, lots and
 * packages. Lines already done on the receipt stay; every line the sister delivered nothing for is set to receive
 * nothing, so that validating takes only what came. As the system.
 */
export async function proposeWaiting(env: Env, order: number): Promise<void> {
  const su = (env as unknown as { withFlags(f: object): Env }).withFlags({ checkCompany: false });
  const waiting = await su
    .model('inter_company.shipped')
    .search({ where: { order: order as Id<'purchase.order'>, receipt: { isNull: true } } })
    .then((r) => r.load({ product: true, fromCompany: true, company: true }));
  if (waiting.length === 0) return;
  const [receipt] = await su
    .model('stock.picking')
    .search({
      where: {
        purchaseOrder: order as Id<'purchase.order'>,
        kind: 'receipt',
        state: { in: ['draft', 'confirmed'] },
      },
      order: ['id asc'],
      limit: 1,
    })
    .then((r) => r.load({ company: true, moves: { product: true, resultPackage: true } }));
  if (receipt === undefined) return;
  const company = receipt.company.id;
  // Untouched lines receive nothing unless something was delivered for them.
  for (const m of receipt.moves) if (m.quantityDone === null) await m.write({ quantityDone: zero });
  // Our package for each of theirs, once per receipt, made when something is proposed into it.
  const packages = new Map<string, number>();
  const packageFor = async (name: string, from: string): Promise<number> => {
    const known = packages.get(name);
    if (known !== undefined) return known;
    const shippedAs = `${name} · ${from}`;
    const found = await su
      .model('stock.package')
      .search({ where: { company, shippedAs, state: 'open' }, limit: 1 });
    const id =
      found.ids[0] ?? (await raw(su, 'stock.package').create([{ company, shippedAs }])).ids[0];
    packages.set(name, id as number);
    return id as number;
  };
  /**
   * Each line as it stands while proposing: its quantity and done in its unit, its unit per product unit, its
   * package. A confirmed transfer's lines are not split (Stockroom keeps them as they were confirmed): a package
   * takes whole lines that nothing was proposed on yet, what does not arrive goes to the backorder at validation,
   * and what finds no line waits for the next receipt of the order.
   */
  type Line = {
    id: number;
    product: number;
    quantity: Decimal;
    done: Decimal;
    per: Decimal;
    pkg: number | null;
  };
  const lines: Line[] = receipt.moves.map((m) => ({
    id: m.id,
    product: m.product.id,
    quantity: m.quantity,
    done: m.quantityDone ?? zero,
    per:
      m.productQty !== null && m.productQty.gt(0) ? m.quantity.div(m.productQty) : orm.toDecimal(1),
    pkg: m.resultPackage?.id ?? null,
  }));
  const move = (id: number) => su.model('stock.move').browse([id] as never);
  for (const s of waiting) {
    let left = s.quantity; // in the product's unit
    for (const l of lines) {
      if (left.lte(0)) break;
      if (l.product !== s.product.id) continue;
      const free = l.quantity.minus(l.done).div(l.per); // in the product's unit
      if (free.lte(0)) continue;
      if (s.packageName === null) {
        if (l.pkg !== null) continue;
      } else {
        const pkg = await packageFor(s.packageName, s.fromCompany.name);
        if (l.pkg !== pkg && !(l.pkg === null && l.done.lte(0))) continue;
        if (l.pkg === null) {
          l.pkg = pkg;
          await move(l.id).write({ resultPackage: pkg as Id<'stock.package'> });
        }
      }
      const take = free.lt(left) ? free : left;
      l.done = l.done.plus(take.times(l.per).toDecimalPlaces(4));
      await move(l.id).write({ quantityDone: l.done });
      left = left.minus(take);
    }
    const proposed = s.quantity.minus(left);
    if (proposed.lte(0)) continue;
    if (left.gt(0)) {
      // The rest waits for the next receipt of the order.
      await raw(su, 'inter_company.shipped').create([
        {
          company: s.company.id,
          order,
          fromCompany: s.fromCompany.id,
          deliveryId: s.deliveryId,
          deliveryName: s.deliveryName,
          product: s.product.id,
          quantity: left,
          lotName: s.lotName,
          expiryDate: s.expiryDate,
          packageName: s.packageName,
        },
      ]);
    }
    if (s.lotName !== null) {
      const lot = await lotFor(su, company, s.product.id, s.lotName, s.expiryDate ?? null);
      const [line] = await su
        .model('stock.lot.line')
        .search({ where: { picking: receipt.id, lot: lot as Id<'stock.lot'> }, limit: 1 })
        .then((r) => r.load(['quantity']));
      if (line !== undefined) await line.write({ quantity: line.quantity.plus(proposed) });
      else
        await raw(su, 'stock.lot.line').create([
          { picking: receipt.id, product: s.product.id, lot, quantity: proposed },
        ]);
    }
    await s.write({ receipt: receipt.id, quantity: proposed });
  }
}

/** Our lot of that name for the product, made with the sister's expiry when we have none. */
async function lotFor(
  env: Env,
  company: number,
  product: number,
  name: string,
  expiryDate: string | null,
): Promise<number> {
  const found = await env
    .model('stock.lot')
    .search({
      where: {
        company: company as Id<'res.company'>,
        product: product as Id<'product.product'>,
        name,
      },
      limit: 1,
    })
    .then((r) => r.load(['expiryDate']));
  const [lot] = found;
  if (lot !== undefined) {
    if (lot.expiryDate === null && expiryDate !== null) await lot.write({ expiryDate });
    return lot.id;
  }
  return (await raw(env, 'stock.lot').create([{ company, product, name, expiryDate }]))
    .ids[0] as number;
}

/**
 * Per product, what the purchase order's receipts — those done and the one being validated — receive beyond what
 * the sister company delivered. Empty when the order has no sister on the other side.
 */
export async function receivedBeyond(
  env: Env,
  order: number,
  validating: number,
): Promise<{ name: string; received: Decimal; delivered: Decimal }[]> {
  const sql = (env as unknown as { sql: Env['sql'] }).sql.bind(env) as Env['sql'];
  const [sister] = await sql<{ id: number }>`
    SELECT l.id FROM inter_company_link l
    WHERE l.state = 'made'
      AND ((l.source_model = 'purchase.order' AND l.source_id = ${order}::int AND l.target_model = 'sale.order')
        OR (l.target_model = 'purchase.order' AND l.target_id = ${order}::int AND l.source_model = 'sale.order'))
    LIMIT 1`;
  if (sister === undefined) return [];
  const rows = await sql<{ name: string; received: string; delivered: string }>`
    WITH received AS (
      SELECT m.product_id, SUM(m.product_qty * COALESCE(m.quantity_done, m.quantity) / NULLIF(m.quantity, 0)) AS qty
      FROM stock_move m JOIN stock_picking p ON p.id = m.picking_id
      WHERE p.purchase_order_id = ${order}::int AND p.kind = 'receipt'
        AND (p.state = 'done' OR p.id = ${validating}::int)
      GROUP BY m.product_id
    ), delivered AS (
      SELECT product_id, SUM(quantity) AS qty FROM inter_company_shipped
      WHERE order_id = ${order}::int GROUP BY product_id
    )
    SELECT pt.name AS name, r.qty::text AS received, COALESCE(d.qty, 0)::text AS delivered
    FROM received r
    JOIN product_product pt ON pt.id = r.product_id
    LEFT JOIN delivered d ON d.product_id = r.product_id
    WHERE r.qty > COALESCE(d.qty, 0) + 0.00005`;
  return rows.map((r) => ({
    name: typeof r.name === 'string' ? r.name : String(r.name),
    received: orm.toDecimal(r.received).toDecimalPlaces(4),
    delivered: orm.toDecimal(r.delivered).toDecimalPlaces(4),
  }));
}

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [
  interCompanyShutro,
  stockShutro,
  saleStockShutro,
  purchaseStockShutro,
  productShutro,
];
const MODELS = [InterCompanyShipped] as const;
const EXTENSIONS = [PickingShipped, PackageShipped] as const;

export const interCompanyStockShutro: Module<
  typeof MODELS,
  readonly ModuleBase[],
  typeof EXTENSIONS
> = defineModule({
  name: 'inter_company_stock',
  version: '0.1.0',
  depends: DEPENDS,
  models: MODELS,
  extensions: EXTENSIONS,
});
