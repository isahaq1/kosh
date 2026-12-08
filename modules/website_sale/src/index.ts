/**
 * @packageDocumentation
 * `@kosh/website_sale` (RFC 0024 §2.7): the **Shop** on a Sites site. Products published with a description in English
 * and Bangla; delivery methods with fees (fixed, by weight, by zone — Dhaka or outside — free above an amount); a
 * public API for a storefront (the Next.js site, or any other): the catalogue, a cart held by a secret token, the
 * delivery methods with their fee, and checkout with cash on delivery or an online payment (RFC 0017 providers),
 * which confirms, invoices and pays the order once the provider confirms. No sign-in; rate limited per address as
 * every public route is; prices always the server's. The cart's token travels in the `x-cart-token` header.
 *
 * - `GET  /api/v1/public/shop/:site/products?q=&category=&min=&max=&sort=price|-price|name|new&page=&lang=`
 * - `GET  /api/v1/public/shop/:site/products/:id?lang=`         a product's page with related products
 * - `GET  /api/v1/public/shop/:site/categories?lang=`
 * - `POST /api/v1/public/shop/:site/cart`                       a new cart → `{ token }`
 * - `GET  /api/v1/public/shop/:site/cart`                       the cart (lines, fee, taxes, total)
 * - `PUT  /api/v1/public/shop/:site/cart/lines`                 `{ product, quantity }` (0 removes)
 * - `GET  /api/v1/public/shop/:site/carriers?city=`             the delivery methods with their fee for the cart
 * - `GET  /api/v1/public/shop/:site/payments`                   the online payment providers offered
 * - `POST /api/v1/public/shop/:site/checkout`                   `{ name, email, phone, street, city, carrier,
 *                                                                  payment: 'cod' | provider id, note?, returnUrl? }`
 * - `GET  /api/v1/public/shop/:site/order`                      the placed order of the token: its state, payment
 *                                                                  and shipments
 * - `PUT  /api/v1/public/shop/:site/cart/coupon`                `{ code }` (empty takes it off)
 * - `PUT  /api/v1/public/shop/:site/cart/contact`               `{ email }`: one reminder if the cart is left
 * - `POST /api/v1/public/shop/:site/cart/recover`               `{ code }` from the reminder → `{ token }`
 * - `GET  /api/v1/public/shop/:site/products/:id/image?w=256`   a published product's picture
 * - `GET  /api/v1/public/shop/:site/sitemap.xml`                the site's pages and products for search engines
 */
import { timingSafeEqual } from 'node:crypto';
import { type Mailer, mailerFromEnv } from '@kosh/mail';
import { defineModule, type InboundWebhookSpec } from '@kosh/modules-sdk';
import { payment } from '@kosh/payment';
import { product } from '@kosh/product';
import { saleAccount } from '@kosh/sale_account';
import { sales } from '@kosh/sales';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { type Decimal, type Id, orm, type Worker } from '@kosh/server/orm';
import { storageOf } from '@kosh/storage';
import { action, field, form, list, search, stat } from '@kosh/views';
import { website } from '@kosh/website';
import type { Env } from './.kosh/bindings.js';
import { type CourierAdapter, courierOf, setCouriers, testCourier } from './couriers.js';
import { shopDemo } from './demo.js';
import {
  productImage,
  recoverCart,
  remindAbandoned,
  setContact,
  setShopMailer,
  sitemap,
} from './growth.js';
import {
  DeliveryCarrier,
  DeliveryCourierArea,
  DeliveryShipment,
  ShopCoupon,
  websiteSaleShutro,
} from './module.js';
import { pathaoFromEnv } from './pathao.js';
import { redxFromEnv } from './redx.js';
import {
  draftShipments,
  loadAreas,
  nudgeShipment,
  refreshShipments,
  trackingOf,
} from './shipments.js';
import {
  carriersFor,
  cartView,
  catalogue,
  categories,
  checkout,
  checkoutInput,
  inLang,
  newCart,
  orderOf,
  productPage,
  type Site,
  setCoupon,
  setLine,
} from './shop.js';
import { steadfastFromEnv } from './steadfast.js';

