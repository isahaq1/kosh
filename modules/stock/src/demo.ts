/**
 * Stockroom's demo data (RFC 0008 §5.8): a receipt from Padma Cement and Meghna Electronics into the main warehouse,
 * validated (cement bags, LED panels counted in dozens, copper cable) — the cement truck with its vehicle, unloading
 * and short-weight charges and the empty pallets that came with it; a delivery to Acme Trading that is ready (its
 * stock reserved); a larger one waiting for stock, partly reserved; reorder rules for cement and cable, the cable's
 * forecast below its minimum; a waterproofing compound tracked by lot — two lots received with their expiry and a
 * delivery that took the oldest first —; a count of the main stock applied with the bags found short; two torn bags
 * scrapped; and a putaway rule sending cable into its racks.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { idByName, maybeIdByName } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';
import { defaultLocations } from './module.js';
import { refreshRules } from './replenish.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['stock.manager'] } as const;

export async function stockDemo(ctx: DemoContext): Promise<string> {
  const putaway: { location: number; product: number; destination: number }[] = [];
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const id = (model: string, name: string) =>
      idByName(env as never, model, name) as Promise<never>;
    const cement = await id('product.product', 'Cement bag 50 kg');
    const panel = await id('product.product', 'LED panel 40 W');
    const cable = await id('product.product', 'Copper cable 2.5 mm²');
    const transfer = async (
      kind: 'receipt' | 'delivery',
      partner: string,
      lines: readonly { product: never; quantity: string; uom?: string }[],
      extra: Record<string, unknown> = {},
    ) => {
      const places = await defaultLocations(env, kind);
      if (places.source === null || places.destination === null) return undefined;
      const moves = [];
      for (const l of lines)
        moves.push({
          product: l.product,
          quantity: l.quantity,
          ...(l.uom === undefined ? {} : { uom: await id('uom.uom', l.uom) }),
        });
      const made = await env.model('stock.picking').create([
        {
          kind,
          partner: await id('res.partner', partner),
          warehouse: places.warehouse,
          source: places.source,
          destination: places.destination,
          scheduledDate: ctx.date(kind === 'receipt' ? -3 : 2),
          moves: { create: moves },
          ...extra,
        } as never,
      ]);
      await made.confirm();
      return made;
    };
    // The cement came by truck: its transport details at the gate, the charges on the freight and the pallets.
    const received = await transfer(
      'receipt',
      'Padma Cement',
      [{ product: cement, quantity: '200' }],
      {
        vehicleNumber: 'DHAKA METRO-TA 11-4527',
        driverName: 'Abdul Karim',
        driverMobile: '01711-345678',
        transportDate: ctx.date(-3),
        freightAmount: '9500',
        gateNote: 'Arrived 10:40, unloaded by 12:15; two bags torn on the top layer.',
        charges: {
          create: [
            { name: 'Unloading by the labour contractor', kind: 'addition', amount: '1200' },
            { name: 'Weighbridge fee', kind: 'addition', amount: '300' },
            { name: 'Short weight (2 bags)', kind: 'deduction', amount: '960' },
          ],
        },
        extras: {
          create: [
            {
              name: 'Wooden pallets (returnable)',
              quantity: '4',
              note: 'To go back with the next truck',
            },
            { name: 'Spare empty bags', quantity: '10' },
          ],
        },
      },
    );
    await received?.validate();
    const electronics = await transfer('receipt', 'Meghna Electronics', [
      { product: panel, quantity: '4', uom: 'Dozens' },
      { product: cable, quantity: '500' },
    ]);
    // Packed into a carton on arrival (RFC 0043 §3): the package is where the panels and the cable are.
    const types = await env.model('stock.package.type').create([
      {
        name: 'Carton',
        emptyWeight: '0.8',
        maxWeight: '30',
        lengthCm: '60',
        widthCm: '40',
        heightCm: '40',
      },
      { name: 'Pallet', emptyWeight: '25', maxWeight: '1000', lengthCm: '120', widthCm: '100' },
    ]);
    if (electronics !== undefined) {
      await electronics.write({ packType: types.ids[0] ?? null });
      await electronics.pack();
    }
    await electronics?.validate();
    await transfer('delivery', 'Acme Trading', [
      { product: cement, quantity: '40' },
      { product: panel, quantity: '12' },
    ]);
    const waiting = await transfer('delivery', 'Acme Trading', [
      { product: cable, quantity: '800' },
    ]);
    await waiting?.write({ origin: 'Site Banani, phase 2' });

    // Lots: a waterproofing compound tracked by lot, two lots received, the oldest delivered first.
    const units = await id('uom.uom', 'Units');
    const construction = await maybeIdByName(env as never, 'product.category', 'Construction');
    const compound = (
      await env.model('product.product').create([
        {
          name: 'Waterproofing compound 20 kg',
          uom: units,
          tracking: 'lot',
          listPrice: '3200',
          standardPrice: '2600',
          ...(construction === null ? {} : { category: construction }),
        } as never,
      ])
    ).ids[0] as never;
    const lots = await env.model('stock.lot').create([
      { name: 'WPC-2610-07', product: compound, expiryDate: ctx.date(45) },
      { name: 'WPC-2611-02', product: compound, expiryDate: ctx.date(160) },
    ] as never);
    const [older, newer] = lots.ids;
    const lotReceipt = await transfer(
      'receipt',
      'Padma Cement',
      [{ product: compound, quantity: '30' }],
      {
        lotLines: {
          create: [
            { product: compound, lot: older, quantity: '12' },
            { product: compound, lot: newer, quantity: '18' },
          ],
        },
      },
    );
    await lotReceipt?.validate();
    const lotDelivery = await transfer('delivery', 'Acme Trading', [
      { product: compound, quantity: '15' },
    ]);
    await lotDelivery?.write({ origin: 'Site Banani, roof terrace' });
    await lotDelivery?.validate();

    const places = await defaultLocations(env, 'internal');
    if (places.warehouse !== null) {
      const rules = await env.model('stock.reorder').create([
        {
          product: cement,
          warehouse: places.warehouse,
          vendor: await id('res.partner', 'Padma Cement'),
          minimum: '100',
          maximum: '300',
          multiple: '50',
          leadDays: 3,
        },
        {
          product: cable,
          warehouse: places.warehouse,
          vendor: await id('res.partner', 'Meghna Electronics'),
          minimum: '500',
          maximum: '1500',
          multiple: '100',
          leadDays: 7,
        },
      ]);
      await env.flush();
      // Other apps' documents count as on order: read them all.
      await env.asSuperuser({ reason: 'demo replenishment figures' }, (su) =>
        refreshRules(su, rules.ids),
      );

      // The warehouse's stock location: where receipts arrive (the main warehouse has no steps).
      const stock = (await defaultLocations(env, 'receipt')).destination;
      if (stock !== null) {
        // The month's count of the main stock: two cement bags short, the rest as expected; applied.
        const count = await env
          .model('stock.count')
          .create([
            { location: stock, date: ctx.date(-1), note: 'Month-end count, aisle 1 to 4.' },
          ]);
        await count.start();
        const lines = await env
          .model('stock.count.line')
          .search({ where: { count: count.ids[0] as never } });
        for (const l of await lines.load({ product: true }))
          if (l.product.id === cement)
            await l.write({ counted: (l.expected ?? null)?.minus(2) ?? null } as never);
          else if (l.product.id === compound) await l.write({ counted: l.expected } as never);
        await count.apply();
        // Two bags torn by the forklift, scrapped with the reason.
        const scrap = await env.model('stock.scrap').create([
          {
            product: cement,
            quantity: '2',
            reason: 'spill',
            note: 'Bags torn by the forklift while stacking.',
          },
        ]);
        await scrap.validate();
        // The racks the cable is put away in.
        const racks = (
          await env.model('stock.location').create([
            {
              name: 'Cable racks',
              usage: 'internal',
              parent: stock,
              warehouse: places.warehouse,
            },
          ] as never)
        ).ids[0];
        if (racks !== undefined)
          putaway.push({ location: stock, product: cable, destination: racks });
      }
    }
  });
  // Cable goes into its racks when it arrives: the rule, once the racks have their place in the tree (written when
  // the transaction that made them ends).
  if (putaway.length > 0)
    await ctx.as(DINA, async (raw) => {
      await (raw as Env)
        .model('stock.putaway')
        .create(putaway.map((rule) => ({ ...rule, sequence: 10 })) as never);
    });
  return 'Stockroom: 3 receipts validated (one with its transport charges and pallets, one by lot), a delivery ready, a delivery waiting for stock, a delivery by lot, 2 reorder rules, a count applied, a scrap, a putaway rule, and the electronics packed in a carton of the two package types.';
}
