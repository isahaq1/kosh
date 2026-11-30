/**
 * Demo data of the Quality ↔ Stockroom bridge (RFC 0008 §5.8): the checks made when transfers are confirmed — a
 * cement receipt from Padma Cement inspected and its sample weighed, passed and validated; LED panels from Meghna
 * Electronics failing the visual inspection (crushed cartons), the alert raised by itself and the check released by
 * the Quality manager with the reason, then validated; and a delivery to Acme Trading held until the photo of its
 * packed pallet is taken.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { idByName } from '@kosh/modules-sdk';
import { defaultLocations } from '@kosh/stock';
import type { Env } from './.kosh/bindings.js';

const QASIM = {
  login: 'qasim',
  name: 'Qasim Ali',
  groups: ['quality.manager', 'quality_stock.user', 'stock.manager', 'contacts.user'],
} as const;

export async function qualityStockDemo(ctx: DemoContext): Promise<string> {
  let checks = 0;
  await ctx.as(QASIM, async (raw) => {
    const env = raw as Env;
    const id = (model: string, name: string) =>
      idByName(env as never, model, name) as Promise<never>;
    const transfer = async (
      kind: 'receipt' | 'delivery',
      partner: string,
      lines: readonly { product: string; quantity: string; uom?: string }[],
    ) => {
      const places = await defaultLocations(env as never, kind);
      if (places.source === null || places.destination === null) return null;
      const moves = [];
      for (const l of lines)
        moves.push({
          product: await id('product.product', l.product),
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
          scheduledDate: ctx.date(kind === 'receipt' ? -1 : 1),
          moves: { create: moves },
        } as never,
      ]);
      // Confirmed: its checks are made from the control points.
      await made.confirm();
      const of = await env.model('quality.check').search({
        where: { resModel: 'stock.picking', resId: made.ids[0] as number } as never,
        order: ['id asc'],
      });
      checks += of.length;
      return { picking: made, checks: [...(await of.load({}))] };
    };

    // Cement: inspected, the sample bag weighed within its tolerance; passed and received.
    const cement = await transfer('receipt', 'Padma Cement', [
      { product: 'Cement bag 50 kg', quantity: '100' },
    ]);
    if (cement !== null) {
      for (const c of cement.checks) {
        if (c.kind === 'photo') continue;
        if (c.kind === 'measure') await c.write({ measure: '25.05', notes: 'Bag 37 of 100.' });
        else await c.write({ notes: 'Wrapping intact, labels match the order.' });
        await c.pass();
      }
      if (cement.checks.every((c) => c.kind !== 'photo')) await cement.picking.validate();
    }

    // LED panels: crushed cartons — failed, the alert raised; released by the manager, then received.
    const panels = await transfer('receipt', 'Meghna Electronics', [
      { product: 'LED panel 40 W', quantity: '2', uom: 'Dozens' },
    ]);
    if (panels !== null) {
      for (const c of panels.checks) {
        if (c.kind === 'photo') continue;
        if (c.kind === 'measure') {
          await c.write({ measure: '25' });
          await c.pass();
          continue;
        }
        await c.write({ notes: 'Two cartons crushed at one corner; the panels inside light up.' });
        await c.fail();
        await c.write({
          reason: 'Every panel tested on the bench and works; the vendor credits the cartons.',
        });
        await c.release();
      }
      if (panels.checks.every((c) => c.kind !== 'photo')) await panels.picking.validate();
    }

    // A delivery held by its photo check until the packed pallet is photographed.
    await transfer('delivery', 'Acme Trading', [{ product: 'Cement bag 50 kg', quantity: '20' }]);
  });
  return `Quality on transfers: ${checks} checks made at confirmation — passed, failed and released, one holding a delivery.`;
}
