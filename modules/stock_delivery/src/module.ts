/**
 * The data layer of shipments for any delivery (RFC 0041 item 11, part 3): a sales order of the back-office names its
 * delivery method — and whether the courier collects the cash —, and when its delivery transfer is validated the
 * shipment is drafted from what was moved: the weight of the goods sent, and the cash to collect for what they are
 * worth with tax (the transfer that completes the order collects what is left, delivery fee included). Shop orders
 * keep their own path: their shipment is drafted when they are confirmed.
 */

import { saleStockShutro } from '@kosh/sale_stock';
import { type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { proposeArea, websiteSaleShutro } from '@kosh/website_sale';
import { defineModule, type Env, extendModel, f } from './.kosh/bindings.js';

const zero = orm.toDecimal(0);

export const OrderCashOnDelivery = extendModel('sale.order', {
  fields: {
    collectOnDelivery: f.boolean({
      default: false,
      label: 'Cash on delivery',
      help: 'The courier collects what the goods are worth when it delivers them; its shipment says how much.',
    }),
  },
});

export const ShipmentDelivery = extendModel('delivery.shipment', {
  fields: {
    picking: f.many2one('stock.picking', {
      ondelete: 'set null',
      label: 'Delivery',
      help: 'The delivery transfer whose goods the parcel carries.',
    }),
  },
});

/**
 * Drafts the shipment of each validated delivery of `ids` whose sales order (not a Shop order) has a delivery method
 * with a courier, once per transfer; returns how many.
 */
export async function draftDeliveryShipments(env: Env, ids: readonly number[]): Promise<number> {
  let made = 0;
  for (const p of await env
    .model('stock.picking')
    .browse(ids as never)
    .load({ moves: { product: true, saleLine: true } })) {
    if (p.kind !== 'delivery' || p.state !== 'done' || p.saleOrder === null) continue;
    if (p.returnOf !== null) continue;
    const exists = await env
      .model('delivery.shipment')
      .search({ where: { picking: p.id, state: { ne: 'cancel' } } as never, limit: 1 });
    if (exists.length > 0) continue;
    const [o] = await env.model('sale.order').browse([p.saleOrder.id]).load({
      carrier: true,
      partner: true,
      partnerShipping: true,
      company: true,
      deliveries: true,
    });
    if (o === undefined || o.website !== null) continue;
    if (o.carrier === null || o.carrier.courier === 'none') continue;
    let weight = zero;
    let worth = zero;
    for (const m of p.moves) {
      const done = m.quantityDone ?? m.quantity;
      weight = weight.plus((m.product.weight ?? zero).times(done));
      const line = m.saleLine;
      if (line !== null && line.quantity.gt(0)) {
        const total = (line.subtotal?.amount ?? zero).plus(line.taxAmount?.amount ?? zero);
        worth = worth.plus(total.times(done).div(line.quantity));
      }
    }
    let cod = zero;
    if (o.collectOnDelivery) {
      // What earlier shipments of the order collect already.
      const earlier = await env
        .model('delivery.shipment')
        .search({ where: { order: o.id, state: { ne: 'cancel' } } as never })
        .then((r) => r.load(['cod']));
      const left = [...earlier].reduce((s, e) => s.minus(e.cod), o.amountTotal?.amount ?? zero);
      // The order's last delivery: nothing more to send.
      const open = [...o.deliveries].some(
        (d) => d.id !== p.id && d.kind === 'delivery' && !['done', 'cancel'].includes(d.state),
      );
      cod = orm.toDecimal((open ? orm.Decimal.min(worth, left) : left).toFixed(2));
      if (cod.lt(0)) cod = zero;
    }
    const to = o.partnerShipping ?? o.partner;
    const city = to.city ?? o.partner.city ?? '';
    const street = to.street ?? o.partner.street ?? '';
    await env.model('delivery.shipment').create([
      {
        order: o.id,
        picking: p.id,
        carrier: o.carrier.id,
        courier: o.carrier.courier,
        company: o.company.id,
        recipient: to.name,
        phone: to.phone ?? to.mobile ?? o.partner.phone ?? o.partner.mobile ?? '-',
        address: street === '' ? '-' : street,
        city: city === '' ? '-' : city,
        area: await proposeArea(env as never, o.carrier.courier, city, street),
        cod,
        weight,
        note: p.name,
      },
    ] as never);
    made += 1;
  }
  await env.flush();
  return made;
}

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [websiteSaleShutro, saleStockShutro];
const MODELS = [] as const;
const EXTENSIONS = [OrderCashOnDelivery, ShipmentDelivery] as const;

export const stockDeliveryShutro: Module<typeof MODELS, readonly ModuleBase[], typeof EXTENSIONS> =
  defineModule({
    name: 'stock_delivery',
    version: '0.1.0',
    depends: DEPENDS,
    models: MODELS,
    extensions: EXTENSIONS,
  });
