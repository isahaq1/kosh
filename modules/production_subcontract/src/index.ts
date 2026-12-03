/**
 * @packageDocumentation
 * `@kosh/production_subcontract` (RFC 0041 item 5, part 2): subcontracting — a bill made by a vendor from the
 * components we send them. Installed by itself when Production and Purchase are. A confirmed purchase order line to
 * one of a bill's subcontractors becomes a subcontract order with the components' transfer to the vendor; the
 * receipt of the product consumes them at the vendor's.
 */
import { type DemoContext, defineModule, maybeIdByName } from '@kosh/modules-sdk';
import { production } from '@kosh/production';
import { purchase } from '@kosh/purchase';
import { createReceiptFor, purchaseStock } from '@kosh/purchase_stock';
import type { ModuleContext } from '@kosh/server';
import type { Worker } from '@kosh/server/orm';
import { action, field, form, list, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import {
  cancelSends,
  makeSubcontracts,
  ProductionSubcontract,
  ProductionSubcontractComponent,
  productionSubcontractShutro,
} from './module.js';

export {
  BomSubcontract,
  cancelSends,
  LocationSubcontract,
  makeSubcontracts,
  PickingSubcontract,
  ProductionSubcontract,
  ProductionSubcontractComponent,
  productionSubcontractShutro,
  subcontractedBom,
  subcontractLocation,
} from './module.js';

/** The subscribers that follow purchase orders (tests drain them, the server starts them). */
export function productionSubcontractWorkers(context: Pick<ModuleContext, 'shutro'>): Worker[] {
  return [
    context.shutro.subscribe(
      'production_subcontract.orders',
      'purchase.order.confirmed',
      async (event, env) => {
        const id = Number((event.payload as { id?: unknown } | null)?.id);
        if (Number.isSafeInteger(id) && id > 0)
          await (env as unknown as Env).asSuperuser(
            { reason: 'subcontract orders of a confirmed purchase order' },
            (su) => makeSubcontracts(su as unknown as Env, id).then(() => undefined),
          );
      },
      { pollMs: 5000 },
    ),
    context.shutro.subscribe(
      'production_subcontract.cancelled',
      'record.changed',
      async (event, env) => {
        const payload = (event.payload ?? {}) as Record<string, unknown>;
        if (payload['model'] !== 'purchase.order' || payload['action'] === 'unlink') return;
        const ids = (Array.isArray(payload['ids']) ? payload['ids'] : []).map(Number);
        await (env as unknown as Env).asSuperuser(
          { reason: 'components of a cancelled purchase order stay home' },
          async (su) => {
            for (const id of ids)
              if (Number.isSafeInteger(id) && id > 0) await cancelSends(su as unknown as Env, id);
          },
        );
      },
      { pollMs: 5000 },
    ),
  ];
}

/**
 * The demo: a driver board made by a vendor from two of the demo's components, ordered from them — the subcontract
 * order made with the components' transfer waiting to be sent.
 */
async function productionSubcontractDemo(ctx: DemoContext): Promise<string> {
  // The board and its bill, as the system; the order, as the buyer who places it.
  const made = await ctx.system('subcontracting demo: a board made by a vendor', async (raw) => {
    const su = raw as unknown as Env;
    const vendor =
      (await maybeIdByName(su as never, 'res.partner', 'Bengal Steel Ltd')) ??
      (await su.model('res.partner').search({ where: { isCompany: true } as never, limit: 1 }))
        .ids[0] ??
      null;
    const components = (
      await su.model('product.product').search({
        where: { kind: 'goods', tracking: 'none' } as never,
        order: ['id asc'],
        limit: 2,
      })
    ).ids;
    if (vendor === null || components.length < 2) return null;
    const board = await su
      .model('product.product')
      .create([
        { name: 'Driver board (made by a vendor)', kind: 'goods', standardPrice: '120' } as never,
      ]);
    await su.model('production.bom').create([
      {
        product: board.ids[0],
        company: ctx.company,
        lines: {
          create: [
            { product: components[0], quantity: '2' },
            { product: components[1], quantity: '1' },
          ],
        },
        subcontractors: { set: [vendor] },
      } as never,
    ]);
    await su.flush();
    return { vendor: vendor as number, board: board.ids[0] as number };
  });
  if (made === null) return 'Subcontracting: no vendor or components to make a board with';
  const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['purchase.manager'] } as const;
  const orderId = await ctx.as(DINA, async (raw) => {
    const env = raw as unknown as Env;
    const [company] = await env
      .model('res.company')
      .browse([ctx.company as never])
      .load({ currency: true });
    if (company === undefined) return null;
    const order = await env.model('purchase.order').create([
      {
        partner: made.vendor,
        currency: company.currency.id,
        lines: {
          create: [
            { product: made.board, name: 'Driver board, made', quantity: '4', priceUnit: '80' },
          ],
        },
      } as never,
    ]);
    await env.flush();
    await order.submit();
    await env.flush();
    const [state] = await order.load({});
    // Small enough for no approver: confirmed at once.
    if (state?.state === 'to_approve') await order.confirm();
    await env.flush();
    return order.ids[0] as number;
  });
  if (orderId === null) return 'Subcontracting: no company to order in';
  const subs = await ctx.system('subcontracting demo: the subcontract order', async (raw) => {
    const su = raw as unknown as Env;
    await createReceiptFor(su as never, orderId);
    return makeSubcontracts(su, orderId);
  });
  return `Subcontracting: a board made by a vendor, ordered from them, ${subs.length} subcontract order with its components to send`;
}

