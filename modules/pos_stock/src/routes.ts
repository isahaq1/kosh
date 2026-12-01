/**
 * What the shop has of an item, for the register's price check (RFC 0040 §4): the quantity on hand in the shop's
 * warehouse — its stock location and the locations inside it.
 *
 * - `GET /api/v1/counter/stock?shop=&product=` → `{ onHand, warehouse }`, for those who sell at the shop
 */
import { HttpProblem, type ModuleContext } from '@kosh/server';
import type { Id } from '@kosh/server/orm';
import { defaultLocations, onHandIn } from '@kosh/stock';
import type { Env } from './.kosh/bindings.js';

const idOf = (value: unknown, what: string): number => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new HttpProblem(400, 'invalid-id', 'Invalid id', `${what} is a positive integer.`);
  return id;
};

export function registerPosStockRoutes(context: ModuleContext): void {
  context.app.get('/api/v1/counter/stock', async (request) => {
    const query = (request.query ?? {}) as { shop?: unknown; product?: unknown };
    const shop = idOf(query.shop, 'shop');
    const product = idOf(query.product, 'product');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        // The shop and the product as the person: a cashier of another company's shop reads neither.
        const [s] = await env
          .model('pos.shop')
          .search({ where: { id: shop as Id<'pos.shop'> }, limit: 1 })
          .then((found) => found.load({ company: true }));
        if (s === undefined)
          throw new HttpProblem(404, 'missing-record', 'Not found', 'No such shop.');
        const [p] = await env
          .model('product.product')
          .search({ where: { id: product as Id<'product.product'> }, limit: 1 });
        if (p === undefined)
          throw new HttpProblem(404, 'missing-record', 'Not found', 'No such product.');
        // The count as the system: a cashier does not read the stock itself, and a quantity names nobody.
        return env.asSuperuser({ reason: 'stock at the register' }, async (su) => {
          const [withWarehouse] = await su
            .model('pos.shop')
            .browse([shop as Id<'pos.shop'>])
            .load({ warehouse: true });
          const warehouse =
            (withWarehouse as unknown as { warehouse?: { id: number; name: string } | null })
              ?.warehouse ?? null;
          const places = await defaultLocations(
            su as never,
            'delivery',
            (warehouse?.id ?? null) as never,
            s.company.id as never,
          );
          if (places.source === null) return { onHand: null, warehouse: null };
          const onHand = await onHandIn(su as never, product as never, places.source as never);
          return { onHand: onHand.toString(), warehouse: warehouse?.name ?? null };
        });
      },
      // Counting as the system is recorded: the request writes.
      { write: true },
    );
  });
}
