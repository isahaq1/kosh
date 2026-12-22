/**
 * @packageDocumentation
 * `@kosh/stock_barcode`: the **Scanner** (RFC 0041 item 4) — Stockroom's transfers received, picked, packed and
 * moved by scanning on a phone. A scan adds to its line's *Done* once, however often the device sends it; a scanned
 * transfer is validated with what nobody scanned left to a backorder.
 *
 * - `GET  /api/v1/scanner/work?warehouse=`            the warehouse's confirmed transfers with their lines
 * - `POST /api/v1/scanner/scans` `{ scans: [...] }`   each counted once by its device reference
 * - `POST /api/v1/scanner/pickings/:id/validate` `{ preview? }`  what is missing, or validated with its backorder
 * - `GET  /api/v1/scanner/batches/:id/walk`          a batch's stops by location, with the tote of each transfer
 * - `POST /api/v1/scanner/batches/:id/scans`         scans counted on the transfer of the batch they are for
 * - `POST /api/v1/scanner/batches/:id/done` `{ preview? }`  each picked transfer validated, the batch done
 * - `POST /api/v1/scanner/moves` `{ clientId, from, barcode, quantity?, to }`  an internal move in three scans
 * - `POST /api/v1/scanner/waves/:rule/preview | make` what a rule's wave takes and leaves; the wave made
 */
