/**
 * Packages (RFC 0043 §3): cartons, crates and pallets that hold stock. A **package type** says what a container
 * weighs empty and the most it may hold; a **package** (`PACK/0000001`) is one container, in one location — what it
 * holds is where it is, checked on every stock line —, open, closed or shipped.
 *
 * *Put in pack* on a transfer puts the lines done and not packed yet into a new package of the transfer's chosen
 * type, refused beyond the type's limit; validating the transfer puts their stock into the package where it lands
 * (a delivery's package is shipped). *Unpack* empties a package where it stands. A package is a container, never a
 * product: it holds no value of its own.
 */
import { emitting } from '@kosh/server';
import { type Id, orm } from '@kosh/server/orm';
import { check, compute, defineModel, type Env, f, records } from './.kosh/bindings.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;
const zero = orm.toDecimal('0');

export const StockPackageType = defineModel('stock.package.type', {
  label: 'Package type',
  recName: 'name',
  archivable: true,
  order: ['name asc', 'id asc'],
  access: { 'stock.user': ['read'], 'stock.manager': [...ALL, 'export', 'import'] },
  fields: {
    name: f.char({ required: true, translate: true, label: 'Package type' }),
    barcode: f.char({ label: 'Barcode' }),
    emptyWeight: f.decimal({ scale: 3, default: '0', label: 'Empty weight (kg)' }),
    maxWeight: f.decimal({
      scale: 3,
      label: 'Holds at most (kg)',
      help: 'The heaviest it may be with what is inside, its own weight included; empty: no limit.',
    }),
    maxUnits: f.decimal({
      scale: 4,
      label: 'Holds at most (units of one product)',
      help: 'For a package of one product: how many units fit; empty: no limit.',
    }),
    lengthCm: f.decimal({ scale: 1, label: 'Length (cm)' }),
    widthCm: f.decimal({ scale: 1, label: 'Width (cm)' }),
    heightCm: f.decimal({ scale: 1, label: 'Height (cm)' }),
  },
  sqlConstraints: {
    notNegative: {
      check: orm.sql`empty_weight >= 0 AND (max_weight IS NULL OR max_weight > 0) AND (max_units IS NULL OR max_units > 0)`,
      message: 'Weights are not negative, and a limit is more than nothing.',
    },
  },
});

export const PACKAGE_STATES = { open: 'Open', closed: 'Closed', shipped: 'Shipped' } as const;

