/**
 * The data layer of the Restaurant (RFC 0038 step 9): a Counter shop with floors and tables, tabs opened at a table
 * with their lines by course, and the kitchen's view of what was sent. Tabs and lines are changed through the
 * Restaurant's routes, which keep the kitchen's rules (a line sent once; a sent line changed only with a manager's
 * approval); people read them through the API.
 */
import { posShutro } from '@kosh/pos';
import { type Decimal, orm } from '@kosh/server/orm';
import {
  check,
  compute,
  defineModel,
  defineModule,
  type Env,
  extendModel,
  f,
  type Records,
} from './.kosh/bindings.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;
const ZERO: Decimal = orm.toDecimal(0);

export const ShopRestaurant = extendModel('pos.shop', {
  fields: {
    restaurant: f.boolean({
      default: false,
      label: 'Restaurant',
      help: 'Sells at tables: floors and tables, tabs by course and the kitchen screen.',
    }),
    floors: f.one2many('pos.floor', 'shop', { label: 'Floors' }),
  },
});

/** A room of a restaurant: the terrace, the first floor. */
export const PosFloor = defineModel('pos.floor', {
  label: 'Floor',
  recName: 'name',
  order: ['sequence asc', 'id asc'],
  archivable: true,
  access: {
    'pos.cashier': ['read'],
    'pos_restaurant.kitchen': ['read'],
    'pos.manager': [...ALL, 'export', 'import'],
  },
  fields: {
    shop: f.many2one('pos.shop', { required: true, ondelete: 'cascade' }),
    name: f.char({ required: true, translate: true }),
    sequence: f.integer({ required: true, default: 10 }),
    tables: f.one2many('pos.table', 'floor', { label: 'Tables' }),
  },
});

/** A table, where it stands on its floor's plan, and how many it seats. */
export const PosTable = defineModel('pos.table', {
  label: 'Table',
  recName: 'name',
  order: ['floor asc', 'name asc'],
  archivable: true,
  access: {
    'pos.cashier': ['read'],
    'pos_restaurant.kitchen': ['read'],
    'pos.manager': [...ALL, 'export', 'import'],
  },
  fields: {
    floor: f.many2one('pos.floor', { required: true, ondelete: 'cascade' }),
    name: f.char({ required: true, size: 20, help: 'What the staff call it: T4, Window 2.' }),
    seats: f.integer({ required: true, default: 4 }),
    /** Its place on the floor plan, in grid cells (step 3 places it by dragging). */
    planX: f.integer({ required: true, default: 0, label: 'Across' }),
    planY: f.integer({ required: true, default: 0, label: 'Down' }),
  },
  constraints: {
    seats: {
      ...check('pos.table', ['seats'], (tables) =>
        [...tables].filter((t) => t.seats < 1 || t.seats > 100).map((t) => t.id),
      ),
      message: 'A table seats 1 to 100.',
    },
  },
  sqlConstraints: {
    oneName: { unique: ['floor', 'name'], message: 'Another table of this floor has this name.' },
  },
});

const TAB_STATES = { open: 'Open', paid: 'Paid', cancelled: 'Cancelled' } as const;

/** What a table is eating: opened when the guests sit, paid through the register, by sales of the Counter. */
export const PosTab = defineModel('pos.tab', {
  label: 'Tab',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'guests', 'table'],
  // Changed through the Restaurant's routes; the kitchen's rules are kept there.
  access: {
    'pos.cashier': ['read'],
    'pos_restaurant.kitchen': ['read'],
    'pos.manager': ['read', 'export'],
  },
  fields: {
    name: f.char({ required: true, sequence: 'pos.tab', label: 'Reference' }),
    table: f.many2one('pos.table', { required: true, ondelete: 'restrict' }),
    session: f.many2one('pos.session', {
      required: true,
      ondelete: 'restrict',
      label: 'Opened in',
    }),
    guests: f.integer({ required: true, default: 1 }),
    waiter: f.many2one('res.users', {
      required: true,
      default: (env: Env) => env.userId,
      ondelete: 'restrict',
    }),
    openedAt: f.datetime({ required: true, default: () => new Date(), label: 'Opened' }),
    state: f.selection(TAB_STATES, {
      required: true,
      default: 'open',
      help: 'Open while the table eats; paid once every line is paid at the register; cancelled with nothing sent, or with a manager’s approval.',
    }),
    cancelReason: f.char({ size: 200, label: 'Why it was cancelled' }),
    lines: f.one2many('pos.tab.line', 'tab', { label: 'Lines' }),
    total: f.decimal({
      scale: 2,
      store: true,
      label: 'Total',
      help: 'The lines’ amounts at the prices they were added at.',
      ...compute('pos.tab', 'total', ['lines.quantity', 'lines.priceUnit'], (tabs) => {
        for (const t of tabs)
          t.total = [...t.lines].reduce((sum, l) => sum.plus(l.quantity.times(l.priceUnit)), ZERO);
      }),
    }),
  },
  constraints: {
    guests: {
      ...check('pos.tab', ['guests'], (tabs) =>
        [...tabs].filter((t) => t.guests < 1 || t.guests > 200).map((t) => t.id),
      ),
      message: 'A tab is for 1 to 200 guests.',
    },
  },
  sqlConstraints: {
    oneOpenPerTable: {
      unique: ['table'],
      where: orm.sql`state = 'open'`,
      message: 'This table has an open tab already.',
    },
  },
});

const LINE_STATES = {
  new: 'Not sent',
  sent: 'In the kitchen',
  ready: 'Ready',
  served: 'Served',
} as const;

