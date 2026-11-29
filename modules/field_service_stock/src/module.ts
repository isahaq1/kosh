/**
 * The data layer of the Field service ↔ Stockroom bridge (RFC 0038): the **parts** of a field visit come from
 * stock — from where the visit says (a technician's van, a branch) or the company's main stock. Starting the visit
 * reserves the parts planned; the visit done takes out the parts on its lines then — those added on site too —,
 * refused while some are short; cancelling it releases them. Labour moves nothing.
 */
import { fieldServiceShutro } from '@kosh/field_service';
import { productShutro } from '@kosh/product';
import { type Decimal, type Id, orm } from '@kosh/server/orm';
import { defaultLocations, stockShutro } from '@kosh/stock';
import { defineModule, type Env, extendModel, f, type Records, record } from './.kosh/bindings.js';

const zero: Decimal = orm.toDecimal(0);
/** Fields the server maintains: written by its own code and by Administrators only. */
const SYSTEM = ['base.admin'] as const;

type Su = Parameters<Parameters<Env['asSuperuser']>[1]>[0];

/** The visit's parts as product → quantity, in the product's order. */
const partsOf = (
  lines: Iterable<{ kind: string; product: { id: number } | null; quantity: Decimal }>,
) => {
  const wanted = new Map<number, Decimal>();
  for (const l of lines)
    if (l.kind === 'part' && l.product !== null)
      wanted.set(l.product.id, (wanted.get(l.product.id) ?? zero).plus(l.quantity));
  return wanted;
};

/** The same parts as a transfer's moves: nothing to redo. */
const same = (
  wanted: Map<number, Decimal>,
  moves: Iterable<{ product: { id: number }; quantity: Decimal }>,
): boolean => {
  const had = partsOf(
    [...moves].map((m) => ({ kind: 'part', product: m.product, quantity: m.quantity })),
  );
  return had.size === wanted.size && [...wanted].every(([p, q]) => had.get(p)?.eq(q) === true);
};

/**
 * Each visit's parts transfer in step with its lines: made when missing, made again when the parts changed while
 * not yet done, confirmed (which reserves what is there). As the system: technicians need no stock rights.
 */
async function syncParts(su: Su, ids: readonly number[]): Promise<void> {
  const field = (
    await su
      .model('stock.location')
      .search({ where: { usage: 'adjustment', name: 'Field service' }, limit: 1 })
  ).ids[0];
  if (field === undefined) return;
  for (const v of await su
    .model('field.visit')
    .browse(ids as never)
    .load({
      lines: { product: true },
      partsTransfer: { moves: { product: true } },
      partsFrom: true,
      company: true,
    })) {
    const wanted = partsOf(v.lines);
    const t = v.partsTransfer;
    if (t !== null && t.state === 'done') continue;
    const live = t !== null && t.state !== 'cancel';
    if (live && same(wanted, t.moves)) {
      if (t.state === 'confirmed') await su.model('stock.picking').browse([t.id]).reserve();
      continue;
    }
    if (live)
      await su
        .model('stock.picking')
        .browse([t.id as Id<'stock.picking'>])
        .cancel();
    if (wanted.size === 0) {
      await su
        .model('field.visit')
        .browse([v.id])
        .write({ partsTransfer: null } as never);
      continue;
    }
    if (v.partsFrom !== null && v.partsFrom.usage !== 'internal')
      throw new orm.ValidationError(
        'field.visit',
        ['partsFrom'],
        `Parts are taken from a place that holds stock: ${v.partsFrom.name} does not.`,
        'Choose a warehouse location or a van, or leave it empty for the main stock.',
      );
    const from =
      v.partsFrom?.id ??
      (await defaultLocations(su as never, 'internal', null, v.company.id)).source;
    if (from === null) continue;
    const made = await su.model('stock.picking').create([
      {
        kind: 'adjustment',
        company: v.company.id,
        source: from,
        destination: field,
        origin: v.name,
        moves: { create: [...wanted].map(([product, quantity]) => ({ product, quantity })) },
      },
    ] as never);
    await made.confirm();
    await su
      .model('field.visit')
      .browse([v.id])
      .write({ partsTransfer: made.ids[0] ?? null } as never);
  }
}

