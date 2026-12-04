/**
 * @packageDocumentation
 * `@kosh/pos_self_order` (RFC 0041 item 10, part 1): guests order from their phones with the QR code on their
 * table, into the same tab the waiter sees — to the kitchen at once or for the waiter to confirm, as the shop says.
 *
 * Public, without a sign-in (by the table's key):
 * - `GET  /api/v1/public/self-order/:key/page`    the menu and order page, English or Bangla
 * - `GET  /api/v1/public/self-order/:key/menu`    the menu at the shop's prices and what the table ordered so far
 * - `POST /api/v1/public/self-order/:key/orders`  `{ key, lines: [{ product, quantity, note? }] }` an order, once
 *
 * For Counter managers:
 * - `POST /api/v1/counter/self-order/keys`        `{ tables, renew? }` tables given a key, or a new one
 * - `GET  /api/v1/counter/self-order/floors/:id/sheet`  a floor's QR codes, a printable page
 */
import { randomBytes } from 'node:crypto';
import { type DemoContext, defineModule } from '@kosh/modules-sdk';
import { posRestaurant } from '@kosh/pos_restaurant';
import { qrSvg } from '@kosh/reporting';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { action, field, list, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import { giveKeys, menuOf, placeOrder, tableOf, tabOf } from './engine.js';
import { PosSelfOrder, posSelfOrderShutro } from './module.js';
import { pageLanguage, pageSecurity, renderMenu, renderNothing } from './page.js';

export { giveKeys, menuOf, newKey, placeOrder, tableOf, tabOf } from './engine.js';
export {
  PosSelfOrder,
  posSelfOrderShutro,
  ShopSelfOrder,
  TabLineByGuest,
  TableSelfOrder,
} from './module.js';

const BASE = '/api/v1/public/self-order';

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function registerSelfOrderRoutes(context: ModuleContext): void {
  const { app, shutro } = context;
  const pub = { config: { auth: false } };
  // A guest has no rights of their own: everything is read and written as the system, by the table's key. The
  // company is found first — a system scope without one finds no company's records.
  const companyOf = (key: string): Promise<number | null> =>
    shutro.bootstrap({ reason: 'a table’s order page' }, async (raw) => {
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(key)) return null;
      const [row] = await (raw as unknown as Env).sql<{ company: number }>`
        SELECT s.company_id AS company FROM pos_table t
          JOIN pos_floor f ON f.id = t.floor_id JOIN pos_shop s ON s.id = f.shop_id
         WHERE t.order_key = ${key} AND t.active`;
      return row === undefined ? null : Number(row.company);
    });
  const atTable = async <T>(
    key: string,
    reason: string,
    fn: (su: Env, table: NonNullable<Awaited<ReturnType<typeof tableOf>>>) => Promise<T>,
  ): Promise<T | null> => {
    const company = await companyOf(key);
    if (company === null) return null;
    return shutro.bootstrap({ reason, company }, async (raw) => {
      const su = raw as unknown as Env;
      const table = await tableOf(su, key);
      return table === null ? null : fn(su, table);
    });
  };
  const keyOf = (params: unknown): string => String((params as { key?: unknown }).key ?? '');
  const unknown = (): HttpProblem =>
    new HttpProblem(404, 'self-order-unknown', 'Not found', 'This code does not open a table.');

  app.get(`${BASE}/:key/page`, pub, async (request, reply) => {
    const key = keyOf(request.params);
    const lang = pageLanguage(
      (request.query as { lang?: unknown } | null)?.lang,
      request.headers['accept-language'],
    );
    const nonce = randomBytes(16).toString('base64');
    void reply.type('text/html; charset=utf-8').headers(pageSecurity(nonce));
    const page = await atTable(key, 'a table’s order page', async (su, table) => ({
      table: table.name,
      shop: String(table.shop.name),
      menu: await menuOf(su, table.shop.id as number),
      tab: await tabOf(su, table.id, table.shop.id as number),
    }));
    if (page === null) return reply.code(404).send(renderNothing(lang));
    return reply.send(
      renderMenu(page, {
        base: `${BASE}/${encodeURIComponent(key)}`,
        language: lang,
        nonce,
        // Back from the provider's page: the payment is with the waiter.
        paid: (request.query as { paid?: unknown } | null)?.paid === '1',
      }),
    );
  });

  app.get(`${BASE}/:key/menu`, pub, async (request, reply) => {
    void reply.header('cache-control', 'no-store');
    const found = await atTable(keyOf(request.params), 'a table’s menu', async (su, table) => ({
      table: table.name,
      menu: await menuOf(su, table.shop.id as number),
      tab: await tabOf(su, table.id, table.shop.id as number),
    }));
    if (found === null) throw unknown();
    return found;
  });

  app.post(`${BASE}/:key/orders`, pub, async (request, reply) => {
    const body = (request.body ?? {}) as { key?: unknown; lines?: unknown };
    const lines = Array.isArray(body.lines)
      ? body.lines.map((l) => {
          const line = (l ?? {}) as { product?: unknown; quantity?: unknown; note?: unknown };
          return {
            product: Number(line.product),
            quantity: Number(line.quantity),
            note: typeof line.note === 'string' ? line.note : '',
          };
        })
      : [];
    const placed = await atTable(keyOf(request.params), 'a guest’s order', (su, table) =>
      placeOrder(su, table, { key: typeof body.key === 'string' ? body.key : '', lines }),
    );
    if (placed === null) throw unknown();
    return reply.code(placed.again ? 200 : 201).send(placed);
  });

  const manager = (env: Env): void => {
    if (!env.administrator && !env.groups.has('pos.manager'))
      throw new HttpProblem(403, 'access', 'Forbidden', 'Table codes are a Counter manager’s.');
  };

  app.post('/api/v1/counter/self-order/keys', async (request) => {
    const body = (request.body ?? {}) as { tables?: unknown; renew?: unknown };
    const tables = Array.isArray(body.tables) ? body.tables.map(Number) : [];
    if (
      tables.length === 0 ||
      tables.length > 500 ||
      tables.some((t) => !Number.isSafeInteger(t) || t <= 0)
    )
      throw new HttpProblem(
        400,
        'invalid-body',
        'Invalid request',
        'tables is a list of table ids.',
      );
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        manager(env);
        // The tables as the manager sees them: their company's.
        const mine = await env
          .model('pos.table')
          .browse(tables as never)
          .load({});
        const given = await env.asSuperuser({ reason: 'table codes given' }, (su) =>
          giveKeys(
            su as unknown as Env,
            [...mine].map((t) => t.id as number),
            body.renew === true,
          ),
        );
        return { given };
      },
      { write: true },
    );
  });

  app.get('/api/v1/counter/self-order/floors/:id/sheet', async (request, reply) => {
    const id = Number((request.params as { id?: unknown }).id);
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new HttpProblem(400, 'invalid-query', 'Invalid request', 'A floor id.');
    const origin =
      process.env['KOSH_BASE_URL']?.replace(/\/+$/, '') ??
      `${request.protocol}://${request.headers.host ?? 'localhost'}`;
    const sheet = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        manager(env);
        const [floor] = await env
          .model('pos.floor')
          .browse([id] as never)
          .load({ tables: true });
        if (floor === undefined)
          throw new HttpProblem(404, 'not-found', 'Not found', 'No such floor.');
        // Tables without a key get one: the sheet is what puts the codes on the tables.
        await env.asSuperuser({ reason: 'table codes given' }, (su) =>
          giveKeys(
            su as unknown as Env,
            [...floor.tables].map((t) => t.id as number),
            false,
          ),
        );
        const tables = await env.asSuperuser({ reason: 'table codes read' }, async (su) =>
          [
            ...(await (su as unknown as Env)
              .model('pos.table')
              .browse([...floor.tables].map((t) => t.id) as never)
              .load({})),
          ].map((t) => ({ name: t.name, key: String(t.orderKey ?? '') })),
        );
        return { floor: String(floor.name), tables };
      },
      { write: true },
    );
    const cards = sheet.tables
      .map((t) => {
        const url = `${origin}${BASE}/${encodeURIComponent(t.key)}/page`;
        return `<figure><div class="qr">${qrSvg(url)}</div><figcaption>${escapeHtml(t.name)}</figcaption></figure>`;
      })
      .join('');
    void reply.type('text/html; charset=utf-8').header('cache-control', 'no-store');
    return reply.send(`<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(sheet.floor)}</title>
<style>body{font:14px system-ui,sans-serif;margin:1cm}h1{font-size:18px}main{display:grid;grid-template-columns:repeat(3,1fr);gap:1cm}
figure{margin:0;text-align:center;break-inside:avoid}.qr svg{width:5cm;height:5cm}figcaption{font-size:20px;font-weight:600}</style>
</head><body><h1>${escapeHtml(sheet.floor)}</h1><main>${cards}</main></body></html>`);
  });
}

