/**
 * The data layer of the Scanner (RFC 0041 item 4): locations get a **barcode** and a **walk order**; a transfer
 * remembers that it was **scanned**; and every scan a device sent is kept once, by its device reference, with what
 * the server answered — the trail of a transfer's scanning, and what makes a replay harmless.
 *
 * Stockroom keeps every rule (reservations, lots, backorders, never below zero): a scan only adds to a line's
 * *Done*.
 */

import { orm } from '@kosh/server/orm';
import { stockShutro } from '@kosh/stock';
import { defineModel, defineModule, extendModel, f } from './.kosh/bindings.js';

const READ = ['read'] as const;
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
  models: [StockScan],
  extensions: [LocationScan, PickingScan],
});