import { messaging } from '@kosh/messaging';
import { defineModule } from '@kosh/modules-sdk';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { stock } from '@kosh/stock';
import { action, field, form, list, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import {
  finishBatch,
  makeWave,
  openBatches,
  planWave,
  runWaves,
  scanInBatch,
  walkOf,
} from './batches.js';
import { stockBarcodeDemo } from './demo.js';
import { StockBatch, StockWaveRule, stockBarcodeShutro } from './module.js';
import { moveByScan } from './moves.js';
import { applyScan, type ScanIn, type ScanOut, validateScanned, workOf } from './scans.js';

export {
  finishBatch,
  makeWave,
  openBatches,
  planWave,
  runWaves,
  type Stop,
  scanInBatch,
  type Walk,
  type WavePlan,
  walkOf,
} from './batches.js';
export {
  LocationScan,
  PickingScan,
  StockBatch,
  StockScan,
  StockWaveRule,
  stockBarcodeShutro,
} from './module.js';
export { type MoveIn, type MoveOut, moveByScan } from './moves.js';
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
      const work = await workOf(env, warehouse);
      const chosen = warehouse ?? work.warehouses[0]?.id ?? null;
      if (chosen === null) return { ...work, batches: [], counts: [] };
      // The counts under way in the warehouse: scanned through Stockroom's own count route.
      const counts = await (
        await env
          .model('stock.count')
          .search({ where: { state: 'counting' }, order: ['id asc'], limit: 50 })
      ).load({ location: true });
      return {
        ...work,
        batches: await openBatches(env, chosen),
        counts: [...counts]
          .filter((c) => c.location.warehouse?.id === chosen)
          .map((c) => ({
            id: c.id as number,
            name: c.name,
            location: c.location.fullName ?? c.location.name,
          })),
      };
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
        ...(typeof s['lot'] === 'string' ? { lot: s['lot'] } : {}),
        ...(s['pack'] === true ? { pack: true as const } : {}),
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

  const parseScans = (
    sent: unknown,
  ): { clientId: string; barcode: string; quantity?: string; at?: string }[] => {
    if (!Array.isArray(sent) || sent.length === 0 || sent.length > MAX_SCANS)
      throw new HttpProblem(
        400,
        'invalid-scans',
        'Invalid request',
        `Send between 1 and ${MAX_SCANS} scans.`,
      );
    return sent.map((raw) => {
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
        barcode: s['barcode'],
        ...(s['quantity'] === undefined ? {} : { quantity: String(s['quantity']) }),
        ...(typeof s['at'] === 'string' ? { at: s['at'] } : {}),
      };
    });
  };
  const missing = (what: string): HttpProblem =>
    new HttpProblem(404, 'not-found', 'Not found', `No such ${what}.`);

  app.get('/api/v1/scanner/batches/:id/walk', async (request) => {
    const id = idOf((request.params as { id: string }).id);
    return request.env(async (raw) => {
      const env = raw as unknown as Env;
      needs(env);
      const walk = await walkOf(env, id);
      if (walk === null) throw missing('batch');
      return walk;
    });
  });

  app.post('/api/v1/scanner/batches/:id/scans', async (request) => {
    const id = idOf((request.params as { id: string }).id);
    const scans = parseScans((request.body as { scans?: unknown } | null)?.scans);
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        needs(env);
        const results = [];
        for (const scan of scans) {
          const out = await scanInBatch(env, id, scan);
          if (out === null) throw missing('batch');
          results.push(out);
        }
        return { results };
      },
      { write: true },
    );
  });

  app.post('/api/v1/scanner/batches/:id/done', async (request) => {
    const id = idOf((request.params as { id: string }).id);
    const preview = (request.body as { preview?: unknown } | null)?.preview === true;
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        needs(env);
        const done = await finishBatch(env, id, preview);
        if (done === null) throw missing('batch');
        return done;
      },
      { write: true },
    );
  });

  app.post('/api/v1/scanner/moves', async (request) => {
    const b = (request.body ?? {}) as Record<string, unknown>;
    for (const key of ['clientId', 'from', 'to', 'barcode'])
      if (typeof b[key] !== 'string')
        throw new HttpProblem(
          400,
          'invalid-move',
          'Invalid request',
          'A move has a clientId, the barcodes of two locations (from, to) and of a product (barcode).',
        );
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        needs(env);
        return moveByScan(env, {
          clientId: b['clientId'] as string,
          from: b['from'] as string,
          to: b['to'] as string,
          barcode: b['barcode'] as string,
          ...(b['quantity'] === undefined ? {} : { quantity: String(b['quantity']) }),
        });
      },
      { write: true },
    );
  });

  // Waves are made by Stockroom managers: a rule decides for the whole warehouse.
  const manager = (env: Env): void => {
    if (!env.administrator && !env.groups.has('stock.manager'))
      throw new HttpProblem(403, 'access', 'Forbidden', 'Waves are made by Stockroom managers.');
  };
  app.post('/api/v1/scanner/waves/:rule/preview', async (request) => {
    const rule = idOf((request.params as { rule: string }).rule);
    return request.env(async (raw) => {
      const env = raw as unknown as Env;
      manager(env);
      const plan = await planWave(env, rule);
      if (plan === null) throw missing('wave rule');
      return plan;
    });
  });
  app.post('/api/v1/scanner/waves/:rule/make', async (request) => {
    const rule = idOf((request.params as { rule: string }).rule);
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        manager(env);
        const wave = await makeWave(env, rule);
        if (wave === null) throw missing('wave rule');
        return wave;
      },
      { write: true },
    );
  });

  // Every hour: a wave for each automatic rule that has none open.
  if (process.env['KOSH_SCHEDULES'] === 'off') return;
  const run = async (): Promise<void> => {
    try {
      const companies = await context.shutro.bootstrap(
        { reason: 'waves' },
        async (env) => (await (env as unknown as Env).model('res.company').search({})).ids,
      );
      for (const company of companies)
        await context.shutro.bootstrap({ reason: 'waves', company }, (env) =>
          (env as unknown as Env).asSuperuser({ reason: 'waves made by their rules' }, (su) =>
            runWaves(su as unknown as Env).then(() => undefined),
          ),
        );
    } catch (error) {
      app.log.error({ err: error }, 'waves');
    }
  };
  const timer = setInterval(() => void run(), 3_600_000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}