export const StockPackage = defineModel('stock.package', {
  label: 'Package',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'location', 'weighedWeight'],
  access: {
    'stock.user': ['read', 'write', 'create'],
    'stock.manager': [...ALL, 'export', 'import'],
  },
  fields: {
    name: f.char({
      required: true,
      readonly: true,
      sequence: { code: 'stock.package' },
      label: 'Package',
    }),
    type: f.many2one('stock.package.type', { ondelete: 'restrict', label: 'Package type' }),
    location: f.many2one('stock.location', {
      ondelete: 'restrict',
      // Written by the server alone, as transfers move it.
      groups: { write: ['base.admin'] },
      label: 'Where it is',
      help: 'Set by the server as transfers move it; empty while it is being packed.',
    }),
    parent: f.many2one('stock.package', {
      ondelete: 'set null',
      label: 'Inside',
      help: 'The package it is in: a carton on a pallet.',
    }),
    children: f.one2many('stock.package', 'parent', { label: 'Packages inside' }),
    quants: f.one2many('stock.quant', 'package', { label: 'Contents' }),
    contentWeight: f.decimal({
      scale: 3,
      store: true,
      label: 'Contents (kg)',
      help: 'What is inside: each product’s weight times its quantity.',
      ...compute(
        'stock.package',
        'contentWeight',
        ['quants.quantity', 'quants.product.weight'],
        (packages) => {
          for (const p of packages)
            p.contentWeight = [...p.quants].reduce(
              (s, q) => s.plus((q.product.weight ?? zero).times(q.quantity)),
              zero,
            );
        },
      ),
    }),
    weight: f.decimal({
      scale: 3,
      store: true,
      label: 'Weight (kg)',
      help: 'The contents and the package type’s empty weight.',
      ...compute('stock.package', 'weight', ['contentWeight', 'type.emptyWeight'], (packages) => {
        for (const p of packages)
          p.weight = (p.contentWeight ?? zero).plus(p.type?.emptyWeight ?? zero);
      }),
    }),
    weighedWeight: f.decimal({
      scale: 3,
      label: 'Weighed (kg)',
      help: 'What the scale said, when it was weighed: told apart from the weight worked out.',
    }),
    note: f.text({ label: 'Notes' }),
    state: f.state({
      states: PACKAGE_STATES,
      initial: 'open',
      help: 'Open while things go in or out; closed once sealed; shipped when it left with a delivery.',
      transitions: {
        close: emitting('stock.package.closed', { from: ['open'], to: 'closed' }),
        reopen: { from: ['closed'], to: 'open' },
        /** Everything taken out where it stands; the package is empty and open again. */
        unpack: {
          from: ['open', 'closed'],
          to: 'open',
          after: records('stock.package', async (packages): Promise<void> => {
            await unpack(packages.ids, packages.env as unknown as Env);
          }),
        },
        /** By the server, when a delivery takes it away. */
        ship: { from: ['open', 'closed'], to: 'shipped' },
      },
    }),
  },
  constraints: {
    notInItself: {
      ...check('stock.package', ['parent'], async (packages) =>
        [...packages].filter((p) => p.parent?.id === p.id).map((p) => p.id),
      ),
      message: 'A package is not inside itself.',
    },
    withItsContents: {
      ...check('stock.package', ['location'], async (packages) =>
        (await packages.load({ quants: true }))
          .filter((p) => [...p.quants].some((q) => q.location.id !== p.location?.id))
          .map((p) => p.id),
      ),
      message: 'A package is in one location: what it holds is where it is.',
    },
  },
});

/**
 * Puts the transfers' lines that are done and not packed yet into one new package each, of the transfer's chosen
 * type; refused beyond the type's weight or units, or when nothing is left to pack.
 */
export async function putInPack(
  ids: readonly Id<'stock.picking'>[],
  env: Env,
  /** Only these lines (the Scanner packs what was scanned), into this type rather than *Pack into*. */
  only?: { readonly moves?: readonly number[]; readonly type?: number | null },
): Promise<Id<'stock.package'>[]> {
  const made: Id<'stock.package'>[] = [];
  for (const p of await env
    .model('stock.picking')
    .browse(ids)
    .load({ company: true, packType: true, moves: { product: true, resultPackage: true } })) {
    const moves = [...p.moves].filter(
      (m) =>
        m.resultPackage === null &&
        (m.doneQty ?? zero).gt(0) &&
        (only?.moves === undefined || only.moves.includes(m.id)),
    );
    if (moves.length === 0)
      throw new orm.ValidationError(
        'stock.picking',
        ['moves'],
        `Nothing on ${p.name} is left to pack.`,
        'Every line done is in a package already.',
      );
    const type =
      only?.type == null
        ? p.packType
        : ([
            ...(await env
              .model('stock.package.type')
              .browse([only.type as Id<'stock.package.type'>])
              .load({})),
          ][0] ?? null);
    const weight = moves.reduce(
      (s, m) => s.plus((m.product.weight ?? zero).times(m.doneQty ?? zero)),
      type?.emptyWeight ?? zero,
    );
    if (type?.maxWeight != null && weight.gt(type.maxWeight))
      throw new orm.ValidationError(
        'stock.picking',
        ['packType'],
        `${type.name} holds at most ${type.maxWeight.toString()} kg; these lines come to ${weight.toString()} kg.`,
        'Set less as done on some lines, or choose a larger package type.',
      );
    const products = new Set(moves.map((m) => m.product.id));
    if (type?.maxUnits != null) {
      const units = moves.reduce((s, m) => s.plus(m.doneQty ?? zero), zero);
      if (products.size === 1 && units.gt(type.maxUnits))
        throw new orm.ValidationError(
          'stock.picking',
          ['packType'],
          `${type.name} holds at most ${type.maxUnits.toString()} units; these lines come to ${units.toString()}.`,
          'Set less as done on some lines, or choose a larger package type.',
        );
    }
    const created = await env
      .model('stock.package')
      .create([{ company: p.company.id, type: type?.id ?? null }]);
    const id = created.ids[0] as Id<'stock.package'>;
    for (const m of moves) await m.write({ resultPackage: id });
    made.push(id);
  }
  return made;
}

