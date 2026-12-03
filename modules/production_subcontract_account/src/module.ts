/**
 * The cost of what a subcontractor made (RFC 0041 item 5, part 3). With Stockroom's accounting, a receipt of a
 * subcontracted product is valued at the vendor's price (Purchase ↔ Stockroom's accounting), and the components
 * consumed at the vendor's go into Work in progress (Stockroom's accounting of a consumption). This bridge moves
 * the components' value **from Work in progress onto the product received** — one posted entry per consumption, once
 * — and adds it to the receipt's valuation layer and to the average cost, as a landed cost does.
 *
 * So the product is worth what it cost: the components plus the vendor's work; Work in progress nets to nothing.
 */
import { productionSubcontractShutro } from '@kosh/production_subcontract';
import { purchaseStockAccountShutro } from '@kosh/purchase_stock_account';
import { type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { stockAccountShutro, stockAccountsOf } from '@kosh/stock_account';
import { defineModule, type Env, extendModel, f, type Records } from './.kosh/bindings.js';

type Decimal = ReturnType<typeof orm.toDecimal>;
const zero: Decimal = orm.toDecimal('0');
const money = (d: Decimal): Decimal => d.toDecimalPlaces(2);
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;

export const SubcontractCost = extendModel('production.subcontract', {
  fields: {
    componentValue: f.decimal({
      scale: 2,
      default: '0',
      label: 'Components’ value',
      help: 'What the components consumed at the vendor’s were worth: added to the value of the products received, beside the vendor’s price.',
      groups: { write: [...SYSTEM] },
    }),
  },
});

export const PickingSubcontractCost = extendModel('stock.picking', {
  fields: {
    subcontractEntry: f.many2one('account.move', {
      ondelete: 'set null',
      label: 'Cost entry',
      help: 'The entry that moved this consumption’s value from Work in progress onto the product received.',
      groups: { write: [...SYSTEM] },
    }),
  },
  overrides: {
    // Once a receipt, its consumption and both their values are in the books: the components join the product.
    validated: async function (this: unknown, next: () => Promise<void>): Promise<void> {
      await next();
      const pickings = this as Records<'stock.picking'>;
      await capitalize(pickings.env as unknown as Env, pickings.ids as unknown as number[]);
    },
  },
});

/**
 * The consumptions of these receipts, not yet carried: each one's value — its valuation layers' — posted from Work
 * in progress to the product's stock account, added to the receipt line's layer and to the average cost, and the
 * entry kept on the consumption. **As the system.** Returns the entries posted.
 */
export async function capitalize(env: Env, receipts: readonly number[]): Promise<number[]> {
  if (receipts.length === 0) return [];
  return env.asSuperuser(
    { reason: 'subcontracted components join the product received' },
    async (su) => {
      const consumptions = await (
        await su.model('stock.picking').search({
          where: {
            subcontractReceipt: { in: receipts },
            kind: 'production',
            state: 'done',
            subcontractEntry: { isNull: true },
          } as never,
        })
      ).load({
        subcontract: { product: { category: true } },
        subcontractReceipt: true,
        company: { currency: true },
      });
      const posted: number[] = [];
      for (const c of consumptions) {
        const sub = c.subcontract;
        const receipt = c.subcontractReceipt;
        if (sub === null || receipt === null) continue;
        const layers = await su
          .model('stock.valuation.layer')
          .search({ where: { picking: c.id } as never });
        const value = money(
          [...(await layers.load(['value']))].reduce((s, l) => s.plus(l.value.abs()), zero),
        );
        if (value.lte(zero)) continue;
        const accounts = await stockAccountsOf(su as never, c.company.id as never);
        if (accounts === null) continue;
        const product = sub.product;
        const stock =
          (product.category?.stockValuationAccount?.id as number | undefined) ??
          (accounts.valuation as number);
        const label = `${sub.name} ${product.name}`;
        const entry = await su.model('account.move').create([
          {
            kind: 'entry',
            journal: accounts.journal,
            company: c.company.id,
            currency: c.company.currency?.id,
            date: su.today(),
            ref: `${sub.name} (${receipt.name})`,
            lines: {
              create: [
                { account: stock, name: label, debit: value.toFixed(2), credit: '0.00' },
                {
                  account: accounts.production,
                  name: label,
                  debit: '0.00',
                  credit: value.toFixed(2),
                },
              ],
            },
          } as never,
        ]);
        await entry.post();
        const entryId = entry.ids[0] as number;
        // The receipt line of this order: its layer carries the components too.
        const [line] = await (
          await su.model('stock.move').search({
            where: { picking: receipt.id, purchaseLine: sub.purchaseLine.id } as never,
            limit: 1,
          })
        ).load(['doneQty']);
        if (line !== undefined) {
          const [layer] = await (
            await su
              .model('stock.valuation.layer')
              .search({ where: { move: line.id, quantity: { gt: '0' } } as never, limit: 1 })
          ).load(['value', 'remainingValue', 'quantity']);
          if (layer !== undefined)
            await layer.write({
              value: layer.value.plus(value),
              remainingValue: layer.remainingValue.plus(value),
              unitCost: layer.quantity.gt(zero)
                ? money(layer.value.plus(value).div(layer.quantity))
                : layer.value,
            } as never);
          else {
            const quantity = line.doneQty ?? zero;
            await su.model('stock.valuation.layer').create([
              {
                company: c.company.id,
                product: product.id,
                picking: receipt.id,
                move: line.id,
                quantity: quantity.toString(),
                unitCost: quantity.gt(zero) ? money(value.div(quantity)).toString() : '0',
                value: value.toString(),
                remainingQty: quantity.toString(),
                remainingValue: value.toString(),
                accountMove: entryId,
              } as never,
            ]);
          }
        }
        // The average cost follows, as a landed cost's does; FIFO's layers carry it already.
        const [p] = await su.model('product.product').browse([product.id]).load({ category: true });
        const fifo = (p?.costMethod ?? p?.category?.costMethod ?? 'average') === 'fifo';
        if (p !== undefined && !fifo && (p.qtyOnHand ?? zero).gt(zero))
          await su
            .model('product.product')
            .browse([product.id])
            .write({ standardPrice: money(p.standardPrice.plus(value.div(p.qtyOnHand ?? zero))) });
        await su
          .model('stock.picking')
          .browse([c.id])
          .write({ subcontractEntry: entryId } as never);
        await su
          .model('production.subcontract')
          .browse([sub.id])
          .write({
            componentValue: money((sub.componentValue ?? zero).plus(value)).toString(),
          } as never);
        await su.flush();
        posted.push(entryId);
      }
      return posted;
    },
  );
}

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [
  productionSubcontractShutro,
  purchaseStockAccountShutro,
  stockAccountShutro,
];
const MODELS = [] as const;
const EXTENSIONS = [SubcontractCost, PickingSubcontractCost] as const;

export const productionSubcontractAccountShutro: Module<
  typeof MODELS,
  readonly ModuleBase[],
  typeof EXTENSIONS
> = defineModule({
  name: 'production_subcontract_account',
  version: '0.1.0',
  depends: DEPENDS,
  groups: [
    orm.defineGroup({
      code: 'production_subcontract_account.user',
      label: 'Subcontracting costs',
      implies: ['production_subcontract.user'],
    }),
  ],
  models: MODELS,
  extensions: EXTENSIONS,
});