export {
  type Booked,
  type CourierAdapter,
  type CourierArea,
  courierOf,
  type FakeCourier,
  fakeCourier,
  type Parcel,
  type ParcelStatus,
  setCouriers,
  type Tracking,
  testCourier,
} from './couriers.js';
export { recoverCart, remindAbandoned, setContact, sitemap } from './growth.js';
export {
  COURIERS,
  DeliveryCarrier,
  DeliveryCourierArea,
  DeliveryShipment,
  DeliveryShipmentEvent,
  feeOf,
  hashToken,
  LineShop,
  OrderShop,
  ProductShop,
  ShopCoupon,
  SiteShop,
  TransactionOrder,
  websiteSaleShutro,
} from './module.js';
export {
  PATHAO_SANDBOX_URL,
  PATHAO_URL,
  type PathaoOptions,
  pathaoCourier,
  pathaoFromEnv,
  pathaoStatus,
} from './pathao.js';
export {
  REDX_SANDBOX_URL,
  REDX_URL,
  type RedxOptions,
  redxCourier,
  redxFromEnv,
  redxStatus,
} from './redx.js';
export {
  draftShipments,
  loadAreas,
  nudgeShipment,
  proposeArea,
  refreshShipments,
  trackingOf,
} from './shipments.js';
export { type CheckoutInput, cartView, checkout, type Site, setDelivery, setLine } from './shop.js';
export {
  STEADFAST_URL,
  type SteadfastOptions,
  steadfastCourier,
  steadfastFromEnv,
  steadfastStatus,
} from './steadfast.js';

type Row = Record<string, unknown>;
const notFound = (what: string): HttpProblem =>
  new HttpProblem(404, 'not-found', 'Not found', `There is no ${what}.`);

const decimal = (v: unknown, what: string): Decimal | undefined => {
  if (v === undefined || v === null || v === '') return undefined;
  try {
    return orm.toDecimal(String(v));
  } catch {
    throw new HttpProblem(400, 'invalid-input', `Invalid ${what}`, 'A number.');
  }
};
const positive = (v: unknown): number | undefined => {
  const n = Number(v);
  return v === undefined || v === '' || !Number.isSafeInteger(n) || n <= 0 ? undefined : n;
};

/**
 * What a public shop route needs (for apps that add routes of their own to the shop's API): the site's shop in a
 * system scope of its company — visitors have no rights —, the cart token of a request, and the cart it names.
 */
export function shopAccess(shutro: ModuleContext['shutro']): {
  inShop<T>(params: unknown, reason: string, fn: (env: Env, site: Site) => Promise<T>): Promise<T>;
  tokenOf(headers: Record<string, unknown>): string;
  cartOr404(env: Env, site: Site, token: string): Promise<Id<'sale.order'>>;
} {
  /** The site's shop, in a system scope of its company (as the superuser: visitors have no rights). */
  const inShop = async <T>(
    params: unknown,
    reason: string,
    fn: (env: Env, site: Site) => Promise<T>,
  ): Promise<T> => {
    const key = String((params as Row)['site'] ?? '');
    const site = await shutro.bootstrap({ reason: `shop: ${reason}` }, async (raw) => {
      const [s] = await (
        await (raw as unknown as Env)
          .withFlags({ checkCompany: false })
          .model('website.site')
          .search({ where: { key, shop: true }, limit: 1 } as never)
      ).load({});
      return s === undefined ? null : { id: s.id, key: s.key, company: s.company.id };
    });
    if (site === null) throw notFound(`shop ${key}`);
    return shutro.bootstrap({ reason: `shop: ${reason}`, company: site.company }, (raw) =>
      (raw as unknown as Env).asSuperuser({ reason: `shop ${site.key}: ${reason}` }, (su) =>
        fn(su, site),
      ),
    );
  };
  const tokenOf = (headers: Row): string => String(headers['x-cart-token'] ?? '');
  const cartOr404 = async (env: Env, site: Site, token: string): Promise<Id<'sale.order'>> => {
    const id = await orderOf(env, site, token);
    if (id === null) throw notFound('cart for this token (it may be checked out)');
    return id;
  };
  return { inShop, tokenOf, cartOr404 };
}

