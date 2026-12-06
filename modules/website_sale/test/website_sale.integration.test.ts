/**
 * The Shop on real PostgreSQL through its public API (RFC 0024 §2.7): only published products, searched, sorted and in
 * Bangla; a cart held by its token, priced by the server; fees by zone and by weight, free from an amount; cash on
 * delivery confirmed within the site's limit and left to confirm above it, refused by a method without cash; an online
 * payment with the test provider that confirms, invoices and pays the order once; the demo data.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webhookWorkers } from '@kosh/integrations';
import { createMemoryMailer } from '@kosh/mail';
import {
  type AppHost,
  applyApps,
  base,
  createAppHost,
  installBase,
  installDefaults,
  installDemo,
  prepareApps,
  recordInstalledApps,
} from '@kosh/server';
import { type Driver, orm, pg } from '@kosh/server/orm';
import { type TestDatabase, testDatabase } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  redxCourier,
  remindAbandoned,
  shipmentWorker,
  steadfastCourier,
  testCourier,
  websiteSaleModule,
} from '../src/index.js';
import { redxStandIn } from './area-couriers-stand-in.js';
import { standIn } from './steadfast-stand-in.js';

const PASSWORD = 'correct horse battery';
const mailer = createMemoryMailer();
// Steadfast through a stand-in for its API (RFC 0041 item 11).
const steadfastApi = standIn();
// RedX, a courier that delivers to its own areas, through a stand-in (RFC 0041 item 11, part 2).
const redxApi = redxStandIn();
const couriers = new Map([
  ['fake', testCourier],
  [
    'steadfast',
    steadfastCourier({ apiKey: 'key', secretKey: 'secret', fetch: steadfastApi.fetch }),
  ],
  ['redx', redxCourier({ token: 'token', fetch: redxApi.fetch })],
]);
const catalogue = [base, settings, websiteSaleModule({ mailer, couriers })];
const SHOP = '/api/v1/public/shop/bazar';

let container: TestDatabase;
let driver: Driver;
let dir: string;
let host: AppHost;
let company: number;
const ids: Record<string, number> = {};
const tokens = new Map<string, string>();

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
async function call(method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) {
  let token = tokens.get(as);
  if (token === undefined) {
    const login = await host.server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { login: as, password: PASSWORD },
    });
    token = (login.json() as { token: string }).token;
    tokens.set(as, token);
  }
  const res = await host.server.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return { status: res.statusCode, json: (res.body === '' ? null : res.json()) as Json };
}
/** A visitor's call: no sign-in, the cart's token if any. */
async function visit(
  method: 'GET' | 'POST' | 'PUT',
  url: string,
  cart?: string,
  payload?: unknown,
) {
  const res = await host.server.app.inject({
    method,
    url,
    headers: cart === undefined ? {} : { 'x-cart-token': cart },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return { status: res.statusCode, json: (res.body === '' ? null : res.json()) as Json };
}
const newCart = async () => {
  const made = await visit('POST', `${SHOP}/cart`);
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  return made.json.token as string;
};
const put = (cart: string, product: number | undefined, quantity: string) =>
  visit('PUT', `${SHOP}/cart/lines`, cart, { product, quantity });
const customer = (carrier: number | undefined, payment: string, city = 'Dhaka') => ({
  name: 'Rina Akter',
  email: 'rina@example.com',
  phone: '01700000000',
  street: 'House 12, Road 5',
  city,
  carrier,
  payment,
});

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  container = await testDatabase();
  driver = pg.createDriver({
    url: container.getConnectionUri(),
    max: 4,
    parseNumeric: orm.toDecimal,
  });
  dir = await mkdtemp(join(tmpdir(), 'kosh-website-sale-'));
  await recordInstalledApps(driver, [], [], 'test');
  await applyApps(
    await prepareApps({
      driver,
      catalogue,
      change: { install: ['settings', 'website_sale'] },
      dir,
    }),
    { driver, dir, actor: 'test' },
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
    login: 'dina',
    name: 'Dina',
    password: PASSWORD,
    company,
    companies: [company],
    groups: [
      'website_sale.manager',
      'product.manager',
      'account.manager',
      'contacts.manager',
      'integrations.manager',
    ],
  });
  await auth.createUser({
    login: 'sam',
    name: 'Sam',
    password: PASSWORD,
    company,
    companies: [company],
    groups: ['sales.user'],
  });
  expect(
    (await call('POST', '/api/v1/accounting/charts/install', 'dina', { template: 'generic' }))
      .status,
  ).toBe(200);
  const site = await call('POST', '/api/v1/models/website.site', 'dina', {
    name: 'Padma Traders',
    key: 'bazar',
    shop: true,
    codLimit: '3000',
  });
  expect(site.status, JSON.stringify(site.json)).toBe(201);
  ids['site'] = site.json.id;
  ids['grocery'] = (
    await call('POST', '/api/v1/models/product.category', 'dina', { name: 'Grocery' })
  ).json.id;
  for (const [name, price, weight, published] of [
    ['Rice 5 kg', '500', '5', true],
    ['Mustard oil 1 L', '200', '1', true],
    ['Warehouse pallet', '50', '20', false],
  ] as const) {
    const made = await call('POST', '/api/v1/models/product.product', 'dina', {
      name,
      listPrice: price,
      weight,
      published,
      category: ids['grocery'],
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    ids[name] = made.json.id;
  }
  await call('PATCH', `/api/v1/models/product.product/${ids['Rice 5 kg']}`, 'dina', {
    related: { set: [ids['Mustard oil 1 L'], ids['Warehouse pallet']] },
    websiteDescription: { en_US: 'Fine aromatic rice.', bn_BD: 'সুগন্ধি চাল।' },
  });
  ids['zone'] = (
    await call('POST', '/api/v1/models/delivery.carrier', 'dina', {
      name: 'Home delivery',
      kind: 'zone',
      zoneCities: 'Dhaka, Narayanganj',
      priceInside: '60',
      priceOutside: '120',
      freeOver: '2000',
      cod: true,
    })
  ).json.id;
  ids['weight'] = (
    await call('POST', '/api/v1/models/delivery.carrier', 'dina', {
      name: 'Courier by weight',
      kind: 'weight',
      price: '80',
      pricePerKg: '20',
      cod: false,
    })
  ).json.id;
  const journals = (await call('GET', '/api/v1/models/account.journal?fields=id,type', 'dina')).json
    .items as Json[];
  ids['provider'] = (
    await call('POST', '/api/v1/models/payment.provider', 'dina', {
      name: 'Test payments',
      code: 'fake',
      journal: journals.find((j) => j.type === 'bank').id,
    })
  ).json.id;
}, 240_000);

afterAll(async () => {
  await host?.close();
  await driver?.end();
  await container?.stop();
  await rm(dir, { recursive: true, force: true });
});

test('the catalogue: published products only, searched and sorted; a product page in Bangla', async () => {
  const all = await visit('GET', `${SHOP}/products?sort=price`);
  expect(all.status).toBe(200);
  expect(all.json.products.map((p: Json) => [p.name, p.price])).toEqual([
    ['Mustard oil 1 L', '200.00'],
    ['Rice 5 kg', '500.00'],
  ]);
  expect((await visit('GET', `${SHOP}/products?q=rice`)).json.total).toBe(1);
  expect((await visit('GET', `${SHOP}/products?min=300`)).json.products).toHaveLength(1);
  expect(
    (await visit('GET', `${SHOP}/products?category=${ids['grocery']}`)).json.products,
  ).toHaveLength(2);
  const rice = await visit('GET', `${SHOP}/products/${ids['Rice 5 kg']}?lang=bn`);
  expect(rice.json.description).toBe('সুগন্ধি চাল।');
  // Related products: the published ones.
  expect(rice.json.related.map((p: Json) => p.name)).toEqual(['Mustard oil 1 L']);
  expect((await visit('GET', `${SHOP}/products/${ids['Warehouse pallet']}`)).status).toBe(404);
  expect((await visit('GET', `${SHOP}/categories`)).json.categories).toEqual([
    { id: ids['grocery'], name: 'Grocery', parent: null },
  ]);
  expect((await visit('GET', '/api/v1/public/shop/nowhere/products')).status).toBe(404);
});

test('a cart held by its token, priced by the server; fees by zone and weight', async () => {
  expect((await visit('GET', `${SHOP}/cart`)).status).toBe(404);
  const cart = await newCart();
  const first = await put(cart, ids['Rice 5 kg'], '2');
  expect(first.status, JSON.stringify(first.json)).toBe(200);
  await put(cart, ids['Mustard oil 1 L'], '3');
  const updated = await put(cart, ids['Mustard oil 1 L'], '1');
  expect(updated.json.lines.map((l: Json) => [l.name, l.quantity, l.subtotal])).toEqual([
    ['Rice 5 kg', '2', '1000.00'],
    ['Mustard oil 1 L', '1', '200.00'],
  ]);
  expect(updated.json.total).toBe('1200.00');
  // Not on the shop; nobody else's token sees it.
  expect((await put(cart, ids['Warehouse pallet'], '1')).status).toBe(422);
  expect((await visit('GET', `${SHOP}/cart`, 'not-my-cart')).status).toBe(404);
  const fees = async (city: string) =>
    Object.fromEntries(
      (await visit('GET', `${SHOP}/carriers?city=${city}`, cart)).json.carriers.map((c: Json) => [
        c.name,
        c.fee,
      ]),
    );
  expect(await fees('Dhaka')).toEqual({ 'Home delivery': '60.00', 'Courier by weight': '280.00' });
  expect(await fees('Sylhet')).toEqual({
    'Home delivery': '120.00',
    'Courier by weight': '280.00',
  });
});

test('cash on delivery: confirmed within the limit, left to confirm above it; a method without cash refused', async () => {
  const cart = await newCart();
  await put(cart, ids['Rice 5 kg'], '2');
  await put(cart, ids['Mustard oil 1 L'], '1');
  expect(
    (await visit('POST', `${SHOP}/checkout`, cart, customer(ids['weight'], 'cod'))).status,
  ).toBe(422);
  const placed = await visit('POST', `${SHOP}/checkout`, cart, customer(ids['zone'], 'cod'));
  expect(placed.status, JSON.stringify(placed.json)).toBe(201);
  expect(placed.json).toMatchObject({ state: 'sale', total: '1260.00' });
  // Checked out: no longer a cart; the order is the token's to follow.
  expect((await visit('GET', `${SHOP}/cart`, cart)).status).toBe(404);
  const order = await visit('GET', `${SHOP}/order`, cart);
  expect(order.json).toMatchObject({ name: placed.json.order, state: 'sale', delivery: '60.00' });
  const [made] = (
    await call(
      'GET',
      `/api/v1/models/sale.order?filter=${encodeURIComponent(JSON.stringify({ name: placed.json.order }))}&fields=partner,shopNote,shopPayment`,
      'dina',
    )
  ).json.items as Json[];
  expect(made.shopPayment).toBe('cod');
  expect(made.shopNote).toContain('Deliver to: Rina Akter, 01700000000, House 12, Road 5, Dhaka');
  const partner = (
    await call('GET', `/api/v1/models/res.partner/${made.partner?.id ?? made.partner}`, 'dina')
  ).json;
  expect(partner).toMatchObject({ name: 'Rina Akter', email: 'rina@example.com', city: 'Dhaka' });

  // Above the limit (free delivery from 2 000): placed, left for the team to confirm.
  const big = await newCart();
  await put(big, ids['Rice 5 kg'], '10');
  const above = await visit(
    'POST',
    `${SHOP}/checkout`,
    big,
    customer(ids['zone'], 'cod', 'Sylhet'),
  );
  expect(above.json).toMatchObject({ state: 'draft', total: '5000.00' });
});

test('paid online: the test provider confirms; the order is confirmed, invoiced and paid once', async () => {
  const cart = await newCart();
  await put(cart, ids['Mustard oil 1 L'], '2');
  const providers = (await visit('GET', `${SHOP}/payments`)).json.providers;
  expect(providers.map((p: Json) => p.id)).toEqual([ids['provider']]);
  const started = await visit('POST', `${SHOP}/checkout`, cart, {
    ...customer(ids['zone'], String(ids['provider'])),
    returnUrl: 'https://shop.padma.example/thanks',
  });
  expect(started.status, JSON.stringify(started.json)).toBe(201);
  expect(started.json).toMatchObject({ state: 'draft', total: '460.00' });
  const { reference, redirectUrl } = started.json;
  expect((await host.server.app.inject({ method: 'GET', url: redirectUrl })).statusCode).toBe(200);
  const paid = await host.server.app.inject({
    method: 'POST',
    url: `${redirectUrl}?outcome=paid`,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: '',
  });
  expect(paid.statusCode).toBe(303);
  const back = await host.server.app.inject({
    method: 'GET',
    url: `/api/v1/payment/return/${reference}`,
  });
  expect(back.headers.location).toBe(`https://shop.padma.example/thanks?payment=${reference}`);
  const workers = webhookWorkers({
    shutro: host.server.shutro,
    registry: host.server.registry,
    auth: host.server.auth,
  });
  for (let round = 0; round < 2; round++) for (const w of workers) await w.drain();
  const order = await visit('GET', `${SHOP}/order`, cart);
  expect(order.json).toMatchObject({ state: 'sale', paymentState: 'done', total: '460.00' });
  const [made] = (
    await call(
      'GET',
      `/api/v1/models/sale.order?filter=${encodeURIComponent(JSON.stringify({ name: started.json.order }))}&fields=invoiceState`,
      'dina',
    )
  ).json.items as Json[];
  expect(made.invoiceState).toBe('invoiced');
  const [invoice] = (
    await call(
      'GET',
      `/api/v1/models/account.move?filter=${encodeURIComponent(JSON.stringify({ saleOrder: made.id }))}&fields=state,amountResidual`,
      'dina',
    )
  ).json.items as Json[];
  expect(invoice.state).toBe('posted');
  expect(invoice.amountResidual.amount ?? invoice.amountResidual).toBe('0.00');
}, 30_000);

test('a courier: the confirmed order’s shipment drafted once, booked, tracked to delivered with the cash collected; followed by its token', async () => {
  const worker = shipmentWorker({ shutro: host.server.shutro });
  await worker.drain(); // the orders placed before
  await call('PATCH', `/api/v1/models/delivery.carrier/${ids['zone']}`, 'dina', {
    courier: 'fake',
  });
  const cart = await newCart();
  await put(cart, ids['Rice 5 kg'], '1');
  const placed = await visit('POST', `${SHOP}/checkout`, cart, customer(ids['zone'], 'cod'));
  expect(placed.json.state).toBe('sale');
  expect(await worker.drain()).toBe(1);
  const S = '/api/v1/models/delivery.shipment';
  const q = encodeURIComponent(JSON.stringify({ 'order.name': placed.json.order }));
  const shipments = async () =>
    (
      await call(
        'GET',
        `${S}?filter=${q}&fields=name,state,cod,weight,recipient,city,trackingRef,codCollected`,
        'dina',
      )
    ).json.items as Json[];
  const [draft] = await shipments();
  expect(draft).toMatchObject({ state: 'draft', recipient: 'Rina Akter', city: 'Dhaka' });
  expect(Number(draft.cod)).toBe(560); // 500 and the 60 fee, paid on delivery
  expect(Number(draft.weight)).toBe(5);
  // Confirmed again (a replay): no second shipment.
  const [order] = (
    await call(
      'GET',
      `/api/v1/models/sale.order?filter=${encodeURIComponent(JSON.stringify({ name: placed.json.order }))}&fields=id`,
      'dina',
    )
  ).json.items as Json[];
  await host.server.shutro.bootstrap({ reason: 'test: replay', company }, (env) =>
    env.emit('sale.order.confirmed', { id: order.id }),
  );
  await worker.drain();
  expect(await shipments()).toHaveLength(1);

  expect((await call('POST', `${S}/${draft.id}/transitions/book`, 'dina')).status).toBe(200);
  const [booked] = await shipments();
  expect(booked.state).toBe('booked');
  expect(booked.trackingRef).toMatch(/^FAKE-/);
  testCourier.advance(booked.trackingRef, 'in_transit', 'At the Dhaka hub');
  testCourier.advance(booked.trackingRef, 'delivered', 'Delivered, cash collected');
  expect(
    (await call('POST', '/api/v1/shop/shipments/refresh', 'dina', { shipments: [draft.id] })).json
      .moved,
  ).toBe(1);
  const [done] = await shipments();
  expect(done).toMatchObject({ state: 'delivered', codCollected: true });
  const followed = (await visit('GET', `${SHOP}/order`, cart)).json;
  expect(followed.shipments[0].state).toBe('delivered');
  expect(followed.shipments[0].events.map((e: Json) => e.status)).toEqual([
    'booked',
    'in_transit',
    'delivered',
  ]);
  // Delivered: no longer cancellable.
  expect((await call('POST', `${S}/${draft.id}/transitions/cancel`, 'dina')).status).toBe(409);
}, 30_000);

test('Steadfast: booked with our reference, moved only by what it answers when its callback nudges; the parcel label (RFC 0041 item 11)', async () => {
  const worker = shipmentWorker({ shutro: host.server.shutro });
  await worker.drain();
  await call('PATCH', `/api/v1/models/delivery.carrier/${ids['zone']}`, 'dina', {
    courier: 'steadfast',
  });
  const cart = await newCart();
  await put(cart, ids['Rice 5 kg'], '1');
  const placed = await visit('POST', `${SHOP}/checkout`, cart, customer(ids['zone'], 'cod'));
  expect(placed.json.state).toBe('sale');
  await worker.drain();
  const S = '/api/v1/models/delivery.shipment';
  const q = encodeURIComponent(JSON.stringify({ 'order.name': placed.json.order }));
  const shipment = async () =>
    (
      (
        await call(
          'GET',
          `${S}?filter=${q}&fields=name,state,trackingRef,codCollected,courier`,
          'dina',
        )
      ).json.items as Json[]
    )[0];
  const draft = await shipment();
  expect(draft).toMatchObject({ state: 'draft', courier: 'steadfast' });
  expect((await call('POST', `${S}/${draft.id}/transitions/book`, 'dina')).status).toBe(200);
  const booked = await shipment();
  expect(booked.state).toBe('booked');
  expect(booked.trackingRef).toMatch(/^\d+$/);
  const create = steadfastApi.seen.filter((c) => c.path === '/create_order').at(-1);
  expect(create?.body).toMatchObject({ invoice: draft.name, cod_amount: '560.00' });

  // The company switches the callback on: its address and the token to paste in Steadfast's panel.
  const endpoint = await call('POST', '/api/v1/webhooks/endpoints', 'dina', {
    hook: 'website_sale.steadfast',
  });
  expect(endpoint.status, JSON.stringify(endpoint.json)).toBe(201);
  const workers = webhookWorkers({
    shutro: host.server.shutro,
    registry: host.server.registry,
    auth: host.server.auth,
  });
  const callback = (token: string, status: string) =>
    host.server.app.inject({
      method: 'POST',
      url: endpoint.json.path,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      payload: {
        consignment_id: Number(booked.trackingRef),
        invoice: draft.name,
        status,
        cod_amount: 560,
        updated_at: `2026-12-05 1${status.length}:00:00`,
      },
    });
  // A forged call is refused; a genuine one saying "delivered" while Steadfast says otherwise moves nothing.
  expect((await callback('guess', 'delivered')).statusCode).toBe(401);
  expect((await callback(endpoint.json.secret, 'delivered')).statusCode).toBe(202);
  for (let round = 0; round < 2; round++) for (const w of workers) await w.drain();
  expect((await shipment()).state).toBe('booked');
  // Steadfast delivers it: the next nudge moves it, with the cash collected and Steadfast's word on the timeline.
  steadfastApi.setStatus(draft.name, 'delivered');
  expect((await callback(endpoint.json.secret, 'delivered_now')).statusCode).toBe(202);
  for (let round = 0; round < 2; round++) for (const w of workers) await w.drain();
  expect(await shipment()).toMatchObject({ state: 'delivered', codCollected: true });
  await call('POST', '/api/v1/shop/shipments/refresh', 'dina', { shipments: [draft.id] });
  const events = (
    await call(
      'GET',
      `/api/v1/models/delivery.shipment.event?filter=${encodeURIComponent(JSON.stringify({ shipment: draft.id }))}&fields=status,note`,
      'dina',
    )
  ).json.items as Json[];
  // Asked again with nothing new: no second "delivered".
  expect(events.filter((e) => e.note === 'Steadfast: delivered')).toHaveLength(1);
  // Cancelling through Steadfast is refused in words (a draft would be, once booked).
  expect((await call('POST', `${S}/${draft.id}/transitions/cancel`, 'dina')).status).toBe(409);

  // The parcel label: 100 × 150 mm, the consignment as a barcode, the cash to collect.
  const templates = (await call('GET', '/api/v1/models/delivery.shipment/documents', 'dina')).json
    .templates as Json[];
  const label = templates.find((t) => t.name === 'Shipping label');
  const html = await host.server.app.inject({
    method: 'POST',
    url: `/api/v1/models/delivery.shipment/documents/${label?.id}?format=html`,
    headers: { authorization: `Bearer ${tokens.get('dina')}` },
    payload: { ids: [draft.id] },
  });
  expect(html.statusCode, html.body.slice(0, 200)).toBe(200);
  expect(html.body).toContain('size: 100mm 150mm');
  expect(html.body).toContain('Cash to collect: 560');
  expect(html.body).toContain('Rina Akter');
  expect(html.body).toMatch(/class="qr barcode"/);
}, 30_000);

test('RedX: its areas loaded by a Sales manager, proposed from the address, required to book; its callback a nudge (RFC 0041 item 11)', async () => {
  const worker = shipmentWorker({ shutro: host.server.shutro });
  await worker.drain();
  const LOAD = '/api/v1/shop/couriers/redx/areas/load';
  // A Sales user may not load them; a manager does, and loading again changes nothing.
  expect((await call('POST', LOAD, 'sam')).status).toBe(403);
  expect((await call('POST', '/api/v1/shop/couriers/nowhere/areas/load', 'dina')).status).toBe(404);
  const loaded = await call('POST', LOAD, 'dina');
  expect(loaded.status, JSON.stringify(loaded.json)).toBe(200);
  expect(loaded.json).toMatchObject({ added: 3, updated: 0, archived: 0 });
  expect((await call('POST', LOAD, 'dina')).json).toMatchObject({
    added: 0,
    updated: 0,
    archived: 0,
  });
  const A = '/api/v1/models/delivery.courier.area';
  const areas = (
    await call(
      'GET',
      `${A}?filter=${encodeURIComponent(JSON.stringify({ courier: 'redx' }))}&fields=name,code,city`,
      'dina',
    )
  ).json.items as Json[];
  const area = (name: string) => areas.find((a) => a.name === name)?.id as number;
  expect(areas.map((a) => a.name).sort()).toEqual(['Agrabad', 'Dhanmondi', 'Mirpur 10']);
  // A Sales user reads them (to choose one on a shipment) but may not change them.
  expect((await call('PATCH', `${A}/${area('Agrabad')}`, 'sam', { name: 'X' })).status).toBe(403);

  await call('PATCH', `/api/v1/models/delivery.carrier/${ids['zone']}`, 'dina', {
    courier: 'redx',
  });
  const S = '/api/v1/models/delivery.shipment';
  const order = async (name: string, street: string) => {
    const cart = await newCart();
    await put(cart, ids['Rice 5 kg'], '1');
    const placed = await visit('POST', `${SHOP}/checkout`, cart, {
      ...customer(ids['zone'], 'cod'),
      name,
      email: `${name.toLowerCase()}@example.com`,
      street,
    });
    expect(placed.json.state, JSON.stringify(placed.json)).toBe('sale');
    await worker.drain();
    const q = encodeURIComponent(JSON.stringify({ 'order.name': placed.json.order }));
    return (
      (await call('GET', `${S}?filter=${q}&fields=name,state,trackingRef,area,courier`, 'dina'))
        .json.items as Json[]
    )[0];
  };
  // The address names the zone: proposed; the longest name wins.
  const named = await order('Karim', 'House 3, Road 2, Mirpur 10');
  expect(named).toMatchObject({ courier: 'redx', state: 'draft' });
  expect(named.area?.id ?? named.area).toBe(area('Mirpur 10'));
  // It does not: nothing proposed, and booking is refused until an area is chosen.
  const unnamed = await order('Laila', 'House 12, Road 5');
  expect(unnamed.area).toBeFalsy();
  const refused = await call('POST', `${S}/${unnamed.id}/transitions/book`, 'dina');
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(refused.json)).toMatch(/choose this parcel’s area/);
  await call('PATCH', `${S}/${unnamed.id}`, 'dina', { area: area('Dhanmondi') });
  expect((await call('POST', `${S}/${unnamed.id}/transitions/book`, 'dina')).status).toBe(200);
  const sent = redxApi.seen.filter((c) => c.path.endsWith('/parcel')).at(-1);
  expect(sent?.body).toMatchObject({ delivery_area_id: 1, delivery_area: 'Dhanmondi' });
  const booked = (await call('GET', `${S}/${unnamed.id}?fields=trackingRef,state`, 'dina'))
    .json as Json;
  expect(booked.state).toBe('booked');

  // RedX's callback carries the endpoint's secret in its address; a call without it is refused.
  const endpoint = await call('POST', '/api/v1/webhooks/endpoints', 'dina', {
    hook: 'website_sale.redx',
  });
  expect(endpoint.status, JSON.stringify(endpoint.json)).toBe(201);
  const workers = webhookWorkers({
    shutro: host.server.shutro,
    registry: host.server.registry,
    auth: host.server.auth,
  });
  const callback = (token: string, status: string) =>
    host.server.app.inject({
      method: 'POST',
      url: `${endpoint.json.path}?token=${encodeURIComponent(token)}`,
      headers: { 'content-type': 'application/json' },
      payload: {
        tracking_number: booked.trackingRef,
        invoice_number: unnamed.name,
        status,
        timestamp: `2026-12-06T1${status.length}:00:00Z`,
      },
    });
  expect((await callback('guess', 'delivered')).statusCode).toBe(401);
  redxApi.setStatus(booked.trackingRef, 'delivered');
  expect((await callback(endpoint.json.secret, 'delivered')).statusCode).toBe(202);
  for (let round = 0; round < 2; round++) for (const w of workers) await w.drain();
  expect(
    (await call('GET', `${S}/${unnamed.id}?fields=state,codCollected`, 'dina')).json as Json,
  ).toMatchObject({ state: 'delivered', codCollected: true });

  // RedX no longer names an area: archived, never deleted.
  redxApi.dropArea('7');
  expect((await call('POST', LOAD, 'dina')).json).toMatchObject({ added: 0, archived: 1 });
  await call('PATCH', `/api/v1/models/delivery.carrier/${ids['zone']}`, 'dina', {
    courier: 'steadfast',
  });
}, 30_000);

