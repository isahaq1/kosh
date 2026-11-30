/**
 * A supermarket's catalogue at the register (RFC 0040 §8): `KOSH_BENCH_PRODUCTS` products (default 20 000) on
 * sale, each with VAT, in 20 categories, priced by the shop's price list (10 % off one category). Measured: the
 * whole catalogue a till loads when it has nothing kept (budget: 2 s), what changed since (a till's minute), and
 * the size sent.
 *
 * Run with `pnpm bench counter` (not part of `pnpm test`).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accounting } from '@kosh/accounting';
import { contacts } from '@kosh/contacts';
import { messaging } from '@kosh/messaging';
import { pos } from '@kosh/pos';
import { product } from '@kosh/product';
import { reporting } from '@kosh/reporting';
import {
  type AppHost,
  applyApps,
  base,
  createAppHost,
  installBase,
  installDefaults,
  prepareApps,
  recordInstalledApps,
} from '@kosh/server';
import { type Driver, orm, pg } from '@kosh/server/orm';
import { settings } from '@kosh/settings';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, expect, test } from 'vitest';

const PRODUCTS = Number(process.env['KOSH_BENCH_PRODUCTS'] ?? 20_000);
const PASSWORD = 'correct horse battery';
const catalogue = [base, settings, product, contacts, accounting, messaging, reporting, pos];

let container: StartedPostgreSqlContainer;
let driver: Driver;
let host: AppHost;
let company: number;
let shop: number;
let token: string;
const results: Record<string, number | string> = {};

type Model = {
  create(rows: readonly unknown[]): Promise<{ ids: number[] }>;
  search(q: unknown): Promise<{ ids: number[] }>;
};
/** Seeding as the system, without the activity log: what is measured is the catalogue, not the seed. */
const seed = <T>(fn: (model: (name: string) => Model) => Promise<T>): Promise<T> =>
  host.server.shutro.bootstrap({ reason: 'bench seed', company }, (env) => {
    const quiet = (
      env as unknown as { withFlags(flags: unknown): { model(name: string): unknown } }
    ).withFlags({ tracking: false });
    return fn((name) => quiet.model(name) as Model);
  });

