/**
 * @packageDocumentation
 * The web contribution of `@kosh/stock_barcode`: the Scanner page (RFC 0041 item 4).
 */
import { addMessages, type Registry } from '@kosh/ui';
import type { i18n } from 'i18next';
import { messages } from './messages.js';
import { Scanner } from './Scanner.js';

export { Camera, CountScreen, MoveScreen } from './Extras.js';
export { parseScan, type QueuedScan, readQueue, writeQueue } from './queue.js';
export { Scanner } from './Scanner.js';

/** Registers the page (and the messages in `i18n`, when given). */
export function registerStockBarcodeWeb(registry: Registry, i18n?: i18n): Registry {
  registry.registerPage('stock.Scanner', Scanner);
  if (i18n !== undefined) addMessages(i18n, 'stock_barcode', messages);
  return registry;
}

// The starter imports `<app>Messages` by the app's name (`shutro-erp new`).
export { messages as stock_barcodeMessages, messages as stockBarcodeMessages };