/**
 * The packages' contents taken out where they stand: each stock line joins the location's loose stock of the same
 * product and lot, with what is reserved on it.
 */
async function unpack(ids: readonly Id<'stock.package'>[], env: Env): Promise<void> {
  await env.asSuperuser({ reason: 'packages unpacked' }, async (su) => {
    const quants = await (
      await su.model('stock.quant').search({ where: { package: { in: [...ids] } } })
    ).load({ product: true, location: true, lot: true, company: true, reservations: true });
    for (const q of quants) {
      const [loose] = await (
        await su.model('stock.quant').search({
          where: {
            product: q.product.id,
            location: q.location.id,
            lot: q.lot === null ? { isNull: true } : q.lot.id,
            package: { isNull: true },
          },
          limit: 1,
        })
      ).load(['quantity']);
      if (loose === undefined) {
        await q.write({ package: null });
        continue;
      }
      for (const r of q.reservations) await r.write({ quant: loose.id });
      await loose.write({ quantity: loose.quantity.plus(q.quantity) });
      await su.model('stock.quant').browse([q.id]).unlink();
    }
    await su.model('stock.package').browse(ids).write({ location: null });
  });
}

/**
 * "Add package" on a draft transfer: a line per stock line of the package, taking exactly that package and keeping
 * it — validated, the package moves whole to where the transfer goes. Refused for a shipped or empty package and for
 * one that is not where the transfer takes from.
 */
export async function carryPackages(ids: readonly Id<'stock.picking'>[], env: Env): Promise<void> {
  for (const p of await env
    .model('stock.picking')
    .browse(ids)
    .load({ source: true, packageToAdd: true })) {
    const pkg = p.packageToAdd;
    const refuse = (problem: string, hint: string): never => {
      throw new orm.ValidationError('stock.picking', ['packageToAdd'], problem, hint);
    };
    if (pkg === null) return refuse('Choose the package to move.', 'Package to move.');
    if (pkg.state === 'shipped')
      refuse(`${pkg.name} was shipped.`, 'Only a package in stock is moved.');
    const quants = await env.asSuperuser({ reason: 'a package added to a transfer' }, async (su) =>
      (
        await (
          await su.model('stock.quant').search({ where: { package: pkg.id } })
        ).load({ product: true, lot: true, location: true })
      ).map((q) => ({
        product: q.product.id,
        name: q.product.name,
        quantity: q.quantity,
        lot: q.lot?.id ?? null,
        location: q.location.id,
      })),
    );
    if (quants.length === 0) refuse(`${pkg.name} is empty.`, 'Nothing in it to move.');
    const within = await env.model('stock.location').search({
      where: { id: { childOf: p.source.id } },
    });
    if (!within.ids.some((l) => l === quants[0]?.location))
      refuse(
        `${pkg.name} is not in ${p.source.name}.`,
        'Add a package that is where this transfer takes from.',
      );
    await p.write({
      packageToAdd: null,
      moves: {
        create: quants.map((q) => ({
          product: q.product,
          name: q.name,
          quantity: q.quantity,
          restrictLot: q.lot,
          restrictPackage: pkg.id,
          resultPackage: pkg.id,
        })),
      },
    } as never);
  }
}

/** Where each package lands after a validation; a package that left the company's locations is shipped. */
export async function placePackages(
  su: Env,
  places: ReadonlyMap<Id<'stock.package'>, Id<'stock.location'>>,
): Promise<void> {
  for (const [pkg, location] of places) {
    await su.model('stock.package').browse([pkg]).write({ location });
    const [loc] = await su.model('stock.location').browse([location]).load(['usage']);
    const [p] = await su.model('stock.package').browse([pkg]).load(['state']);
    if (loc?.usage !== 'internal' && p !== undefined && p.state !== 'shipped')
      await su.model('stock.package').browse([pkg]).ship();
  }
}
