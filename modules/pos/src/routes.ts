/**
 * Counter's routes (RFC 0021): what the register needs in few calls — the shop's catalogue, the cashier's open
 * session, a sale posted whole (lines and payments, accepted once by its client id, paid at once), a session
 * closed with its count.
 *
 * - `GET  /api/v1/counter/shops`                  the shops the cashier may sell in, with their payment methods
 * - `GET  /api/v1/counter/catalogue?shop=&since=`  products for the register: price, taxes, barcode, picture;
 *                                                    with `since`, only what changed (RFC 0040 §8)
 * - `GET  /api/v1/counter/session?shop=`           the cashier's open session at the shop, or null
 * - `POST /api/v1/counter/sessions`                `{ shop, openingCash }`: a session opened
 * - `POST /api/v1/counter/orders`                  a sale: `{ session, clientId, partner?, lines, payments, note? }`
 * - `POST /api/v1/counter/sessions/:id/close`      `{ closingCash, differenceReason? }`: the count, then closed
 * - `GET  /api/v1/counter/held?shop=`              the shop's held sales (RFC 0040 §6)
 * - `POST /api/v1/counter/held`                    `{ session, label, partner?, lines, total }`: a sale held
 * - `POST /api/v1/counter/held/:id/recall`         the held sale's lines, and it is gone: served once
 * - `POST /api/v1/counter/held/:id/void`           `{ session, reason, approval? }`: gone, with a manager's approval
 * - `GET  /api/v1/counter/sessions/:id/display`    what the customer display shows (RFC 0040 §5)
 * - `PUT  /api/v1/counter/sessions/:id/display`    `{ shows }`: written by the register as the sale changes
 * - `GET  /api/v1/counter/pin`, `PUT …/pin`        whether one's manager PIN is set; `{ pin }` sets it (RFC 0040 §6)
 * - `POST /api/v1/counter/approvals`               `{ session, pin, action, reason }`: a manager allows, once
 * - `POST /api/v1/counter/sessions/:id/cash`       `{ kind, amount, reason, approval? }`: cash in or out
 * - `GET  /api/v1/counter/sessions/:id/report`     the X report while open, the Z report once closed (§7)
 * - `GET  /api/v1/counter/orders/:id/receipt-lines` the receipt as text for the roll (the device bridge)
 */
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { type Mailer, mailerFromEnv } from '@kosh/mail';
import { type Messenger, messengerFromEnv } from '@kosh/notify';
import { groupsOf } from '@kosh/permissions';
import { priceFor, pricesFor } from '@kosh/product';
import { documentFields, qrSvg, renderDocument } from '@kosh/reporting';
import { HttpProblem, type ModuleContext, publicApiModels } from '@kosh/server';
import { type Id, orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import type { SaleExtras } from './module.js';
import { receiptLines } from './receipt-lines.js';

const idOf = (value: unknown, what: string): number => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new HttpProblem(400, 'invalid-id', 'Invalid id', `${what} is a positive integer.`);
  return id;
};
const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const derive = promisify(scrypt) as (pin: string, salt: Buffer, length: number) => Promise<Buffer>;
/** A manager's PIN as kept: `scrypt:<salt>:<key>`, hex. */
export async function hashPin(pin: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt:${salt.toString('hex')}:${(await derive(pin, salt, 32)).toString('hex')}`;
}
async function pinMatches(pin: string, kept: string): Promise<boolean> {
  const [kind, salt, key] = kept.split(':');
  if (kind !== 'scrypt' || salt === undefined || key === undefined) return false;
  const expected = Buffer.from(key, 'hex');
  const got = await derive(pin, Buffer.from(salt, 'hex'), expected.length);
  return got.length === expected.length && timingSafeEqual(got, expected);
}
/** 4 to 6 digits, not all the same and not a run (1234, 9876): a PIN guessed first is no PIN. */
export function pinRefused(pin: string): string | null {
  if (!/^\d{4,6}$/.test(pin)) return 'A PIN is 4 to 6 digits.';
  const steps = new Set([...pin].slice(1).map((d, i) => Number(d) - Number(pin[i])));
  if (steps.size === 1 && [0, 1, -1].includes([...steps][0] ?? 2))
    return 'Choose a PIN that is not one digit repeated or a run like 1234.';
  return null;
}
/** Wrong PINs in a row that pause a register's PIN, and for how long (RFC 0040 §6). */
const PIN_TRIES = 3;
const PIN_PAUSE_MS = 60_000;
/** How long an approval waits to be used. */
const APPROVAL_MS = 15 * 60_000;

export interface SaleInput {
  readonly session: number;
  readonly clientId?: string;
  readonly partner?: number | null;
  readonly note?: string;
  /** What the cashier asked another app to take off, by the keys its fields have (`saleExtras`). */
  readonly extras?: Readonly<Record<string, unknown>>;
  /** What the sale pays for, for the app it came from (`fromOrigin`): a Restaurant tab's lines. */
  readonly origin?: Readonly<Record<string, unknown>>;
  readonly lines: readonly {
    readonly product: number;
    readonly quantity: string;
    readonly priceUnit?: string;
    readonly discount?: string;
    /** A manager's approval of the price or the discount (`POST /counter/approvals`), when the cashier needs one. */
    readonly approval?: number;
    /** Why the price or the discount, when the person ringing it up may change it themselves. */
    readonly reason?: string;
  }[];
  readonly payments: readonly {
    readonly method: number;
    readonly amount: string;
    readonly reference?: string;
  }[];
}

/** A quote is worked out like a sale and then undone: this carries it out of the transaction that is rolled back. */
class Quoted extends Error {
  readonly value: unknown;
  constructor(value: unknown) {
    super('quoted');
    this.value = value;
  }
}

export interface CounterOptions {
  /** Who sends receipts by email; default: SMTP from the environment (`SMTP_URL`), none without it. */
  readonly mailer?: Mailer | undefined;
  /** Who sends receipts by text; default: the messenger from the environment, none without it. */
  readonly messenger?: Messenger | undefined;
}

/**
 * A customer's own price list (RFC 0028 §3.1) — Sales' field, so read only when Sales is installed —, as the
 * caller; none otherwise. The sale and the till's catalogue both ask here, so the till shows what is charged.
 */
async function ownList(env: Env, customer: number | null): Promise<number | null> {
  if (customer === null) return null;
  try {
    const partners = env.model('res.partner' as never) as unknown as {
      browse(ids: number[]): {
        load(keys: string[]): Promise<{ read(keys: string[]): Record<string, unknown>[] }>;
      };
    };
    const [row] = (await partners.browse([customer]).load(['pricelist'])).read(['pricelist']);
    return typeof row?.['pricelist'] === 'number' ? (row['pricelist'] as number) : null;
  } catch {
    return null; // Sales is not installed: no customer lists
  }
}

export function registerCounterRoutes(context: ModuleContext, options: CounterOptions = {}): void {
  const { app } = context;
  const mailer = 'mailer' in options ? options.mailer : mailerFromEnv();
  const messenger = 'messenger' in options ? options.messenger : messengerFromEnv();
  const models = publicApiModels(context.registry);
  const fields = documentFields(models);

  /** The receipt template of a sale: its shop's (`pos.shop.receiptTemplate()`), as the cashier may read it. */
  const receiptTemplateOf = async (env: Env, id: number) => {
    const [order] = await env
      .model('pos.order')
      .browse([id as never])
      .load({ session: ['shop'] });
    const shop = order?.session?.shop?.id as number | undefined;
    const keys =
      shop === undefined
        ? new Map<number, string>()
        : await (
            env.model('pos.shop').browse([shop as never]) as unknown as {
              receiptTemplate(): Promise<Map<number, string>>;
            }
          ).receiptTemplate();
    const key = (shop === undefined ? undefined : keys.get(shop)) ?? 'pos.receipt';
    const find = async (k: string) =>
      (
        await (await env.model('report.template').search({ where: { key: k }, limit: 1 })).load([])
      ).read(['id', 'name', 'layout', 'scope'])[0];
    const template = (await find(key)) ?? (await find('pos.receipt'));
    if (template === undefined)
      throw new HttpProblem(
        409,
        'no-template',
        'No receipt template',
        'Run the apps\u2019 defaults.',
      );
    return template;
  };

  // `GET /api/v1/counter/orders/:id/receipt-template`: the template its receipt prints with (the shop decides).
  app.get('/api/v1/counter/orders/:id/receipt-template', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    return request.env(async (raw) => {
      const template = await receiptTemplateOf(raw as unknown as Env, id);
      return { id: template['id'], name: template['name'] };
    });
  });

  // `GET /api/v1/counter/orders/:id/receipt-lines?width=42` (RFC 0041 item 10, part 3b): the receipt as lines of
  // text for the till's roll, printed through the device bridge, and whether cash was paid (the drawer opens with
  // it). A shop whose receipt is a template of its own (a Mushak 6.3 receipt) prints that template instead: 409.
  app.get('/api/v1/counter/orders/:id/receipt-lines', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    const width = Number((request.query as { width?: unknown }).width ?? 42);
    if (!Number.isInteger(width) || width < 32 || width > 64)
      throw new HttpProblem(400, 'invalid-input', 'Roll width', 'width: 32 to 64 characters.');
    return request.env(async (raw) => {
      const env = raw as unknown as Env;
      const template = await receiptTemplateOf(env, id);
      const [o] = await env
        .model('pos.order')
        .browse([id as never])
        .load({
          lines: true,
          payments: { method: ['name'] },
          session: { shop: ['name', 'receiptFooter'] },
        });
      if (o === undefined)
        throw new HttpProblem(404, 'missing-record', 'Not found', 'No such sale.');
      const [own] = await (
        await env.model('report.template').search({ where: { key: 'pos.receipt' }, limit: 1 })
      ).load([]);
      if (own === undefined || template['id'] !== own.id)
        throw new HttpProblem(
          409,
          'receipt-template',
          'The receipt prints from its template',
          'This shop prints its own receipt (such as a Mushak 6.3 receipt): it goes to the browser’s printer.',
        );
      const date = new Intl.DateTimeFormat('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
        ...(env.tz === undefined ? {} : { timeZone: env.tz }),
      }).format(o.date);
      const payments = [...o.payments];
      return {
        lines: receiptLines(
          {
            shop: o.session?.shop?.name ?? '',
            name: o.name,
            date,
            refund: o.refundOf !== null && o.refundOf !== undefined,
            lines: [...o.lines].map((l) => ({
              name: l.name,
              quantity: l.quantity.toString(),
              priceUnit: l.priceUnit.toFixed(2),
              subtotal: (l.subtotal ?? orm.toDecimal(0)).toFixed(2),
            })),
            total: (o.total ?? orm.toDecimal(0)).toFixed(2),
            tax: (o.amountTax ?? orm.toDecimal(0)).toFixed(2),
            payments: payments.map((p) => ({ method: p.method.name, amount: p.amount.toFixed(2) })),
            change: (o.change ?? orm.toDecimal(0)).toFixed(2),
            footer: o.session?.shop?.receiptFooter ?? null,
          },
          width,
        ),
        cash: payments.some((p) => p.kind === 'cash' && !p.amount.isZero()),
      };
    });
  });

  // `POST /api/v1/counter/orders/:id/receipt` `{ email?, phone? }`: the receipt sent — the document by email,
  // a summary by text; what was sent is said back.
  app.post('/api/v1/counter/orders/:id/receipt', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    const body = (request.body ?? {}) as { email?: unknown; phone?: unknown };
    const email = text(body.email);
    const phone = text(body.phone);
    if (email === '' && phone === '')
      throw new HttpProblem(
        422,
        'no-address',
        'Nowhere to send',
        'Give an email address or a phone number.',
      );
    const model = models.get('pos.order');
    if (model === undefined)
      throw new HttpProblem(404, 'unknown-model', 'Unknown model', 'pos.order');
    return request.env(async (raw) => {
      const env = raw as unknown as Env;
      const order = await orderOut(env, id as Id<'pos.order'>);
      const sent: string[] = [];
      if (email !== '') {
        if (mailer === undefined)
          throw new HttpProblem(
            409,
            'no-mailer',
            'No email set up',
            'Set SMTP_URL to send receipts by email.',
          );
        const template = await receiptTemplateOf(env, id);
        const rendered = await renderDocument(
          env as never,
          model,
          template as never,
          fields,
          { ids: [id] },
          'html',
        );
        await mailer.send({
          to: email,
          subject: `Receipt ${String(order['name'])}`,
          text: receiptText(order),
          html: rendered.content.toString('utf8'),
        });
        sent.push('email');
      }
      if (phone !== '') {
        if (messenger === undefined)
          throw new HttpProblem(
            409,
            'no-messenger',
            'No text messaging set up',
            'Set up Twilio to send receipts by text.',
          );
        await messenger.send({ channel: 'sms', to: phone, text: receiptText(order) });
        sent.push('sms');
      }
      return { sent };
    });
  });

  app.get('/api/v1/counter/shops', async (request) =>
    request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const shops = await (await env.model('pos.shop').search({})).load({
          methods: true,
          pricelist: true,
          quickKeys: true,
        });
        const through = new Set(
          shops.length === 0
            ? []
            : await env.asSuperuser({ reason: 'payment methods of the counter' }, (su) =>
                su.model('pos.shop').browse(shops.ids).providerMethods(),
              ),
        );
        const ways =
          through.size === 0
            ? new Map<number, string>()
            : await env.asSuperuser({ reason: 'payment methods of the counter' }, (su) =>
                su.model('pos.shop').browse(shops.ids).paymentWays(),
              );
        return {
          shops: shops.map((s) => ({
            id: s.id,
            name: s.name,
            pricesIncludeTax: s.pricesIncludeTax,
            receiptFooter: s.receiptFooter,
            pricelist: (s.pricelist?.id as number | undefined) ?? null,
            quickKeys: [...s.quickKeys].map((p) => p.id as number),
            cashNotes: (s.cashNotes ?? '')
              .split(',')
              .map((n) => n.trim())
              .filter((n) => n !== ''),
            receiptPrinting: s.receiptPrinting,
            cashierDiscount: s.cashierDiscount?.toString() ?? '0',
            scale: {
              weightPrefix: s.weightPrefix ?? '',
              pricePrefix: s.pricePrefix ?? '',
              itemDigits: s.scaleItemDigits ?? 5,
            },
            methods: [...s.methods].map((m) => ({
              id: m.id,
              name: m.name,
              kind: m.kind,
              // Paid on the provider's page, opened by the customer: the cashier does not type it in.
              provider: through.has(m.id as number),
              // How: a code to scan (`qr`), a request sent to their phone, or a card terminal.
              ...(through.has(m.id as number) ? { way: ways.get(m.id as number) ?? 'qr' } : {}),
            })),
          })),
        };
      },
      { write: true },
    ),
  );

  // `POST /api/v1/counter/payments` `{ session, method, amount, phone? }`: asks the method's provider for a
  // payment — the reference to follow it by and, by the method's way, the page the customer pays on as a link
  // and a QR code to scan, or nothing more: the request went to their `phone`, or to the card terminal.
  // `GET /api/v1/counter/payments/:reference?session=`: where it stands. Both in the cashier's own open session.
  const openSession = async (env: Env, session: number) => {
    const [current] = await env
      .model('pos.session')
      .search({ where: { id: session as Id<'pos.session'> }, limit: 1 })
      .then((found) => found.load({ shop: { methods: true } }));
    if (current === undefined)
      throw new HttpProblem(404, 'missing-record', 'Not found', 'No such session.');
    if (current.state !== 'open')
      throw new HttpProblem(409, 'session-closed', 'Session closed', 'The session is closed.');
    return current;
  };
  app.post('/api/v1/counter/payments', async (request, reply) => {
    const body = (request.body ?? {}) as {
      session?: unknown;
      method?: unknown;
      amount?: unknown;
      phone?: unknown;
    };
    // Digits, with a leading + when international; what else was typed (spaces, dashes) is dropped.
    const phone = text(body.phone).replace(/[^\d+]/g, '');
    const session = idOf(body.session, 'session');
    const method = idOf(body.method, 'method');
    const amount = text(body.amount);
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0)
      throw new HttpProblem(422, 'invalid-amount', 'Another look', 'The amount to ask for.');
    const asked = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const current = await openSession(env, session);
        if (![...current.shop.methods].some((m) => m.id === method))
          throw new HttpProblem(422, 'invalid-method', 'Another look', 'A method of this shop.');
        return env.asSuperuser({ reason: 'a payment asked for at the counter' }, async (su) => {
          const shop = su.model('pos.shop').browse([current.shop.id]);
          const way = (await shop.paymentWays()).get(method) ?? 'qr';
          if (way === 'phone' && !/^\+?\d{8,15}$/.test(phone))
            throw new HttpProblem(
              422,
              'phone-missing',
              'Whose phone',
              'The customer’s phone number: the request to pay is sent to it.',
            );
          return shop.requestPayment({
            session,
            method,
            amount,
            ...(way === 'phone' ? { phone } : {}),
          });
        });
      },
      { write: true },
    );
    if (asked === null)
      throw new HttpProblem(
        409,
        'no-provider',
        'No provider',
        'This method is not paid through a payment provider.',
      );
    const way = asked.way ?? 'qr';
    return reply.status(201).send({
      reference: asked.reference,
      way,
      url: asked.url,
      // What the customer scans: drawn here, so the till shows a picture and nothing of the address is run.
      // Nothing to scan when the request went to their phone or to the card terminal.
      qr:
        asked.url === ''
          ? null
          : `data:image/svg+xml;base64,${Buffer.from(qrSvg(asked.url)).toString('base64')}`,
    });
  });
  app.get('/api/v1/counter/payments/:reference', async (request) => {
    const reference = text((request.params as { reference?: unknown }).reference).slice(0, 80);
    const session = idOf((request.query as { session?: unknown }).session, 'session');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const [current] = await env
          .model('pos.session')
          .search({ where: { id: session as Id<'pos.session'> }, limit: 1 })
          .then((found) => found.load({ shop: true }));
        if (current === undefined)
          throw new HttpProblem(404, 'missing-record', 'Not found', 'No such session.');
        const state = await env.asSuperuser({ reason: 'a counter payment followed' }, (su) =>
          su.model('pos.shop').browse([current.shop.id]).paymentState(session, reference),
        );
        if (state === null)
          throw new HttpProblem(404, 'missing-record', 'Not found', 'No such payment here.');
        return state;
      },
      { write: true },
    );
  });

  // `GET /api/v1/counter/catalogue?shop=&partner=`: the products on sale, at the shop's prices (its price list)
  // — or, for a named customer with a list of their own, at theirs: what the sale will charge.
  app.get('/api/v1/counter/catalogue', async (request) =>
    request.env(async (raw) => {
      const env = raw as unknown as Env;
      const query = (request.query ?? {}) as { shop?: unknown; partner?: unknown; since?: unknown };
      const shopId = Number(query.shop);
      const [shop] =
        Number.isSafeInteger(shopId) && shopId > 0
          ? await env
              .model('pos.shop')
              .browse([shopId as Id<'pos.shop'>])
              .load({ pricelist: true })
          : [];
      const partner = Number(query.partner);
      const own = Number.isSafeInteger(partner) && partner > 0 ? await ownList(env, partner) : null;
      const list = own ?? (shop?.pricelist?.id as number | undefined) ?? null;
      const today = env.today();
      // Taken before reading: a change made while this runs comes again with the next `since`. The database's clock,
      // the one `updatedAt` is written by: the server's own may run ahead of it, and a product saved just after would
      // then be older than the version and never come.
      const version = env.now().toISOString();
      // `since`: only what changed after it — products saved since (and those no longer on sale, by id). The whole
      // catalogue instead when a customer's own prices are asked for, when it is older than a day, or when the
      // shop's price list, a tax or a category changed since.
      const sinceText = typeof query.since === 'string' ? query.since : '';
      const since = sinceText === '' ? null : new Date(sinceText);
      let full =
        since === null ||
        Number.isNaN(since.getTime()) ||
        own !== null ||
        env.now().getTime() - since.getTime() > 86_400_000;
      // A tax's rate or a category's name changed: every product that has it shows it, so all of them come again.
      if (!full && since !== null)
        for (const model of ['account.tax', 'product.category'] as const)
          if (
            !full &&
            (
              await env
                .withFlags({ activeTest: false })
                .model(model as never)
                .search({ where: { updatedAt: { gt: since } } as never, limit: 1 })
            ).length > 0
          )
            full = true;
      if (!full && list !== null && since !== null) {
        const changed = await env
          .model('product.pricelist.rule')
          .search({ where: { pricelist: list, updatedAt: { gt: since } } as never, limit: 1 });
        const listChanged = await env
          .withFlags({ activeTest: false })
          .model('product.pricelist')
          .search({ where: { id: list, updatedAt: { gt: since } } as never, limit: 1 });
        full = changed.length > 0 || listChanged.length > 0;
      }
      const removed: number[] = [];
      if (!full && since !== null)
        for (const p of await env
          .withFlags({ activeTest: false })
          .model('product.product')
          .search({
            where: {
              updatedAt: { gt: since },
              or: [{ active: false }, { saleOk: false }],
            } as never,
          }))
          removed.push(p.id as number);
      const products = await (
        await env.model('product.product').search({
          where: (full ? { saleOk: true } : { saleOk: true, updatedAt: { gt: since } }) as never,
          order: ['name asc'],
        })
      ).load({
        taxes: true,
        category: true,
        uom: true,
        image: true,
        template: true,
        attributeValues: true,
      });
      // Every price at once (RFC 0040 §8): a 20 000-item shop is priced in a few queries, not four per product.
      const prices =
        list === null
          ? new Map<number, { price: ReturnType<typeof orm.toDecimal> }>()
          : await pricesFor(
              env as never,
              list,
              products.map((p) => p.id as number),
              '1',
              today,
            );
      // The taxes once, the products naming them by id: a large shop's catalogue is mostly products.
      const taxes = new Map<number, Record<string, unknown>>();
      for (const p of products)
        for (const t of p.taxes)
          if (!taxes.has(t.id as number))
            taxes.set(t.id as number, {
              id: t.id,
              name: t.name,
              amountType: t.amountType,
              rate: t.rate.toString(),
              fixedAmount: t.fixedAmount.toString(),
            });
      return {
        version,
        full,
        removed,
        taxes: [...taxes.values()],
        products: products.map((p) => ({
          id: p.id,
          name: p.name,
          code: p.code,
          barcode: p.barcode,
          price: (prices.get(p.id as number)?.price ?? p.listPrice).toString(),
          category: p.category?.name ?? null,
          uom: p.uom?.name ?? null,
          image: p.image?.id ?? null,
          // A variant: its family and the values that tell it apart (RFC 0030 §3.4), so the register groups them.
          template: p.template === null ? null : { id: p.template.id, name: p.template.name },
          values: [...p.attributeValues].map((v) => v.name),
          taxes: [...p.taxes].map((t) => t.id as number),
        })),
      };
    }),
  );

  // `GET /api/v1/counter/customers?shop=&q=`: the one customer a phone number, an email address — or what another
  // app knows, a loyalty card — points at, for the sale being rung up (`{ customer }`); otherwise the contacts the
  // cashier may mean, by name, email or phone (`{ choices }`, picked again with `q=partner:<id>`); 404 when none.
  app.get('/api/v1/counter/customers', async (request) => {
    const query = request.query as { shop?: unknown; q?: unknown };
    const shop = idOf(query.shop, 'shop');
    const typed = text(query.q);
    if (typed.length < 3 || typed.length > 80)
      throw new HttpProblem(
        400,
        'invalid-input',
        'What to look for',
        'A name, a phone number, an email address or a card number.',
      );
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        // The cashier's own right to the shop decides; the contact is then read as the system.
        const seen = await env
          .model('pos.shop')
          .search({ where: { id: shop as Id<'pos.shop'> }, limit: 1 });
        if (seen.length === 0)
          throw new HttpProblem(404, 'missing-record', 'Not found', 'No such shop.');
        const found = await env.asSuperuser({ reason: 'a customer named at the till' }, (su) =>
          su
            .model('pos.shop')
            .browse([shop as Id<'pos.shop'>])
            .findCustomer(typed),
        );
        if (found === null) {
          const choices = typed.startsWith('partner:')
            ? []
            : await env.asSuperuser({ reason: 'customers named at the till' }, (su) =>
                su
                  .model('pos.shop')
                  .browse([shop as Id<'pos.shop'>])
                  .customerChoices(typed, 8),
              );
          if (choices.length > 0) return { choices };
          throw new HttpProblem(404, 'no-customer', 'No customer', 'No contact has this.');
        }
        // With prices of their own, the till asks for the catalogue again: it shows what the sale will charge.
        return { customer: { ...found, ownPrices: (await ownList(env, found.partner)) !== null } };
      },
      { write: true },
    );
  });

  // Held sales (RFC 0040 §6): a cart put aside for any register of the shop, recalled once.
  const heldOut = (h: {
    id: number;
    label: string;
    partner: { id?: unknown; name?: unknown } | null | undefined;
    lines: unknown;
    total: { toString(): string } | null | undefined;
    heldBy: { name?: unknown } | null | undefined;
    heldAt: Date | null | undefined;
  }) => ({
    id: h.id,
    label: h.label,
    partner: typeof h.partner?.id === 'number' ? h.partner.id : null,
    partnerName: typeof h.partner?.name === 'string' ? h.partner.name : null,
    lines: Array.isArray(h.lines) ? h.lines : [],
    total: h.total?.toString() ?? '0',
    heldBy: typeof h.heldBy?.name === 'string' ? h.heldBy.name : null,
    heldAt: h.heldAt?.toISOString() ?? null,
  });
  app.get('/api/v1/counter/held', async (request) =>
    request.env(async (raw) => {
      const env = raw as unknown as Env;
      const shop = idOf((request.query as { shop?: unknown }).shop, 'shop');
      const held = await (
        await env.model('pos.held').search({ where: { shop: shop as Id<'pos.shop'> } })
      ).load({ partner: true, heldBy: true });
      return { held: held.map((h) => heldOut(h as never)) };
    }),
  );
  app.post('/api/v1/counter/held', async (request, reply) => {
    const body = (request.body ?? {}) as {
      session?: unknown;
      label?: unknown;
      partner?: unknown;
      lines?: unknown;
      total?: unknown;
    };
    const session = idOf(body.session, 'session');
    const label = text(body.label);
    if (label === '' || label.length > 80)
      throw new HttpProblem(
        400,
        'invalid-label',
        'Invalid name',
        'Name the held sale in 1 to 80 characters.',
      );
    const lines = Array.isArray(body.lines) ? (body.lines as unknown[]) : [];
    if (lines.length === 0 || lines.length > 500)
      throw new HttpProblem(
        400,
        'invalid-lines',
        'Nothing to hold',
        'A held sale has 1 to 500 lines.',
      );
    const kept = lines.map((l) => {
      const line = (l ?? {}) as { product?: unknown; quantity?: unknown };
      const quantity = text(line.quantity);
      if (!/^\d{1,9}(\.\d{1,3})?$/.test(quantity) || Number(quantity) <= 0)
        throw new HttpProblem(
          400,
          'invalid-quantity',
          'Invalid quantity',
          'Each line holds a quantity above zero.',
        );
      return { product: idOf(line.product, 'product'), quantity };
    });
    const total = text(body.total) || '0';
    if (!/^-?\d{1,12}(\.\d{1,2})?$/.test(total))
      throw new HttpProblem(400, 'invalid-total', 'Invalid total', 'The total is an amount.');
    const partner =
      body.partner === undefined || body.partner === null ? null : idOf(body.partner, 'partner');
    const made = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        // Held in the cashier's own open session (the session's record rule); the products are ones they may read.
        const current = await openSession(env, session);
        const products = await env
          .model('product.product')
          .search({ where: { id: { in: [...new Set(kept.map((l) => l.product))] } } as never });
        if (products.length !== new Set(kept.map((l) => l.product)).size)
          throw new HttpProblem(
            422,
            'missing-record',
            'Unknown product',
            'A line names a product that does not exist.',
          );
        const created = await env.model('pos.held').create([
          {
            shop: current.shop.id,
            session: session as Id<'pos.session'>,
            label,
            partner: partner as never,
            lines: kept,
            total: orm.toDecimal(total),
          } as never,
        ]);
        await env.flush();
        const [h] = await env
          .model('pos.held')
          .browse(created.ids)
          .load({ partner: true, heldBy: true });
        return h === undefined ? null : heldOut(h as never);
      },
      { write: true },
    );
    return reply.status(201).send({ held: made });
  });
  app.post('/api/v1/counter/held/:id/recall', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'held sale');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const held = env.model('pos.held');
        const find = () =>
          held
            .search({ where: { id: id as Id<'pos.held'> }, limit: 1 })
            .then((found) => found.load({ partner: true, heldBy: true }));
        const missing = () =>
          new HttpProblem(
            404,
            'missing-record',
            'Not found',
            'This held sale was recalled already, or never was.',
          );
        // The row locked first: when two registers recall it at once, the second waits here and is refused as a
        // conflict (409, try again — and then it is gone) before anything else is done. Served once.
        const [locked] = await env.sql<{ id: string | number }>`
          SELECT id FROM pos_held WHERE id = ${id} FOR UPDATE`;
        if (locked === undefined) throw missing();
        const [h] = await find();
        if (h === undefined) throw missing();
        const out = heldOut(h as never);
        // Read as the cashier above; taken away as the system (cashiers do not delete held sales themselves).
        await env.asSuperuser({ reason: 'a held sale recalled' }, async (su) => {
          await su.model('pos.held').browse([h.id]).unlink();
          await su.flush();
        });
        await env.flush();
        return { held: out };
      },
      { write: true },
    );
  });

  // A held sale voided (RFC 0040 §6): nobody came back for it. The reason, and a manager — their approval for a
  // void, used once, or the person is one (`pos.override`); kept in the session's approvals.
  app.post('/api/v1/counter/held/:id/void', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'held sale');
    const body = (request.body ?? {}) as {
      session?: unknown;
      approval?: unknown;
      reason?: unknown;
    };
    const session = idOf(body.session, 'session');
    const reason = text(body.reason);
    if (reason === '' || reason.length > 200)
      throw new HttpProblem(
        400,
        'reason-needed',
        'Reason needed',
        'Say why, in 1 to 200 characters.',
      );
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const current = await openSession(env, session);
        const [h] = await env
          .model('pos.held')
          .search({ where: { id: id as Id<'pos.held'> }, limit: 1 });
        if (h === undefined)
          throw new HttpProblem(
            404,
            'missing-record',
            'Not found',
            'This held sale is gone already.',
          );
        let mayOverride = false;
        try {
          mayOverride = env.access.has('pos.override');
        } catch {
          mayOverride = false;
        }
        await env.asSuperuser({ reason: 'a held sale voided' }, async (su) => {
          if (body.approval === undefined || body.approval === null) {
            if (!mayOverride)
              throw new HttpProblem(
                403,
                'approval-needed',
                'A manager’s PIN is needed',
                'Voiding a held sale needs a manager’s approval.',
              );
            await su.model('pos.approval').create([
              {
                session: current.id,
                action: 'void',
                reason: `${h.label}: ${reason}`,
                manager: env.userId,
                cashier: env.userId,
                used: true,
              } as never,
            ]);
          } else {
            const approval = idOf(body.approval, 'approval');
            const [a] = await (
              await su
                .model('pos.approval')
                .search({ where: { id: approval as Id<'pos.approval'> }, limit: 1 })
            ).load({ session: true });
            if (
              a === undefined ||
              a.session.id !== current.id ||
              a.action !== 'void' ||
              a.used ||
              Date.now() - a.at.getTime() > APPROVAL_MS
            )
              throw new HttpProblem(
                403,
                'approval-invalid',
                'Approval not valid',
                'The manager’s approval is used, too old, or for something else: ask again.',
              );
            await su
              .model('pos.approval')
              .browse([a.id])
              .write({ used: true } as never);
          }
          await su.model('pos.held').browse([h.id]).unlink();
          await su.flush();
        });
        return { voided: id };
      },
      { write: true },
    );
  });

  // The customer display (RFC 0040 §5): the register writes what the sale looks like, the display reads it and
  // follows the record through the realtime gateway (`record:pos.display:<id>`).
  const shownOf = async (env: Env, session: number) => {
    const [s] = await env
      .model('pos.session')
      .search({ where: { id: session as Id<'pos.session'> }, limit: 1 })
      .then((found) => found.load({ shop: true }));
    if (s === undefined)
      throw new HttpProblem(404, 'missing-record', 'Not found', 'No such session.');
    const [d] = await env.model('pos.display').search({
      where: { session: session as Id<'pos.session'> },
      limit: 1,
    });
    return { session: s, display: d };
  };
  app.get('/api/v1/counter/sessions/:id/display', async (request) =>
    request.env(async (raw) => {
      const env = raw as unknown as Env;
      const { session, display } = await shownOf(
        env,
        idOf((request.params as { id?: unknown }).id, 'session'),
      );
      return {
        id: display?.id ?? null,
        shop: session.shop.name,
        message: session.shop.displayMessage ?? '',
        open: session.state === 'open',
        shows: display?.shows ?? null,
      };
    }),
  );
  app.put('/api/v1/counter/sessions/:id/display', async (request) => {
    const session = idOf((request.params as { id?: unknown }).id, 'session');
    const shows = (request.body as { shows?: unknown } | null)?.shows;
    if (typeof shows !== 'object' || shows === null || Array.isArray(shows))
      throw new HttpProblem(
        400,
        'invalid-display',
        'Invalid display',
        'What the display shows is an object.',
      );
    if (JSON.stringify(shows).length > 64_000)
      throw new HttpProblem(
        413,
        'display-too-large',
        'Too much to show',
        'A display shows at most 64 kB.',
      );
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        await openSession(env, session);
        const { display } = await shownOf(env, session);
        if (display === undefined) {
          const created = await env
            .model('pos.display')
            .create([{ session: session as Id<'pos.session'>, shows } as never]);
          await env.flush();
          return { id: created.ids[0] };
        }
        await env
          .model('pos.display')
          .browse([display.id])
          .write({ shows } as never);
        await env.flush();
        return { id: display.id };
      },
      { write: true },
    );
  });

  // Manager PINs (RFC 0040 §6). A manager sets their own; a register asks for one to allow a price, a discount
  // beyond the cashier's or cash out of the drawer. Three wrong PINs in a row pause the register's PIN for a minute.
  const mayOverride = (env: Env): boolean => {
    try {
      return env.access.has('pos.override');
    } catch {
      return false;
    }
  };
  app.get('/api/v1/counter/pin', async (request) =>
    request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!mayOverride(env)) return { manager: false, set: false };
        const [pin] = await env.asSuperuser({ reason: 'whether a manager set a PIN' }, (su) =>
          su.model('pos.pin').search({ where: { user: env.userId as never }, limit: 1 }),
        );
        return { manager: true, set: pin !== undefined };
      },
      { write: true },
    ),
  );
  app.put('/api/v1/counter/pin', async (request) => {
    const pin = text((request.body as { pin?: unknown } | null)?.pin);
    const refused = pinRefused(pin);
    if (refused !== null) throw new HttpProblem(422, 'weak-pin', 'Choose another PIN', refused);
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!mayOverride(env))
          throw new HttpProblem(
            403,
            'forbidden',
            'Forbidden',
            'Only a Counter manager sets a PIN.',
          );
        return env.asSuperuser({ reason: 'a manager sets their PIN' }, async (su) => {
          const pins = await su.model('pos.pin').search({});
          // A PIN names its manager: two managers cannot share one.
          for (const other of pins)
            if (other.user.id !== env.userId && (await pinMatches(pin, other.pinHash)))
              throw new HttpProblem(422, 'weak-pin', 'Choose another PIN', 'Choose another PIN.');
          const mine = pins.filter((p) => p.user.id === env.userId);
          const pinHash = await hashPin(pin);
          if (mine.length > 0) await mine.write({ pinHash, setAt: new Date() } as never);
          else await su.model('pos.pin').create([{ user: env.userId, pinHash } as never]);
          await su.flush();
          return { set: true };
        });
      },
      { write: true },
    );
  });
  app.post('/api/v1/counter/approvals', async (request, reply) => {
    const body = (request.body ?? {}) as {
      session?: unknown;
      pin?: unknown;
      action?: unknown;
      reason?: unknown;
    };
    const session = idOf(body.session, 'session');
    const pin = text(body.pin);
    const reason = text(body.reason);
    const action =
      body.action === 'cash_out' || body.action === 'override' || body.action === 'void'
        ? body.action
        : null;
    if (action === null)
      throw new HttpProblem(
        400,
        'invalid-action',
        'Invalid action',
        'An approval is for `override`, `cash_out` or `void`.',
      );
    if (reason === '' || reason.length > 200)
      throw new HttpProblem(
        400,
        'reason-needed',
        'Reason needed',
        'Say why, in 1 to 200 characters.',
      );
    if (!/^\d{4,6}$/.test(pin))
      throw new HttpProblem(400, 'invalid-pin', 'Invalid PIN', 'A PIN is 4 to 6 digits.');
    // Wrong PINs are counted in a transaction that commits: the answer is sent, not thrown.
    const outcome = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const current = await openSession(env, session);
        const now = new Date();
        return env.asSuperuser({ reason: 'a manager’s PIN at the counter' }, async (su) => {
          const [s] = await su.model('pos.session').browse([current.id]).load({ company: true });
          if (s === undefined)
            throw new HttpProblem(404, 'missing-record', 'Not found', 'No such session.');
          if (s.pinPausedUntil !== null && s.pinPausedUntil > now)
            return { paused: s.pinPausedUntil.toISOString() } as const;
          const company = (s.company?.id as number | undefined) ?? null;
          let manager: { id: number; name: string } | null = null;
          for (const p of await (await su.model('pos.pin').search({})).load({ user: true })) {
            if (!(await pinMatches(pin, p.pinHash))) continue;
            // Still a Counter manager in the session's company, and not the cashier allowing themselves.
            if (
              p.user.id !== env.userId &&
              (await groupsOf(su as never, p.user.id as number, company)).includes('pos.manager')
            )
              manager = { id: p.user.id as number, name: p.user.name };
            break;
          }
          if (manager === null) {
            const failures = (s.pinFailures ?? 0) + 1;
            const pause = failures >= PIN_TRIES;
            await su
              .model('pos.session')
              .browse([s.id])
              .write({
                pinFailures: pause ? 0 : failures,
                ...(pause ? { pinPausedUntil: new Date(now.getTime() + PIN_PAUSE_MS) } : {}),
              } as never);
            await su.flush();
            return pause
              ? ({ paused: new Date(now.getTime() + PIN_PAUSE_MS).toISOString() } as const)
              : ({ wrong: PIN_TRIES - failures } as const);
          }
          if ((s.pinFailures ?? 0) > 0)
            await su
              .model('pos.session')
              .browse([s.id])
              .write({ pinFailures: 0 } as never);
          const made = await su.model('pos.approval').create([
            {
              session: s.id,
              action,
              reason,
              manager: manager.id,
              cashier: env.userId,
              ...(company === null ? {} : { company }),
            } as never,
          ]);
          await su.flush();
          return { approval: { id: made.ids[0] as number, manager: manager.name } } as const;
        });
      },
      { write: true },
    );
    if ('paused' in outcome)
      return reply.status(429).send({
        type: 'https://kosh.dev/problems/pin-paused',
        title: 'PIN paused',
        status: 429,
        detail: 'Three wrong PINs: wait a minute before trying again.',
        until: outcome.paused,
      });
    if ('wrong' in outcome)
      return reply.status(403).send({
        type: 'https://kosh.dev/problems/wrong-pin',
        title: 'Wrong PIN',
        status: 403,
        detail: 'No manager has this PIN.',
        triesLeft: outcome.wrong,
      });
    return reply.status(201).send(outcome);
  });
  // Cash in (a float) or out (a supplier paid from the till) of the drawer, with its reason. Taking cash out needs a
  // manager: their approval (used once), or the person is one (`pos.override`).
  app.post('/api/v1/counter/sessions/:id/cash', async (request, reply) => {
    const session = idOf((request.params as { id?: unknown }).id, 'session');
    const body = (request.body ?? {}) as {
      kind?: unknown;
      amount?: unknown;
      reason?: unknown;
      approval?: unknown;
    };
    const kind = body.kind === 'in' || body.kind === 'out' ? body.kind : null;
    if (kind === null)
      throw new HttpProblem(400, 'invalid-kind', 'Invalid kind', 'Cash goes `in` or `out`.');
    const amount = text(body.amount);
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(amount) || Number(amount) <= 0)
      throw new HttpProblem(400, 'invalid-amount', 'Invalid amount', 'An amount above zero.');
    const reason = text(body.reason);
    if (reason === '' || reason.length > 200)
      throw new HttpProblem(
        400,
        'reason-needed',
        'Reason needed',
        'Say why, in 1 to 200 characters.',
      );
    const made = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const current = await openSession(env, session);
        let approvedBy: number | null = null;
        if (kind === 'out') {
          if (body.approval === undefined || body.approval === null) {
            if (!mayOverride(env))
              throw new HttpProblem(
                403,
                'approval-needed',
                'A manager’s PIN is needed',
                'Taking cash out of the drawer needs a manager’s approval.',
              );
            approvedBy = env.userId as number;
          } else {
            const id = idOf(body.approval, 'approval');
            approvedBy = await env.asSuperuser(
              { reason: 'a manager’s approval of cash out' },
              async (su) => {
                const [a] = await (
                  await su
                    .model('pos.approval')
                    .search({ where: { id: id as Id<'pos.approval'> }, limit: 1 })
                ).load({ session: true, manager: true });
                if (
                  a === undefined ||
                  a.session.id !== current.id ||
                  a.action !== 'cash_out' ||
                  a.used ||
                  Date.now() - a.at.getTime() > APPROVAL_MS
                )
                  throw new HttpProblem(
                    403,
                    'approval-invalid',
                    'Approval not valid',
                    'The manager’s approval is used, too old, or for something else: ask again.',
                  );
                await su
                  .model('pos.approval')
                  .browse([a.id])
                  .write({ used: true } as never);
                await su.flush();
                return a.manager.id as number;
              },
            );
          }
        }
        const created = await env.model('pos.cash.move').create([
          {
            session: current.id,
            kind,
            amount: orm.toDecimal(amount),
            reason,
            ...(approvedBy === null ? {} : { approvedBy }),
          } as never,
        ]);
        await env.flush();
        const [s] = await env.model('pos.session').browse([current.id]);
        return { id: created.ids[0] as number, session: s === undefined ? null : sessionOut(s) };
      },
      { write: true },
    );
    return reply.status(201).send(made);
  });

  app.get('/api/v1/counter/session', async (request) =>
    request.env(async (raw) => {
      const env = raw as unknown as Env;
      const shop = idOf((request.query as { shop?: unknown }).shop, 'shop');
      const [session] = await env.model('pos.session').search({
        where: { shop: shop as Id<'pos.shop'>, cashier: env.userId as never, state: 'open' },
        limit: 1,
      });
      return { session: session === undefined ? null : sessionOut(session) };
    }),
  );

  app.post('/api/v1/counter/sessions', async (request, reply) => {
    const body = (request.body ?? {}) as { shop?: unknown; openingCash?: unknown };
    const shop = idOf(body.shop, 'shop');
    const openingCash = text(body.openingCash) || '0';
    const made = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const created = await env
          .model('pos.session')
          .create([
            { shop: shop as Id<'pos.shop'>, openingCash: orm.toDecimal(openingCash) } as never,
          ]);
        await env.flush();
        const [s] = await env.model('pos.session').browse(created.ids);
        return s === undefined ? null : sessionOut(s);
      },
      { write: true },
    );
    return reply.status(201).send({ session: made });
  });

  // `POST /api/v1/counter/quote` `{ session, partner?, lines, extras? }`: what the sale would come to — every
  // line priced, what other apps take off it (promotions, points, a gift card) and the inputs they offer —,
  // worked out exactly as the sale is, and undone. `POST /api/v1/counter/orders` is the sale itself.
  for (const quote of [true, false])
    app.post(quote ? '/api/v1/counter/quote' : '/api/v1/counter/orders', async (request, reply) => {
      const input = request.body as SaleInput | null;
      if (
        input === null ||
        typeof input !== 'object' ||
        !Array.isArray(input.lines) ||
        (!quote && !Array.isArray(input.payments))
      )
        throw new HttpProblem(
          400,
          'invalid-body',
          'Invalid sale',
          'Send the session, the lines and the payments.',
        );
      if (input.lines.length === 0)
        throw new HttpProblem(422, 'empty-sale', 'Nothing to sell', 'Add at least one line.');
      const session = idOf(input.session, 'session');
      const clientId = quote ? '' : text(input.clientId);
      const asked: Record<string, string> = {};
      for (const [key, value] of Object.entries(input.extras ?? {}).slice(0, 20))
        if ((typeof value === 'string' || typeof value === 'number') && String(value).trim() !== '')
          asked[key.slice(0, 40)] = String(value).trim().slice(0, 80);
      const work = () =>
        request.env(
          async (raw) => {
            const env = raw as unknown as Env;
            // The same sale sent twice (a device back online): the first one, unchanged.
            if (clientId !== '') {
              const [known] = await env.model('pos.order').search({
                where: { session: session as Id<'pos.session'>, clientId },
                limit: 1,
              });
              if (known !== undefined)
                return { order: await orderOut(env, known.id), repeated: true };
            }
            const [current] = await env
              .model('pos.session')
              .browse([session as Id<'pos.session'>])
              .load({ shop: { pricelist: true } });
            if (current === undefined)
              throw new HttpProblem(404, 'missing-record', 'Not found', 'No such session.');
            // The customer's own price list, else the shop's (RFC 0028 §3.1).
            const customer =
              input.partner === undefined || input.partner === null
                ? null
                : idOf(input.partner, 'partner');
            const own = await ownList(env, customer);
            const list = own ?? (current.shop.pricelist?.id as number | undefined) ?? null;
            const today = env.today();
            const listed = new Map<string, ReturnType<typeof orm.toDecimal>>();
            for (const l of input.lines)
              if (text(l.priceUnit) === '' && list !== null) {
                const quantity = text(l.quantity) || '1';
                listed.set(
                  `${String(l.product)}:${quantity}`,
                  (await priceFor(env as never, list, idOf(l.product, 'product'), quantity, today))
                    .price,
                );
              }
            const products = await env
              .model('product.product')
              .browse(input.lines.map((l) => idOf(l.product, 'product') as Id<'product.product'>))
              .load({ taxes: true, category: true });
            const byId = new Map(products.map((p) => [p.id as number, p]));
            // A price other than the one worked out here, or a discount beyond the shop's limit for cashiers: a
            // manager allowed it (their approval, used once) or the one ringing it up may (`pos.override`), and the
            // line keeps who and why (RFC 0040 §6).
            let mayOverride = false;
            try {
              mayOverride = env.access.has('pos.override');
            } catch {
              mayOverride = false;
            }
            const limit = current.shop.cashierDiscount ?? orm.toDecimal(0);
            const allowed = new Map<number, { manager: number; reason: string }>();
            const allowedOf = async (
              l: SaleInput['lines'][number],
              price: ReturnType<typeof orm.toDecimal>,
            ): Promise<{ approvedBy: number; overrideReason: string } | null> => {
              const typed = text(l.priceUnit);
              const discount = orm.toDecimal(text(l.discount) || '0');
              if (discount.lt(0) || discount.gt(100))
                throw new HttpProblem(
                  422,
                  'invalid-discount',
                  'Invalid discount',
                  'A discount is 0 to 100 %.',
                );
              const changed = typed !== '' && !orm.toDecimal(typed).eq(price);
              if (!changed && !discount.gt(limit)) return null;
              if (l.approval === undefined || l.approval === null) {
                if (!mayOverride)
                  throw new HttpProblem(
                    403,
                    'approval-needed',
                    'A manager’s PIN is needed',
                    'This price or discount needs a manager’s approval.',
                  );
                const reason = text(l.reason);
                if (reason === '')
                  throw new HttpProblem(
                    422,
                    'reason-needed',
                    'Reason needed',
                    'Say why the price changes.',
                  );
                return { approvedBy: env.userId as number, overrideReason: reason.slice(0, 200) };
              }
              const id = idOf(l.approval, 'approval');
              let found = allowed.get(id);
              if (found === undefined) {
                const [a] = await env.asSuperuser(
                  { reason: 'a manager’s approval at the counter' },
                  (su) =>
                    su
                      .model('pos.approval')
                      .search({ where: { id: id as Id<'pos.approval'> }, limit: 1 })
                      .then((r) => r.load({ session: true, manager: true })),
                );
                if (
                  a === undefined ||
                  a.session.id !== session ||
                  a.action !== 'override' ||
                  a.used ||
                  Date.now() - a.at.getTime() > APPROVAL_MS
                )
                  throw new HttpProblem(
                    403,
                    'approval-invalid',
                    'Approval not valid',
                    'The manager’s approval is used, too old, or for something else: ask again.',
                  );
                found = { manager: a.manager.id as number, reason: a.reason };
                allowed.set(id, found);
              }
              return { approvedBy: found.manager, overrideReason: found.reason };
            };
            const approvals: ({ approvedBy: number; overrideReason: string } | null)[] = [];
            for (const l of input.lines) {
              const product = byId.get(idOf(l.product, 'product'));
              if (product === undefined) {
                approvals.push(null);
                continue;
              }
              const price =
                listed.get(`${String(l.product)}:${text(l.quantity) || '1'}`) ?? product.listPrice;
              approvals.push(await allowedOf(l, price));
            }
            const created = await env.model('pos.order').create([
              {
                session: session as Id<'pos.session'>,
                pricesIncludeTax: current.shop.pricesIncludeTax === true,
                ...(clientId === '' ? {} : { clientId }),
                ...(input.partner === undefined || input.partner === null
                  ? {}
                  : { partner: idOf(input.partner, 'partner') }),
                ...(text(input.note) === '' ? {} : { note: text(input.note) }),
                lines: {
                  create: input.lines.map((l, i) => {
                    const product = byId.get(idOf(l.product, 'product'));
                    if (product === undefined)
                      throw new HttpProblem(
                        422,
                        'unknown-product',
                        'Unknown product',
                        `No product ${String(l.product)}.`,
                      );
                    return {
                      product: product.id,
                      name: product.name,
                      quantity: orm.toDecimal(text(l.quantity) || '1'),
                      priceUnit:
                        text(l.priceUnit) !== ''
                          ? orm.toDecimal(text(l.priceUnit))
                          : (listed.get(`${String(l.product)}:${text(l.quantity) || '1'}`) ??
                            product.listPrice),
                      discount: orm.toDecimal(text(l.discount) || '0'),
                      taxes: { set: [...product.taxes].map((t) => t.id) },
                      ...(approvals[i] ?? {}),
                    };
                  }),
                },
              } as never,
            ]);
            await env.flush();
            const orders = env.model('pos.order').browse(created.ids);
            const orderId = created.ids[0] as Id<'pos.order'>;
            // Each approval used once, on this sale.
            if (allowed.size > 0)
              await env.asSuperuser(
                { reason: 'a manager’s approval used on a sale' },
                async (su) => {
                  await su
                    .model('pos.approval')
                    .browse([...allowed.keys()] as Id<'pos.approval'>[])
                    .write({ used: true, order: orderId } as never);
                  await su.flush();
                },
              );
            // What other apps take off it: worked out by them, as the system, on what the sale comes to.
            const cents = (value: unknown): number =>
              Number(
                orm
                  .toDecimal((value ?? 0) as never)
                  .times(100)
                  .toDecimalPlaces(0)
                  .toString(),
              );
            const [priced] = await orders.load({
              lines: true,
              session: { shop: true },
              company: true,
            });
            if (priced === undefined)
              throw new HttpProblem(500, 'sale', 'Sale', 'The sale was not made.');
            const goods = [...priced.lines];
            // Read now: the record follows the sale, and the sale is about to have lines taken off it.
            const gross = cents(priced.total);
            // Only when the till asked: a sale rung up offline, at the prices the till showed, is kept as it
            // was paid.
            const none: SaleExtras = { fields: [], lines: [], problems: [], token: null };
            const extras =
              !quote && input.extras === undefined
                ? none
                : await env.asSuperuser({ reason: 'what is taken off a counter sale' }, (su) =>
                    su
                      .model('pos.shop')
                      .browse([priced.session.shop.id])
                      .saleExtras(
                        {
                          company: priced.company.id as number,
                          partner: customer,
                          date: String(today).slice(0, 10),
                          total: gross,
                          lines: goods.map((l) => ({
                            product: l.product.id as number,
                            category:
                              (byId.get(l.product.id as number)?.category?.id as
                                | number
                                | undefined) ?? null,
                            quantity: Number(l.quantity),
                            amount: cents(l.subtotal) + cents(l.taxAmount),
                          })),
                        },
                        asked,
                        !quote,
                      ),
                  );
            const [problem] = extras.problems;
            if (!quote && problem !== undefined)
              throw new HttpProblem(422, `extras-${problem.field}`, 'Another look', problem.say);
            const off = extras.lines.reduce((sum, l) => sum + l.amount, 0);
            if (off > gross || extras.lines.some((l) => !(l.amount > 0)))
              throw new HttpProblem(
                422,
                'extras-too-much',
                'Another look',
                'More would be taken off the sale than it comes to.',
              );
            if (extras.lines.length > 0) {
              await orders.write({
                lines: {
                  create: extras.lines.map((l) => ({
                    product: l.product,
                    name: l.name.slice(0, 200),
                    quantity: orm.toDecimal('1'),
                    priceUnit: orm.toDecimal((-l.amount / 100).toFixed(2)),
                    discount: orm.toDecimal('0'),
                    extra: l.kind.slice(0, 20),
                  })),
                },
              } as never);
              await env.flush();
            }
            if (quote) {
              const [quoted] = await env
                .model('pos.order')
                .browse(created.ids)
                .load({ lines: true });
              throw new Quoted({
                lines: [...(quoted?.lines ?? [])]
                  .filter((l) => l.extra === null)
                  .map((l) => ({
                    product: l.product.id,
                    name: l.name,
                    quantity: l.quantity.toString(),
                    priceUnit: l.priceUnit.toString(),
                    amount: ((cents(l.subtotal) + cents(l.taxAmount)) / 100).toFixed(2),
                  })),
                subtotal: (gross / 100).toFixed(2),
                extras: {
                  fields: extras.fields,
                  lines: extras.lines.map((l) => ({
                    kind: l.kind,
                    name: l.name,
                    amount: (l.amount / 100).toFixed(2),
                  })),
                  problems: extras.problems,
                },
                total: ((gross - off) / 100).toFixed(2),
              });
            }
            await orders.write({
              payments: {
                create: input.payments.map((p) => ({
                  method: idOf(p.method, 'method'),
                  amount: orm.toDecimal(text(p.amount) || '0'),
                  ...(text(p.reference) === '' ? {} : { reference: text(p.reference) }),
                })),
              },
            } as never);
            await env.flush();
            // Money a provider received is proven before the sale counts it, and taken for this sale alone.
            const unproven = await env.asSuperuser(
              { reason: 'payments of a counter sale checked' },
              (su) => su.model('pos.order').browse([orderId]).settlePayments(),
            );
            if (unproven !== null)
              throw new HttpProblem(409, 'payment-unproven', 'Not paid yet', unproven);
            await orders.pay();
            await env.flush();
            // What the sale paid for, in the same transaction: refused, nothing is sold.
            if (!quote && input.origin !== undefined && input.origin !== null) {
              if (typeof input.origin !== 'object' || JSON.stringify(input.origin).length > 4_000)
                throw new HttpProblem(
                  400,
                  'invalid-origin',
                  'Invalid origin',
                  'An origin is a small object.',
                );
              const refused = await env.asSuperuser(
                { reason: 'what a counter sale paid for' },
                (su) =>
                  su
                    .model('pos.order')
                    .browse([orderId])
                    .fromOrigin(input.origin as never),
              );
              if (refused !== null)
                throw new HttpProblem(409, 'origin-refused', 'Not for this sale', refused);
            }
            if (extras.lines.length > 0)
              await env.asSuperuser({ reason: 'what was taken off a counter sale is kept' }, (su) =>
                su.model('pos.order').browse([orderId]).extrasKept(extras.token),
              );
            return {
              order: await orderOut(env, created.ids[0] as Id<'pos.order'>),
              repeated: false,
            };
          },
          { write: true },
        );
      if (!quote) {
        const outcome = await work();
        return reply.status(outcome.repeated ? 200 : 201).send(outcome);
      }
      try {
        await work();
      } catch (error) {
        if (error instanceof Quoted) return reply.send(error.value);
        throw error;
      }
      throw new HttpProblem(500, 'quote', 'Quote', 'The quote was not worked out.');
    });

  // `GET /api/v1/counter/sales?name=`: the paid sale a receipt names — its QR code and its barcode hold the
  // sale's reference —, for the receipt printed again or the refund. Read as the cashier: a sale they may not
  // read is not found, and the refund's own rule (their open session, or a manager) still decides.
  app.get('/api/v1/counter/sales', async (request) => {
    const name = text((request.query as { name?: unknown }).name);
    if (name.length < 3 || name.length > 64)
      throw new HttpProblem(400, 'invalid-input', 'Which sale', 'The reference on the receipt.');
    return request.env(async (raw) => {
      const env = raw as unknown as Env;
      const [found] = await env
        .model('pos.order')
        .search({ where: { name, state: 'paid' }, limit: 1 });
      if (found === undefined)
        throw new HttpProblem(
          404,
          'missing-record',
          'Not found',
          'No paid sale has this reference.',
        );
      return { order: await orderOut(env, found.id) };
    });
  });

  // `POST /api/v1/counter/orders/:id/refund` `{ session, reason, lines?: [{ product, quantity }], method? }`:
  // the sale (or part of it) taken back — a negative sale in the open session, paid back by the method given
  // (the shop's cash by default), linked to the original. Cashiers refund the sales of their own open session;
  // `pos.refund_any` (managers) refunds any sale.
  app.post('/api/v1/counter/orders/:id/refund', async (request, reply) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    const body = (request.body ?? {}) as {
      session?: unknown;
      reason?: unknown;
      method?: unknown;
      lines?: { product?: unknown; quantity?: unknown }[];
    };
    const session = idOf(body.session, 'session');
    const reason = text(body.reason);
    if (reason === '')
      throw new HttpProblem(422, 'reason-missing', 'Say why', 'A refund needs its reason.');
    const made = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const [original] = await env
          .model('pos.order')
          .browse([id as Id<'pos.order'>])
          .load({ lines: { taxes: true }, payments: { method: true }, session: true });
        if (original === undefined || original.state !== 'paid')
          throw new HttpProblem(404, 'missing-record', 'Not found', 'No paid sale with this id.');
        const [current] = await env
          .model('pos.session')
          .browse([session as Id<'pos.session'>])
          .load({ shop: { methods: true } });
        if (current === undefined || current.state !== 'open')
          throw new HttpProblem(
            409,
            'session-closed',
            'Session closed',
            'Refund in an open session.',
          );
        const mine = original.session.id === current.id;
        let may = mine;
        if (!may) {
          try {
            may = env.access.has('pos.refund_any');
          } catch {
            may = false;
          }
        }
        if (!may)
          throw new HttpProblem(
            403,
            'refund-forbidden',
            'Not yours to refund',
            'Cashiers refund the sales of their own open session; a manager refunds any sale.',
          );
        if ((body.lines ?? []).length > 0 && [...original.lines].some((l) => l.extra !== null))
          throw new HttpProblem(
            409,
            'refund-whole',
            'Refund it whole',
            'A promotion, points or a gift card took something off this sale: it is refunded whole, so that what was taken off goes back with it.',
          );
        const wanted = new Map<number, string>();
        for (const l of body.lines ?? [])
          wanted.set(idOf(l.product, 'product'), text(l.quantity) || '0');
        // What earlier returns of this sale took back already: never more back than was sold.
        const returned = await returnedOf(env, original.id as number);
        const lines = [...original.lines]
          .map((l) => {
            const left = l.quantity.minus(returned.get(l.product.id as number) ?? 0);
            const qty = wanted.size === 0 ? left : orm.toDecimal(wanted.get(l.product.id) ?? '0');
            return { line: l, left, qty };
          })
          .filter(({ qty }) => qty.gt(0));
        if (lines.length === 0)
          throw new HttpProblem(
            422,
            'nothing-to-refund',
            'Nothing to refund',
            'Give the quantities taken back; what was sold may all be back already.',
          );
        for (const { line, left, qty } of lines)
          if (qty.gt(left))
            throw new HttpProblem(
              422,
              'too-much',
              'More than sold',
              `${line.name}: ${qty.toString()} back, ${left.toString()} sold and not returned yet.`,
            );
        const methodId =
          body.method === undefined
            ? (
                [...current.shop.methods].find((mm) => mm.kind === 'cash') ??
                [...current.shop.methods][0]
              )?.id
            : idOf(body.method, 'method');
        if (methodId === undefined)
          throw new HttpProblem(
            409,
            'no-method',
            'No payment method',
            'The shop has no payment method.',
          );
        const created = await env.model('pos.order').create([
          {
            session: session as Id<'pos.session'>,
            pricesIncludeTax: original.pricesIncludeTax,
            partner: original.partner?.id ?? null,
            refundOf: original.id,
            refundReason: reason,
            note: `Refund of ${original.name}: ${reason}`,
            lines: {
              create: lines.map(({ line, qty }) => ({
                product: line.product.id,
                name: line.name,
                quantity: qty.neg(),
                priceUnit: line.priceUnit,
                discount: line.discount,
                extra: line.extra,
                taxes: { set: [...line.taxes].map((t) => t.id) },
              })),
            },
          } as never,
        ]);
        await env.flush();
        const [draft] = await env.model('pos.order').browse(created.ids);
        const total = draft?.total ?? orm.toDecimal(0);
        await env
          .model('pos.order.payment')
          .create([{ order: created.ids[0], method: methodId, amount: total } as never]);
        await env.flush();
        await env.model('pos.order').browse(created.ids).pay();
        await env.flush();
        return orderOut(env, created.ids[0] as Id<'pos.order'>);
      },
      { write: true },
    );
    return reply.status(201).send({ order: made });
  });

  // The X report (any time) and the Z report (once closed): sales and returns, each method, the cash.
  app.get('/api/v1/counter/sessions/:id/report', async (request) =>
    request.env(async (raw) =>
      sessionFigures(raw as unknown as Env, idOf((request.params as { id?: unknown }).id, 'id')),
    ),
  );

  app.post('/api/v1/counter/sessions/:id/close', async (request) => {
    const id = idOf((request.params as { id?: unknown }).id, 'id');
    const body = (request.body ?? {}) as { closingCash?: unknown; differenceReason?: unknown };
    const closingCash = text(body.closingCash);
    if (closingCash === '')
      throw new HttpProblem(
        422,
        'count-missing',
        'Count the cash',
        'Send the cash counted in the drawer.',
      );
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const set = env.model('pos.session').browse([id as Id<'pos.session'>]);
        await set.write({
          closingCash: orm.toDecimal(closingCash),
          ...(text(body.differenceReason) === ''
            ? {}
            : { differenceReason: text(body.differenceReason) }),
        } as never);
        await env.flush();
        await set.close();
        await env.flush();
        const figures = await freezeZ(env, id);
        const [s] = await env.model('pos.session').browse([id as Id<'pos.session'>]);
        return { session: s === undefined ? null : sessionOut(s), report: figures };
      },
      { write: true },
    );
  });
}

/** A session's X / Z report (RFC 0040 §7), as the caller: their own session, or any for managers. */
export interface SessionFigures {
  readonly kind: 'X' | 'Z';
  readonly name: string;
  readonly shop: string;
  readonly cashier: string;
  readonly openedAt: string | null;
  readonly closedAt: string | null;
  readonly openingCash: string;
  readonly sales: { readonly count: number; readonly total: string };
  readonly returns: { readonly count: number; readonly total: string };
  readonly byMethod: readonly {
    readonly method: number;
    readonly name: string;
    readonly kind: string;
    readonly sales: string;
    readonly returns: string;
    readonly net: string;
  }[];
  readonly cashIn: string;
  readonly cashOut: string;
  readonly expectedCash: string;
  readonly closingCash: string | null;
  readonly closingDifference: string | null;
  readonly overrides: number;
  readonly first: string | null;
  readonly last: string | null;
}

/** The Z report's figures of a session just closed, frozen on it: written by the server once, never edited. */
export async function freezeZ(env: Env, id: number): Promise<SessionFigures> {
  const figures = await sessionFigures(env, id);
  await env.asSuperuser({ reason: 'the Z report of a closed session' }, async (su) => {
    await su
      .model('pos.session')
      .browse([id as Id<'pos.session'>])
      .write({
        salesCount: figures.sales.count,
        salesTotal: orm.toDecimal(figures.sales.total),
        returnCount: figures.returns.count,
        returnTotal: orm.toDecimal(figures.returns.total),
        cashIn: orm.toDecimal(figures.cashIn),
        cashOut: orm.toDecimal(figures.cashOut),
        firstSale: figures.first,
        lastSale: figures.last,
      } as never);
    if (figures.byMethod.length > 0)
      await su.model('pos.session.total').create(
        figures.byMethod.map((m) => ({
          session: id,
          method: m.method,
          sales: orm.toDecimal(m.sales),
          returns: orm.toDecimal(m.returns),
          net: orm.toDecimal(m.net),
        })) as never,
      );
    await su.flush();
  });
  return figures;
}

export async function sessionFigures(env: Env, id: number): Promise<SessionFigures> {
  const [s] = await env
    .model('pos.session')
    .search({ where: { id: id as Id<'pos.session'> }, limit: 1 })
    .then((found) => found.load({ shop: true, cashier: true, cashMoves: true }));
  if (s === undefined)
    throw new HttpProblem(404, 'missing-record', 'Not found', 'No such session.');
  const orders = await (
    await env.model('pos.order').search({
      where: { session: s.id, state: 'paid' } as never,
      order: ['id asc'],
    })
  ).load({ payments: { method: true }, lines: true });
  const zero = orm.toDecimal(0);
  let salesCount = 0;
  let salesTotal = zero;
  let returnCount = 0;
  let returnTotal = zero;
  let overrides = 0;
  const methods = new Map<
    number,
    { name: string; kind: string; sales: typeof zero; returns: typeof zero }
  >();
  for (const o of orders) {
    const refund = o.refundOf !== null && o.refundOf !== undefined;
    if (refund) {
      returnCount += 1;
      returnTotal = returnTotal.plus((o.total ?? zero).abs());
    } else {
      salesCount += 1;
      salesTotal = salesTotal.plus(o.total ?? zero);
    }
    overrides += [...o.lines].filter(
      (l) => l.approvedBy !== null && l.approvedBy !== undefined,
    ).length;
    let changeLeft = o.change ?? zero;
    for (const p of o.payments) {
      const m = methods.get(p.method.id as number) ?? {
        name: p.method.name,
        kind: p.method.kind,
        sales: zero,
        returns: zero,
      };
      // The change goes back out of the cash it came in with.
      let amount = p.amount;
      if (p.method.kind === 'cash' && changeLeft.gt(0)) {
        const back = changeLeft.gt(amount) ? amount : changeLeft;
        amount = amount.minus(back);
        changeLeft = changeLeft.minus(back);
      }
      if (amount.lt(0)) m.returns = m.returns.plus(amount.abs());
      else m.sales = m.sales.plus(amount);
      methods.set(p.method.id as number, m);
    }
  }
  const moves = [...s.cashMoves];
  const sum = (kind: string) =>
    moves.filter((m) => m.kind === kind).reduce((total, m) => total.plus(m.amount), zero);
  const money = (d: { toFixed(n: number): string }) => d.toFixed(2);
  const sales = [...orders].filter((o) => o.refundOf === null || o.refundOf === undefined);
  return {
    kind: s.state === 'open' ? 'X' : 'Z',
    name: s.name,
    shop: s.shop.name,
    cashier: s.cashier.name,
    openedAt: s.openedAt?.toISOString() ?? null,
    closedAt: s.closedAt?.toISOString() ?? null,
    openingCash: money(s.openingCash),
    sales: { count: salesCount, total: money(salesTotal) },
    returns: { count: returnCount, total: money(returnTotal) },
    byMethod: [...methods.entries()].map(([method, m]) => ({
      method,
      name: m.name,
      kind: m.kind,
      sales: money(m.sales),
      returns: money(m.returns),
      net: money(m.sales.minus(m.returns)),
    })),
    cashIn: money(sum('in')),
    cashOut: money(sum('out')),
    expectedCash: money(s.expectedCash ?? zero),
    closingCash:
      s.closingCash === null || s.closingCash === undefined ? null : money(s.closingCash),
    closingDifference:
      s.closingDifference === null || s.closingDifference === undefined
        ? null
        : money(s.closingDifference),
    overrides,
    first: sales[0]?.name ?? null,
    last: sales.at(-1)?.name ?? null,
  };
}

const textOrNull = (v: unknown): string | null =>
  v === null || v === undefined ? null : String(v);

/** The receipt in a few lines of text (a text message, an email's plain part). */
function receiptText(order: Record<string, unknown>): string {
  const lines = (order['lines'] as { name: string; quantity: string; subtotal: string }[]).map(
    (l) => `${l.name} × ${l.quantity}: ${l.subtotal}`,
  );
  return [
    `Receipt ${String(order['name'])}`,
    ...lines,
    `Total ${String(order['total'])} (taxes ${String(order['amountTax'])})`,
    `Paid ${String(order['amountPaid'])}, change ${String(order['change'])}`,
  ].join(NEWLINE);
}
const NEWLINE = String.fromCharCode(10);

function sessionOut(raw: unknown): Record<string, unknown> {
  const s = raw as Record<string, unknown>;
  return {
    id: s['id'],
    name: String(s['name'] ?? ''),
    state: String(s['state'] ?? ''),
    openingCash: String(s['openingCash'] ?? '0'),
    expectedCash: textOrNull(s['expectedCash']),
    closingCash: textOrNull(s['closingCash']),
    closingDifference: textOrNull(s['closingDifference']),
    orderCount: typeof s['orderCount'] === 'number' ? s['orderCount'] : 0,
    total: String(s['total'] ?? '0'),
  };
}

/** What the paid returns of a sale took back, by product. */
async function returnedOf(
  env: Env,
  sale: number,
): Promise<Map<number, ReturnType<typeof orm.toDecimal>>> {
  const back = new Map<number, ReturnType<typeof orm.toDecimal>>();
  const refunds = await (
    await env.model('pos.order').search({ where: { refundOf: sale, state: 'paid' } as never })
  ).load({ lines: true });
  for (const r of refunds)
    for (const l of r.lines)
      back.set(
        l.product.id as number,
        (back.get(l.product.id as number) ?? orm.toDecimal(0)).plus(l.quantity.abs()),
      );
  return back;
}

async function orderOut(env: Env, id: Id<'pos.order'>): Promise<Record<string, unknown>> {
  const [o] = await env.model('pos.order').browse([id]).load({ lines: true, payments: true });
  if (o === undefined) throw new HttpProblem(404, 'missing-record', 'Not found', 'No such sale.');
  const returned =
    o.refundOf === null || o.refundOf === undefined ? await returnedOf(env, o.id) : new Map();
  return {
    id: o.id,
    name: o.name,
    state: o.state,
    total: o.total?.toString() ?? '0',
    amountTax: o.amountTax?.toString() ?? '0',
    amountPaid: o.amountPaid?.toString() ?? '0',
    change: o.change?.toString() ?? '0',
    lines: [...o.lines].map((l) => ({
      product: l.product.id,
      name: l.name,
      quantity: l.quantity.toString(),
      priceUnit: l.priceUnit.toString(),
      subtotal: l.subtotal?.toString() ?? '0',
      returned: (returned.get(l.product.id as number) ?? orm.toDecimal(0)).toString(),
    })),
    refund: o.refundOf !== null && o.refundOf !== undefined,
    payments: [...o.payments].map((p) => ({ method: p.method.id, amount: p.amount.toString() })),
  };
}
