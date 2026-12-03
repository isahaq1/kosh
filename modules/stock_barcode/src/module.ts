/**
 * The data layer of the Scanner (RFC 0041 item 4): locations get a **barcode** and a **walk order**; a transfer
 * remembers that it was **scanned**; and every scan a device sent is kept once, by its device reference, with what
 * the server answered — the trail of a transfer's scanning, and what makes a replay harmless.
 *
 * Stockroom keeps every rule (reservations, lots, backorders, never below zero): a scan only adds to a line's
 * *Done*.
 */

import { emitting } from '@kosh/server';
import { orm } from '@kosh/server/orm';
import { stockShutro } from '@kosh/stock';
import { defineModel, defineModule, type Env, extendModel, f, records } from './.kosh/bindings.js';

const READ = ['read'] as const;
const ALL = ['read', 'write', 'create', 'unlink'] as const;
const KINDS = {
  receipt: 'Receipts',
  delivery: 'Deliveries',
  internal: 'Internal moves',
} as const;
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;

export const LocationScan = extendModel('stock.location', {
  fields: {
    barcode: f.char({
      size: 64,
      index: 'unique',
      label: 'Barcode',
      help: 'What the label on the shelf says: scanned to say where goods are taken from or put.',
    }),
    walkOrder: f.integer({
      default: 0,
      label: 'Walk order',
      help: 'Where the location comes on the walk through the warehouse: the lowest first, then by name.',
    }),
  },
});

export const PickingScan = extendModel('stock.picking', {
  fields: {
    scanned: f.boolean({
      default: false,
      label: 'Scanned',
      help: 'Filled in with the Scanner: validated there, a line nobody scanned goes to the backorder.',
      groups: { write: [...SYSTEM] },
    }),
    batch: f.many2one('stock.batch', {
      ondelete: 'set null',
      label: 'Batch',
      help: 'The batch or wave this transfer is picked in, with others, in one walk.',
    }),
    tote: f.integer({
      label: 'Tote',
      help: 'The number of the tote this transfer is sorted into while its batch is picked.',
      groups: { write: [...SYSTEM] },
    }),
  },
});

export const StockWaveRule = defineModel('stock.wave.rule', {
  label: 'Wave rule',
  recName: 'name',
  order: ['name asc'],
  archivable: true,
  companyScoped: { required: true },
  access: { 'stock.user': [...READ], 'stock.manager': [...ALL, 'export', 'import'] },
  fields: {
    name: f.char({ required: true }),
    warehouse: f.many2one('stock.warehouse', { required: true, ondelete: 'cascade' }),
    kind: f.selection(KINDS, {
      required: true,
      default: 'delivery',
      label: 'Transfers',
      help: 'The kind of transfers the wave takes: one kind in one walk.',
    }),
    carrier: f.char({
      label: 'Carrier',
      help: 'Only transfers of this carrier (as written on the transfer); every carrier when empty.',
    }),
    daysAhead: f.integer({
      required: true,
      default: 0,
      label: 'Scheduled within (days)',
      help: 'Transfers scheduled up to this many days from today are taken: 0 is today and what is late.',
    }),
    maxTransfers: f.integer({ required: true, default: 10, label: 'At most (transfers)' }),
    maxLines: f.integer({ required: true, default: 60, label: 'At most (lines)' }),
    auto: f.boolean({
      default: false,
      label: 'Make waves by itself',
      help: 'Every hour, a wave is made of what is ready — unless one of this rule is still open.',
    }),
    batches: f.one2many('stock.batch', 'rule', { label: 'Waves' }),
  },
  sqlConstraints: {
    sizes: {
      check: orm.sql`max_transfers > 0 AND max_lines > 0 AND days_ahead >= 0`,
      message: 'A wave takes at least one transfer and one line, from today on.',
    },
  },
});

