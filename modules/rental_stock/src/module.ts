/**
 * The data layer of the Rental ↔ Stockroom bridge (RFC 0038): a rental's goods leave the stock when they are
 * picked up — refused while some are not there — and come back to where they left from when they are returned, so
 * that what is on hand is what is really on the shelves. Reserving a rental still counts its own pool of units for
 * the period (Rental's `rentQuantity`); nothing is reserved in stock for a date to come. Services move nothing.
 */
import { productShutro } from '@kosh/product';
import { rentalShutro } from '@kosh/rental';
import { type Decimal, type Id, orm } from '@kosh/server/orm';
import { defaultLocations, stockShutro } from '@kosh/stock';
import { defineModule, type Env, extendModel, f, type Records, record } from './.kosh/bindings.js';

const zero: Decimal = orm.toDecimal(0);
/** Fields the server maintains: written by its own code and by Administrators only. */
const SYSTEM = ['base.admin'] as const;

type Su = Parameters<Parameters<Env['asSuperuser']>[1]>[0];

/** The location rented goods are at while they are out. */
async function rentedOut(su: Su): Promise<Id<'stock.location'>> {
  const found = (
    await su
      .model('stock.location')
      .search({ where: { usage: 'adjustment', name: 'Rented out' }, limit: 1 })
  ).ids[0];
  if (found === undefined)
    throw new orm.ValidationError(
      'rental.order',
      [],
      'The "Rented out" location is missing.',
      'Upgrade the Rental with stock app to have it made again.',
    );
  return found as Id<'stock.location'>;
}

/** The goods leave the stock: one transfer per order, validated, refused while some are not there. */
async function handOver(orders: Records<'rental.order'>): Promise<void> {
  await (orders.env as unknown as Env).asSuperuser({ reason: 'rental handed over' }, async (su) => {
    const out = await rentedOut(su);
    for (const o of await su
      .model('rental.order')
      .browse(orders.ids)
      .load({ lines: { product: true }, stockFrom: true, pickupTransfer: true, company: true })) {
      if (o.pickupTransfer !== null && o.pickupTransfer.state === 'done') continue;
      const wanted = new Map<number, Decimal>();
      for (const l of o.lines)
        if (l.product.kind === 'goods')
          wanted.set(l.product.id, (wanted.get(l.product.id) ?? zero).plus(l.quantity));
      if (wanted.size === 0) continue;
      if (o.stockFrom !== null && o.stockFrom.usage !== 'internal')
        throw new orm.ValidationError(
          'rental.order',
          ['stockFrom'],
          `Rented goods are handed over from a place that holds stock: ${o.stockFrom.name} does not.`,
          'Choose a warehouse location, or leave it empty for the main stock.',
        );
      const from =
        o.stockFrom?.id ??
        (await defaultLocations(su as never, 'internal', null, o.company.id)).source;
      if (from === null) continue;
      const made = await su.model('stock.picking').create([
        {
          kind: 'adjustment',
          company: o.company.id,
          source: from,
          destination: out,
          origin: o.name,
          moves: { create: [...wanted].map(([product, quantity]) => ({ product, quantity })) },
        },
      ] as never);
      await made.confirm();
      await su.model('stock.picking').browse(made.ids).reserve();
      await su.flush();
      const [t] = await su
        .model('stock.picking')
        .browse(made.ids)
        .load({ moves: { product: true } });
      if (t !== undefined && t.availability !== 'full') {
        const short = [...t.moves]
          .filter((m) => (m.reserved ?? zero).lt(m.productQty ?? zero))
          .map(
            (m) =>
              `${m.product.name} (${(m.productQty ?? zero).minus(m.reserved ?? zero).toString()})`,
          );
        throw new orm.ValidationError(
          'rental.order',
          ['lines'],
          `Not in stock to hand over: ${short.join(', ')}.`,
          'Bring them into stock, hand them over from somewhere else, or take them off the order.',
        );
      }
      await made.validate();
      await su
        .model('rental.order')
        .browse([o.id])
        .write({ pickupTransfer: made.ids[0] ?? null } as never);
    }
    await su.flush();
  });
}

/** The goods come back to where they left from: the pickup transfer's moves, the other way, validated. */
async function takeBack(orders: Records<'rental.order'>): Promise<void> {
  await (orders.env as unknown as Env).asSuperuser({ reason: 'rental taken back' }, async (su) => {
    for (const o of await su
      .model('rental.order')
      .browse(orders.ids)
      .load({
        pickupTransfer: { moves: { product: true } },
        returnTransfer: true,
        company: true,
      })) {
      const t = o.pickupTransfer;
      if (t === null || t.state !== 'done' || o.returnTransfer !== null) continue;
      const made = await su.model('stock.picking').create([
        {
          kind: 'adjustment',
          company: o.company.id,
          source: t.destination,
          destination: t.source,
          origin: o.name,
          moves: {
            create: [...t.moves].map((m) => ({ product: m.product.id, quantity: m.quantity })),
          },
        },
      ] as never);
      await made.confirm();
      await made.validate();
      await su
        .model('rental.order')
        .browse([o.id])
        .write({ returnTransfer: made.ids[0] ?? null } as never);
    }
    await su.flush();
  });
}

export const OrderStock = extendModel('rental.order', {
  fields: {
    stockFrom: f.many2one('stock.location', {
      ondelete: 'restrict',
      label: 'Handed over from',
      help: 'Where the rented goods are kept: a warehouse location. The company’s main stock when empty. They come back there.',
    }),
    pickupTransfer: f.many2one('stock.picking', {
      ondelete: 'set null',
      label: 'Handed over',
      groups: { write: [...SYSTEM] },
      help: 'The transfer that took the goods out of stock when they were picked up.',
    }),
    returnTransfer: f.many2one('stock.picking', {
      ondelete: 'set null',
      label: 'Taken back',
      groups: { write: [...SYSTEM] },
      help: 'The transfer that brought the goods back into stock when they were returned.',
    }),
  },
  overrides: {
    pickingUp: async function (this: unknown, next: () => Promise<void>): Promise<void> {
      await next();
      await handOver(this as Records<'rental.order'>);
    },
    returned: async function (this: unknown, next: () => Promise<void>): Promise<void> {
      await next();
      await takeBack(this as Records<'rental.order'>);
    },
  },
});

export const rentalStockShutro = defineModule({
  name: 'rental_stock',
  version: '0.1.0',
  depends: [rentalShutro, stockShutro, productShutro],
  groups: [
    orm.defineGroup({
      code: 'rental_stock.user',
      label: 'Rentals handed over from stock',
      implies: ['rental.user'],
    }),
  ],
  models: [],
  extensions: [OrderStock],
  data: [
    record(
      'stock.location',
      'location_rented_out',
      { name: 'Rented out', usage: 'adjustment', company: null },
      { noupdate: true },
    ),
  ],
});