/** The demo: the demo restaurant's guests order from their phones, the waiter confirming; its tables have codes. */
async function selfOrderDemo(ctx: DemoContext): Promise<string> {
  const made = await ctx.system('self-ordering demo', async (raw) => {
    const su = raw as unknown as Env;
    const shops = await su
      .model('pos.shop')
      .search({ where: { restaurant: true } as never, limit: 1 });
    if (shops.length === 0) return false;
    await shops.write({ selfOrder: 'confirm' } as never);
    const tables = await su.model('pos.table').search({
      where: { 'floor.shop': { in: shops.ids } } as never,
    });
    await giveKeys(su, tables.ids as unknown as number[], false);
    // A guest's order on the first table, waiting for the waiter, when the shop is open.
    const [first] = await su.model('pos.table').browse(tables.ids.slice(0, 1)).load({});
    const table = first === undefined ? null : await tableOf(su, String(first.orderKey ?? ''));
    if (table !== null) {
      const [dish] = await menuOf(su, table.shop.id as number);
      if (dish !== undefined)
        await placeOrder(su, table, {
          key: 'demo-guest-order',
          lines: [{ product: dish.id, quantity: 2 }],
        }).catch(() => undefined);
    }
    await su.flush();
    return true;
  });
  return made
    ? 'Self-ordering: the restaurant’s tables have their codes, guests’ orders wait for the waiter'
    : 'Self-ordering: no restaurant, nothing made.';
}

