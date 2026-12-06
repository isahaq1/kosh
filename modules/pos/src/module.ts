/**
 * The data layer of Counter (RFC 0021): shops with their payment methods, the cashier's sessions with opening and
 * closing counts, and the orders sold at the counter — lines with taxes, several payments and the change given —
 * each accepted once by the device's client id (sales queued offline arrive later, in order). What a closed session
 * means to Stockroom and Accounting is the bridges' (`pos_stock`, `pos_account`).
 */

import { accountingShutro } from '@kosh/accounting';
import { contactsShutro } from '@kosh/contacts';
import { messagingShutro } from '@kosh/messaging';
import { productShutro } from '@kosh/product';
import { emitting } from '@kosh/server';
import { type Decimal, type Id, orm } from '@kosh/server/orm';
import {
  check,
  compute,
  defineModel,
  defineModule,
  type Env,
  f,
  method,
  type Records,
  records,
} from './.kosh/bindings.js';
import { bookSessions } from './accounting.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;
const me = { $env: 'uid' } as const;
const ZERO: Decimal = orm.toDecimal(0);

/** A monetary value's amount (a Money object or a plain Decimal), or null. */
export function amountOf(value: unknown): Decimal | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object' && 'amount' in value) return (value as { amount: Decimal }).amount;
  return value as Decimal;
}

/**
 * The company's active contacts an email or a phone number points at (at most `limit`): a number matched on its
 * digits however it was written, and on its last ten when both have them — `01711000111` finds `+880 1711-000111`.
 */
async function customerIds(
  env: Env,
  company: number,
  wanted: string,
  limit: number,
): Promise<number[]> {
  if (wanted.includes('@'))
    return (
      await env.sql<{ id: number }>`
        SELECT id FROM res_partner
         WHERE active AND (company_id IS NULL OR company_id = ${company})
           AND lower(email) = ${wanted.toLowerCase()} LIMIT ${limit}`
    ).map((r) => Number(r.id));
  const digits = wanted.replace(/\D/g, '');
  if (digits.length < 6 || digits.length !== wanted.replace(/[\s+\-().]/g, '').length) return [];
  const tail = digits.length >= 10 ? digits.slice(-10) : null;
  return (
    await env.sql<{ id: number }>`
      SELECT id FROM res_partner p,
             LATERAL (SELECT regexp_replace(coalesce(p.phone, ''), '[^0-9]', '', 'g') AS a,
                             regexp_replace(coalesce(p.mobile, ''), '[^0-9]', '', 'g') AS b) n
       WHERE p.active AND (p.company_id IS NULL OR p.company_id = ${company})
         AND (n.a = ${digits} OR n.b = ${digits}
           OR (${tail}::text IS NOT NULL AND (right(n.a, 10) = ${tail} OR right(n.b, 10) = ${tail})))
       LIMIT ${limit}`
  ).map((r) => Number(r.id));
}

