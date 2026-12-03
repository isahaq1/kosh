/**
 * @packageDocumentation
 * `@kosh/stock_barcode`: the **Scanner** (RFC 0041 item 4) — Stockroom's transfers received, picked, packed and
 * moved by scanning on a phone. A scan adds to its line's *Done* once, however often the device sends it; a scanned
 * transfer is validated with what nobody scanned left to a backorder.
 *
 * - `GET  /api/v1/scanner/work?warehouse=`            the warehouse's confirmed transfers with their lines
 * - `POST /api/v1/scanner/scans` `{ scans: [...] }`   each counted once by its device reference
 * - `POST /api/v1/scanner/pickings/:id/validate` `{ preview? }`  what is missing, or validated with its backorder
 */
import { defineModule } from '@kosh/modules-sdk';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { stock } from '@kosh/stock';
import { field } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import { stockBarcodeShutro } from './module.js';
import { applyScan, type ScanIn, type ScanOut, validateScanned, workOf } from './scans.js';

export { LocationScan, PickingScan, StockScan, stockBarcodeShutro } from './module.js';
export {
  applyScan,
  type Missing,
  type Refusal,
  type ScanIn,
  type ScanOut,
  validateScanned,
  type WorkTransfer,
  workOf,
} from './scans.js';

/** How many scans one request carries: a device that was away sends its queue in pieces. */
const MAX_SCANS = 200;

const needs = (env: Env): void => {
  if (!env.administrator && !env.groups.has('stock_barcode.user'))
    throw new HttpProblem(403, 'access', 'Forbidden', 'This needs the Scanner role.');
};
const idOf = (v: unknown): number => {
  const id = Number(v);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new HttpProblem(
      400,
      'invalid-id',
      'Invalid request',
      'An id is a positive whole number.',
    );
  return id;
};

function registerScannerRoutes(context: ModuleContext): void {
  const { app } = context;
  app.get('/api/v1/scanner/work', async (request) => {
    const asked = (request.query as { warehouse?: unknown } | null)?.warehouse;
    const warehouse = asked === undefined || asked === '' ? null : idOf(asked);
    return request.env(async (raw) => {
      const env = raw as unknown as Env;
      needs(env);
      return workOf(env, warehouse);
    });
  });

  app.post('/api/v1/scanner/scans', async (request) => {
    const sent = (request.body as { scans?: unknown } | null)?.scans;
    if (!Array.isArray(sent) || sent.length === 0 || sent.length > MAX_SCANS)
      throw new HttpProblem(
        400,
        'invalid-scans',
        'Invalid request',
        `Send between 1 and ${MAX_SCANS} scans.`,
      );
    const scans: ScanIn[] = sent.map((raw) => {
      const s = (raw ?? {}) as Record<string, unknown>;
      if (typeof s['clientId'] !== 'string' || typeof s['barcode'] !== 'string')
        throw new HttpProblem(
          400,
          'invalid-scans',
          'Invalid request',
          'A scan has a clientId and a barcode.',
        );
      return {
        clientId: s['clientId'],
        picking: idOf(s['picking']),
        barcode: s['barcode'],
        ...(s['quantity'] === undefined ? {} : { quantity: String(s['quantity']) }),
        ...(typeof s['at'] === 'string' ? { at: s['at'] } : {}),
      };
    });
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        needs(env);
        const results: ScanOut[] = [];
        // In the order they were scanned: a later scan counts on what an earlier one did.
        for (const scan of scans) results.push(await applyScan(env, scan));
        return { results };
      },
      { write: true },
    );
  });

  app.post('/api/v1/scanner/pickings/:id/validate', async (request) => {
    const id = idOf((request.params as { id: string }).id);
    const preview = (request.body as { preview?: unknown } | null)?.preview === true;
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        needs(env);
        const done = await validateScanned(env, id, preview);
        if (done === null)
          throw new HttpProblem(404, 'not-found', 'Not found', 'No such transfer.');
        return done;
      },
      { write: true },
    );
  });
}

export const stockBarcode: ReturnType<typeof defineModule> = defineModule({
  shutro: stockBarcodeShutro,
  kosh: '^0.1.0',
  depends: [stock],
  // Installed with Stockroom: scanning is part of it, not an extra to buy.
  bridge: [stock],
  // A scan is the Scanner routes' own trail: not served as a model.
  privateModels: ['stock.scan'],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Scanner (scan transfers)', groups: ['stock_barcode.user'] },
  },
  routes: (context: ModuleContext) => registerScannerRoutes(context),
  actions: {
    'stockroom.action_scanner': { type: 'client', page: 'stock.Scanner', label: 'Scanner' },
  },
  menus: [
    {
      id: 'stockroom.scanner',
      parent: 'stockroom.root',
      label: 'Scanner',
      action: 'stockroom.action_scanner',
      sequence: 0.5,
    },
  ],
  viewExtensions: [
    {
      view: 'stock.location.form',
      operations: [
        {
          append: 'main',
          nodes: [
            field({ field: 'barcode', id: 'location_barcode' }),
            field({ field: 'walkOrder', id: 'location_walk_order' }),
          ],
        },
      ],
    },
  ],
});
