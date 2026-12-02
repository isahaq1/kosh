/**
 * Many requests at once (Shutro request #45): more numbered records created at the same moment than the server's
 * pool holds connections — a supermarket's registers at the rush hour, an import. Each got its number from a
 * second connection while holding one, so with 16 at once every request waited for a connection none gave back,
 * and all failed some 130 s later; on a fresh installation two of five also raced to make the numbering tables.
 * Now every one is created, at once, with its own number. And the rush hour itself: twenty registers selling at the
 * same moment.
 */
import { pos } from '@kosh/pos';
import { product } from '@kosh/product';
import { saleStock, saleStockWorker } from '@kosh/sale_stock';
import { sales } from '@kosh/sales';
import { base } from '@kosh/server';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';

let erp: TestInstallation;
const CASHIERS = Array.from({ length: 20 }, (_, i) => `cashier${i + 1}`);
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;

beforeAll(async () => {
  erp = await testInstallation({
    modules: [base, settings, product, pos, sales, saleStock],
    users: {
      dina: [
        'product.manager',
        'pos.manager',
        'contacts.manager',
        'sales.manager',
        'stock.manager',
      ],
      ...Object.fromEntries(CASHIERS.map((c) => [c, ['pos.cashier']])),
    },
  });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('25 products created at once on a fresh installation: each created, each numbered once', {
  timeout: 60_000,
  retry: 0,
}, async () => {
  const began = Date.now();
  const made = await Promise.all(
    Array.from({ length: 25 }, (_, i) =>
      erp.call('POST', '/api/v1/models/product.product', 'dina', {
        name: `Rush ${i}`,
        listPrice: '10',
      }),
    ),
  );
  expect(made.map((m) => m.status)).toEqual(Array.from({ length: 25 }, () => 201));
  const codes = made.map((m) => (m.json as { code: string }).code);
  expect(new Set(codes).size).toBe(25);
  // Seconds, not the two minutes after which PostgreSQL cut the stalled connections.
  expect(Date.now() - began).toBeLessThan(20_000);
});

test('twenty registers selling at the same moment, three times over: every sale paid once', {
  timeout: 120_000,
  retry: 0,
}, async () => {
  const tea = await erp.call('POST', '/api/v1/models/product.product', 'dina', {
    name: 'Tea 500 g',
    listPrice: '250',
  });
  expect(tea.status, JSON.stringify(tea.json)).toBe(201);
  const shop = await erp.call('POST', '/api/v1/models/pos.shop', 'dina', {
    name: 'Rush Shop',
    methods: { create: [{ name: 'Cash', kind: 'cash' }] },
  });
  expect(shop.status, JSON.stringify(shop.json)).toBe(201);
  const shopId = (shop.json as Json).id as number;
  const shops = await erp.call('GET', '/api/v1/counter/shops', 'dina');
  const cash = (shops.json as Json).shops.find((s: Json) => s.id === shopId).methods[0].id;
  // Each cashier opens their own session, all at once too.
  const opened = await Promise.all(
    CASHIERS.map((c) =>
      erp.call('POST', '/api/v1/counter/sessions', c, { shop: shopId, openingCash: '100' }),
    ),
  );
  expect(opened.map((o) => o.status)).toEqual(CASHIERS.map(() => 201));
  const sessions = opened.map((o) => (o.json as Json).session.id as number);
  const began = Date.now();
  for (let round = 0; round < 3; round++) {
    const sales = await Promise.all(
      CASHIERS.map((c, i) =>
        erp.call('POST', '/api/v1/counter/orders', c, {
          session: sessions[i],
          clientId: `rush-${i}-${round}`,
          lines: [{ product: (tea.json as Json).id, quantity: '2' }],
          payments: [{ method: cash, amount: '500' }],
        }),
      ),
    );
    expect(
      sales.map((s) => s.status),
      JSON.stringify(sales.find((s) => s.status !== 201)?.json),
    ).toEqual(CASHIERS.map(() => 201));
    expect(sales.every((s) => (s.json as Json).order.state === 'paid')).toBe(true);
  }
  expect(Date.now() - began).toBeLessThan(30_000);
  // Each register's drawer holds its three sales, no more.
  const drawers = await Promise.all(
    CASHIERS.map((c) => erp.call('GET', `/api/v1/counter/session?shop=${shopId}`, c)),
  );
  for (const d of drawers) {
    expect((d.json as Json).session.orderCount).toBe(3);
    expect(Number((d.json as Json).session.total)).toBe(1500);
  }
});

test('twenty quotations made and confirmed at the same moment: each an order with its number and its delivery', {
  timeout: 120_000,
  retry: 0,
}, async () => {
  const customer = await erp.call('POST', '/api/v1/models/res.partner', 'dina', {
    name: 'Meghna Stores',
    isCompany: true,
  });
  expect(customer.status, JSON.stringify(customer.json)).toBe(201);
  const bag = await erp.call('POST', '/api/v1/models/product.product', 'dina', {
    name: 'Jute bag',
    listPrice: '1000',
  });
  const [{ currency } = { currency: 0 }] = await erp.host.server.driver.query<{ currency: number }>(
    {
      text: 'SELECT currency_id AS currency FROM res_company WHERE id = $1',
      params: [erp.company],
    },
  );
  const began = Date.now();
  const quotes = await Promise.all(
    Array.from({ length: 20 }, () =>
      erp.call('POST', '/api/v1/models/sale.order', 'dina', {
        partner: (customer.json as Json).id,
        currency,
        lines: {
          create: [
            { product: (bag.json as Json).id, name: 'Jute bag', quantity: '2', priceUnit: '1000' },
          ],
        },
      }),
    ),
  );
  expect(
    quotes.map((q) => q.status),
    JSON.stringify(quotes.find((q) => q.status !== 201)?.json),
  ).toEqual(quotes.map(() => 201));
  const confirmed = await Promise.all(
    quotes.map((q) =>
      erp.call(
        'POST',
        `/api/v1/models/sale.order/${(q.json as Json).id}/transitions/confirm`,
        'dina',
      ),
    ),
  );
  expect(
    confirmed.map((c) => c.status),
    JSON.stringify(confirmed.find((c) => c.status !== 200)?.json),
  ).toEqual(confirmed.map(() => 200));
  const numbers = confirmed.map((c) => String((c.json as Json).name));
  expect(new Set(numbers).size).toBe(20);
  expect(Date.now() - began).toBeLessThan(30_000);
  // Each order's delivery, once: the outbox's twenty events handled, twenty deliveries.
  expect(await saleStockWorker({ shutro: erp.host.server.shutro }).drain()).toBe(20);
  const [{ deliveries } = { deliveries: 0 }] = await erp.host.server.driver.query<{
    deliveries: number;
  }>({
    text: 'SELECT count(DISTINCT sale_order_id)::int AS deliveries FROM stock_picking',
    params: [],
  });
  expect(deliveries).toBe(20);
});
