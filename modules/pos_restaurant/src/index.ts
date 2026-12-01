/**
 * @packageDocumentation
 * `@kosh/pos_restaurant`: the Restaurant (RFC 0038 step 9) — a Counter shop with floors and tables, tabs by course
 * sent to the kitchen once, the kitchen screen, paid through the same register.
 */
import { defineModule } from '@kosh/modules-sdk';
import { pos } from '@kosh/pos';
import type { ModuleContext } from '@kosh/server';
import { action, field, form, list, search } from '@kosh/views';
import { restaurantDemo } from './demo.js';
import { PosFloor, PosTab, PosTable, posRestaurantShutro } from './module.js';
import { registerRestaurantRoutes } from './routes.js';

export {
  PosFloor,
  PosTab,
  PosTabLine,
  PosTable,
  posRestaurantShutro,
  ShopRestaurant,
} from './module.js';
export { registerRestaurantRoutes } from './routes.js';

export const posRestaurant: ReturnType<typeof defineModule> = defineModule({
  shutro: posRestaurantShutro,
  kosh: '^0.1.0',
  depends: [pos],
  hooks: { demo: restaurantDemo },
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    // The Counter's cashiers wait at the tables; its managers too.
    waiter: { label: 'Waiter (the Counter’s cashiers)', groups: ['pos.cashier'] },
    kitchen: { label: 'Kitchen (the kitchen screen)', groups: ['pos_restaurant.kitchen'] },
  },
  importTemplates: [
    {
      key: 'pos_floor',
      model: 'pos.floor',
      label: 'Floors',
      columns: [
        { header: 'Shop', field: 'shop' },
        { header: 'Name', field: 'name' },
        { header: 'Sequence', field: 'sequence' },
      ],
    },
    {
      key: 'pos_table',
      model: 'pos.table',
      label: 'Tables',
      columns: [
        { header: 'Floor', field: 'floor' },
        { header: 'Name', field: 'name' },
        { header: 'Seats', field: 'seats' },
      ],
    },
  ],
  events: [
    { topic: 'pos.tab.sent', model: 'pos.tab', label: 'A course sent to the kitchen' },
    { topic: 'pos.tab.cancelled', model: 'pos.tab', label: 'A tab cancelled' },
  ],
  documents: [
    {
      // The bill brought to the table, on the receipt roll.
      key: 'tab_bill',
      name: 'Bill',
      model: 'pos.tab',
      layout: {
        paper: 'Receipt80',
        blocks: [
          { kind: 'heading', id: 'title', text: '{{company.name}}', level: 1 },
          {
            kind: 'fields',
            id: 'tab',
            items: [
              { label: 'Table', bind: 'table.name' },
              { label: 'Guests', bind: 'guests' },
              { label: 'Tab', bind: 'name' },
              { label: 'Served by', bind: 'waiter.name' },
            ],
          },
          {
            kind: 'table',
            id: 'lines',
            bind: 'lines',
            columns: [
              { label: 'Item', bind: 'name' },
              { label: 'Qty', bind: 'quantity' },
              { label: 'Price', bind: 'priceUnit' },
            ],
          },
          { kind: 'fields', id: 'total', items: [{ label: 'Total', bind: 'total' }] },
        ],
      },
    },
  ],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'pos.tab',
        reason: 'Opened at the table and paid at the register, never imported.',
      },
    ],
  },
  actions: {
    'counter.action_tables': { type: 'client', page: 'counter.Tables', label: 'Tables' },
    'counter.action_kitchen': { type: 'client', page: 'counter.Kitchen', label: 'Kitchen' },
    'counter.action_tabs': action(PosTab, { label: 'Tabs', views: ['list', 'form'] }),
    'counter.action_floors': action(PosFloor, { label: 'Floors', views: ['list', 'form'] }),
    'counter.action_restaurant_tables': action(PosTable, {
      label: 'Tables (setup)',
      views: ['list', 'form'],
    }),
  },
  menus: [
    {
      id: 'counter.tables',
      parent: 'counter.root',
      label: 'Tables',
      action: 'counter.action_tables',
      sequence: 2,
    },
    {
      id: 'counter.kitchen',
      parent: 'counter.root',
      label: 'Kitchen',
      action: 'counter.action_kitchen',
      sequence: 3,
      visibleTo: ['pos.cashier', 'pos_restaurant.kitchen'],
    },
    {
      id: 'counter.tabs',
      parent: 'counter.root',
      label: 'Tabs',
      action: 'counter.action_tabs',
      sequence: 6,
    },
    {
      id: 'counter.floors',
      parent: 'counter.root',
      label: 'Floors',
      action: 'counter.action_floors',
      sequence: 20,
      visibleTo: ['pos.manager'],
    },
    {
      id: 'counter.restaurant_tables',
      parent: 'counter.root',
      label: 'Tables (setup)',
      action: 'counter.action_restaurant_tables',
      sequence: 21,
      visibleTo: ['pos.manager'],
    },
  ],
  views: {
    'pos.floor.list': list(PosFloor, { columns: ['name', 'shop', 'sequence'] }),
    'pos.floor.form': form(PosFloor, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'shop', 'sequence'], {
          description: 'A room of the restaurant, with its tables.',
        }),
        k.lines('tables', [{ field: 'name', id: 'table_name' }, 'seats']),
      ],
    })),
    'pos.table.list': list(PosTable, { columns: ['name', 'floor', 'seats'] }),
    'pos.table.form': form(PosTable, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['name', 'floor', 'seats', 'planX', 'planY'])],
    })),
    'pos.tab.list': list(PosTab, {
      columns: ['name', 'table', 'guests', 'waiter', 'openedAt', 'total', 'state'],
    }),
    'pos.tab.form': form(PosTab, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', [
          'name',
          'table',
          'guests',
          'waiter',
          'session',
          'openedAt',
          'state',
          'total',
        ]),
        k.lines('lines', [
          { field: 'name', id: 'line_name' },
          'quantity',
          'priceUnit',
          'course',
          'note',
          { field: 'state', id: 'line_state' },
          'sentAt',
        ]),
        k.group('cancelled', ['cancelReason'], { label: 'Cancelled' }),
      ],
      chatter: true,
    })),
  },
  search: {
    'pos.floor': search(PosFloor, { fields: ['name', 'shop.name'], groupBy: ['shop'] }),
    'pos.table': search(PosTable, { fields: ['name', 'floor.name'], groupBy: ['floor'] }),
    'pos.tab': search(PosTab, {
      fields: ['name', 'table.name', 'waiter.name'],
      filters: {
        open: { label: 'Open', domain: { state: 'open' } },
        paid: { label: 'Paid', domain: { state: 'paid' } },
      },
      groupBy: ['table', 'waiter', 'state'],
    }),
  },
  viewExtensions: [
    {
      view: 'pos.shop.form',
      operations: [
        { append: 'main', nodes: [field({ field: 'restaurant', id: 'shop_restaurant' })] },
      ],
    },
  ],
  routes: (context: ModuleContext) => registerRestaurantRoutes(context),
});