test('coupons: a percentage off each line, an amount off, free delivery; minimums, use limits, once per customer', async () => {
  const C = '/api/v1/models/shop.coupon';
  for (const coupon of [
    { code: 'EID10', kind: 'percent', value: '10', minimum: '500' },
    { code: 'FLAT50', kind: 'amount', value: '50' },
    { code: 'FREESHIP', kind: 'free_delivery', maxUses: 1 },
    { code: 'ONCE', kind: 'amount', value: '20', oncePerCustomer: true },
    { code: 'OLD', kind: 'percent', value: '5', validTo: '2020-01-31' },
  ])
    expect((await call('POST', C, 'dina', coupon)).status).toBe(201);
  expect((await call('POST', C, 'dina', { code: 'lower', kind: 'percent' })).status).toBe(422);
  const coupon = (cart: string, code: string) =>
    visit('PUT', `${SHOP}/cart/coupon`, cart, { code });

  const cart = await newCart();
  await put(cart, ids['Rice 5 kg'], '2');
  const off = await coupon(cart, 'eid10');
  expect(off.status, JSON.stringify(off.json)).toBe(200);
  expect(off.json).toMatchObject({ coupon: 'EID10', discount: '100.00', total: '900.00' });
  // Below its minimum, the coupon comes off.
  await put(cart, ids['Rice 5 kg'], '0');
  const small = await put(cart, ids['Mustard oil 1 L'], '1');
  expect(small.json).toMatchObject({ coupon: null, total: '200.00' });
  expect(JSON.stringify((await coupon(cart, 'EID10')).json)).toContain('500.00 or more');
  expect((await coupon(cart, 'FLAT50')).json).toMatchObject({ discount: '50.00', total: '150.00' });
  expect(JSON.stringify((await coupon(cart, 'OLD')).json)).toContain('ended on 2020-01-31');
  expect((await coupon(cart, 'NOPE')).status).toBe(422);

  // Free delivery, used once.
  expect((await coupon(cart, 'FREESHIP')).status).toBe(200);
  await visit('GET', `${SHOP}/carriers?city=Dhaka`, cart);
  const placed = await visit('POST', `${SHOP}/checkout`, cart, customer(ids['zone'], 'cod'));
  expect(placed.json).toMatchObject({ total: '200.00' });
  const next = await newCart();
  await put(next, ids['Mustard oil 1 L'], '1');
  expect(JSON.stringify((await coupon(next, 'FREESHIP')).json)).toContain('used up');

  // Once per customer: the same email twice.
  for (const [i, expected] of [
    [0, 201],
    [1, 422],
  ] as const) {
    const c = await newCart();
    await put(c, ids['Mustard oil 1 L'], '1');
    expect((await coupon(c, 'ONCE')).status).toBe(200);
    const out = await visit('POST', `${SHOP}/checkout`, c, customer(ids['zone'], 'cod'));
    expect(out.status, `${i} ${JSON.stringify(out.json)}`).toBe(expected);
  }
}, 30_000);