const get = async (
  url: string,
): Promise<{ ms: number; bytes: number; json: Record<string, unknown> }> => {
  const start = performance.now();
  const res = await host.server.app.inject({
    method: 'GET',
    url,
    headers: { authorization: `Bearer ${token}` },
  });
  const ms = Math.round(performance.now() - start);
  expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  return { ms, bytes: res.rawPayload.length, json: res.json() as Record<string, unknown> };
};

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  container = await new PostgreSqlContainer('postgres:18')
    .withCommand(['postgres', '-c', 'shared_buffers=512MB', '-c', 'work_mem=64MB'])
    .start();
  driver = pg.createDriver({
    url: container.getConnectionUri(),
    max: 4,
    parseNumeric: orm.toDecimal,
  });
  const dir = mkdtempSync(join(tmpdir(), 'kosh-bench-counter-'));
  await recordInstalledApps(driver, [], [], 'bench');
  await applyApps(
    await prepareApps({
      driver,
      catalogue,
      change: { install: ['settings', 'product', 'contacts', 'accounting', 'pos'] },
      dir,
    }),
    { driver, dir, actor: 'bench' },
  );
  host = await createAppHost({
    databaseUrl: container.getConnectionUri(),
    catalogue,
    migrationsDir: dir,
    logger: false,
    listen: false,
    auth: { secureCookies: false, cacheMs: 0, loginLimit: 0 },
    rateLimit: { max: 0, timeWindow: '1 minute' },
  });
  const auth = host.server.auth;
  if (auth === undefined) throw new Error('base is installed');
  ({ company } = await installBase(host.server.shutro, auth, {
    company: { name: 'Padma Traders', currency: 'BDT' },
    admin: { login: 'admin', name: 'Administrator', password: PASSWORD },
  }));
  await installDefaults(host.server.shutro, host.server.registry.loaded.modules, { company });
  await auth.createUser({
    login: 'cashier',
    name: 'Cashier',
    password: PASSWORD,
    company,
    companies: [company],
    groups: ['pos.cashier'],
  });

  const seeded = performance.now();
  const { categories, vat } = await seed(async (model) => {
    const made = await model('product.category').create(
      Array.from({ length: 20 }, (_, i) => ({ name: `Aisle ${i + 1}` })),
    );
    const [tax] = (
      await model('account.tax').create([
        { name: 'VAT 15% (bench)', amountType: 'percent', rate: '0.15', use: 'sale' },
      ])
    ).ids;
    return { categories: made.ids, vat: tax };
  });
  for (let start = 0; start < PRODUCTS; start += 1_000) {
    const n = Math.min(1_000, PRODUCTS - start);
    await seed((model) =>
      model('product.product').create(
        Array.from({ length: n }, (_, i) => {
          const k = start + i + 1;
          return {
            name: `Item ${String(k).padStart(5, '0')}`,
            barcode: String(2_000_000_000_000 + k),
            listPrice: String(10 + (k % 500)),
            category: categories[k % categories.length],
            ...(vat === undefined ? {} : { taxes: { set: [vat] } }),
          };
        }),
      ),
    );
  }
  shop = await seed(async (model) => {
    const [list] = (
      await model('product.pricelist').create([
        {
          name: 'Shop prices (bench)',
          rules: {
            create: [
              {
                appliesTo: 'category',
                category: categories[0],
                compute: 'discount',
                discount: '10',
              },
            ],
          },
        },
      ])
    ).ids;
    const [made] = (
      await model('pos.shop').create([
        {
          name: 'Super shop',
          pricelist: list,
          methods: { create: [{ name: 'Cash', kind: 'cash' }] },
        },
      ])
    ).ids;
    return made as number;
  });
  results['seeding: seconds'] = Math.round((performance.now() - seeded) / 1000);
  const login = await host.server.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { login: 'cashier', password: PASSWORD },
  });
  token = (login.json() as { token: string }).token;
});

afterAll(async () => {
  process.stdout.write(`\ncounter bench\n${JSON.stringify(results, null, 2)}\n`);
  await host?.close();
  await driver?.end();
  await container?.stop();
});

test(`a till's catalogue of ${PRODUCTS} products: whole, then what changed`, async () => {
  // Once to warm the server (the first request compiles its queries), then measured.
  await get(`/api/v1/counter/catalogue?shop=${shop}`);
  const whole = await get(`/api/v1/counter/catalogue?shop=${shop}`);
  const products = whole.json['products'] as { price: string; barcode: string }[];
  expect(products).toHaveLength(PRODUCTS);
  // Item 20 is in the first aisle, 10 % off its list price of 30; item 21 is not.
  expect(products.find((p) => p.barcode === '2000000000020')?.price).toBe('27');
  expect(products.find((p) => p.barcode === '2000000000021')?.price).toBe('31');
  results['whole catalogue: ms'] = whole.ms;
  results['whole catalogue: MB'] = Math.round((whole.bytes / 1_048_576) * 10) / 10;
  results['whole catalogue: bytes per product'] = Math.round(whole.bytes / PRODUCTS);
  expect(whole.ms).toBeLessThan(2_000);
  // A minute later: nothing changed, then ten prices changed.
  const quiet = await get(
    `/api/v1/counter/catalogue?shop=${shop}&since=${encodeURIComponent(String(whole.json['version']))}`,
  );
  expect(quiet.json['products']).toEqual([]);
  results['nothing changed: ms'] = quiet.ms;
  await seed(async (model) => {
    const ten = await model('product.product').search({ where: {}, limit: 10, order: ['id asc'] });
    await (ten as unknown as { write(v: unknown): Promise<void> }).write({ listPrice: '999' });
  });
  const ten = await get(
    `/api/v1/counter/catalogue?shop=${shop}&since=${encodeURIComponent(String(quiet.json['version']))}`,
  );
  expect((ten.json['products'] as unknown[]).length).toBe(10);
  results['ten changed: ms'] = ten.ms;
  expect(ten.ms).toBeLessThan(500);
});