function registerShopRoutes(context: ModuleContext): void {
  const { app, shutro } = context;
  const pub = { config: { auth: false } };
  const base = '/api/v1/public/shop/:site';

  const { inShop, tokenOf, cartOr404 } = shopAccess(shutro);
  const langOf = (query: unknown): string => String((query as Row | null)?.['lang'] ?? 'en');

  app.get(`${base}/products`, pub, async (request) => {
    const q = (request.query ?? {}) as Row;
    return inShop(request.params, 'catalogue', (env, site) =>
      catalogue(
        inLang(env, langOf(q)),
        {
          ...(typeof q['q'] === 'string' ? { q: q['q'] } : {}),
          ...(positive(q['category']) === undefined ? {} : { category: positive(q['category']) }),
          ...(decimal(q['min'], 'minimum') === undefined
            ? {}
            : { min: decimal(q['min'], 'minimum') }),
          ...(decimal(q['max'], 'maximum') === undefined
            ? {}
            : { max: decimal(q['max'], 'maximum') }),
          ...(typeof q['sort'] === 'string' ? { sort: q['sort'] } : {}),
          ...(positive(q['page']) === undefined ? {} : { page: positive(q['page']) }),
        } as never,
        site,
      ),
    );
  });
  app.get(`${base}/products/:id`, pub, async (request) => {
    const id = positive((request.params as Row)['id']);
    if (id === undefined) throw notFound('such product');
    const page = await inShop(request.params, 'product', (env, site) =>
      productPage(inLang(env, langOf(request.query)), id, site),
    );
    if (page === null) throw notFound('such product on this shop');
    return page;
  });
  app.get(`${base}/categories`, pub, async (request) =>
    inShop(request.params, 'categories', async (env) => ({
      categories: await categories(inLang(env, langOf(request.query))),
    })),
  );
  app.post(`${base}/cart`, pub, async (request, reply) => {
    const made = await inShop(request.params, 'new cart', (env, site) => newCart(env, site));
    return reply.status(201).send({ token: made.token });
  });
  app.get(`${base}/cart`, pub, async (request) =>
    inShop(request.params, 'cart', async (env, site) =>
      cartView(env, await cartOr404(env, site, tokenOf(request.headers))),
    ),
  );
  app.put(`${base}/cart/lines`, pub, async (request) => {
    const body = (request.body ?? {}) as Row;
    const productId = positive(body['product']);
    if (productId === undefined)
      throw new HttpProblem(400, 'invalid-input', 'Invalid product', 'A product id.');
    const quantity = decimal(body['quantity'], 'quantity') ?? orm.toDecimal(1);
    return inShop(request.params, 'cart line', async (env, site) => {
      const id = await cartOr404(env, site, tokenOf(request.headers));
      await setLine(env, id, productId, quantity);
      return cartView(env, id);
    });
  });
  app.get(`${base}/carriers`, pub, async (request) => {
    const city = String((request.query as Row | null)?.['city'] ?? '').slice(0, 80);
    return inShop(request.params, 'delivery methods', async (env, site) => ({
      carriers: await carriersFor(
        inLang(env, langOf(request.query)),
        await cartOr404(env, site, tokenOf(request.headers)),
        city === '' ? null : city,
      ),
    }));
  });
  app.get(`${base}/payments`, pub, async (request) =>
    inShop(request.params, 'payment providers', async (env, site) => ({
      providers: [
        ...(await (
          await env.model('payment.provider').search({
            where: { company: site.company as never, state: { in: ['test', 'live'] } },
          })
        ).load({})),
      ].map((p) => ({ id: p.id, name: p.name, test: p.state === 'test' })),
    })),
  );
  app.post(`${base}/checkout`, { ...pub, bodyLimit: 16 * 1024 }, async (request, reply) => {
    const input = checkoutInput(request.body);
    const placed = await inShop(request.params, 'checkout', async (env, site) =>
      checkout(env, site, await cartOr404(env, site, tokenOf(request.headers)), input),
    );
    return reply.status(201).send(placed);
  });
  app.put(`${base}/cart/coupon`, pub, async (request) => {
    const code = String(((request.body ?? {}) as Row)['code'] ?? '');
    return inShop(request.params, 'coupon', async (env, site) => {
      const id = await cartOr404(env, site, tokenOf(request.headers));
      await setCoupon(env, site, id, code);
      return cartView(env, id);
    });
  });
  app.put(`${base}/cart/contact`, pub, async (request) => {
    const email = String(((request.body ?? {}) as Row)['email'] ?? '');
    return inShop(request.params, 'cart email', async (env, site) => {
      const id = await cartOr404(env, site, tokenOf(request.headers));
      await setContact(env, id, email);
      return { saved: true };
    });
  });
  app.post(`${base}/cart/recover`, pub, async (request) => {
    const code = String(((request.body ?? {}) as Row)['code'] ?? '');
    const token = await inShop(request.params, 'cart recovery', (env, site) =>
      recoverCart(env, site, code),
    );
    if (token === null) throw notFound('cart for this code (it may be used or checked out)');
    return { token };
  });
  app.get(`${base}/sitemap.xml`, pub, async (request, reply) => {
    const xml = await inShop(request.params, 'sitemap', (env, site) => sitemap(env, site));
    if (xml === null) throw notFound('sitemap: the site has no domain');
    return reply
      .type('application/xml; charset=utf-8')
      .header('cache-control', 'public, max-age=3600')
      .send(xml);
  });
  app.get(`${base}/products/:id/image`, pub, async (request, reply) => {
    const id = positive((request.params as Row)['id']);
    const width = positive((request.query as Row | null)?.['w']);
    if (id === undefined) throw notFound('such product');
    const image = await inShop(request.params, 'picture', (env) => productImage(env, id, width));
    if (image === null) throw notFound('picture of this product on the shop');
    const body = await storageOf(app).read(image.key);
    return reply
      .header('content-type', image.mime)
      .header('content-length', String(image.size))
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'public, max-age=3600')
      .send(body);
  });
  app.get(`${base}/order`, pub, async (request) =>
    inShop(request.params, 'order', async (env, site) => {
      const id = await orderOf(env, site, tokenOf(request.headers), true);
      if (id === null) throw notFound('order for this token');
      return { ...(await cartView(env, id)), shipments: await trackingOf(env, id) };
    }),
  );
}

