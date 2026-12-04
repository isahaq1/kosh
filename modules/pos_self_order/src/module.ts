/**
 * The data layer of self-ordering (RFC 0041 item 10, part 1). A restaurant shop says whether its guests order from
 * their phones and where their orders go — to the kitchen at once, or to the waiter to confirm. Each table has a
 * **key** the QR code on it holds; a manager changes it when a code walks away. Each guest order is on record,
 * once per the key its page sent, with the lines it put on the table's tab.
 */
import { posRestaurantShutro } from '@kosh/pos_restaurant';
import type { Module, ModuleBase } from '@kosh/server/orm';
import { defineModel, defineModule, extendModel, f, method } from './.kosh/bindings.js';

/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;
const system = { groups: { write: [...SYSTEM] } } as const;

export const ShopSelfOrder = extendModel('pos.shop', {
  fields: {
    selfOrder: f.selection(
      { off: 'Off', confirm: 'Waiter confirms', kitchen: 'Straight to the kitchen' },
      {
        required: true,
        default: 'off',
        label: 'Guests order from their phones',
        help: 'With the QR code on their table: their lines wait on the tab for the waiter to send them, or go to the kitchen at once.',
      },
    ),
    selfOrderPerMinute: f.integer({
      default: 6,
      label: 'Orders a minute per table',
      help: 'More than this from one table in a minute are refused: a guard against a page gone wrong.',
    }),
  },
  methods: {
    /**
     * Whether guests of this shop pay at their table, and what is held for an open tab: nothing here (guests pay
     * at the register); `pos_self_order_payment` says, when the shop has a payment method with a provider. As the
     * system.
     */
    selfPayment: method(
      'pos.shop',
      async (_tab: number | null): Promise<{ readonly held: string } | null> => null,
    ),
  },
});

export const TableSelfOrder = extendModel('pos.table', {
  fields: {
    orderKey: f.char({
      size: 64,
      index: 'unique',
      label: 'Order key',
      help: 'What the QR code on the table holds. Changed by a manager when a code walks away: the old one stops working.',
      ...system,
    }),
  },
});

export const TabLineByGuest = extendModel('pos.tab.line', {
  fields: {
    byGuest: f.boolean({
      default: false,
      label: 'Ordered by the guests',
      help: 'From their phones, with the code on the table.',
      ...system,
    }),
  },
});

export const PosSelfOrder = defineModel('pos.self.order', {
  label: 'Guest order',
  order: ['id desc'],
  access: {
    'pos.cashier': ['read'],
    'pos.manager': ['read', 'export'],
  },
  fields: {
    table: f.many2one('pos.table', {
      required: true,
      ondelete: 'cascade',
      label: 'Table',
      ...system,
    }),
    tab: f.many2one('pos.tab', { required: true, ondelete: 'cascade', label: 'Tab', ...system }),
    key: f.char({
      required: true,
      size: 64,
      label: 'Order key',
      help: 'Sent by the guest’s page: the same order sent twice is taken once.',
      ...system,
    }),
    lines: f.integer({ required: true, default: 0, label: 'Lines', ...system }),
    sent: f.boolean({
      default: false,
      label: 'Sent to the kitchen',
      help: 'At once, as the shop says; otherwise the waiter sends them from the tab.',
      ...system,
    }),
    at: f.datetime({ required: true, label: 'Ordered at', ...system }),
  },
  sqlConstraints: {
    once: { unique: ['table', 'key'], message: 'An order is taken once.' },
  },
});

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [posRestaurantShutro];
const MODELS = [PosSelfOrder] as const;
const EXTENSIONS = [ShopSelfOrder, TableSelfOrder, TabLineByGuest] as const;

export const posSelfOrderShutro: Module<typeof MODELS, readonly ModuleBase[], typeof EXTENSIONS> =
  defineModule({
    name: 'pos_self_order',
    version: '0.1.0',
    depends: DEPENDS,
    models: MODELS,
    extensions: EXTENSIONS,
  });
