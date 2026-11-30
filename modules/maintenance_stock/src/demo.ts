/**
 * Demo data of the Asset Care ↔ Stockroom bridge (RFC 0008 §5.8): spare parts on maintenance orders — the forklift's
 * breakdown started with a hydraulic seal kit and cable for its lights, reserved (the kit still short), the
 * generator's service waiting with its oil and filter, and the plant room's light fittings replaced: two LED panels
 * taken from stock and costed on the order.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { idByName } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';

const DINA = {
  login: 'dina',
  name: 'Dina Rahman',
  groups: ['maintenance.manager', 'product.manager'],
} as const;

export async function maintenanceStockDemo(ctx: DemoContext): Promise<string> {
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