/** The subscriber that makes the draft shipments of confirmed shop orders; tests `drain()` it, the server starts it. */
export function shipmentWorker(context: Pick<ModuleContext, 'shutro'>): Worker {
  return context.shutro.subscribe(
    'website_sale.shipments',
    'sale.order.confirmed',
    async (event, env) => {
      const id = Number(((event.payload ?? {}) as Row)['id']);
      if (Number.isSafeInteger(id) && id > 0)
        await (env as unknown as Env).asSuperuser({ reason: 'shop shipment' }, (su) =>
          draftShipments(su, [id]),
        );
    },
    { pollMs: 5000 },
  );
}

/**
 * Shipments: `POST /api/v1/shop/shipments/refresh` `{ shipments? }` asks the couriers now (Sales users); hourly on the
 * server every open shipment is asked; the subscriber makes the drafts of confirmed orders.
 */
function registerShipmentRoutes(context: ModuleContext): void {
  const { app } = context;
  // The reminders of abandoned carts, now (Sales managers; hourly on the server).
  app.post('/api/v1/shop/carts/remind', async (request) =>
    request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('sales.manager'))
          throw new HttpProblem(
            403,
            'access',
            'Sales managers',
            'This needs the Sales manager role.',
          );
        return {
          reminded: await env.asSuperuser({ reason: 'abandoned carts' }, (su) =>
            remindAbandoned(su),
          ),
        };
      },
      { write: true },
    ),
  );
  app.post('/api/v1/shop/shipments/refresh', async (request) => {
    const given = ((request.body ?? {}) as Row)['shipments'];
    const ids = Array.isArray(given) ? given.map(Number).filter(Number.isSafeInteger) : undefined;
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('sales.user'))
          throw new HttpProblem(403, 'access', 'Sales users', 'This needs the Sales user role.');
        const visible = (
          await env
            .model('delivery.shipment')
            .search(ids === undefined ? {} : { where: { id: { in: ids as never } } })
        ).ids;
        return {
          moved: await env.asSuperuser({ reason: 'shipment tracking' }, (su) =>
            refreshShipments(su, visible),
          ),
        };
      },
      { write: true },
    );
  });
  // A courier's delivery areas loaded into the company's now (Sales managers; RFC 0041 item 11).
  app.post('/api/v1/shop/couriers/:code/areas/load', async (request) => {
    const code = (request.params as { code: string }).code;
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('sales.manager'))
          throw new HttpProblem(
            403,
            'access',
            'Sales managers',
            'This needs the Sales manager role.',
          );
        const courier = courierOf(code);
        if (courier?.areas === undefined)
          throw new HttpProblem(
            404,
            'courier',
            'No such courier',
            courier === null
              ? `The courier ${code} is not set up on this server: its credentials go in the server’s environment.`
              : `The courier ${code} delivers anywhere: it has no areas to load.`,
          );
        let areas: Awaited<ReturnType<NonNullable<typeof courier.areas>>>;
        try {
          areas = await courier.areas();
        } catch (error) {
          throw new HttpProblem(
            502,
            'courier',
            'The courier did not give its areas',
            error instanceof Error ? error.message : String(error),
          );
        }
        return { courier: code, ...(await loadAreas(env, code, areas)) };
      },
      { write: true },
    );
  });
  if (process.env['KOSH_SCHEDULES'] === 'off') return;
  const worker = shipmentWorker(context);
  worker.start();
  const run = async () => {
    try {
      const companies = await context.shutro.bootstrap(
        { reason: 'shipment tracking' },
        async (env) => (await (env as unknown as Env).model('res.company').search({})).ids,
      );
      for (const company of companies)
        await context.shutro.bootstrap({ reason: 'shipment tracking', company }, (env) =>
          (env as unknown as Env).asSuperuser({ reason: 'shipment tracking' }, async (su) => {
            await refreshShipments(su);
            await remindAbandoned(su);
            await firstAreas(su);
          }),
        );
    } catch (error) {
      app.log.error({ err: error }, 'shipment tracking');
    }
  };
  const timer = setInterval(() => void run(), 3_600_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await worker.stop();
  });
}

