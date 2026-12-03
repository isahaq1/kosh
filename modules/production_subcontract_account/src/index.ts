/**
 * @packageDocumentation
 * `@kosh/production_subcontract_account` (RFC 0041 item 5, part 3): installed by itself when subcontracting and
 * Stockroom's accounting are. What a subcontractor made is worth the components it consumed plus the vendor's
 * price: the components' value moves from Work in progress onto the product received, once per consumption.
 */
import { defineModule } from '@kosh/modules-sdk';
import { productionSubcontract } from '@kosh/production_subcontract';
import { purchaseStockAccount } from '@kosh/purchase_stock_account';
import { stockAccount } from '@kosh/stock_account';
import { field } from '@kosh/views';
import { productionSubcontractAccountShutro } from './module.js';

export {
  capitalize,
  PickingSubcontractCost,
  productionSubcontractAccountShutro,
  SubcontractCost,
} from './module.js';

export const productionSubcontractAccount: ReturnType<typeof defineModule> = defineModule({
  shutro: productionSubcontractAccountShutro,
  kosh: '^0.1.0',
  depends: [productionSubcontract, purchaseStockAccount, stockAccount],
  bridge: [productionSubcontract, stockAccount],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: {
      label: 'Subcontracting costs (read them)',
      groups: ['production_subcontract_account.user'],
    },
  },
  viewExtensions: [
    {
      view: 'production.subcontract.form',
      operations: [
        {
          append: 'main',
          nodes: [field({ field: 'componentValue', id: 'subcontract_component_value' })],
        },
      ],
    },
  ],
});
