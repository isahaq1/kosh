/**
 * @packageDocumentation
 * `@kosh/rental_stock`: the bridge between Rental and Stockroom (RFC 0038). Proposed whenever both apps are
 * installed. A rental's goods leave the stock when they are picked up — not while some are missing — and come
 * back to where they left from when they are returned; on hand is what is really on the shelves.
 */
import { defineModule } from '@kosh/modules-sdk';
import { product } from '@kosh/product';
import { rental } from '@kosh/rental';
import { stock } from '@kosh/stock';
import { field } from '@kosh/views';
import { rentalStockShutro } from './module.js';

export { OrderStock, rentalStockShutro } from './module.js';

export const rentalStock: ReturnType<typeof defineModule> = defineModule({
  shutro: rentalStockShutro,
  kosh: '^0.1.0',
  depends: [rental, stock, product],
  bridge: [rental, stock],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Rentals handed over from stock', groups: ['rental_stock.user'] },
  },
  viewExtensions: [
    {
      view: 'rental.order.form',
      operations: [
        { append: 'main', nodes: [field({ field: 'stockFrom', id: 'stock_from' })] },
        {
          append: 'times',
          nodes: [
            field({ field: 'pickupTransfer', id: 'pickup_transfer' }),
            field({ field: 'returnTransfer', id: 'return_transfer' }),
          ],
        },
      ],
    },
  ],
});
