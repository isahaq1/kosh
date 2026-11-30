/**
 * The register's catalogue on the device (RFC 0040 §8): what changed merged into what was kept — products replaced
 * by id, those no longer on sale taken out, the whole catalogue when the server sends it whole —, and the taxes the
 * server sends once put back on each product.
 */
import { expect, test } from 'vitest';
import { hydrate, merge, type Sent, type SentProduct } from '../src/web/catalogue.js';

const product = (id: number, name: string, price: string, taxes: number[] = []): SentProduct => ({
  id,
  name,
  code: `P${id}`,
  barcode: null,
  price,
  category: null,
  image: null,
  template: null,
  values: [],
  taxes,
});
const vat = { id: 7, name: 'VAT 15%', amountType: 'percent', rate: '15', fixedAmount: '0' };
const kept: Sent = {
  version: '2026-11-30T08:00:00.000Z',
  full: true,
  removed: [],
  taxes: [vat],
  products: [
    product(1, 'Apples', '120', [7]),
    product(2, 'Bread', '60'),
    product(3, 'Cheese', '900'),
  ],
};

test('changes replace their products, removed ones go, the rest stays, in name order', () => {
  const merged = merge(kept, {
    version: '2026-11-30T08:01:00.000Z',
    full: false,
    removed: [2],
    taxes: [],
    products: [product(3, 'Cheese', '850'), product(4, 'Almonds', '700')],
  });
  expect(merged.version).toBe('2026-11-30T08:01:00.000Z');
  expect(merged.products.map((p) => [p.name, p.price])).toEqual([
    ['Almonds', '700'],
    ['Apples', '120'],
    ['Cheese', '850'],
  ]);
  expect(merged.taxes).toEqual([vat]);
});

test('a whole catalogue replaces what was kept', () => {
  const whole: Sent = { ...kept, version: 'v2', products: [product(9, 'Dates', '300')] };
  expect(merge(kept, whole).products.map((p) => p.id)).toEqual([9]);
});

test('each product gets its taxes back from the list sent once', () => {
  const [apples, bread] = hydrate(kept);
  expect(apples?.taxes).toEqual([vat]);
  expect(bread?.taxes).toEqual([]);
});