test('a cart left with an email: one reminder with a code that restores it, once; the old token stops', async () => {
  await call('PATCH', `/api/v1/models/website.site/${ids['site']}`, 'dina', {
    domain: 'shop.bazar.example',
    abandonedHours: 1,
  });
  const cart = await newCart();
  await put(cart, ids['Rice 5 kg'], '1');
  expect((await visit('PUT', `${SHOP}/cart/contact`, cart, { email: 'not-an-email' })).status).toBe(
    422,
  );
  expect(
    (await visit('PUT', `${SHOP}/cart/contact`, cart, { email: 'lina@example.com' })).status,
  ).toBe(200);
  const remind = () =>
    host.server.shutro.bootstrap({ reason: 'test: reminders', company }, (env) =>
      (
        env as never as {
          asSuperuser: (o: unknown, f: (su: never) => Promise<number>) => Promise<number>;
        }
      ).asSuperuser({ reason: 'test' }, (su) =>
        remindAbandoned(su, new Date(Date.now() + 2 * 3_600_000)),
      ),
    );
  expect(await remind()).toBe(1);
  expect(await remind()).toBe(0); // once
  const mail = mailer.sent.find((m) => m.to === 'lina@example.com');
  expect(mail?.text).toContain('1 × Rice 5 kg');
  const code = new URL(
    /https:\/\/shop\.bazar\.example\/cart\/recover\?code=[^\s)]+/.exec(mail?.text ?? '')?.[0] ??
      'https://x',
  ).searchParams.get('code');
  const back = await visit('POST', `${SHOP}/cart/recover`, undefined, { code });
  expect(back.status, JSON.stringify(back.json)).toBe(200);
  expect((await visit('GET', `${SHOP}/cart`, back.json.token)).json.lines[0].name).toBe(
    'Rice 5 kg',
  );
  expect((await visit('GET', `${SHOP}/cart`, cart)).status).toBe(404);
  expect((await visit('POST', `${SHOP}/cart/recover`, undefined, { code })).status).toBe(404);
});

