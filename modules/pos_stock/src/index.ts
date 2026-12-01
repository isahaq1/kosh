/**
 * @packageDocumentation
 * `@kosh/pos_stock`: the bridge between Counter and Stockroom (RFC 0021, Counter step 2). Proposed whenever both
 * apps are installed: a closed session's sold goods leave the shop's warehouse as one delivery, done at once when
 * the stock is there.
 */
import { defineModule } from '@kosh/modules-sdk';
import { pos } from '@kosh/pos';
import type { ModuleContext } from '@kosh/server';
import { stock } from '@kosh/stock';
import { field } from '@kosh/views';
import { posStockShutro } from './module.js';
import { registerPosStockRoutes } from './routes.js';

export { posStockShutro, SessionDelivery, ShopWarehouse } from './module.js';

export const posStock: ReturnType<typeof defineModule> = defineModule({
  shutro: posStockShutro,
  kosh: '^0.1.0',
  depends: [pos, stock],
  bridge: [pos, stock],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Counter sales from stock', groups: ['pos_stock.user'] },
  },
  viewExtensions: [
    {
      view: 'pos.shop.form',
      operations: [
        { append: 'main', nodes: [field({ field: 'warehouse', id: 'shop_warehouse' })] },
      ],
    },
    {
      view: 'pos.session.form',
      operations: [
        { append: 'totals', nodes: [field({ field: 'delivery', id: 'session_delivery' })] },
      ],
    },
  ],
  // The price check at the register says what the shop has (RFC 0040 §4).
  routes: (context: ModuleContext) => registerPosStockRoutes(context),
});
