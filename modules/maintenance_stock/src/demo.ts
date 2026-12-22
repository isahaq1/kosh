/**
 * Demo data of the Asset Care ↔ Stockroom bridge (RFC 0008 §5.8): spare parts on maintenance orders — the forklift's
 * breakdown started with a hydraulic seal kit and cable for its lights, reserved (the kit still short), the
 * generator's service waiting with its oil and filter, and the plant room's light fittings replaced: two LED panels
 * taken from stock and costed on the order.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { idByName } from '@kosh/modules-sdk';
import { defaultLocations } from '@kosh/stock';
import type { Env } from './.kosh/bindings.js';

const DINA = {
  login: 'dina',
  name: 'Dina Rahman',
  groups: ['maintenance.manager', 'product.manager'],
} as const;

/**
 * What the story takes from stock is there whichever apps' demo ran before (Sales delivers LED panels too): a small
 * receipt brings each part up to what is needed in the main warehouse. As the system.
 */
async function stockUp(ctx: DemoContext, needs: readonly [string, number][]): Promise<void> {
  await ctx.system('spare parts for Asset Care', async (raw) => {
    const env = raw as Env;
    const at = await defaultLocations(env as never, 'receipt');
    if (at.source === null || at.destination === null) return;
    const lines: { product: number; quantity: string }[] = [];
    for (const [name, need] of needs) {
      const product = (await idByName(env as never, 'product.product', name)) as number | undefined;
      if (product === undefined) continue;
      const [row] = await (env as unknown as { sql: Env['sql'] }).sql<{ held: string | null }>`
        SELECT SUM(q.quantity - COALESCE(r.reserved, 0))::text AS held
        FROM stock_quant q
        LEFT JOIN (SELECT quant_id, SUM(quantity) AS reserved FROM stock_reservation GROUP BY quant_id) r
          ON r.quant_id = q.id
        WHERE q.product_id = ${product}::int AND q.location_id = ${at.destination}::int`;
      const short = need - Number(row?.held ?? 0);
      if (short > 0) lines.push({ product, quantity: String(short) });
    }
    if (lines.length === 0) return;
    const made = await env.model('stock.picking').create([
      {
        kind: 'receipt',
        source: at.source,
        destination: at.destination,
        origin: 'Spare parts for Asset Care',
        moves: { create: lines },
      } as never,
    ]);
    await made.confirm();
    await made.validate();
  });
}

export async function maintenanceStockDemo(ctx: DemoContext): Promise<string> {
  await stockUp(ctx, [
    ['Copper cable 2.5 mm²', 6],
    ['LED panel 40 W', 2],
  ]);
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const id = (model: string, name: string) =>
      idByName(env as never, model, name) as Promise<never>;
    const units = await id('uom.uom', 'Units');
    const [sealKit, oil, filter] = (
      await env.model('product.product').create([
        { name: 'Hydraulic seal kit (forklift)', uom: units, standardPrice: '3800' },
        { name: 'Engine oil 15W-40, 5 L', uom: units, standardPrice: '2900' },
        { name: 'Oil filter (generator)', uom: units, standardPrice: '1450' },
      ])
    ).ids;
    if (sealKit === undefined || oil === undefined || filter === undefined) return;
    const equipment = async (code: string) =>
      (await env.model('maintenance.equipment').search({ where: { code }, limit: 1 })).ids[0];
    const forklift = await equipment('FL-02');
    const generator = await equipment('GEN-01');
    if (forklift === undefined || generator === undefined) return;
    const requestOf = async (where: Record<string, unknown>) =>
      (
        await env
          .model('maintenance.request')
          .search({ where: { ...where, state: 'new' } as never, order: ['id asc'], limit: 1 })
      ).ids[0];

    // The forklift's breakdown: started, its parts reserved — the cable is there, the seal kit is not.
    const breakdown = await requestOf({ equipment: forklift, kind: 'breakdown' });
    if (breakdown !== undefined) {
      await env.model('maintenance.request.part').create([
        { request: breakdown, product: sealKit, quantity: '1', uom: units },
        {
          request: breakdown,
          product: await id('product.product', 'Copper cable 2.5 mm²'),
          quantity: '6',
          uom: await id('uom.uom', 'm'),
        },
      ]);
      await env.flush();
      await env.model('maintenance.request').browse([breakdown]).start();
    }
    // The generator's service: its oil and filter listed, waiting for the technician.
    const service = await requestOf({ equipment: generator, kind: 'preventive' });
    if (service !== undefined)
      await env.model('maintenance.request.part').create([
        { request: service, product: oil, quantity: '3', uom: units },
        { request: service, product: filter, quantity: '1', uom: units },
      ]);
    // The plant room's light fittings replaced: two LED panels from stock, consumed when it was finished.
    const fittings = await env.model('maintenance.request').create([
      {
        equipment: generator,
        kind: 'breakdown',
        priority: 'normal',
        description: 'Two light fittings over the generator flicker and have burnt out.',
        downtime: false,
        labourHours: '1.5',
        labourCost: '900',
      } as never,
    ]);
    const [fitting] = fittings.ids;
    if (fitting === undefined) return;
    await env.model('maintenance.request.part').create([
      {
        request: fitting,
        product: await id('product.product', 'LED panel 40 W'),
        quantity: '2',
        uom: units,
      },
    ]);
    await env.flush();
    await fittings.start();
    await fittings.finish();
  });
  return 'Asset Care with spare parts: a breakdown started with its parts reserved, a service with its parts listed, a repair finished with two LED panels used.';
}
