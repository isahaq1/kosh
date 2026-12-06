/**
 * @packageDocumentation
 * `@kosh/stock_delivery`: shipments for any delivery (RFC 0041 item 11, part 3), the bridge between the Shop's
 * couriers and Stockroom through Sales. Proposed whenever both are installed: a sales order names its delivery method
 * and whether the courier collects the cash; validating its delivery transfer drafts the shipment with the weight of
 * what was moved and the cash to collect for it, ready to book with Steadfast, Pathao, RedX or the test courier.
 */
import { defineModule } from '@kosh/modules-sdk';
import { saleStock } from '@kosh/sale_stock';
import type { ModuleContext } from '@kosh/server';
import type { Worker } from '@kosh/server/orm';
import { field, stat } from '@kosh/views';
import { websiteSale } from '@kosh/website_sale';
import type { Env } from './.kosh/bindings.js';
import { draftDeliveryShipments, stockDeliveryShutro } from './module.js';

export {
  draftDeliveryShipments,
  OrderCashOnDelivery,
  ShipmentDelivery,
  stockDeliveryShutro,
} from './module.js';

/** The subscriber that drafts the shipment of each validated delivery, through the outbox. */
export function deliveryShipmentWorker(context: Pick<ModuleContext, 'shutro'>): Worker {
  return context.shutro.subscribe(
    'stock_delivery.shipments',
    'stock.picking.done',
    async (event, env) => {
      const id = Number(((event.payload ?? {}) as Record<string, unknown>)['id']);
      if (Number.isSafeInteger(id) && id > 0)
        await (env as unknown as Env).asSuperuser({ reason: 'delivery shipment' }, (su) =>
          draftDeliveryShipments(su, [id]),
        );
    },
    { pollMs: 5000 },
  );
}

export const stockDelivery: ReturnType<typeof defineModule> = defineModule({
  shutro: stockDeliveryShutro,
  kosh: '^0.1.0',
  depends: [websiteSale, saleStock],
  bridge: [websiteSale, saleStock],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Shipments of deliveries', groups: ['sales.user'] },
  },
  routes: (context: ModuleContext) => {
    if (process.env['KOSH_SCHEDULES'] === 'off') return;
    const worker = deliveryShipmentWorker(context);
    worker.start();
    context.app.addHook('onClose', async () => {
      await worker.stop();
    });
  },
  viewExtensions: [
    {
      view: 'sale.order.form',
      operations: [
        {
          insertAfter: 'order_carrier',
          nodes: [field({ field: 'collectOnDelivery', id: 'order_collect_on_delivery' })],
        },
      ],
    },
    {
      view: 'delivery.shipment.form',
      operations: [
        { append: 'parcel', nodes: [field({ field: 'picking', id: 'shipment_picking' })] },
      ],
    },
    {
      view: 'stock.picking.form',
      operations: [
        {
          append: 'related',
          nodes: [
            stat({
              id: 'picking_shipments',
              label: 'Shipments',
              model: 'delivery.shipment',
              where: { picking: { $record: 'id' } },
              action: 'shop.action_shipments',
            }),
          ],
        },
      ],
    },
  ],
});
