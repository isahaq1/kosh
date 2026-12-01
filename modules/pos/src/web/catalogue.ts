/**
 * The register's catalogue (RFC 0040 §8): kept on the device, so a till opens at once — offline too — and asks the
 * server only for what changed since (`?since=`). The server sends the taxes once and each product names its
 * taxes by id; here they are put back on each product. A customer's own prices are always asked for whole, never
 * kept.
 */
import { type KoshApi, kvAvailable, kvGet, kvSet } from '@kosh/ui';

export interface CatalogueTax {
  readonly id: number;
  readonly name: string;
  readonly amountType: string;
  readonly rate: string;
  readonly fixedAmount: string;
}
/** A product as the server sends it: its taxes by id. */
export interface SentProduct {
  readonly id: number;
  readonly name: string;
  readonly code: string | null;
  readonly barcode: string | null;
  readonly price: string;
  readonly category: string | null;
  readonly uom?: string | null;
  readonly image: number | null;
  readonly template: { readonly id: number; readonly name: string } | null;
  readonly values: readonly string[];
  readonly taxes: readonly number[];
}
export interface Sent {
  readonly version: string;
  readonly full: boolean;
  readonly removed: readonly number[];
  readonly taxes: readonly CatalogueTax[];
  readonly products: readonly SentProduct[];
}
/** A product at the register: its taxes in full. */
export type CatalogueProduct = Omit<SentProduct, 'taxes'> & {
  readonly taxes: readonly CatalogueTax[];
};

const keyOf = (shop: number): string => `counter.catalogue.${shop}`;

/** What changed merged into what the device kept: products replaced by id, those gone taken out, in name order. */
export function merge(kept: Sent, changed: Sent): Sent {
  if (changed.full) return changed;
  const products = new Map(kept.products.map((p) => [p.id, p]));
  for (const id of changed.removed) products.delete(id);
  for (const p of changed.products) products.set(p.id, p);
  const taxes = new Map(kept.taxes.map((t) => [t.id, t]));
  for (const t of changed.taxes) taxes.set(t.id, t);
  return {
    version: changed.version,
    full: true,
    removed: [],
    taxes: [...taxes.values()],
    products: [...products.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/** Each product with its taxes. */
export function hydrate(sent: Sent): CatalogueProduct[] {
  const taxes = new Map(sent.taxes.map((t) => [t.id, t]));
  return sent.products.map((p) => ({
    ...p,
    taxes: p.taxes.map((id) => taxes.get(id)).filter((t): t is CatalogueTax => t !== undefined),
  }));
}

/** The catalogue the device kept for the shop, if any (shown while the server is asked). */
export async function keptCatalogue(shop: number): Promise<CatalogueProduct[] | null> {
  if (!kvAvailable()) return null;
  try {
    const kept = await kvGet<Sent>(keyOf(shop));
    return kept === undefined ? null : hydrate(kept);
  } catch {
    return null;
  }
}

/**
 * The shop's catalogue: what changed since the device's copy, merged and kept; or, at a customer's own prices,
 * the whole of it, not kept.
 */
export async function loadCatalogue(
  api: KoshApi,
  shop: number,
  partner: number | null,
): Promise<CatalogueProduct[]> {
  if (partner !== null)
    return hydrate(
      await api.call<Sent>('GET', `/api/v1/counter/catalogue?shop=${shop}&partner=${partner}`),
    );
  let kept: Sent | undefined;
  try {
    kept = kvAvailable() ? await kvGet<Sent>(keyOf(shop)) : undefined;
  } catch {
    kept = undefined;
  }
  const changed = await api.call<Sent>(
    'GET',
    `/api/v1/counter/catalogue?shop=${shop}${kept === undefined ? '' : `&since=${encodeURIComponent(kept.version)}`}`,
  );
  const now = kept === undefined ? changed : merge(kept, changed);
  try {
    if (kvAvailable()) await kvSet(keyOf(shop), now);
  } catch {
    // Without the device's storage the till still sells; it loads the whole catalogue next time.
  }
  return hydrate(now);
}