/** The parts the visit has so far, reserved. */
async function reserveParts(visits: Records<'field.visit'>): Promise<void> {
  await (visits.env as unknown as Env).asSuperuser({ reason: 'field visit parts' }, async (su) => {
    await syncParts(su, visits.ids);
    await su.flush();
  });
}

/** The parts on the lines taken out of stock, refused while some are short. */
async function takeOutParts(visits: Records<'field.visit'>): Promise<void> {
  await (visits.env as unknown as Env).asSuperuser(
    { reason: 'field visit parts used' },
    async (su) => {
      await syncParts(su, visits.ids);
      for (const v of await su
        .model('field.visit')
        .browse(visits.ids)
        .load({ partsTransfer: { moves: { product: true } } })) {
        const t = v.partsTransfer;
        if (t === null || t.state === 'done' || t.state === 'cancel') continue;
        if (t.availability !== 'full') {
          const short = [...t.moves]
            .filter((m) => (m.reserved ?? zero).lt(m.productQty ?? zero))
            .map(
              (m) =>
                `${m.product.name} (${(m.productQty ?? zero).minus(m.reserved ?? zero).toString()})`,
            );
          throw new orm.ValidationError(
            'field.visit',
            ['lines'],
            `Parts are short where they are taken from: ${short.join(', ')}.`,
            'Take them from somewhere else in "Parts from", wait for them, or take them off the visit.',
          );
        }
        await su.model('stock.picking').browse([t.id]).validate();
      }
      await su.flush();
    },
  );
}

/** The parts released: their transfer cancelled. */
async function releaseParts(visits: Records<'field.visit'>): Promise<void> {
  await (visits.env as unknown as Env).asSuperuser(
    { reason: 'field visit parts released' },
    async (su) => {
      for (const v of await su
        .model('field.visit')
        .browse(visits.ids)
        .load({ partsTransfer: true })) {
        const t = v.partsTransfer;
        if (t !== null && (t.state === 'draft' || t.state === 'confirmed'))
          await su
            .model('stock.picking')
            .browse([t.id as Id<'stock.picking'>])
            .cancel();
      }
      await su.flush();
    },
  );
}

export const VisitParts = extendModel('field.visit', {
  fields: {
    partsFrom: f.many2one('stock.location', {
      ondelete: 'restrict',
      label: 'Parts from',
      help: 'Where the parts are taken from: the technician’s van, a branch. The company’s main stock when empty.',
    }),
    partsTransfer: f.many2one('stock.picking', {
      ondelete: 'set null',
      label: 'Parts transfer',
      groups: { write: [...SYSTEM] },
      help: 'The transfer that takes the parts out of stock: reserved when the visit starts, made again when parts are added on site, done when the visit is done.',
    }),
  },
  overrides: {
    started: async function (this: unknown, next: () => Promise<void>): Promise<void> {
      await next();
      await reserveParts(this as Records<'field.visit'>);
    },
    finishing: async function (this: unknown, next: () => Promise<void>): Promise<void> {
      await next();
      await takeOutParts(this as Records<'field.visit'>);
    },
    cancelled: async function (this: unknown, next: () => Promise<void>): Promise<void> {
      await next();
      await releaseParts(this as Records<'field.visit'>);
    },
  },
});

export const fieldServiceStockShutro = defineModule({
  name: 'field_service_stock',
  version: '0.1.0',
  depends: [fieldServiceShutro, stockShutro, productShutro],
  groups: [
    orm.defineGroup({
      code: 'field_service_stock.user',
      label: 'Field visits with parts from stock',
      implies: ['field_service.user'],
    }),
  ],
  models: [],
  extensions: [VisitParts],
  data: [
    record(
      'stock.location',
      'location_field_service',
      { name: 'Field service', usage: 'adjustment', company: null },
      { noupdate: true },
    ),
  ],
});