/**
 * The areas of each courier a delivery method of the company uses, loaded the first time (hourly run): the team then
 * finds them on its shipments without asking; reloading later is `POST /api/v1/shop/couriers/:code/areas/load`.
 */
async function firstAreas(env: Env): Promise<void> {
  const used = await env
    .model('delivery.carrier')
    .search({})
    .then((r) => r.load(['courier']));
  for (const code of new Set([...used].map((c) => c.courier))) {
    const courier = courierOf(code);
    if (courier?.areas === undefined) continue;
    const has = await env
      .withFlags({ activeTest: false })
      .model('delivery.courier.area')
      .search({ where: { courier: code } as never, limit: 1 });
    if (has.length > 0) continue;
    try {
      await loadAreas(env, code, await courier.areas());
    } catch {
      // Asked again next hour.
    }
  }
}

/** The couriers this server has: the test courier, and each real one whose credentials are in the environment. */
export function couriersFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ReadonlyMap<string, CourierAdapter> {
  const out = new Map<string, CourierAdapter>([['fake', testCourier]]);
  const steadfast = steadfastFromEnv(env);
  if (steadfast !== null) out.set('steadfast', steadfast);
  const pathao = pathaoFromEnv(env);
  if (pathao !== null) out.set('pathao', pathao);
  const redx = redxFromEnv(env);
  if (redx !== null) out.set('redx', redx);
  return out;
}

/** The secret a courier's callback carries, compared in constant time. */
const sameSecret = (given: string, secret: string): boolean => {
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return secret !== '' && a.length === b.length && timingSafeEqual(a, b);
};

/**
 * The couriers' callbacks (RFC 0041 item 11) through inbound webhooks: each only a nudge — the shipment it names is
 * asked about again and only the courier's answer moves it, so a forged call can at worst cause one more question.
 */
export const courierHooks: readonly InboundWebhookSpec[] = [
  {
    key: 'steadfast',
    label: 'Steadfast parcel updates',
    // Steadfast sends the token set in its panel as `Authorization: Bearer <token>`: the endpoint's secret.
    verify: (call, secret) => {
      const token = (call.headers['authorization'] ?? '').replace(/^Bearer\s+/i, '');
      if (!sameSecret(token, secret)) return null;
      const j = (call.json ?? {}) as Record<string, unknown>;
      if (j['consignment_id'] === undefined && j['invoice'] === undefined) return null;
      return [j['consignment_id'], j['status'], j['updated_at']]
        .map((v) => String(v ?? ''))
        .join(':');
    },
    handle: async (env, call) => {
      const j = (call.json ?? {}) as Record<string, unknown>;
      return nudgeShipment(env as Env, 'steadfast', [
        String(j['consignment_id'] ?? ''),
        String(j['invoice'] ?? ''),
      ]);
    },
  },
  {
    key: 'pathao',
    label: 'Pathao parcel updates',
    // Pathao sends the secret set in its panel as `X-PATHAO-Signature`: the endpoint's secret.
    verify: (call, secret) => {
      if (!sameSecret(call.headers['x-pathao-signature'] ?? '', secret)) return null;
      const j = (call.json ?? {}) as Record<string, unknown>;
      if (j['consignment_id'] === undefined && j['merchant_order_id'] === undefined) return null;
      return [j['consignment_id'] ?? j['merchant_order_id'], j['event'], j['updated_at']]
        .map((v) => String(v ?? ''))
        .join(':');
    },
    handle: async (env, call) => {
      const j = (call.json ?? {}) as Record<string, unknown>;
      return nudgeShipment(env as Env, 'pathao', [
        String(j['consignment_id'] ?? ''),
        String(j['merchant_order_id'] ?? ''),
      ]);
    },
  },
  {
    key: 'redx',
    label: 'RedX parcel updates',
    // RedX signs nothing: the callback address given to it carries the endpoint's secret as `?token=`.
    verify: (call, secret) => {
      if (!sameSecret(call.query['token'] ?? '', secret)) return null;
      const j = (call.json ?? {}) as Record<string, unknown>;
      if (j['tracking_number'] === undefined && j['invoice_number'] === undefined) return null;
      return [j['tracking_number'] ?? j['invoice_number'], j['status'], j['timestamp']]
        .map((v) => String(v ?? ''))
        .join(':');
    },
    handle: async (env, call) => {
      const j = (call.json ?? {}) as Record<string, unknown>;
      return nudgeShipment(env as Env, 'redx', [
        String(j['tracking_number'] ?? ''),
        String(j['invoice_number'] ?? ''),
      ]);
    },
  },
];

