/**
 * Demo data of the Quality ↔ Production bridge (RFC 0008 §5.8): two control points on making LED fixtures — the
 * light output measured with its tolerances and a two-hour burn-in —, and an order for 5 fixtures whose checks were
 * made when it was confirmed, recorded and passed by the Quality manager, then produced.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { maybeIdByName } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';

const QASIM = {
  login: 'qasim',
  name: 'Qasim Ali',
  groups: ['quality.manager', 'production.manager'],
} as const;

export async function qualityProductionDemo(ctx: DemoContext): Promise<string> {
  let checks = 0;
  await ctx.as(QASIM, async (raw) => {
    const env = raw as Env;
    const fixture = await maybeIdByName(env as never, 'product.product', 'LED fixture');
    if (fixture === null) return;
    const [bom] = (
      await env
        .model('production.bom')
        .search({ where: { product: fixture as never, version: 'v1' }, limit: 1 })
    ).ids;
    if (bom === undefined) return;
    await env.model('quality.point').create([
      {
        name: 'Light output of a finished fixture',
        kind: 'measure',
        operation: 'production',
        product: fixture as never,
        unit: 'lm',
        low: '3600',
        high: '4400',
        instructions: 'Measure one fixture of the order in the light box at full power.',
      },
      {
        name: 'Two-hour burn-in',
        kind: 'pass_fail',
        operation: 'production',
        product: fixture as never,
        instructions: 'Every fixture lit for two hours on the rack: no flicker, no dead LEDs.',
      },
    ]);
    // Confirmed: the order's checks are made; recorded and passed, it is produced.
    const order = await env
      .model('production.order')
      .create([{ product: fixture as never, quantity: '5', bom, date: ctx.date(0) }]);
    await order.confirm();
    const made = await env.model('quality.check').search({
      where: { resModel: 'production.order', resId: order.ids[0] as number } as never,
      order: ['id asc'],
    });
    checks = made.length;
    for (const c of await made.load({})) {
      if (c.kind === 'measure') await c.write({ measure: '4050', notes: 'Fixture 3 of 5.' });
      else await c.write({ notes: 'All five lit for two hours without a fault.' });
      await c.pass();
    }
    const [o] = await order.load({});
    if (o?.status === 'ready') await order.produce();
  });
  return `Quality on production: 2 control points on LED fixtures and an order with its ${checks} checks passed.`;
}
