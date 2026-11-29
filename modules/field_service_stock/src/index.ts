/**
 * @packageDocumentation
 * `@kosh/field_service_stock`: the bridge between Field service and Stockroom (RFC 0038). Proposed whenever both
 * apps are installed. A visit's parts come from where the visit says — a technician's van, a branch — or the main
 * stock: reserved when the visit starts, taken out when it is done (those added on site too; not while some are
 * short), released when it is cancelled.
 */
import { fieldService } from '@kosh/field_service';
import { defineModule } from '@kosh/modules-sdk';
import { product } from '@kosh/product';
import { stock } from '@kosh/stock';
import { field } from '@kosh/views';
import { fieldServiceStockShutro } from './module.js';

export { fieldServiceStockShutro, VisitParts } from './module.js';

export const fieldServiceStock: ReturnType<typeof defineModule> = defineModule({
  shutro: fieldServiceStockShutro,
  kosh: '^0.1.0',
  depends: [fieldService, stock, product],
  bridge: [fieldService, stock],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Field visits with parts from stock', groups: ['field_service_stock.user'] },
  },
  viewExtensions: [
    {
      view: 'field.visit.form',
      operations: [
        {
          append: 'place',
          nodes: [field({ field: 'partsFrom', id: 'parts_from' })],
        },
        { append: 'times', nodes: [field({ field: 'partsTransfer', id: 'parts_transfer' })] },
      ],
    },
  ],
});