export interface ShopOptions {
  /** The couriers by code (tests; default: the test courier and those set in the environment). */
  readonly couriers?: ReadonlyMap<string, CourierAdapter>;
  /** Who sends the reminders; default: SMTP from the environment (`SMTP_URL`), none without it. */
  readonly mailer?: Mailer | undefined;
}

/** The Shop with explicit options (tests, installations wiring their couriers). */
export function websiteSaleModule(options: ShopOptions = {}): ReturnType<typeof defineModule> {
  setCouriers(options.couriers ?? couriersFromEnv());
  setShopMailer('mailer' in options ? options.mailer : mailerFromEnv());
  return defineModule({
    shutro: websiteSaleShutro,
    kosh: '^0.1.0',
    hooks: { demo: shopDemo },
    depends: [website, sales, saleAccount, payment, product],
    inboundWebhooks: courierHooks,
    documents: [
      {
        key: 'shipping_label',
        name: 'Shipping label',
        model: 'delivery.shipment',
        // A parcel label (RFC 0041 item 11): 100 × 150 mm, one a page — couriers give none of their own.
        layout: {
          paper: 'Label100x150',
          blocks: [
            { kind: 'text', id: 'from', text: 'From: {{company.name}}' },
            { kind: 'heading', id: 'to', text: '{{recipient}}', level: 1 },
            {
              kind: 'fields',
              id: 'address',
              items: [
                { label: 'Phone', bind: 'phone' },
                { label: 'Address', bind: 'address' },
                { label: 'City', bind: 'city' },
              ],
            },
            { kind: 'heading', id: 'cod', text: 'Cash to collect: {{cod}}', level: 2 },
            { kind: 'barcode', id: 'consignment', bind: 'trackingRef', label: 'Consignment' },
            {
              kind: 'fields',
              id: 'shipment',
              items: [
                { label: 'Reference', bind: 'name' },
                { label: 'Order', bind: 'order.name' },
                { label: 'Courier', bind: 'courier' },
                { label: 'Weight (kg)', bind: 'weight' },
                { label: 'Note', bind: 'note' },
              ],
            },
            { kind: 'qr', id: 'tracking', bind: 'trackingRef', size: 22 },
          ],
        },
      },
    ],
    importTemplates: [
      {
        key: 'delivery_courier_area',
        model: 'delivery.courier.area',
        label: 'Courier area',
        columns: [
          { header: 'Courier', field: 'courier' },
          { header: 'Courier’s id', field: 'code' },
          { header: 'Name', field: 'name' },
          { header: 'City', field: 'city' },
        ],
      },
      {
        key: 'delivery_carrier',
        model: 'delivery.carrier',
        label: 'Delivery method',
        columns: [
          { header: 'Name', field: 'name' },
          { header: 'Fee by', field: 'kind' },
          { header: 'Fee', field: 'price' },
          { header: 'Each further kg', field: 'pricePerKg' },
          { header: 'Inside: cities', field: 'zoneCities' },
          { header: 'Fee inside', field: 'priceInside' },
          { header: 'Fee outside', field: 'priceOutside' },
          { header: 'Free from', field: 'freeOver' },
          { header: 'Cash on delivery', field: 'cod' },
          { header: 'Courier', field: 'courier' },
          { header: 'Fee product', field: 'product' },
          { header: 'Description', field: 'description' },
        ],
      },
    ],
    standard: {
      waive: [
        {
          rule: 'I1',
          model: 'delivery.shipment',
          reason: 'Made from confirmed shop orders and tracked through the courier.',
        },
      ],
    },
    events: [
      {
        topic: 'delivery.shipment.delivered',
        model: 'delivery.shipment',
        label: 'Shipment delivered',
      },
      {
        topic: 'delivery.shipment.returned',
        model: 'delivery.shipment',
        label: 'Shipment returned',
      },
    ],
    // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
    i18n: { bn: () => import('./i18n/bn.js') },
    accessLevels: {
      manager: { label: 'Shop manager', groups: ['website_sale.manager'] },
    },
    routes: (context: ModuleContext) => {
      registerShopRoutes(context);
      registerShipmentRoutes(context);
    },
    actions: {
      'shop.action_orders': action('sale.order' as never, {
        label: 'Shop orders',
        views: ['list', 'form'],
        domain: { website: { isNull: false }, placedAt: { isNull: false } },
      }),
      'shop.action_shipments': action(DeliveryShipment, {
        label: 'Shipments',
        views: ['list', 'form'],
        defaultFilters: ['open'],
      }),
      'shop.action_coupons': action(ShopCoupon, { label: 'Coupons', views: ['list', 'form'] }),
      'shop.action_courier_areas': action(DeliveryCourierArea, {
        label: 'Courier areas',
        views: ['list', 'form'],
      }),
      'shop.action_carriers': action(DeliveryCarrier, {
        label: 'Delivery methods',
        views: ['list', 'form'],
      }),
      'shop.action_products': action('product.product' as never, {
        label: 'Shop products',
        views: ['list', 'form'],
        domain: { published: true },
      }),
    },
    menus: [
      {
        id: 'sites.shop_orders',
        parent: 'sites.root',
        label: 'Shop orders',
        action: 'shop.action_orders',
        sequence: 0.5,
      },
      {
        id: 'sites.shop_products',
        parent: 'sites.root',
        label: 'Shop products',
        action: 'shop.action_products',
        sequence: 0.6,
      },
      {
        id: 'sites.shipments',
        parent: 'sites.root',
        label: 'Shipments',
        action: 'shop.action_shipments',
        sequence: 0.55,
      },
      {
        id: 'sites.coupons',
        parent: 'sites.root',
        label: 'Coupons',
        action: 'shop.action_coupons',
        sequence: 0.7,
      },
      {
        id: 'sites.carriers',
        parent: 'sites.root',
        label: 'Delivery methods',
        action: 'shop.action_carriers',
        sequence: 5,
      },
      {
        id: 'sites.courier_areas',
        parent: 'sites.root',
        label: 'Courier areas',
        action: 'shop.action_courier_areas',
        sequence: 5.1,
      },
    ],
    views: {
      'shop.coupon.list': list(ShopCoupon, {
        columns: ['code', 'name', 'kind', 'value', 'minimum', 'validTo', 'uses', 'maxUses'],
      }),
      'shop.coupon.form': form(ShopCoupon, (k) => ({
        sheet: [
          k.group('main', ['code', 'name', 'kind', 'value', 'minimum'], {
            description:
              'A percentage off the goods, an amount off, or free delivery — from a minimum, typed at checkout.',
          }),
          k.group('limits', ['validFrom', 'validTo', 'maxUses', 'uses', 'oncePerCustomer']),
        ],
        chatter: true,
      })),
      'delivery.shipment.list': list(DeliveryShipment, {
        columns: [
          'name',
          'order',
          'recipient',
          'city',
          'courier',
          'trackingRef',
          'cod',
          'codCollected',
          { field: 'state', widget: 'badge' },
        ],
        decorations: { success: { state: 'delivered' }, danger: { state: 'returned' } },
      }),
      'delivery.shipment.form': form(DeliveryShipment, (k) => ({
        header: {
          statusbar: 'state',
          buttons: [
            k.button('book', { primary: true, label: 'Book the courier' }),
            k.button('cancel', {
              label: 'Cancel',
              confirm: 'Cancel this shipment with the courier?',
            }),
          ],
        },
        sheet: [
          k.group('parcel', ['order', 'carrier', 'courier', 'trackingRef', 'labelUrl'], {
            description:
              'Booked with the courier, then moved along by what it says; the cash to collect is collected on delivery.',
          }),
          k.group('deliver_to', ['recipient', 'phone', 'address', 'city', 'area'], {
            label: 'Deliver to',
          }),
          k.group('cash_to_collect', ['cod', 'codCollected', 'codCollectedAt', 'weight']),
          k.lines('events', [
            { field: 'at', id: 'event_at' },
            { field: 'status', id: 'event_status' },
            { field: 'note', id: 'event_note' },
          ]),
          k.group('about', ['note'], { columns: 1 }),
        ],
        chatter: true,
      })),
      'delivery.courier.area.list': list(DeliveryCourierArea, {
        columns: ['courier', 'name', 'city', 'code'],
      }),
      'delivery.courier.area.form': form(DeliveryCourierArea, (k) => ({
        sheet: [
          k.group('main', ['courier', 'name', 'city', 'code'], {
            description:
              'Pathao and RedX deliver to their own areas: loaded from the courier, proposed on shipments to the city, chosen before booking.',
          }),
        ],
      })),
      'delivery.carrier.list': list(DeliveryCarrier, {
        columns: [
          'name',
          'kind',
          'price',
          'priceInside',
          'priceOutside',
          'freeOver',
          'cod',
          'courier',
        ],
      }),
      'delivery.carrier.form': form(DeliveryCarrier, (k) => ({
        sheet: [
          k.group('main', ['name', 'kind', 'courier', 'cod', 'sequence'], {
            description:
              'A fixed fee; by weight, the first kg and each one after it; by zone, a fee inside the listed cities and one outside.',
          }),
          k.group('fees', [
            'price',
            'pricePerKg',
            'zoneCities',
            'priceInside',
            'priceOutside',
            'freeOver',
          ]),
          k.group('about', ['description', 'product'], { columns: 1 }),
        ],
        chatter: true,
      })),
    },
    viewExtensions: [
      {
        view: 'product.product.form',
        operations: [
          {
            insertAfter: 'prices',
            nodes: [
              {
                kind: 'group',
                id: 'shop',
                label: 'Shop',
                children: [
                  field({ field: 'published', id: 'shop_published' }),
                  field({ field: 'shopSequence', id: 'shop_sequence' }),
                  field({ field: 'related', id: 'shop_related', widget: 'tags' }),
                  field({ field: 'websiteDescription', id: 'shop_description' }),
                  field({ field: 'seoTitle', id: 'shop_seo_title' }),
                  field({ field: 'seoDescription', id: 'shop_seo_description' }),
                ],
              },
            ],
          },
        ],
      },
      {
        view: 'website.site.form',
        operations: [
          {
            append: 'main',
            nodes: [
              field({ field: 'shop', id: 'site_shop' }),
              field({ field: 'codLimit', id: 'site_cod_limit' }),
              field({ field: 'fewLeft', id: 'site_few_left' }),
              field({ field: 'allowBackorders', id: 'site_backorders' }),
              field({ field: 'abandonedHours', id: 'site_abandoned_hours' }),
              field({ field: 'salesperson', id: 'site_salesperson' }),
            ],
          },
        ],
      },
      {
        view: 'sale.order.form',
        operations: [
          {
            append: 'related',
            nodes: [
              stat({
                id: 'order_shipments',
                label: 'Shipments',
                model: 'delivery.shipment',
                where: { order: { $record: 'id' } },
                action: 'shop.action_shipments',
              }),
              stat({
                id: 'order_online_payments',
                label: 'Online payments',
                model: 'payment.transaction',
                where: { saleOrder: { $record: 'id' } },
                action: 'payment.action_transactions',
              }),
            ],
          },
        ],
      },
      {
        view: 'sale.order.form',
        operations: [
          // Sections of their own after the dates, not among the customer's fields: how it is delivered (a
          // back-office order too, for a courier), and the online order's facts, shown only for an order the
          // Shop placed.
          {
            insertAfter: 'dates',
            nodes: [
              {
                kind: 'group',
                id: 'order_delivery',
                label: 'Delivery',
                children: [field({ field: 'carrier', id: 'order_carrier' })],
              },
              {
                kind: 'group',
                id: 'order_online',
                label: 'Online order',
                visibleWhen: { website: { ne: null } },
                children: [
                  field({ field: 'website', id: 'order_site' }),
                  field({ field: 'shopPayment', id: 'order_shop_payment' }),
                  field({ field: 'placedAt', id: 'order_placed_at' }),
                  field({ field: 'coupon', id: 'order_coupon' }),
                  field({ field: 'contactEmail', id: 'order_contact_email' }),
                  field({ field: 'remindedAt', id: 'order_reminded_at' }),
                  field({ field: 'shopNote', id: 'order_shop_note' }),
                ],
              },
            ],
          },
        ],
      },
    ],
    search: {
      'shop.coupon': search(ShopCoupon, {
        fields: ['code', 'name'],
        groupBy: ['kind'],
      }),
      'delivery.shipment': search(DeliveryShipment, {
        fields: ['name', 'trackingRef', 'recipient', 'phone', 'order.name'],
        filters: {
          open: {
            label: 'On the way',
            domain: { state: { in: ['draft', 'booked', 'picked', 'in_transit'] } },
            group: 'state',
          },
          cash: { label: 'Cash collected', domain: { codCollected: true } },
        },
        groupBy: ['state', 'courier', 'carrier'],
      }),
      'delivery.courier.area': search(DeliveryCourierArea, {
        fields: ['name', 'city', 'code'],
        groupBy: ['courier', 'city'],
      }),
      'delivery.carrier': search(DeliveryCarrier, {
        fields: ['name'],
        groupBy: ['kind', 'courier'],
      }),
    },
  });
}

/** The Shop (the test courier; Steadfast, Pathao and RedX when their credentials are in the environment). */
export const websiteSale: ReturnType<typeof defineModule> = websiteSaleModule();