export const stockBarcode: ReturnType<typeof defineModule> = defineModule({
  shutro: stockBarcodeShutro,
  kosh: '^0.1.0',
  hooks: { demo: stockBarcodeDemo },
  depends: [stock, messaging],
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
  events: [{ topic: 'stock.batch.done', model: 'stock.batch', label: 'Batch done' }],
  // Exceptions to the module standard (RFC 0023), each with its reason.
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'stock.batch',
        reason: 'A batch is made of transfers that wait now: there is nothing to import.',
      },
    ],
  },
  importTemplates: [
    {
      key: 'stock_wave_rules',
      model: 'stock.wave.rule',
      label: 'Wave rules',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'Warehouse', field: 'warehouse' },
        { header: 'Transfers', field: 'kind' },
        { header: 'Carrier', field: 'carrier' },
        { header: 'Scheduled within (days)', field: 'daysAhead' },
        { header: 'At most (transfers)', field: 'maxTransfers' },
        { header: 'At most (lines)', field: 'maxLines' },
      ],
    },
  ],
  documents: [
    {
      key: 'stock_batch',
      name: 'Picking list',
      model: 'stock.batch',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Picking list', level: 1 },
          {
            kind: 'fields',
            id: 'facts',
            items: [
              { label: 'Batch', bind: 'name' },
              { label: 'Warehouse', bind: 'warehouse.name' },
              { label: 'Transfers', bind: 'kind' },
              { label: 'Picked by', bind: 'responsible.name' },
              { label: 'Status', bind: 'state' },
            ],
          },
          {
            kind: 'table',
            id: 'transfers',
            bind: 'pickings',
            columns: [
              { label: 'Tote', bind: 'tote' },
              { label: 'Transfer', bind: 'name' },
              { label: 'Contact', bind: 'partner.name' },
              { label: 'Source document', bind: 'origin' },
              { label: 'Scheduled', bind: 'scheduledDate' },
            ],
          },
        ],
      },
    },
  ],
  actions: {
    'stockroom.action_scanner': { type: 'client', page: 'stock.Scanner', label: 'Scanner' },
    'stockroom.action_batches': action(StockBatch, {
      label: 'Batches and waves',
      views: ['list', 'form'],
      defaultFilters: ['open'],
    }),
    'stockroom.action_wave_rules': action(StockWaveRule, {
      label: 'Wave rules',
      views: ['list', 'form'],
    }),
  },
  views: {
    'stock.batch.list': list(StockBatch, {
      columns: ['name', 'warehouse', 'kind', 'responsible', 'rule', 'state'],
      decorations: { success: { state: 'done' }, info: { state: 'progress' } },
    }),
    'stock.batch.form': form(StockBatch, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('start', { primary: true, label: 'Start' }),
          k.button('finish', { primary: true, label: 'Done' }),
          k.button('cancel', { label: 'Cancel' }),
        ],
      },
      sheet: [
        k.group('main', ['warehouse', 'kind', 'responsible', 'rule'], {
          description:
            'Several confirmed transfers of one warehouse and kind, picked in one walk on the Scanner: each gets a tote when the batch starts.',
        }),
        k.lines('pickings', [
          { field: 'tote', id: 'batch_tote' },
          { field: 'name', id: 'batch_transfer' },
          { field: 'partner', id: 'batch_partner' },
          { field: 'origin', id: 'batch_origin' },
          { field: 'scheduledDate', id: 'batch_scheduled' },
          { field: 'state', id: 'batch_transfer_state' },
        ]),
        k.group('notes', ['note']),
      ],
      chatter: true,
    })),
    'stock.wave.rule.list': list(StockWaveRule, {
      columns: [
        'name',
        'warehouse',
        'kind',
        'carrier',
        'daysAhead',
        'maxTransfers',
        'maxLines',
        'auto',
      ],
    }),
    'stock.wave.rule.form': form(StockWaveRule, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'warehouse', 'kind', 'carrier', 'daysAhead'], {
          description:
            'What a wave takes: the confirmed transfers of this warehouse and kind, scheduled within the days, whose stock is all reserved — the oldest first.',
        }),
        k.group('size', ['maxTransfers', 'maxLines', 'auto'], { label: 'Size' }),
      ],
    })),
  },
  search: {
    'stock.batch': search(StockBatch, {
      fields: ['name'],
      filters: {
        open: {
          label: 'Open',
          domain: { state: { in: ['draft', 'progress'] } },
          group: 'state',
        },
        mine: { label: 'Mine', domain: { responsible: { $env: 'uid' } }, group: 'who' },
        waves: { label: 'Waves', domain: { rule: { isNull: false } }, group: 'kind' },
      },
      groupBy: ['warehouse', 'kind', 'state', 'responsible'],
    }),
    'stock.wave.rule': search(StockWaveRule, {
      fields: ['name'],
      groupBy: ['warehouse', 'kind'],
    }),
  },
  menus: [
    {
      id: 'stockroom.scanner',
      parent: 'stockroom.root',
      label: 'Scanner',
      action: 'stockroom.action_scanner',
      sequence: 0.5,
    },
    {
      id: 'stockroom.batches',
      parent: 'stockroom.root',
      label: 'Batches and waves',
      action: 'stockroom.action_batches',
      sequence: 1.5,
    },
    {
      id: 'stockroom.wave_rules',
      parent: 'stockroom.root',
      label: 'Wave rules',
      action: 'stockroom.action_wave_rules',
      sequence: 9.5,
      visibleTo: ['stock.manager'],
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
    {
      view: 'stock.picking.form',
      operations: [
        {
          append: 'main',
          nodes: [
            field({ field: 'batch', id: 'picking_batch' }),
            field({ field: 'tote', id: 'picking_tote' }),
          ],
        },
      ],
    },
  ],
});