export const posSelfOrder: ReturnType<typeof defineModule> = defineModule({
  shutro: posSelfOrderShutro,
  kosh: '^0.1.0',
  hooks: { demo: selfOrderDemo },
  depends: [posRestaurant],
  // Installed with Restaurant: guests ordering is a way of filling the same tabs.
  bridge: [posRestaurant],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Guest orders (read)', groups: ['pos.cashier'] },
  },
  routes: (context: ModuleContext) => registerSelfOrderRoutes(context),
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'pos.self.order',
        reason: 'A guest order is what a table’s page sent, on record.',
      },
    ],
  },
  actions: {
    'counter.action_self_orders': action(PosSelfOrder, {
      label: 'Guest orders',
      views: ['list'],
    }),
  },
  menus: [
    {
      id: 'counter.self_orders',
      parent: 'counter.root',
      label: 'Guest orders',
      action: 'counter.action_self_orders',
      sequence: 36,
    },
  ],
  views: {
    'pos.self.order.list': list(PosSelfOrder, {
      columns: ['at', 'table', 'tab', 'lines', 'sent'],
    }),
  },
  search: {
    'pos.self.order': search(PosSelfOrder, {
      fields: ['table.name', 'tab.name'],
      filters: {
        waiting: { label: 'Waiting for the waiter', domain: { sent: false }, group: 'sent' },
      },
      groupBy: ['table', 'at:day'],
    }),
  },
  viewExtensions: [
    {
      view: 'pos.shop.form',
      operations: [
        {
          append: 'main',
          nodes: [
            field({ field: 'selfOrder', id: 'shop_self_order' }),
            field({ field: 'selfOrderPerMinute', id: 'shop_self_order_rate' }),
          ],
        },
      ],
    },
    {
      view: 'pos.table.form',
      operations: [
        { append: 'main', nodes: [field({ field: 'orderKey', id: 'table_order_key' })] },
      ],
    },
  ],
});