test('search engines: the sitemap with the shop’s products only, a product’s search title; pictures only of products on the shop', async () => {
  const res = await host.server.app.inject({ method: 'GET', url: `${SHOP}/sitemap.xml` });
  expect(res.statusCode).toBe(200);
  expect(res.headers['content-type']).toContain('application/xml');
  expect(res.body).toContain(`<loc>https://shop.bazar.example/shop/p/${ids['Rice 5 kg']}</loc>`);
  expect(res.body).not.toContain(`/shop/p/${ids['Warehouse pallet']}<`);
  const rice = await visit('GET', `${SHOP}/products/${ids['Rice 5 kg']}`);
  expect(rice.json.seo).toEqual({ title: 'Rice 5 kg', description: 'Fine aromatic rice.' });
  expect((await visit('GET', `${SHOP}/products/${ids['Rice 5 kg']}/image`)).status).toBe(404);
  expect((await visit('GET', `${SHOP}/products/${ids['Warehouse pallet']}/image`)).status).toBe(
    404,
  );
});

test('the demo data loads', async () => {
  const auth = host.server.auth;
  if (auth === undefined) throw new Error('base is installed');
  const summary = await installDemo({
    shutro: host.server.shutro,
    auth,
    driver,
    modules: host.server.registry.loaded.modules,
    company,
  });
  expect(JSON.stringify(summary)).toContain('Shop');
});

