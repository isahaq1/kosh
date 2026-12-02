/**
 * Many requests at once (Shutro request #45): more numbered records created at the same moment than the server's
 * pool holds connections — a supermarket's registers at the rush hour, an import. Each got its number from a
 * second connection while holding one, so with 16 at once every request waited for a connection none gave back,
 * and all failed some 130 s later; on a fresh installation two of five also raced to make the numbering tables.
 * Now every one is created, at once, with its own number.
 */
import { product } from '@kosh/product';
import { base } from '@kosh/server';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';

let erp: TestInstallation;

beforeAll(async () => {
  erp = await testInstallation({
    modules: [base, settings, product],
    users: { dina: ['product.manager'] },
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
