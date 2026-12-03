/**
 * The data layer of subcontracting (RFC 0041 item 5, part 2): a bill may be made by **subcontractors** — vendors
 * who make the product from components we send them. Each subcontractor has a **location of its own** under
 * *Subcontracting*: an internal one, so the components there are still our stock, counted and valued, and simply
 * somewhere else.
 *
 * A confirmed purchase order line for such a product, to one of its subcontractors, becomes a **subcontract order**
 * — once — with the components the bill asks for and a transfer sending them to the vendor. **Receiving** the
 * product (the purchase receipt, validated) consumes the components at the vendor's location in the bill's
 * proportion for what came in; a receipt for which the vendor does not hold the components is refused, so nothing
 * is consumed that was not sent.
 */
import { bomsNeedApproval, componentNeeds, productionShutro } from '@kosh/production';
import { purchaseStockShutro } from '@kosh/purchase_stock';
import { type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { defaultLocations, inProductUnit, stockShutro } from '@kosh/stock';
import {
  compute,
  defineModel,
  defineModule,
  type Env,
  extendModel,
  f,
  type Records,
} from './.kosh/bindings.js';

type Decimal = ReturnType<typeof orm.toDecimal>;
const zero: Decimal = orm.toDecimal('0');
const READ = ['read'] as const;
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;
/** Who reads subcontract orders: Production, Purchase and Stockroom. */
const READERS = {
  'production.user': READ,
  'production.manager': [...READ, 'export'],
  'purchase.user': READ,
  'stock.user': READ,
} as const;

export const BomSubcontract = extendModel('production.bom', {
  fields: {
    subcontractors: f.many2many('res.partner', {
      relation: 'production_bom_subcontractor',
      label: 'Subcontractors',
      help: 'Vendors who make this product from the components we send them: a purchase order to one of them makes a subcontract order.',
    }),
  },
});

export const LocationSubcontract = extendModel('stock.location', {
  fields: {
    subcontractor: f.many2one('res.partner', {
      ondelete: 'restrict',
      label: 'Subcontractor',
      help: 'The vendor this location is: the components they hold for us, still our stock.',
      groups: { write: [...SYSTEM] },
    }),
  },
});

export const PickingSubcontract = extendModel('stock.picking', {
  fields: {
    subcontract: f.many2one('production.subcontract', {
      ondelete: 'set null',
      label: 'Subcontract order',
      help: 'The subcontract order this transfer sends components for, or consumes them.',
      groups: { write: [...SYSTEM] },
    }),
    subcontractReceipt: f.many2one('stock.picking', {
      ondelete: 'set null',
      label: 'Consumed for',
      help: 'The receipt of the subcontracted product whose components this transfer consumed.',
      groups: { write: [...SYSTEM] },
    }),
  },
  overrides: {
    // A validated receipt of subcontracted products consumes their components at the vendor's.
    validated: async function (this: unknown, next: () => Promise<void>): Promise<void> {
      await next();
      const pickings = this as Records<'stock.picking'>;
      await consumeFor(pickings.env as unknown as Env, pickings.ids as unknown as number[]);
    },
    // A backorder of components still to send stays with its subcontract order.
    backorderValues: async function (
      this: unknown,
      next: () => Promise<Map<number, Record<string, unknown>>>,
    ): Promise<Map<number, Record<string, unknown>>> {
      const out = await next();
      for (const p of await (this as Records<'stock.picking'>).load({}))
        if (p.subcontract !== null)
          out.set(p.id, { ...out.get(p.id), subcontract: p.subcontract.id });
      return out;
    },
  },
});

export const ProductionSubcontract = defineModel('production.subcontract', {
  label: 'Subcontract order',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  access: READERS,
  fields: {
    name: f.char({
      required: true,
      readonly: true,
      sequence: { code: 'production.subcontract' },
      label: 'Reference',
    }),
    purchaseOrder: f.many2one('purchase.order', {
      required: true,
      ondelete: 'cascade',
      label: 'Purchase order',
    }),
    purchaseLine: f.many2one('purchase.order.line', {
      required: true,
      ondelete: 'cascade',
      index: 'unique',
      label: 'Order line',
    }),
    vendor: f.many2one('res.partner', {
      required: true,
      ondelete: 'restrict',
      label: 'Subcontractor',
    }),
    product: f.many2one('product.product', { required: true, ondelete: 'restrict' }),
    quantity: f.decimal({
      scale: 4,
      required: true,
      label: 'To make',
      help: 'What the vendor makes, in the product’s unit.',
    }),
    bom: f.many2one('production.bom', {
      required: true,
      ondelete: 'restrict',
      label: 'Bill of materials',
    }),
    location: f.many2one('stock.location', {
      required: true,
      ondelete: 'restrict',
      label: 'At the vendor',
      help: 'The vendor’s own location: the components sent there are still our stock.',
    }),
    warehouse: f.many2one('stock.warehouse', {
      ondelete: 'restrict',
      label: 'Sent from',
      help: 'The warehouse the components are sent from.',
    }),
    received: f.decimal({
      scale: 4,
      default: '0',
      label: 'Received',
      help: 'What came back made, in the product’s unit: each receipt consumed its share of the components.',
    }),
    components: f.one2many('production.subcontract.component', 'subcontract', {
      label: 'Components',
    }),
    transfers: f.one2many('stock.picking', 'subcontract', { label: 'Transfers' }),
    status: f.selection(
      {
        to_send: 'Components to send',
        sent: 'Components sent',
        partial: 'Received in part',
        done: 'Received',
        cancel: 'Cancelled',
      },
      {
        store: true,
        label: 'Status',
        help: 'Where the order stands: components still to send, all sent, the product received in part or in full, or cancelled with its purchase order.',
        ...compute(
          'production.subcontract',
          'status',
          ['purchaseOrder.state', 'transfers.state', 'transfers.kind', 'received', 'quantity'],
          (orders) => {
            for (const o of orders) {
              const sends = [...o.transfers].filter((t) => t.kind === 'internal');
              o.status =
                o.purchaseOrder.state === 'cancel'
                  ? 'cancel'
                  : (o.received ?? zero).gte(o.quantity)
                    ? 'done'
                    : (o.received ?? zero).gt(zero)
                      ? 'partial'
                      : sends.length > 0 &&
                          sends.every((t) => t.state === 'done' || t.state === 'cancel') &&
                          sends.some((t) => t.state === 'done')
                        ? 'sent'
                        : 'to_send';
            }
          },
        ),
      },
    ),
  },
});

export const ProductionSubcontractComponent = defineModel('production.subcontract.component', {
  label: 'Subcontracted component',
  order: ['subcontract asc', 'id asc'],
  access: READERS,
  fields: {
    subcontract: f.many2one('production.subcontract', {
      required: true,
      ondelete: 'cascade',
      label: 'Subcontract order',
    }),
    product: f.many2one('product.product', {
      required: true,
      ondelete: 'restrict',
      label: 'Component',
    }),
    required: f.decimal({
      scale: 4,
      required: true,
      label: 'For the order',
      help: 'What the bill asks for the whole quantity ordered, in the component’s unit.',
    }),
    consumed: f.decimal({
      scale: 4,
      default: '0',
      label: 'Consumed',
      help: 'What the receipts so far consumed at the vendor’s.',
    }),
    held: f.decimal({
      scale: 4,
      label: 'The vendor holds',
      help: 'What is at the vendor’s location now: sent and not consumed nor returned.',
      ...compute(
        'production.subcontract.component',
        'held',
        ['product.quants.quantity', 'product.quants.location', 'subcontract.location'],
        (lines) => {
          for (const l of lines)
            l.held = [...l.product.quants]
              .filter((q) => q.location.id === l.subcontract.location.id)
              .reduce((s, q) => s.plus(q.quantity), zero);
        },
      ),
    }),
  },
});

/** A date-only value as `YYYY-MM-DD`. */
function isoDay(v: unknown): string {
  if (!(v instanceof Date)) return String(v ?? '').slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
}

/**
 * The vendor's own location in a warehouse, under that warehouse's *Subcontracting*, made the first time. **As the
 * system.** Stockroom keeps every internal location in a warehouse: what the vendor holds is counted with the
 * warehouse it was sent from, outside its stock root, so nothing there is reserved for the warehouse's own work.
 */
export async function subcontractLocation(
  su: Env,
  vendor: number,
  company: number,
  warehouse: number,
): Promise<number> {
  const [known] = await su.model('stock.location').search({
    where: { subcontractor: vendor, company, warehouse } as never,
    limit: 1,
  });
  if (known !== undefined) return known.id as number;
  const [root] = await su.model('stock.location').search({
    where: {
      name: 'Subcontracting',
      parent: { isNull: true },
      subcontractor: { isNull: true },
      company,
      warehouse,
    } as never,
    limit: 1,
  });
  const parent =
    root?.id ??
    (
      await su
        .model('stock.location')
        .create([{ name: 'Subcontracting', usage: 'internal', company, warehouse } as never])
    ).ids[0];
  const [partner] = await su
    .model('res.partner')
    .browse([vendor as never])
    .load({});
  const made = await su.model('stock.location').create([
    {
      name: partner?.name ?? 'Subcontractor',
      usage: 'internal',
      parent,
      company,
      warehouse,
      subcontractor: vendor,
    } as never,
  ]);
  await su.flush();
  return made.ids[0] as number;
}

/**
 * The bill a vendor makes a product by on a day: active (or a draft where the company uses bills without
 * approval), valid that day, with the vendor among its subcontractors — the latest that starts first.
 */
export async function subcontractedBom(
  su: Env,
  product: number,
  vendor: number,
  date: string,
): Promise<number | null> {
  const bills = await (
    await su.model('production.bom').search({ where: { product } as never })
  ).load({ subcontractors: true, company: true });
  const candidates: { id: number; from: string }[] = [];
  for (const b of bills) {
    if (![...b.subcontractors].some((v) => v.id === vendor)) continue;
    const usable =
      b.state === 'active' ||
      (b.state === 'draft' && !(await bomsNeedApproval(su as never, b.company.id as number)));
    if (!usable) continue;
    const from = isoDay(b.validFrom);
    const to = isoDay(b.validTo);
    if ((from === '' || from <= date) && (to === '' || to >= date))
      candidates.push({ id: b.id as number, from });
  }
  candidates.sort((a, b) => b.from.localeCompare(a.from) || b.id - a.id);
  return candidates[0]?.id ?? null;
}

/**
 * A confirmed purchase order's lines of products its vendor makes for us become subcontract orders — once per
 * line — each with its components and a transfer sending them to the vendor, confirmed. **As the system.**
 * Returns the orders made.
 */
export async function makeSubcontracts(su: Env, orderId: number): Promise<number[]> {
  const [order] = await su
    .model('purchase.order')
    .browse([orderId as never])
    .load({
      lines: { product: { uom: true }, uom: true },
      partner: true,
      company: true,
      warehouse: true,
    });
  if (order === undefined || (order.state !== 'purchase' && order.state !== 'done')) return [];
  const made: number[] = [];
  const today = isoDay(su.today());
  for (const line of order.lines) {
    if (line.product.kind !== 'goods') continue;
    const [already] = await su
      .model('production.subcontract')
      .search({ where: { purchaseLine: line.id } as never, limit: 1 });
    if (already !== undefined) continue;
    const bom = await subcontractedBom(
      su,
      line.product.id as number,
      order.partner.id as number,
      today,
    );
    if (bom === null) continue;
    const quantity = inProductUnit(line.quantity, line.uom ?? null, line.product.uom ?? null);
    const company = order.company.id as number;
    const places = await defaultLocations(
      su as never,
      'internal',
      (order.warehouse?.id ?? null) as never,
      company as never,
    );
    if (places.source === null || places.warehouse === null) continue;
    const location = await subcontractLocation(
      su,
      order.partner.id as number,
      company,
      places.warehouse as number,
    );
    const needs = await componentNeeds(
      su as never,
      bom as never,
      quantity,
      places.warehouse,
      company as never,
    );
    const sub = await su.model('production.subcontract').create([
      {
        purchaseOrder: order.id,
        purchaseLine: line.id,
        vendor: order.partner.id,
        product: line.product.id,
        quantity: quantity.toString(),
        bom,
        location,
        warehouse: places.warehouse,
        company,
        components: {
          create: needs.map((n) => ({ product: n.product, required: n.required.toString() })),
        },
      } as never,
    ]);
    await su.flush();
    const id = sub.ids[0] as number;
    const [named] = await sub.load({});
    if (needs.length > 0) {
      const send = await su.model('stock.picking').create([
        {
          kind: 'internal',
          partner: order.partner.id,
          company,
          warehouse: places.warehouse,
          source: places.source,
          destination: location,
          origin: `${named?.name ?? ''} (${order.name})`,
          subcontract: id,
          moves: {
            create: needs.map((n) => ({ product: n.product, quantity: n.required.toString() })),
          },
        } as never,
      ]);
      await su.flush();
      await send.confirm();
    }
    made.push(id);
  }
  await su.flush();
  return made;
}

/**
 * Validated receipts of subcontracted products consume the components at the vendor's, in the bill's proportion
 * for what came in — one consumption transfer per subcontract order and receipt, from the vendor's location into
 * Production. Refused with the shortfall when the vendor does not hold them: the receipt is not validated.
 */
async function consumeFor(env: Env, ids: readonly number[]): Promise<void> {
  if (ids.length === 0) return;
  await env.asSuperuser({ reason: 'components consumed at the subcontractor’s' }, async (su) => {
    const pickings = await su
      .model('stock.picking')
      .browse(ids as never)
      .load({ moves: { purchaseLine: true, product: true } });
    const received = new Map<number, Decimal>();
    // The receipt each line came in on: the consumption says so (the cost follows it in the books).
    const receiptOf = new Map<number, number>();
    for (const p of pickings) {
      if (p.kind !== 'receipt' || p.returnOf !== null) continue;
      for (const m of p.moves)
        if (m.purchaseLine !== null) {
          received.set(
            m.purchaseLine.id as number,
            (received.get(m.purchaseLine.id as number) ?? zero).plus(m.doneQty ?? zero),
          );
          if (!receiptOf.has(m.purchaseLine.id as number))
            receiptOf.set(m.purchaseLine.id as number, p.id as number);
        }
    }
    if (received.size === 0) return;
    const subs = await (
      await su
        .model('production.subcontract')
        .search({ where: { purchaseLine: { in: [...received.keys()] } } as never })
    ).load({ components: { product: { uom: true } }, vendor: true, location: true });
    if (subs.length === 0) return;
    const [production] = (
      await su.model('stock.location').search({ where: { usage: 'production' }, limit: 1 })
    ).ids;
    if (production === undefined)
      throw new orm.ValidationError(
        'stock.picking',
        ['state'],
        'There is no Production location to consume subcontracted components into.',
        'Check the locations in Stockroom › Configuration.',
      );
    for (const sub of subs) {
      const came = received.get(sub.purchaseLine.id as number) ?? zero;
      if (came.lte(zero) || sub.quantity.lte(zero)) continue;
      const share = came.div(sub.quantity);
      const lines = [...sub.components]
        .map((c) => ({ c, need: c.required.times(share).toDecimalPlaces(4) }))
        .filter((x) => x.need.gt(zero));
      if (lines.length > 0) {
        const consume = await su.model('stock.picking').create([
          {
            kind: 'production',
            partner: sub.vendor.id,
            company: sub.company.id,
            source: sub.location.id,
            destination: production,
            origin: sub.name,
            subcontract: sub.id,
            subcontractReceipt: receiptOf.get(sub.purchaseLine.id as number) ?? null,
            moves: {
              create: lines.map((x) => ({
                product: x.c.product.id,
                quantity: x.need.toString(),
                uom: x.c.product.uom?.id ?? null,
              })),
            },
          } as never,
        ]);
        await su.flush();
        await consume.confirm();
        await su.flush();
        const [state] = await consume.load({ moves: { product: true } });
        if (state === undefined || state.availability !== 'full') {
          const short = [...(state?.moves ?? [])]
            .filter((m) => (m.reserved ?? zero).lt(m.productQty ?? m.quantity))
            .map(
              (m) =>
                `${(m.reserved ?? zero).toString()} of the ${(m.productQty ?? m.quantity).toString()} ${m.product.name}`,
            );
          throw new orm.ValidationError(
            'stock.picking',
            ['state'],
            `${sub.vendor.name} holds only ${short.join(', ')} this receipt consumes (${sub.name}).`,
            'Send the components first: validate the transfer to the subcontractor, or receive less.',
          );
        }
        await consume.validate();
        await su.flush();
      }
      for (const x of lines)
        await su
          .model('production.subcontract.component')
          .browse([x.c.id])
          .write({ consumed: (x.c.consumed ?? zero).plus(x.need).toString() } as never);
      await su
        .model('production.subcontract')
        .browse([sub.id])
        .write({ received: (sub.received ?? zero).plus(came).toString() } as never);
      await su.flush();
      await su.emit('production.subcontract.received', { id: sub.id, quantity: came.toString() });
    }
  });
}

/** A cancelled purchase order's components not sent yet stay home: their transfers are cancelled. */
export async function cancelSends(su: Env, orderId: number): Promise<number> {
  const subs = await su.model('production.subcontract').search({
    where: { purchaseOrder: orderId } as never,
  });
  if (subs.length === 0) return 0;
  const [order] = await su
    .model('purchase.order')
    .browse([orderId as never])
    .load({});
  if (order?.state !== 'cancel') return 0;
  const open = await su.model('stock.picking').search({
    where: {
      subcontract: { in: subs.ids },
      kind: 'internal',
      state: { in: ['draft', 'confirmed'] },
    } as never,
  });
  if (open.length > 0) await open.cancel();
  await su.flush();
  return open.length;
}

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [productionShutro, purchaseStockShutro, stockShutro];
const MODELS = [ProductionSubcontract, ProductionSubcontractComponent] as const;
const EXTENSIONS = [BomSubcontract, LocationSubcontract, PickingSubcontract] as const;

export const productionSubcontractShutro: Module<
  typeof MODELS,
  readonly ModuleBase[],
  typeof EXTENSIONS
> = defineModule({
  name: 'production_subcontract',
  version: '0.1.0',
  depends: DEPENDS,
  groups: [
    orm.defineGroup({
      code: 'production_subcontract.user',
      label: 'Subcontracting',
      implies: ['production.user'],
    }),
  ],
  sequences: [
    orm.defineSequence({
      code: 'production.subcontract',
      prefix: 'SUB/{year}/',
      padding: 5,
      reset: 'yearly',
    }),
  ],
  models: MODELS,
  extensions: EXTENSIONS,
});