/** A dish of a tab: by course, with a note for the kitchen, sent once. */
export const PosTabLine = defineModel('pos.tab.line', {
  label: 'Tab line',
  order: ['course asc', 'id asc'],
  access: {
    'pos.cashier': ['read'],
    'pos_restaurant.kitchen': ['read'],
    'pos.manager': ['read', 'export'],
  },
  fields: {
    tab: f.many2one('pos.tab', { required: true, ondelete: 'cascade' }),
    product: f.many2one('product.product', { required: true, ondelete: 'restrict' }),
    name: f.char({ required: true }),
    quantity: f.decimal({ scale: 3, required: true, default: '1' }),
    priceUnit: f.decimal({ scale: 2, required: true, default: '0', label: 'Unit price' }),
    course: f.integer({
      required: true,
      default: 1,
      help: '1 the starters, 2 the mains…: sent to the kitchen in turn.',
    }),
    note: f.char({ size: 200, label: 'For the kitchen' }),
    state: f.selection(LINE_STATES, {
      required: true,
      default: 'new',
      help: 'Not sent while the waiter takes the order; in the kitchen once sent (sent once); ready when the kitchen says so; served at the table.',
    }),
    sentAt: f.datetime({ label: 'Sent' }),
    readyAt: f.datetime({ label: 'Ready' }),
    /** The Counter sale that paid it (step 2). */
    order: f.many2one('pos.order', { ondelete: 'set null', label: 'Paid by' }),
  },
  constraints: {
    quantity: {
      ...check('pos.tab.line', ['quantity'], (lines) =>
        [...lines].filter((l) => !l.quantity.gt(0)).map((l) => l.id),
      ),
      message: 'A line is for a quantity above zero.',
    },
    course: {
      ...check('pos.tab.line', ['course'], (lines) =>
        [...lines].filter((l) => l.course < 1 || l.course > 9).map((l) => l.id),
      ),
      message: 'Courses go from 1 to 9.',
    },
  },
});

/**
 * A Counter sale that pays a tab (part 2): the lines it names are the tab's, not paid yet, and the sale has at
 * least their quantities of each product; they become the sale's, and the tab is paid once every line is.
 * Run as the system in the sale's transaction: a refusal undoes the sale.
 */
export const SaleFromTab = extendModel('pos.order', {
  overrides: {
    fromOrigin: async function (
      this: unknown,
      next: (origin: Readonly<Record<string, unknown>>) => Promise<string | null>,
      origin: Readonly<Record<string, unknown>>,
    ): Promise<string | null> {
      const before = await next(origin);
      if (before !== null || origin['kind'] !== 'tab') return before;
      const orders = this as Records<'pos.order'>;
      const su = orders.env as unknown as Env;
      const tabId = Number(origin['tab']);
      const wanted = Array.isArray(origin['lines'])
        ? (origin['lines'] as unknown[]).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0)
        : [];
      if (!Number.isSafeInteger(tabId) || tabId <= 0 || wanted.length === 0)
        return 'Name the tab and the lines this sale pays.';
      const [tab] = await su
        .model('pos.tab')
        .search({ where: { id: tabId as never }, limit: 1 })
        .then((found) => found.load({ lines: true, session: true }));
      if (tab === undefined || tab.state !== 'open') return 'This tab is paid or cancelled.';
      const lines = [...tab.lines].filter((l) => wanted.includes(l.id as number));
      if (lines.length !== new Set(wanted).size) return 'A line named is not of this tab.';
      if (lines.some((l) => l.order !== null)) return 'A line of this tab is paid already.';
      for (const o of await orders.load({ lines: true, session: true })) {
        // Any open session of the shop takes the payment: the cashier at the register, not only the waiter.
        if ((o.session.shop as { id: unknown }).id !== (tab.session.shop as { id: unknown }).id)
          return 'This tab is of another shop.';
        // The sale carries at least what it pays for, product by product.
        const sold = new Map<number, Decimal>();
        for (const l of o.lines)
          sold.set(
            l.product.id as number,
            (sold.get(l.product.id as number) ?? ZERO).plus(l.quantity),
          );
        const owed = new Map<number, Decimal>();
        for (const l of lines)
          owed.set(
            l.product.id as number,
            (owed.get(l.product.id as number) ?? ZERO).plus(l.quantity),
          );
        for (const [product, quantity] of owed)
          if ((sold.get(product) ?? ZERO).lt(quantity))
            return 'The sale does not carry what the tab’s lines hold.';
        await su
          .model('pos.tab.line')
          .browse(lines.map((l) => l.id))
          .write({ order: o.id } as never);
      }
      await su.flush();
      const [after] = await su.model('pos.tab').browse([tab.id]).load({ lines: true });
      if (after !== undefined && [...after.lines].every((l) => l.order !== null))
        await su
          .model('pos.tab')
          .browse([tab.id])
          .write({ state: 'paid' } as never);
      await su.flush();
      return null;
    },
  },
});

export const posRestaurantShutro = defineModule({
  name: 'pos_restaurant',
  version: '0.1.0',
  depends: [posShutro],
  groups: [
    orm.defineGroup({
      code: 'pos_restaurant.kitchen',
      label: 'Kitchen (the kitchen screen)',
    }),
  ],
  sequences: [
    orm.defineSequence({ code: 'pos.tab', prefix: 'TAB/{year}/', padding: 5, reset: 'yearly' }),
  ],
  models: [PosFloor, PosTable, PosTab, PosTabLine],
  extensions: [ShopRestaurant, SaleFromTab],
});