export const productionSubcontract: ReturnType<typeof defineModule> = defineModule({
  shutro: productionSubcontractShutro,
  kosh: '^0.1.0',
  hooks: { demo: productionSubcontractDemo },
  depends: [production, purchase, purchaseStock],
  bridge: [production, purchase],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  // Purchase orders followed for their cancellation (the components not sent yet stay home).
  changeEvents: ['purchase.order'],
  accessLevels: {
    user: {
      label: 'Subcontracting (read the subcontract orders)',
      groups: ['production_subcontract.user'],
    },
  },
  events: [
    {
      topic: 'production.subcontract.received',
      model: 'production.subcontract',
      label: 'Subcontracted product received',
    },
  ],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'production.subcontract',
        reason: 'A subcontract order is made by the server from a confirmed purchase order.',
      },
      {
        rule: 'I1',
        model: 'production.subcontract.component',
        reason: 'The components of a subcontract order come from its bill.',
      },
    ],
  },
  documents: [
    {
      key: 'production_subcontract',
      name: 'Subcontract order',
      model: 'production.subcontract',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Subcontract order', level: 1 },
          {
            kind: 'fields',
            id: 'facts',
            items: [
              { label: 'Reference', bind: 'name' },
              { label: 'Subcontractor', bind: 'vendor.name' },
              { label: 'Purchase order', bind: 'purchaseOrder.name' },
              { label: 'Product', bind: 'product.name' },
              { label: 'To make', bind: 'quantity' },
              { label: 'Received', bind: 'received' },
              { label: 'Status', bind: 'status' },
            ],
          },
          {
            kind: 'table',
            id: 'components',
            bind: 'components',
            columns: [
              { label: 'Component', bind: 'product.name' },
              { label: 'For the order', bind: 'required' },
              { label: 'Consumed', bind: 'consumed' },
            ],
          },
        ],
      },
    },
  ],
  actions: {
    'production.action_subcontracts': action(ProductionSubcontract, {
      label: 'Subcontracting',
      views: ['list', 'form'],
      defaultFilters: ['open'],
    }),
    'production.action_subcontract_components': action(ProductionSubcontractComponent, {
      label: 'Components at subcontractors',
      views: ['list', 'form'],
    }),
  },
  menus: [
    {
      id: 'production.subcontracts',
      parent: 'production.root',
      label: 'Subcontracting',
      action: 'production.action_subcontracts',
      sequence: 3.7,
    },
  ],
  views: {
    'production.subcontract.list': list(ProductionSubcontract, {
      columns: ['name', 'vendor', 'product', 'quantity', 'received', 'purchaseOrder', 'status'],
      decorations: { success: { status: 'done' }, info: { status: 'partial' } },
    }),
    'production.subcontract.form': form(ProductionSubcontract, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['vendor', 'product', 'quantity', 'received', 'status'], {
          description:
            'Made by the server from a confirmed purchase order: the components go to the vendor’s own location — still our stock — and each receipt of the product consumes its share there.',
        }),
        k.group('where', ['purchaseOrder', 'bom', 'location', 'warehouse']),
        k.lines('components', [
          { field: 'product', id: 'component_product' },
          { field: 'required', id: 'component_required' },
          { field: 'consumed', id: 'component_consumed' },
          { field: 'held', id: 'component_held' },
        ]),
        k.lines('transfers', [
          { field: 'name', id: 'transfer_name' },
          { field: 'kind', id: 'transfer_kind' },
          { field: 'scheduledDate', id: 'transfer_scheduled' },
          { field: 'state', id: 'transfer_state' },
        ]),
      ],
      chatter: true,
    })),
    'production.subcontract.component.list': list(ProductionSubcontractComponent, {
      columns: ['subcontract', 'product', 'required', 'consumed', 'held'],
    }),
    'production.subcontract.component.form': form(ProductionSubcontractComponent, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['subcontract', 'product', 'required', 'consumed', 'held'])],
    })),
  },
  search: {
    'production.subcontract': search(ProductionSubcontract, {
      fields: ['name', 'vendor.name', 'product.name', 'purchaseOrder.name'],
      filters: {
        open: {
          label: 'Open',
          domain: { status: { in: ['to_send', 'sent', 'partial'] } },
          group: 'status',
        },
        toSend: { label: 'Components to send', domain: { status: 'to_send' }, group: 'status' },
      },
      groupBy: ['vendor', 'product', 'status'],
    }),
    'production.subcontract.component': search(ProductionSubcontractComponent, {
      fields: ['product.name', 'subcontract.name'],
      groupBy: ['subcontract', 'product'],
    }),
  },
  viewExtensions: [
    {
      view: 'production.bom.form',
      operations: [
        {
          append: 'main',
          nodes: [field({ field: 'subcontractors', id: 'bom_subcontractors' })],
        },
      ],
    },
  ],
  routes: (context: ModuleContext) => {
    if (process.env['KOSH_SCHEDULES'] === 'off') return;
    const workers = productionSubcontractWorkers(context);
    for (const w of workers) w.start();
    context.app.addHook('onClose', async () => {
      for (const w of workers) await w.stop();
    });
  },
});