export const StockBatch = defineModel('stock.batch', {
  label: 'Batch',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'responsible'],
  access: {
    'stock.user': ['read', 'write', 'create'],
    'stock.manager': [...ALL, 'export'],
  },
  fields: {
    name: f.char({
      required: true,
      readonly: true,
      sequence: { code: 'stock.batch' },
      label: 'Reference',
    }),
    warehouse: f.many2one('stock.warehouse', { required: true, ondelete: 'restrict' }),
    kind: f.selection(KINDS, {
      required: true,
      default: 'delivery',
      label: 'Transfers',
      help: 'The kind of transfers picked together: one kind in one walk.',
    }),
    responsible: f.many2one('res.users', {
      ondelete: 'set null',
      // A wave the hourly run makes has no picker yet.
      default: (env: Env) => (Number(env.uid) > 0 ? env.uid : null) as never,
      label: 'Picked by',
    }),
    /** The rule that made it: a wave. */
    rule: f.many2one('stock.wave.rule', { ondelete: 'set null', label: 'Wave rule' }),
    pickings: f.one2many('stock.picking', 'batch', { label: 'Transfers' }),
    note: f.text(),
    state: f.state({
      states: { draft: 'Draft', progress: 'In progress', done: 'Done', cancel: 'Cancelled' },
      initial: 'draft',
      help: 'Draft while its transfers are chosen; in progress once the walk has started; done when every transfer is.',
      transitions: {
        start: {
          from: ['draft'],
          to: 'progress',
          // Something to pick, all of it confirmed, of the batch's warehouse and kind.
          guard: records('stock.batch', async (batches) => {
            const loaded = await batches.load({ warehouse: true, pickings: { warehouse: true } });
            return loaded.filter(
              (b) =>
                [...b.pickings].length === 0 ||
                [...b.pickings].some(
                  (p) =>
                    p.state !== 'confirmed' ||
                    p.kind !== b.kind ||
                    p.warehouse === null ||
                    p.warehouse.id !== b.warehouse.id,
                ),
            );
          }),
          message:
            'A batch starts with at least one transfer, each confirmed and of the batch’s warehouse and kind.',
          // A tote per transfer, in the order they are scheduled.
          after: records('stock.batch', async (batches): Promise<void> => {
            await batches.env.asSuperuser({ reason: 'totes of a batch' }, async (su) => {
              for (const b of await su
                .model('stock.batch')
                .browse(batches.ids)
                .load({ pickings: true })) {
                const sorted = [...b.pickings].sort(
                  (x, y) =>
                    String(x.scheduledDate).localeCompare(String(y.scheduledDate)) || x.id - y.id,
                );
                for (const [i, p] of sorted.entries())
                  await su
                    .model('stock.picking')
                    .browse([p.id])
                    .write({ tote: i + 1 } as never);
              }
              await su.flush();
            });
          }),
        },
        finish: emitting('stock.batch.done', {
          from: ['progress'],
          to: 'done',
          guard: records('stock.batch', async (batches) => {
            const loaded = await batches.load({ pickings: true });
            return loaded.filter((b) =>
              [...b.pickings].some((p) => p.state !== 'done' && p.state !== 'cancel'),
            );
          }),
          message: 'A batch is done when each of its transfers is validated or cancelled.',
        }),
        cancel: {
          from: ['draft', 'progress'],
          to: 'cancel',
          // Its open transfers are free for another batch.
          after: records('stock.batch', async (batches): Promise<void> => {
            await batches.env.asSuperuser(
              { reason: 'a cancelled batch frees its transfers' },
              async (su) => {
                const open = await su.model('stock.picking').search({
                  where: {
                    batch: { in: batches.ids as never },
                    state: { in: ['draft', 'confirmed'] },
                  },
                });
                if (open.length > 0) await open.write({ batch: null, tote: null } as never);
                await su.flush();
              },
            );
          }),
        },
      },
    }),
  },
});

export const StockScan = defineModel('stock.scan', {
  label: 'Scan',
  order: ['id desc'],
  access: { 'stock.user': [...READ], 'stock.manager': [...READ, 'export'] },
  fields: {
    /** The device's own reference of this scan: what makes it count once however often it is sent. */
    clientId: f.char({ size: 64, required: true, index: 'unique', label: 'Device reference' }),
    picking: f.many2one('stock.picking', {
      required: true,
      ondelete: 'cascade',
      label: 'Transfer',
    }),
    move: f.many2one('stock.move', { ondelete: 'set null', label: 'Line' }),
    barcode: f.char({ size: 128, required: true }),
    quantity: f.decimal({ scale: 4, required: true, default: '1' }),
    user: f.many2one('res.users', { required: true, ondelete: 'restrict', label: 'Scanned by' }),
    at: f.datetime({ required: true, label: 'Scanned at' }),
    applied: f.boolean({
      default: false,
      label: 'Counted',
      help: 'Whether the scan was added to its line; when not, the reason says why.',
    }),
    reason: f.char({ size: 240, label: 'Why not' }),
  },
});

export const stockBarcodeShutro = defineModule({
  name: 'stock_barcode',
  version: '0.1.0',
  depends: [stockShutro],
  groups: [
    orm.defineGroup({
      code: 'stock_barcode.user',
      label: 'Scanner',
      implies: ['stock.user'],
    }),
  ],
  sequences: [
    orm.defineSequence({
      code: 'stock.batch',
      prefix: 'BATCH/{year}/',
      padding: 5,
      reset: 'yearly',
    }),
  ],
  models: [StockScan, StockWaveRule, StockBatch],
  extensions: [LocationScan, PickingScan],
});
