/**
 * @packageDocumentation
 * `@kosh/inter_company_stock` (RFC 0043 §2.3): the stock link between sister companies. When a sister company
 * validates its delivery of an inter-company order, our receipt of the purchase order on the other side is proposed
 * with what was delivered — the quantities, the lots and serial numbers with their expiry, a package of ours for
 * each of theirs —, and receiving more of a product than they delivered is refused. Proposed whenever Inter-company
 * and Stockroom are both installed.
 */
import { interCompany } from '@kosh/inter_company';
import { defineModule } from '@kosh/modules-sdk';
import { purchaseStock } from '@kosh/purchase_stock';
import { saleStock } from '@kosh/sale_stock';
import type { ModuleContext } from '@kosh/server';
import type { Worker } from '@kosh/server/orm';
import { field } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import { interCompanyStockShutro, pickingDone } from './module.js';

export {
  InterCompanyShipped,
  interCompanyStockShutro,
  PackageShipped,
  PickingShipped,
  pickingDone,
  proposeWaiting,
  receivedBeyond,
  recordDelivery,
} from './module.js';

/** The subscriber that writes down each sister's validated delivery on our side, through the outbox. */
export function interCompanyStockWorker(context: Pick<ModuleContext, 'shutro'>): Worker {
  return context.shutro.subscribe(
    'inter_company_stock.deliveries',
    'stock.picking.done',
    async (event, env) => {
      const id = Number(((event.payload ?? {}) as Record<string, unknown>)['id']);
      if (Number.isSafeInteger(id) && id > 0)
        await (env as unknown as Env).asSuperuser(
          { reason: 'inter-company: a sister’s delivery' },
          (su) => pickingDone(su as unknown as Env, id),
        );
    },
    { pollMs: 5000 },
  );
}

export const interCompanyStock: ReturnType<typeof defineModule> = defineModule({
  shutro: interCompanyStockShutro,
  kosh: '^0.1.0',
  depends: [interCompany, saleStock, purchaseStock],
  bridge: [interCompany, saleStock],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Deliveries of sister companies', groups: ['stock.user'] },
  },
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'inter_company.shipped',
        reason: 'Written by the server from a sister company’s validated delivery, never imported.',
      },
    ],
  },
  routes: (context: ModuleContext) => {
    if (process.env['KOSH_SCHEDULES'] === 'off') return;
    const worker = interCompanyStockWorker(context);
    worker.start();
    context.app.addHook('onClose', async () => {
      await worker.stop();
    });
  },
  viewExtensions: [
    {
      view: 'stock.picking.form',
      operations: [
        {
          insertAfter: 'lotLines',
          nodes: [
            {
              kind: 'lines',
              id: 'shipped',
              field: 'shipped',
              columns: [
                field({ field: 'deliveryName', id: 'shipped_delivery', readonlyWhen: {} }),
                field({ field: 'product', id: 'shipped_product', readonlyWhen: {} }),
                field({ field: 'quantity', id: 'shipped_quantity', readonlyWhen: {} }),
                field({ field: 'lotName', id: 'shipped_lot', readonlyWhen: {} }),
                field({ field: 'expiryDate', id: 'shipped_expiry', readonlyWhen: {} }),
                field({ field: 'packageName', id: 'shipped_package', readonlyWhen: {} }),
              ],
            },
          ],
        },
      ],
    },
    {
      view: 'stock.package.form',
      operations: [
        {
          append: 'main',
          nodes: [field({ field: 'shippedAs', id: 'package_shipped_as', readonlyWhen: {} })],
        },
      ],
    },
  ],
});