export const PosShop = defineModel('pos.shop', {
  label: 'Shop',
  recName: 'name',
  order: ['name asc'],
  companyScoped: { required: true },
  archivable: true,
  access: { 'pos.cashier': ['read'], 'pos.manager': [...ALL, 'export'] },
  fields: {
    /** Its prices (RFC 0028 §3.1): the shop's price list, else list prices; a customer's own list wins. */
    pricelist: f.many2one('product.pricelist', {
      ondelete: 'restrict',
      label: 'Price list',
      help: 'The till prices products by this list; a sale for a customer with a list of their own uses theirs.',
    }),
    name: f.char({ required: true }),
    /** Prices on the register include the taxes (a shop) or not (a wholesale counter). */
    pricesIncludeTax: f.boolean({ default: true, label: 'Prices include taxes' }),
    salesJournal: f.many2one('account.journal', { ondelete: 'restrict', label: 'Sales journal' }),
    methods: f.one2many('pos.payment.method', 'shop', { label: 'Payment methods' }),
    sessions: f.one2many('pos.session', 'shop'),
    /** The receipt's footer line (thanks, the return policy). */
    receiptFooter: f.char({ size: 200, label: 'Receipt footer' }),
    displayMessage: f.char({
      size: 200,
      label: 'Customer display message',
      help: 'What the screen facing the customer shows between sales: a welcome, today’s offer.',
    }),
    // RFC 0040: the loose goods and bags a cashier rings up without a barcode, one tap or one key away.
    // RFC 0040 §4: the payment screen — the notes the cashier taps, and whether the receipt prints by itself.
    cashNotes: f.char({
      size: 80,
      default: '1000,500,200,100,50,20,10',
      label: 'Cash notes',
      help: 'The notes and coins tapped to count the cash a customer hands over, largest first, separated by commas.',
    }),
    cashierDiscount: f.decimal({
      scale: 2,
      required: true,
      default: '0',
      label: 'Cashier discount limit %',
      help: 'The line discount a cashier gives alone; beyond it, and for any other price, a manager’s PIN.',
    }),
    receiptPrinting: f.selection(
      { ask: 'With a button', always: 'By itself', off: 'Never' },
      {
        required: true,
        default: 'ask',
        label: 'Print the receipt',
        help: 'After each sale: a Print button, printed by itself on the register’s printer, or not at all.',
      },
    ),
    // RFC 0040 §2: the labels of the shop's scale — an EAN-13 of a prefix, the item's code, the weight or price.
    weightPrefix: f.char({
      size: 2,
      default: '21',
      label: 'Weight labels start with',
      help: 'The two digits (20–29) the scale prints before the item and its weight in grams. Empty: none.',
    }),
    pricePrefix: f.char({
      size: 2,
      default: '22',
      label: 'Price labels start with',
      help: 'The two digits (20–29) the scale prints before the item and its price. Empty: none.',
    }),
    scaleItemDigits: f.integer({
      default: 5,
      label: 'Digits of the item',
      help: 'How many digits of the label are the item: the number of its product code (P00012 is 00012). From 4 to 6.',
    }),
    quickKeys: f.many2many('product.product', {
      relation: 'pos_shop_quick_key',
      label: 'Quick keys',
      help: 'Products without a barcode rung up most — loose vegetables, eggs, a bag — shown under the sale.',
    }),
    /** Where a closing's cash difference goes (a gain or a loss); the income account otherwise. */
    differenceAccount: f.many2one('account.account', {
      ondelete: 'restrict',
      label: 'Cash difference account',
    }),
  },
  methods: {
    /**
     * The key of the receipt template each of these shops prints (`<module>.<key>`). The Counter's own here; a
     * localization overrides it (`l10n_bd_pos`: the Mushak 6.3 receipt for shops that issue it).
     */
    receiptTemplate: method('pos.shop', async function (this: unknown): Promise<
      Map<number, string>
    > {
      const shops = this as { readonly ids: readonly number[] };
      return new Map(shops.ids.map((id) => [id, 'pos.receipt']));
    }),
    /**
     * Payment through a provider at the till (RFC 0021, Counter step 4): the methods (of these shops) that are
     * paid on a provider's page the customer opens from a QR code, not typed in by the cashier. None here;
     * `pos_payment` says so for the methods given a payment provider.
     */
    providerMethods: method('pos.shop', async (): Promise<number[]> => []),
    /**
     * Asks a provider for a payment of `amount` by `method` in `session`: the reference to follow it by and
     * the page the customer pays on. Nothing here (`null`); `pos_payment` starts it. As the system.
     */
    requestPayment: method(
      'pos.shop',
      async (_input: PaymentAsked): Promise<PaymentStarted | null> => null,
    ),
    /**
     * How the customer pays each provider method (of these shops): from a QR code (the default), from a
     * request sent to their phone, or on a card terminal. Nothing here; `pos_payment` says. As the system.
     */
    paymentWays: method('pos.shop', async (): Promise<Map<number, PaymentWay>> => new Map()),
    /** Where a payment asked for in `session` stands; `null`: no such payment there. As the system. */
    paymentState: method(
      'pos.shop',
      async (
        _session: number,
        _reference: string,
      ): Promise<{ state: string; amount: string; error: string | null } | null> => null,
    ),
    /**
     * What another app takes off a sale being rung up (RFC 0034 §2.6): the inputs it offers the cashier, the
     * lines below zero it adds for what was asked, and what it could not take, in words. Nothing here;
     * `pos_loyalty` adds promotions, points and gift cards. With `strict`, what cannot be taken is a problem
     * the sale stops on; without, the quote goes on without it. Called as the system, for every quote and sale.
     */
    saleExtras: method(
      'pos.shop',
      async (
        _sale: ExtrasSale,
        _asked: Readonly<Record<string, string>>,
        _strict: boolean,
      ): Promise<SaleExtras> => ({ fields: [], lines: [], problems: [], token: null }),
    ),
    /**
     * The customer a cashier names at the till: **one** contact that what was typed points at exactly — a phone
     * number (its digits) or an email address —, or none. Never a list: a till is not a way to browse the
     * customers. An app that knows customers another way adds it (`pos_loyalty`: a loyalty card's number, and
     * says what the card holds in `note`). Called as the system, in the shop's company.
     */
    findCustomer: method('pos.shop', async function (this: unknown, typed: string): Promise<{
      partner: number;
      name: string;
      note: string | null;
    } | null> {
      const shops = this as Records<'pos.shop'>;
      const env = shops.env as unknown as Env;
      const [shop] = await shops.load({ company: true });
      const company = Number(shop?.company.id ?? 0);
      const wanted = typed.trim();
      // A contact picked from the till's list: `partner:<id>`, still the company's and active.
      const picked = /^partner:(\d{1,12})$/.exec(wanted);
      const ids = picked
        ? (
            await env.sql<{ id: number }>`
              SELECT id FROM res_partner
               WHERE id = ${Number(picked[1])} AND active
                 AND (company_id IS NULL OR company_id = ${company})`
          ).map((r) => Number(r.id))
        : await customerIds(env, company, wanted, 2);
      const found =
        ids.length === 0
          ? []
          : await env
              .model('res.partner')
              .browse(ids as never)
              .load(['name']);
      const [one, another] = [...found];
      // Two contacts with the number: the till asks which (`customerChoices`).
      if (one === undefined || another !== undefined) return null;
      return { partner: one.id as number, name: one.name, note: null };
    }),
    /**
     * The contacts a cashier may mean, when what they typed names nobody or more than one: by name, email or phone,
     * the company's and active, at most `limit`, with the end of their number and their city to tell them apart.
     */
    customerChoices: method(
      'pos.shop',
      async function (
        this: unknown,
        typed: string,
        limit: number,
      ): Promise<{ partner: number; name: string; hint: string }[]> {
        const shops = this as Records<'pos.shop'>;
        const env = shops.env as unknown as Env;
        const [shop] = await shops.load({ company: true });
        const company = Number(shop?.company.id ?? 0);
        const wanted = typed.trim();
        const exact = await customerIds(env, company, wanted, limit);
        const like = `%${wanted.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
        const named = (
          await env.sql<{ id: number }>`
          SELECT id FROM res_partner
           WHERE active AND (company_id IS NULL OR company_id = ${company})
             AND (name ILIKE ${like} OR email ILIKE ${like})
           ORDER BY name LIMIT ${limit}`
        ).map((r) => Number(r.id));
        const ids = [...new Set([...exact, ...named])].slice(0, limit);
        if (ids.length === 0) return [];
        const rows = await env
          .model('res.partner')
          .browse(ids as never)
          .load(['name', 'phone', 'mobile', 'city']);
        return [...rows].map((r) => {
          const digits = String(r.phone ?? r.mobile ?? '').replace(/\D/g, '');
          return {
            partner: r.id as number,
            name: r.name,
            hint: [digits.length >= 4 ? `…${digits.slice(-4)}` : '', r.city ?? '']
              .filter((x) => x !== '')
              .join(' · '),
          };
        });
      },
    ),
  },
  constraints: {
    scaleLabels: {
      ...check('pos.shop', ['weightPrefix', 'pricePrefix', 'scaleItemDigits'], (shops) =>
        [...shops]
          .filter((s) => {
            const prefix = (p: string | null) => p === null || p === '' || /^2\d$/.test(p);
            const digits = s.scaleItemDigits ?? 5;
            return (
              !prefix(s.weightPrefix) ||
              !prefix(s.pricePrefix) ||
              digits < 4 ||
              digits > 6 ||
              ((s.weightPrefix ?? '') !== '' && s.weightPrefix === s.pricePrefix)
            );
          })
          .map((s) => s.id),
      ),
      message:
        'Scale labels start with two digits from 20 to 29, different for weights and prices, and name the item in 4 to 6 digits.',
    },
    cashierDiscount: {
      ...check('pos.shop', ['cashierDiscount'], (shops) =>
        [...shops]
          .filter((s) => s.cashierDiscount.lt(0) || s.cashierDiscount.gt(100))
          .map((s) => s.id),
      ),
      message: 'The cashier discount limit is a percentage from 0 to 100.',
    },
    cashNotes: {
      ...check('pos.shop', ['cashNotes'], (shops) =>
        [...shops]
          .filter(
            (s) =>
              (s.cashNotes ?? '').trim() !== '' &&
              !(s.cashNotes ?? '')
                .split(',')
                .every((n) => /^\d+(\.\d{1,2})?$/.test(n.trim()) && Number(n) > 0),
          )
          .map((s) => s.id),
      ),
      message: 'Cash notes are amounts above zero separated by commas: 1000,500,100.',
    },
  },
});

/** A payment asked of a provider at the till. */
export interface PaymentAsked {
  readonly session: number;
  readonly method: number;
  /** A decimal string, above zero. */
  readonly amount: string;
  /** The customer's phone number, for a method whose request is sent to their phone. */
  readonly phone?: string;
}

/** How the customer pays a provider method at the till. */
export type PaymentWay = 'qr' | 'phone' | 'terminal';

/** A payment a provider was asked for: the reference to follow it by, and how it reaches the customer. */
export interface PaymentStarted {
  readonly reference: string;
  /** The page the customer pays on (a QR code at the till); empty when the request was sent to them. */
  readonly url: string;
  readonly way?: PaymentWay;
}

/** A sale being rung up, as an app that takes something off it reads it. Amounts in hundredths. */
export interface ExtrasSale {
  readonly company: number;
  readonly partner: number | null;
  /** `YYYY-MM-DD`. */
  readonly date: string;
  /** What the sale comes to, taxes included, before anything is taken off. */
  readonly total: number;
  /** The goods, each at what the customer pays for it (taxes included). */
  readonly lines: readonly {
    readonly product: number;
    readonly category: number | null;
    readonly quantity: number;
    readonly amount: number;
  }[];
}

/** An input the till shows for an app: a code to type, a number of points. Labels in the request's language. */
export interface ExtraField {
  readonly key: string;
  readonly label: string;
  readonly kind: 'text' | 'number';
  readonly hint: string | null;
  /** The most that can be typed (a number field). */
  readonly max: number | null;
}

/** What an app takes off a sale. */
export interface SaleExtras {
  readonly fields: readonly ExtraField[];
  /** Each a line below zero on the sale: `amount` is what it takes off, in hundredths, above zero. */
  readonly lines: readonly {
    readonly kind: string;
    readonly product: number;
    readonly name: string;
    readonly amount: number;
  }[];
  /** What was asked and could not be taken, by field, in words. */
  readonly problems: readonly { readonly field: string; readonly say: string }[];
  /** For the app itself, once the sale is paid (`extrasKept`). */
  readonly token: unknown;
}

/** How a shop takes money: cash, a card terminal, mobile money, a transfer; each to its journal. */
export const PosPaymentMethod = defineModel('pos.payment.method', {
  label: 'Payment method',
  recName: 'name',
  order: ['sequence asc', 'id asc'],
  archivable: true,
  access: { 'pos.cashier': ['read'], 'pos.manager': ALL },
  fields: {
    shop: f.many2one('pos.shop', { required: true, ondelete: 'cascade' }),
    name: f.char({ required: true }),
    kind: f.selection(
      { cash: 'Cash', card: 'Card', mobile: 'Mobile money', transfer: 'Bank transfer' },
      {
        required: true,
        default: 'cash',
        help: 'The kind of payment; only cash payments count toward the cash expected in the drawer.',
      },
    ),
    journal: f.many2one('account.journal', { ondelete: 'restrict' }),
    sequence: f.integer({ required: true, default: 10 }),
  },
});

export const PosSession = defineModel('pos.session', {
  label: 'Session',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'cashier', 'closingDifference'],
  access: { 'pos.cashier': ['read', 'write', 'create'], 'pos.manager': [...ALL, 'export'] },
  rules: {
    // Cashiers see and work in their own sessions; managers every session.
    own: { groups: ['pos.cashier'], perms: ['read', 'write', 'create'], domain: { cashier: me } },
    all: { groups: ['pos.manager'], perms: [...ALL], domain: {} },
  },
  fields: {
    name: f.char({ required: true, sequence: 'pos.session' }),
    shop: f.many2one('pos.shop', { required: true, ondelete: 'restrict' }),
    cashier: f.many2one('res.users', { required: true, default: (env: Env) => env.userId }),
    openedAt: f.datetime({ required: true, default: () => new Date(), label: 'Opened' }),
    closedAt: f.datetime({ label: 'Closed' }),
    /** The cash in the drawer when the session opened. */
    openingCash: f.decimal({ scale: 2, required: true, default: '0', label: 'Opening cash' }),
    /** The cash counted when closing. */
    closingCash: f.decimal({ scale: 2, label: 'Closing cash counted' }),
    expectedCash: f.decimal({
      scale: 2,
      store: true,
      label: 'Cash expected',
      help: 'The opening cash plus the cash taken on paid sales, less the change given back, plus the cash put in and less the cash taken out.',
      ...compute(
        'pos.session',
        'expectedCash',
        [
          'openingCash',
          'orders.state',
          'orders.change',
          'orders.payments.amount',
          'orders.payments.kind',
          'cashMoves.amount',
          'cashMoves.kind',
        ],
        (sessions) => {
          for (const s of sessions) {
            let cash = s.openingCash;
            // Cash put in (a float) or taken out (a supplier paid from the till) with its reason.
            for (const m of s.cashMoves)
              cash = m.kind === 'in' ? cash.plus(m.amount) : cash.minus(m.amount);
            for (const o of s.orders) {
              if (o.state !== 'paid') continue;
              for (const p of o.payments) if (p.kind === 'cash') cash = cash.plus(p.amount);
              if (o.change !== null) cash = cash.minus(o.change);
            }
            s.expectedCash = cash;
          }
        },
      ),
    }),
    closingDifference: f.decimal({
      scale: 2,
      store: true,
      label: 'Difference',
      help: 'The cash counted at closing less the cash expected; negative when cash is missing.',
      ...compute(
        'pos.session',
        'closingDifference',
        ['closingCash', 'expectedCash'],
        (sessions) => {
          for (const s of sessions)
            s.closingDifference =
              s.closingCash === null ? null : s.closingCash.minus(s.expectedCash ?? ZERO);
        },
      ),
    }),
    differenceReason: f.char({ size: 200, label: 'Difference explained' }),
    cashMoves: f.one2many('pos.cash.move', 'session', { label: 'Cash in and out' }),
    // The Z report (RFC 0040 §7): written once, when the session closes, so that it prints the same ever after.
    totals: f.one2many('pos.session.total', 'session', { label: 'By payment method' }),
    salesCount: f.integer({ label: 'Sales (count)' }),
    salesTotal: f.decimal({ scale: 2, label: 'Sales (amount)' }),
    returnCount: f.integer({ label: 'Returns (count)' }),
    returnTotal: f.decimal({ scale: 2, label: 'Returns (amount)' }),
    cashIn: f.decimal({ scale: 2, label: 'Cash put in' }),
    cashOut: f.decimal({ scale: 2, label: 'Cash taken out' }),
    firstSale: f.char({ size: 40, label: 'First sale' }),
    lastSale: f.char({ size: 40, label: 'Last sale' }),
    /** Wrong manager PINs typed at this register in a row; three pause it (RFC 0040 §6). */
    pinFailures: f.integer({ required: true, default: 0, label: 'Wrong PINs' }),
    pinPausedUntil: f.datetime({ label: 'PIN paused until' }),
    /** The journal entry of the closed session (one per session; none without a sales journal). */
    entry: f.many2one('account.move', { ondelete: 'set null', label: 'Journal entry' }),
    orders: f.one2many('pos.order', 'session'),
    orderCount: f.integer({
      store: true,
      label: 'Sales',
      ...compute('pos.session', 'orderCount', ['orders.state'], (sessions) => {
        for (const s of sessions)
          s.orderCount = [...s.orders].filter((o) => o.state === 'paid').length;
      }),
    }),
    total: f.decimal({
      scale: 2,
      store: true,
      label: 'Sold',
      help: 'The total of the session’s paid sales.',
      ...compute('pos.session', 'total', ['orders.state', 'orders.total'], (sessions) => {
        for (const s of sessions)
          s.total = [...s.orders]
            .filter((o) => o.state === 'paid')
            .reduce((sum, o) => sum.plus(o.total ?? ZERO), ZERO);
      }),
    }),
    state: f.state({
      help: 'Open while the cashier sells; closed once the cash in the drawer is counted.',
      states: { open: 'Open', closed: 'Closed' },
      initial: 'open',
      transitions: {
        close: emitting('pos.session.closed', {
          from: ['open'],
          to: 'closed',
          guard: records('pos.session', async (sessions) =>
            // Loaded here: the guard also runs for the next-step guidance, on a record nothing else has read.
            (await sessions.load(['closingCash'])).filter((s) => s.closingCash === null),
          ),
          message: 'Count the cash in the drawer before closing.',
          before: records('pos.session', async (sessions): Promise<void> => {
            const open = (await sessions.load({ orders: true })).filter((s) =>
              [...s.orders].some((o) => o.state === 'draft'),
            );
            if (open.length > 0)
              throw new orm.ValidationError(
                'pos.session',
                ['state'],
                'A sale is still being paid; finish or void it before closing.',
                'Open the register and finish the sale.',
              );
          }),
          after: records('pos.session', async (sessions): Promise<void> => {
            await sessions.write({ closedAt: new Date() } as never);
            const env = sessions.env as unknown as Env;
            await env.flush();
            // The entry reads journals, accounts and taxes a cashier may not: booked as the system, audited.
            await env.asSuperuser({ reason: 'counter session books' }, (su) =>
              bookSessions(su, sessions.ids),
            );
            await env.model('pos.session').browse(sessions.ids).closed();
          }),
        }),
      },
    }),
  },
  methods: {
    /** Runs once these sessions are closed. Nothing here; `pos_stock` and `pos_account` act on it. */
    closed: method('pos.session', async (): Promise<void> => undefined),
  },
  constraints: {
    oneOpenPerCashier: {
      ...check('pos.session', ['cashier', 'state'], async (sessions) => {
        const env = sessions.env as unknown as Env;
        const out: Id<'pos.session'>[] = [];
        for (const s of sessions) {
          if (s.state !== 'open') continue;
          const others = await env.model('pos.session').search({
            where: { cashier: s.cashier.id, state: 'open', id: { ne: s.id } },
            limit: 1,
          });
          if (others.length > 0) out.push(s.id);
        }
        return out;
      }),
      message: 'This cashier already has an open session; close it first.',
    },
    explainedDifference: {
      ...check(
        'pos.session',
        ['closingDifference', 'differenceReason', 'state'],
        async (sessions) =>
          sessions
            .filter(
              (s) =>
                s.state === 'closed' &&
                s.closingDifference !== null &&
                !s.closingDifference.isZero() &&
                (s.differenceReason === null || s.differenceReason.trim() === ''),
            )
            .map((s) => s.id),
      ),
      message: 'Say why the cash counted differs from the cash expected.',
    },
  },
});

/** Taxes of a line: percentages add up on the untaxed amount; fixed taxes per unit add to it. */
function taxesOnLine(
  untaxedOrGross: Decimal,
  quantity: Decimal,
  taxes: readonly {
    readonly amountType: string;
    readonly rate: Decimal;
    readonly fixedAmount: Decimal;
  }[],
  included: boolean,
): { untaxed: Decimal; tax: Decimal } {
  const percent = taxes
    .filter((t) => t.amountType === 'percent')
    .reduce((sum, t) => sum.plus(t.rate), ZERO);
  const fixed = taxes
    .filter((t) => t.amountType === 'fixed')
    .reduce((sum, t) => sum.plus(t.fixedAmount.times(quantity)), ZERO);
  if (!included) {
    const tax = untaxedOrGross.times(percent).div(100).plus(fixed);
    return { untaxed: untaxedOrGross, tax };
  }
  // The price holds the taxes: the untaxed part is what remains once the percentage and the fixed part are out.
  const untaxed = untaxedOrGross.minus(fixed).times(100).div(percent.plus(100));
  return {
    untaxed: untaxed.toDecimalPlaces(2),
    tax: untaxedOrGross.minus(untaxed.toDecimalPlaces(2)),
  };
}

export const PosOrder = defineModel('pos.order', {
  label: 'Sale',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'total'],
  access: { 'pos.cashier': ['read', 'write', 'create'], 'pos.manager': [...ALL, 'export'] },
  rules: {
    own: {
      groups: ['pos.cashier'],
      perms: ['read', 'write', 'create'],
      domain: { 'session.cashier': me },
    },
    all: { groups: ['pos.manager'], perms: [...ALL], domain: {} },
  },
  fields: {
    name: f.char({ required: true, sequence: 'pos.order' }),
    session: f.many2one('pos.session', { required: true, ondelete: 'restrict' }),
    /** The id the device gave the sale: a sale queued offline is accepted once. */
    clientId: f.char({ size: 64, label: 'Device reference' }),
    partner: f.many2one('res.partner', { ondelete: 'set null', label: 'Customer' }),
    date: f.datetime({ required: true, default: () => new Date() }),
    lines: f.one2many('pos.order.line', 'order'),
    payments: f.one2many('pos.order.payment', 'order'),
    /** Copied from the shop when the sale is made: how its prices were shown. */
    pricesIncludeTax: f.boolean({ default: true, label: 'Prices include taxes' }),
    /** The sale this one refunds, if any (its quantities are negative). */
    refundOf: f.many2one('pos.order', { ondelete: 'set null', label: 'Refund of' }),
    refunds: f.one2many('pos.order', 'refundOf'),
    /** Why the customer brought it back (a refund). */
    refundReason: f.char({ size: 200, label: 'Refund reason' }),
    note: f.char({ size: 200 }),
    amountUntaxed: f.decimal({
      scale: 2,
      store: true,
      label: 'Untaxed',
      help: 'The sum of the lines’ amounts before taxes.',
      ...compute('pos.order', 'amountUntaxed', ['lines.subtotal'], (orders) => {
        for (const o of orders)
          o.amountUntaxed = [...o.lines].reduce((sum, l) => sum.plus(l.subtotal ?? ZERO), ZERO);
      }),
    }),
    amountTax: f.decimal({
      scale: 2,
      store: true,
      label: 'Taxes',
      help: 'The sum of the taxes on the lines.',
      ...compute('pos.order', 'amountTax', ['lines.taxAmount'], (orders) => {
        for (const o of orders)
          o.amountTax = [...o.lines].reduce((sum, l) => sum.plus(l.taxAmount ?? ZERO), ZERO);
      }),
    }),
    total: f.decimal({
      scale: 2,
      store: true,
      label: 'Total',
      help: 'What the customer pays: the untaxed amount plus the taxes.',
      ...compute('pos.order', 'total', ['amountUntaxed', 'amountTax'], (orders) => {
        for (const o of orders) o.total = (o.amountUntaxed ?? ZERO).plus(o.amountTax ?? ZERO);
      }),
    }),
    amountPaid: f.decimal({
      scale: 2,
      store: true,
      label: 'Paid',
      help: 'The sum of the payments received for the sale.',
      ...compute('pos.order', 'amountPaid', ['payments.amount'], (orders) => {
        for (const o of orders)
          o.amountPaid = [...o.payments].reduce((sum, p) => sum.plus(p.amount), ZERO);
      }),
    }),
    /** What the cashier gives back when the payments exceed the total (cash only). */
    change: f.decimal({
      scale: 2,
      store: true,
      label: 'Change',
      help: 'What the cashier gives back when the payments exceed the total.',
      ...compute('pos.order', 'change', ['amountPaid', 'total'], (orders) => {
        for (const o of orders) {
          const over = (o.amountPaid ?? ZERO).minus(o.total ?? ZERO);
          o.change = over.gt(0) && (o.total ?? ZERO).gte(0) ? over : ZERO;
        }
      }),
    }),
    state: f.state({
      help: 'Being paid while the sale is at the register; paid once the payments cover the total, or voided when it is abandoned.',
      states: { draft: 'Being paid', paid: 'Paid', void: 'Voided' },
      initial: 'draft',
      transitions: {
        pay: {
          from: ['draft'],
          to: 'paid',
          guard: records('pos.order', async (orders) =>
            (await orders.load({ lines: true, session: true })).filter(
              (o) =>
                [...o.lines].length === 0 ||
                ((o.total ?? ZERO).gte(0)
                  ? (o.amountPaid ?? ZERO).lt(o.total ?? ZERO)
                  : !(o.amountPaid ?? ZERO).eq(o.total ?? ZERO)) ||
                o.session.state !== 'open',
            ),
          ),
          message:
            'A sale is paid when its lines are in, the payments cover the total and the session is open.',
          after: records('pos.order', async (orders): Promise<void> => {
            for (const id of orders.ids) await orders.env.emit('pos.order.paid', { id });
          }),
        },
        void: { from: ['draft'], to: 'void' },
      },
    }),
  },
  methods: {
    /**
     * A sale with extras was paid: the app that worked them out keeps what it must (`token` is what its
     * `saleExtras` returned) — points and gift cards are held for this sale. Nothing here. As the system.
     */
    extrasKept: method('pos.order', async (_token: unknown): Promise<void> => undefined),
    /**
     * The payments of a sale that need proof — money a provider received — are checked, and the proof is
     * taken for this sale so that it pays no other. Returns what is wrong, in words, or `null`. Nothing to
     * check here; `pos_payment` checks the methods that have a provider. As the system, before the sale is paid.
     */
    settlePayments: method('pos.order', async (): Promise<string | null> => null),
    /**
     * What a paid sale came from, for the app that sent it there (`{ kind: 'tab', … }` from the Restaurant): run as the
     * system in the sale's transaction once it is paid; a reason refuses the whole sale. None by default.
     */
    fromOrigin: method(
      'pos.order',
      async (_origin: Readonly<Record<string, unknown>>): Promise<string | null> => null,
    ),
  },
  sqlConstraints: {
    oneClientId: {
      unique: ['session', 'clientId'],
      where: orm.sql`client_id IS NOT NULL`,
      message: 'This sale was already received from the device.',
    },
  },
});

/** The untaxed amount and the tax of a line, from its price, quantity, discount, taxes and the shop's pricing. */
const lineAmounts = compute(
  'pos.order.line',
  ['subtotal', 'taxAmount'],
  [
    'quantity',
    'priceUnit',
    'discount',
    'taxes.rate',
    'taxes.amountType',
    'taxes.fixedAmount',
    'order.pricesIncludeTax',
  ],
  (lines) => {
    for (const l of lines) {
      const gross = l.priceUnit
        .times(l.quantity)
        .times(orm.toDecimal(100).minus(l.discount))
        .div(100);
      const { untaxed, tax } = taxesOnLine(
        gross,
        l.quantity,
        [...l.taxes],
        l.order.pricesIncludeTax === true,
      );
      l.subtotal = untaxed.toDecimalPlaces(2);
      l.taxAmount = tax.toDecimalPlaces(2);
    }
  },
);

export const PosOrderLine = defineModel('pos.order.line', {
  label: 'Sale line',
  order: ['id asc'],
  access: { 'pos.cashier': ['read', 'write', 'create', 'unlink'], 'pos.manager': ALL },
  fields: {
    order: f.many2one('pos.order', { required: true, ondelete: 'cascade' }),
    product: f.many2one('product.product', { required: true, ondelete: 'restrict' }),
    name: f.char({ required: true, label: 'Description' }),
    quantity: f.decimal({ scale: 3, required: true, default: '1' }),
    /** The unit price as shown on the register (taxes included when the shop's prices include them). */
    priceUnit: f.decimal({ scale: 2, required: true, default: '0', label: 'Unit price' }),
    discount: f.decimal({ scale: 2, required: true, default: '0', label: 'Discount %' }),
    /** Who allowed a price or a discount beyond the cashier's, and why (RFC 0040 §6). */
    approvedBy: f.many2one('res.users', { ondelete: 'restrict', label: 'Price allowed by' }),
    overrideReason: f.char({ size: 200, label: 'Why the price changed' }),
    /** What another app took off the sale: a promotion, points, a gift card (`saleExtras`). */
    extra: f.char({
      size: 20,
      label: 'Taken off as',
      help: 'Set on a line another app added to take something off the sale: a promotion, points, a gift card. Such a sale is refunded whole.',
    }),
    taxes: f.many2many('account.tax', { relation: 'pos_line_tax_rel' }),
    subtotal: f.decimal({
      scale: 2,
      store: true,
      label: 'Untaxed',
      help: 'The line’s amount before taxes, after the discount.',
      ...lineAmounts,
    }),
    taxAmount: f.decimal({
      scale: 2,
      store: true,
      label: 'Tax',
      help: 'The taxes on this line, after the discount.',
      ...lineAmounts,
    }),
  },
});

export const PosOrderPayment = defineModel('pos.order.payment', {
  label: 'Payment',
  order: ['id asc'],
  access: { 'pos.cashier': ['read', 'write', 'create', 'unlink'], 'pos.manager': ALL },
  fields: {
    order: f.many2one('pos.order', { required: true, ondelete: 'cascade' }),
    method: f.many2one('pos.payment.method', { required: true, ondelete: 'restrict' }),
    amount: f.decimal({ scale: 2, required: true }),
    /** The provider's or terminal's reference (a bKash transaction id, a card slip). */
    reference: f.char({ size: 80 }),
    /** The method's kind, kept on the payment so a session's cash adds up without a second hop. */
    kind: f.selection(
      { cash: 'Cash', card: 'Card', mobile: 'Mobile money', transfer: 'Bank transfer' },
      {
        store: true,
        help: 'The kind of the payment’s method, copied from the method.',
        ...compute('pos.order.payment', 'kind', ['method.kind'], (payments) => {
          for (const p of payments) p.kind = p.method.kind;
        }),
      },
    ),
  },
  constraints: {
    methodOfTheShop: {
      ...check('pos.order.payment', ['method', 'order'], async (payments) =>
        (await payments.load({ method: true, order: { session: true } }))
          .filter((p) => p.method.shop.id !== p.order.session.shop.id)
          .map((p) => p.id),
      ),
      message: 'The payment method belongs to another shop.',
    },
  },
});

/**
 * A manager's PIN (RFC 0040 §6): 4 to 6 digits typed at a register to allow what a cashier may not do alone. Kept as
 * a salted scrypt hash, set by the manager, read only by the server.
 */
export const PosPin = defineModel('pos.pin', {
  label: 'Manager PIN',
  order: ['id asc'],
  access: {},
  fields: {
    user: f.many2one('res.users', { required: true, ondelete: 'cascade' }),
    pinHash: f.char({ size: 200, required: true, label: 'PIN (hashed)' }),
    setAt: f.datetime({ required: true, default: () => new Date(), label: 'Set' }),
  },
  sqlConstraints: {
    onePin: { unique: ['user'], message: 'A manager has one PIN.' },
  },
});

/**
 * What a manager allowed at a register with their PIN (RFC 0040 §6): a price or a discount on a sale, or cash
 * taken out of the drawer — with the reason, the cashier and the manager. Each is used once, within 15 minutes.
 */
export const PosApproval = defineModel('pos.approval', {
  label: 'Manager approval',
  order: ['id desc'],
  companyScoped: { required: true },
  access: { 'pos.cashier': ['read'], 'pos.manager': ['read', 'export'] },
  rules: {
    own: { groups: ['pos.cashier'], perms: ['read'], domain: { 'session.cashier': me } },
    all: { groups: ['pos.manager'], perms: ['read'], domain: {} },
  },
  fields: {
    session: f.many2one('pos.session', { required: true, ondelete: 'cascade' }),
    action: f.selection(
      {
        override: 'Price or discount',
        cash_out: 'Cash out of the drawer',
        void: 'A held sale voided',
      },
      { required: true, help: 'What the manager allowed.' },
    ),
    reason: f.char({ size: 200, required: true }),
    manager: f.many2one('res.users', { required: true, ondelete: 'restrict' }),
    cashier: f.many2one('res.users', { required: true, ondelete: 'restrict' }),
    at: f.datetime({ required: true, default: () => new Date(), label: 'Allowed at' }),
    order: f.many2one('pos.order', { ondelete: 'set null', label: 'Used on sale' }),
    used: f.boolean({ required: true, default: false }),
  },
});

/** A session's figures by payment method, written when it closes: the Z report's table (RFC 0040 §7). */
export const PosSessionTotal = defineModel('pos.session.total', {
  label: 'Session total by method',
  order: ['id asc'],
  access: { 'pos.cashier': ['read'], 'pos.manager': ['read'] },
  rules: {
    own: { groups: ['pos.cashier'], perms: ['read'], domain: { 'session.cashier': me } },
    all: { groups: ['pos.manager'], perms: ['read'], domain: {} },
  },
  fields: {
    session: f.many2one('pos.session', { required: true, ondelete: 'cascade' }),
    method: f.many2one('pos.payment.method', { required: true, ondelete: 'restrict' }),
    sales: f.decimal({ scale: 2, required: true, default: '0', label: 'Taken' }),
    returns: f.decimal({ scale: 2, required: true, default: '0', label: 'Paid back' }),
    net: f.decimal({ scale: 2, required: true, default: '0', label: 'Net' }),
  },
});

/** Cash put into the drawer (a float) or taken out (a supplier paid from the till), with its reason (§6). */
export const PosCashMove = defineModel('pos.cash.move', {
  label: 'Cash in or out',
  order: ['id asc'],
  companyScoped: { required: true },
  access: { 'pos.cashier': ['read', 'create'], 'pos.manager': [...ALL, 'export'] },
  rules: {
    own: { groups: ['pos.cashier'], perms: ['read', 'create'], domain: { 'session.cashier': me } },
    all: { groups: ['pos.manager'], perms: [...ALL], domain: {} },
  },
  fields: {
    session: f.many2one('pos.session', { required: true, ondelete: 'cascade' }),
    kind: f.selection(
      { in: 'Cash in', out: 'Cash out' },
      { required: true, help: 'Into or out of the drawer.' },
    ),
    amount: f.decimal({ scale: 2, required: true }),
    reason: f.char({ size: 200, required: true }),
    by: f.many2one('res.users', { required: true, default: (env: Env) => env.userId, label: 'By' }),
    approvedBy: f.many2one('res.users', { ondelete: 'restrict', label: 'Allowed by' }),
    at: f.datetime({ required: true, default: () => new Date(), label: 'At' }),
  },
  constraints: {
    positive: {
      ...check('pos.cash.move', ['amount'], (moves) =>
        [...moves].filter((m) => !m.amount.gt(0)).map((m) => m.id),
      ),
      message: 'Cash in or out is an amount above zero.',
    },
  },
});

/**
 * A sale put on hold at the register (RFC 0040 §6): the customer went back for something, the next one is served.
 * Its lines wait here — for any register of the shop, in this session or the next — until one recalls it, which
 * takes it away: a held sale is served once.
 */
export const PosHeld = defineModel('pos.held', {
  label: 'Held sale',
  recName: 'label',
  order: ['id asc'],
  companyScoped: { required: true },
  // Taken away by a recall, or voided with a manager's approval: never deleted through the API by a cashier.
  access: { 'pos.cashier': ['read', 'create'], 'pos.manager': ALL },
  fields: {
    shop: f.many2one('pos.shop', { required: true, ondelete: 'cascade' }),
    session: f.many2one('pos.session', { ondelete: 'set null', label: 'Held in session' }),
    label: f.char({
      size: 80,
      required: true,
      help: 'What the cashier calls it: the customer, or a number.',
    }),
    partner: f.many2one('res.partner', { ondelete: 'set null', label: 'Customer' }),
    /** `[{ product, quantity }]`: what was in the cart. */
    lines: f.json({ required: true, label: 'Lines' }),
    total: f.decimal({ scale: 2, required: true, default: '0', label: 'Total' }),
    heldBy: f.many2one('res.users', {
      required: true,
      default: (env: Env) => env.userId,
      label: 'Held by',
    }),
    heldAt: f.datetime({ required: true, default: () => new Date(), label: 'Held at' }),
  },
});

/**
 * What the customer display of a session shows (RFC 0040 §5): written by the register as the sale changes, read by
 * the display window, which follows the record through the realtime gateway. One per session.
 */
export const PosDisplay = defineModel('pos.display', {
  label: 'Customer display',
  order: ['id asc'],
  companyScoped: { required: true },
  access: { 'pos.cashier': ['read', 'write', 'create'], 'pos.manager': ALL },
  fields: {
    session: f.many2one('pos.session', { required: true, ondelete: 'cascade' }),
    /** The lines, the total, the payment's figures and the stage — as the register last sent them. */
    shows: f.json({ label: 'What it shows' }),
  },
  sqlConstraints: {
    oneDisplay: { unique: ['session'], message: 'A session has one customer display.' },
  },
});

export const posShutro = defineModule({
  name: 'pos',
  version: '0.1.0',
  depends: [productShutro, contactsShutro, accountingShutro, messagingShutro],
  groups: [
    orm.defineGroup({
      code: 'pos.cashier',
      label: 'Counter cashier',
      // Receipts are documents: cashiers read the templates.
      implies: ['product.user', 'contacts.user', 'reporting.user'],
    }),
    orm.defineGroup({ code: 'pos.manager', label: 'Counter manager', implies: ['pos.cashier'] }),
  ],
  permissions: [
    orm.definePermission({
      code: 'pos.refund_any',
      label: 'Refund any sale (not only those of one’s own open session)',
      groups: ['pos.manager'],
    }),
    orm.definePermission({
      code: 'pos.override',
      label:
        'Change prices and discounts and take cash out at the register without a PIN; set one’s own PIN',
      groups: ['pos.manager'],
    }),
  ],
  sequences: [
    orm.defineSequence({ code: 'pos.session', prefix: 'S/{year}/', padding: 5, reset: 'yearly' }),
    orm.defineSequence({ code: 'pos.order', prefix: 'R/{year}/', padding: 6, reset: 'yearly' }),
  ],
  models: [
    PosShop,
    PosPaymentMethod,
    PosSession,
    PosOrder,
    PosOrderLine,
    PosOrderPayment,
    PosHeld,
    PosDisplay,
    PosPin,
    PosApproval,
    PosCashMove,
    PosSessionTotal,
  ],
});