test('variants on the Shop (RFC 0030 step 5): the cards name the family, the page offers the choosers and the published variants', async () => {
  const size = (
    await call('POST', '/api/v1/models/product.attribute', 'dina', {
      name: 'Size',
      display: 'size',
      values: { create: [{ name: 'S' }, { name: 'L', extraPrice: '50' }] },
    })
  ).json;
  const sizes = (
    await call(
      'GET',
      `/api/v1/models/product.attribute.value?filter=${encodeURIComponent(JSON.stringify({ attribute: size.id }))}&fields=name&order=id+asc`,
      'dina',
    )
  ).json.items as Json[];
  const template = await call('POST', '/api/v1/models/product.template', 'dina', {
    name: 'Lungi',
    category: ids['grocery'],
    listPrice: '400',
    lines: { create: [{ attribute: size.id, values: { set: sizes.map((v) => v.id) } }] },
  });
  expect(template.status, JSON.stringify(template.json)).toBe(201);
  expect(
    (
      await call(
        'POST',
        `/api/v1/models/product.template/${template.json.id}/transitions/generate`,
        'dina',
      )
    ).status,
  ).toBe(200);
  const variants = (
    await call(
      'GET',
      `/api/v1/models/product.product?filter=${encodeURIComponent(JSON.stringify({ template: template.json.id }))}&fields=name,listPrice&order=id+asc`,
      'dina',
    )
  ).json.items as Json[];
  expect(variants.map((v) => v.name)).toEqual(['Lungi (S)', 'Lungi (L)']);
  // Only the small one is on the shop: the page of it offers the choosers with one variant to pick.
  expect(
    (
      await call('PATCH', `/api/v1/models/product.product/${variants[0].id}`, 'dina', {
        published: true,
      })
    ).status,
  ).toBe(200);
  const cards = (await visit('GET', `${SHOP}/products?q=lungi`)).json.products as Json[];
  expect(cards.map((c) => [c.name, c.template?.name, c.values])).toEqual([
    ['Lungi (S)', 'Lungi', ['S']],
  ]);
  const page = (await visit('GET', `${SHOP}/products/${variants[0].id}`)).json;
  expect(page.choosers.name).toBe('Lungi');
  expect(
    page.choosers.attributes.map((a: Json) => [
      a.name,
      a.display,
      a.values.map((v: Json) => [v.name, v.extraPrice]),
    ]),
  ).toEqual([
    [
      'Size',
      'size',
      [
        ['S', '0.00'],
        ['L', '50.00'],
      ],
    ],
  ]);
  expect(page.choosers.variants.map((v: Json) => [v.id, v.price])).toEqual([
    [variants[0].id, '400.00'],
  ]);
  expect((await visit('GET', `${SHOP}/products/${ids['Rice 5 kg']}`)).json.choosers).toBeNull();
});
