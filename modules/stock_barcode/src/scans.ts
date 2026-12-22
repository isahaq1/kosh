/**
 * What the Scanner does on the server (RFC 0041 item 4, part 1): the work of a warehouse as a device keeps it, a
 * scan added to its line **once**, and a scanned transfer validated with what nobody scanned left to a backorder.
 *
 * Everything is done **as the person scanning** — Stockroom's access and record rules apply —; only the trail of
 * scans and the transfer's *Scanned* mark are the system's.
 */
import { orm } from '@kosh/server/orm';
import { putInPack } from '@kosh/stock';
import type { Env } from './.kosh/bindings.js';

type Decimal = ReturnType<typeof orm.toDecimal>;
const zero: Decimal = orm.toDecimal('0');
const KINDS = ['receipt', 'delivery', 'internal'] as const;

/** A scan as a device sends it. */
export interface ScanIn {
  readonly clientId: string;
  readonly picking: number;
  readonly barcode: string;
  /** In the line's unit; one when left out. */
  readonly quantity?: string;
  /** When it was scanned on the device (ISO); now when left out. */
  readonly at?: string;
  /** On a receipt of a tracked product: the lot or serial number that came in, a new one or one there is. */
  readonly lot?: string;
  /** *Pack*: what was scanned and is not packed yet goes into a new package (the transfer's *Pack into* type). */
  readonly pack?: true;
}

/** Why a scan was not counted. */
export type Refusal =
  | 'invalid'
  | 'no-transfer'
  | 'closed'
  | 'unknown'
  | 'not-here'
  | 'complete'
  | 'other-lot'
  | 'needs-lot'
  | 'packed'
  | 'nothing-to-pack'
  | 'too-big';

/** What the server answers for one scan. */
export interface ScanOut {
  readonly clientId: string;
  readonly applied: boolean;
  /** True when this reference was handled before: the first answer is given again. */
  readonly replayed?: true;
  readonly refusal?: Refusal;
  readonly reason?: string;
  readonly line?: { readonly id: number; readonly done: string; readonly quantity: string };
  readonly product?: string;
  readonly lot?: string;
  /** A pack scan: the package made and how many lines went into it. */
  readonly packed?: { readonly name: string; readonly lines: number };
}

const text = (d: Decimal): string => d.toString();
const QUANTITY = /^\d{1,9}(\.\d{1,4})?$/;

/**
 * One scan, **as the user**, counted once by its device reference: a product's barcode adds to the first line of
 * that product still short; a lot or serial number's name does the same for its product — and, out of stock, must
 * be a lot reserved for the line. A scan that fits nothing changes nothing and says why.
 */
export async function applyScan(env: Env, scan: ScanIn): Promise<ScanOut> {
  const clientId = scan.clientId.trim();
  const barcode = scan.barcode.trim();
  const asked = scan.quantity ?? '1';
  if (clientId === '' || clientId.length > 64 || barcode === '' || barcode.length > 128)
    return {
      clientId,
      applied: false,
      refusal: 'invalid',
      reason: 'A scan has a reference and a barcode.',
    };
  const [prior] = await env.asSuperuser(
    { reason: 'a scan looked up by its reference' },
    async (su) =>
      (await su.model('stock.scan').search({ where: { clientId }, limit: 1 })).load({ move: true }),
  );
  if (prior !== undefined)
    return {
      clientId,
      applied: prior.applied === true,
      replayed: true,
      ...(prior.reason === null || prior.reason === undefined ? {} : { reason: prior.reason }),
    };
  const [picking] = await (
    await env.model('stock.picking').search({ where: { id: scan.picking as never }, limit: 1 })
  ).load({ source: true, moves: { product: true, uom: true, resultPackage: true } });
  if (picking === undefined)
    return { clientId, applied: false, refusal: 'no-transfer', reason: 'No such transfer.' };

  const at =
    scan.at !== undefined && !Number.isNaN(Date.parse(scan.at)) ? new Date(scan.at) : new Date();
  const log = async (out: Omit<ScanOut, 'clientId'>, move: number | null): Promise<ScanOut> => {
    await env.asSuperuser({ reason: 'a scan kept' }, async (su) => {
      await su.model('stock.scan').create([
        {
          clientId,
          picking: picking.id,
          move,
          barcode,
          quantity: QUANTITY.test(asked) ? asked : '0',
          user: env.uid,
          at,
          applied: out.applied,
          reason: out.reason ?? null,
        } as never,
      ]);
      if (out.applied && picking.scanned !== true)
        await su
          .model('stock.picking')
          .browse([picking.id] as never)
          .write({ scanned: true } as never);
      await su.flush();
    });
    return { clientId, ...out };
  };

  if (!QUANTITY.test(asked) || orm.toDecimal(asked).lte(zero))
    return log(
      { applied: false, refusal: 'invalid', reason: 'A quantity is a positive number.' },
      null,
    );
  const quantity = orm.toDecimal(asked);
  if (picking.state !== 'confirmed')
    return log(
      {
        applied: false,
        refusal: 'closed',
        reason: `${picking.name} is not waiting to be done: nothing is scanned on it.`,
      },
      null,
    );

  /**
   * Packing: what was scanned and is not packed yet goes into a new package of the type (the transfer's *Pack into*
   * when none is scanned). Lines are never split once confirmed: a packed line takes no more scans.
   */
  const pack = async (type: number | null): Promise<ScanOut> => {
    const scanned = [...picking.moves].filter(
      (m) => m.resultPackage === null && (m.quantityDone ?? zero).gt(0),
    );
    if (scanned.length === 0)
      return log(
        {
          applied: false,
          refusal: 'nothing-to-pack',
          reason: `Nothing scanned on ${picking.name} is left to pack: scan what goes in first.`,
        },
        null,
      );
    let made: number | undefined;
    try {
      [made] = await putInPack([picking.id], env as never, {
        moves: scanned.map((m) => m.id as number),
        type,
      });
      await env.flush();
    } catch (error) {
      if (!(error instanceof orm.ValidationError)) throw error;
      return log({ applied: false, refusal: 'too-big', reason: error.message }, null);
    }
    const [box] = await env
      .model('stock.package')
      .browse([made] as never)
      .load({});
    return log({ applied: true, packed: { name: box?.name ?? '', lines: scanned.length } }, null);
  };
  if (scan.pack === true) return pack(null);

  // A lot or serial number of one of the transfer's products, or a product's barcode.
  const moves = [...picking.moves];
  const products = [...new Set(moves.map((m) => m.product.id))];
  const [lot] =
    products.length === 0
      ? []
      : await (
          await env
            .model('stock.lot')
            .search({ where: { name: barcode, product: { in: products as never } }, limit: 1 })
        ).load({ product: true });
  const productId =
    lot !== undefined
      ? lot.product.id
      : moves.find((m) => m.product.barcode === barcode)?.product.id;
  if (productId === undefined) {
    const [type] = await env.model('stock.package.type').search({ where: { barcode }, limit: 1 });
    if (type !== undefined) return pack(type.id as number);
    const [elsewhere] = await env.model('product.product').search({ where: { barcode }, limit: 1 });
    return elsewhere === undefined
      ? log(
          { applied: false, refusal: 'unknown', reason: `Nothing has the barcode ${barcode}.` },
          null,
        )
      : log(
          {
            applied: false,
            refusal: 'not-here',
            reason: `${elsewhere.name} is not on ${picking.name}.`,
          },
          null,
        );
  }
  const lines = moves.filter((m) => m.product.id === productId).sort((a, b) => a.id - b.id);
  const line = lines.find(
    (m) => m.resultPackage === null && (m.quantityDone ?? zero).plus(quantity).lte(m.quantity),
  );
  const name = lines[0]?.product.name ?? '';
  const sealed = lines.find(
    (m) => m.resultPackage !== null && (m.quantityDone ?? zero).plus(quantity).lte(m.quantity),
  );
  if (line === undefined && sealed !== undefined)
    return log(
      {
        applied: false,
        refusal: 'packed',
        reason: `${name} is packed in ${sealed.resultPackage?.name ?? ''}: what is left of it goes to the backorder.`,
        product: name,
      },
      sealed.id,
    );
  if (line === undefined) {
    const done = lines.reduce((s, m) => s.plus(m.quantityDone ?? zero), zero);
    const wanted = lines.reduce((s, m) => s.plus(m.quantity), zero);
    return log(
      {
        applied: false,
        refusal: 'complete',
        reason: `${name}: ${text(done)} of ${text(wanted)} done already — ${text(quantity)} more is beyond the transfer.`,
        product: name,
      },
      lines[0]?.id ?? null,
    );
  }
  let named: string | undefined;
  if (lot !== undefined) {
    if (picking.source.usage === 'internal') {
      // Out of stock, the lots that leave are the reserved ones (first expiry first out).
      const reserved = await (
        await env.model('stock.reservation').search({ where: { move: line.id } })
      ).load({ quant: { lot: true } });
      const names = [...reserved].flatMap((r) => (r.quant.lot === null ? [] : [r.quant.lot.name]));
      if (!names.includes(lot.name))
        return log(
          {
            applied: false,
            refusal: 'other-lot',
            reason:
              names.length === 0
                ? `${lot.name} is not reserved for ${picking.name}.`
                : `${lot.name} is not the lot reserved for ${picking.name}: take ${names.join(', ')}.`,
            product: name,
            lot: lot.name,
          },
          line.id,
        );
    } else if (line.product.tracking === 'serial') {
      return log(
        {
          applied: false,
          refusal: 'other-lot',
          reason: `The serial number ${lot.name} was received already.`,
          product: name,
          lot: lot.name,
        },
        line.id,
      );
    } else {
      // Into stock, the lot is listed on the transfer.
      const [listed] = await env
        .model('stock.lot.line')
        .search({ where: { picking: picking.id, lot: lot.id }, limit: 1 });
      if (listed === undefined)
        await env.model('stock.lot.line').create([
          {
            picking: picking.id,
            product: productId,
            lot: lot.id,
            quantity: text(quantity),
          } as never,
        ]);
      else await listed.write({ quantity: text(listed.quantity.plus(quantity)) } as never);
    }
  } else if (picking.source.usage !== 'internal' && line.product.tracking !== 'none') {
    // Into stock, a tracked product comes with its lot or serial number: a new one is named with the scan.
    const serial = line.product.tracking === 'serial';
    const given = (scan.lot ?? '').trim();
    if (given === '' || given.length > 64)
      return log(
        {
          applied: false,
          refusal: 'needs-lot',
          reason: serial
            ? `${name} is tracked by serial number: give the serial number of each one.`
            : `${name} is tracked by lot: give the lot it came in.`,
          product: name,
        },
        line.id,
      );
    const [known] = await env
      .model('stock.lot')
      .search({ where: { name: given, product: productId }, limit: 1 });
    const listed = [
      ...(await env
        .model('stock.lot.line')
        .search({ where: { picking: picking.id, product: productId } })),
    ].find((l) => (known !== undefined && l.lot?.id === known.id) || l.lotName === given);
    if (serial && (!quantity.eq(1) || known !== undefined || listed !== undefined))
      return log(
        {
          applied: false,
          refusal: 'other-lot',
          reason: !quantity.eq(1)
            ? `${name} is tracked by serial number: one at a time.`
            : `The serial number ${given} was received already.`,
          product: name,
          lot: given,
        },
        line.id,
      );
    if (listed === undefined)
      await env.model('stock.lot.line').create([
        {
          picking: picking.id,
          product: productId,
          ...(known === undefined ? { lotName: given } : { lot: known.id }),
          quantity: text(quantity),
        } as never,
      ]);
    else await listed.write({ quantity: text(listed.quantity.plus(quantity)) } as never);
    named = given;
  }
  const done = (line.quantityDone ?? zero).plus(quantity);
  await env
    .model('stock.move')
    .browse([line.id] as never)
    .write({ quantityDone: text(done) } as never);
  await env.flush();
  return log(
    {
      applied: true,
      line: { id: line.id as number, done: text(done), quantity: text(line.quantity) },
      product: name,
      ...(lot !== undefined ? { lot: lot.name } : named !== undefined ? { lot: named } : {}),
    },
    line.id,
  );
}

/** A transfer as a device keeps it. */
export interface WorkTransfer {
  readonly id: number;
  readonly name: string;
  readonly kind: (typeof KINDS)[number];
  readonly partner: string | null;
  readonly origin: string | null;
  readonly scheduled: string;
  /** Whether everything that leaves stock is reserved (receipts always are). */
  readonly ready: boolean;
  readonly lines: readonly {
    readonly id: number;
    readonly product: string;
    readonly barcode: string | null;
    readonly quantity: string;
    readonly done: string;
    readonly unit: string | null;
    /** `lot` or `serial` when the product is tracked: a receipt asks for it. */
    readonly tracking: 'none' | 'lot' | 'serial';
    /** The package it was packed into on this transfer. */
    readonly package: string | null;
    /** Where it is reserved: the walk. Empty for what comes from outside. */
    readonly from: readonly {
      readonly location: string;
      readonly lot: string | null;
      readonly quantity: string;
    }[];
  }[];
}

const isoDay = (v: unknown): string =>
  v instanceof Date
    ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`
    : String(v ?? '').slice(0, 10);

/**
 * The work of a warehouse, **as the user**: its confirmed receipts, deliveries and internal moves — the oldest
 * first — with their lines, the barcodes and where each line's stock is reserved.
 */
export async function workOf(
  env: Env,
  warehouse: number | null,
): Promise<{ warehouses: { id: number; name: string }[]; transfers: WorkTransfer[] }> {
  const warehouses = (await env.model('stock.warehouse').search({ order: ['name asc'] })).map(
    (w) => ({
      id: w.id as number,
      name: w.name,
    }),
  );
  const chosen = warehouse ?? warehouses[0]?.id ?? null;
  if (chosen === null) return { warehouses, transfers: [] };
  const pickings = await (
    await env.model('stock.picking').search({
      where: { state: 'confirmed', kind: { in: [...KINDS] }, warehouse: chosen as never },
      order: ['scheduledDate asc', 'id asc'],
      limit: 200,
    })
  ).load({ partner: true, moves: { product: true, uom: true, resultPackage: true } });
  const lineIds = [...pickings].flatMap((p) => [...p.moves].map((m) => m.id));
  const reserved =
    lineIds.length === 0
      ? []
      : await (
          await env.model('stock.reservation').search({ where: { move: { in: lineIds as never } } })
        ).load({ move: true, quant: { location: true, lot: true } });
  const places = new Map<
    number,
    { order: number; location: string; lot: string | null; quantity: string }[]
  >();
  for (const r of reserved) {
    const list = places.get(r.move.id as number) ?? [];
    list.push({
      order: r.quant.location.walkOrder ?? 0,
      location: r.quant.location.fullName ?? r.quant.location.name,
      lot: r.quant.lot?.name ?? null,
      quantity: text(r.quantity),
    });
    places.set(r.move.id as number, list);
  }
  return {
    warehouses,
    transfers: pickings.map((p) => ({
      id: p.id as number,
      name: p.name,
      kind: p.kind as (typeof KINDS)[number],
      partner: p.partner?.name ?? null,
      origin: p.origin ?? null,
      scheduled: isoDay(p.scheduledDate),
      ready: p.kind === 'receipt' || p.availability === 'full',
      lines: [...p.moves]
        .sort((a, b) => a.id - b.id)
        .map((m) => ({
          id: m.id as number,
          product: m.product.name,
          barcode: m.product.barcode ?? null,
          quantity: text(m.quantity),
          // On the Scanner an untouched line has nothing done yet.
          done: text(m.quantityDone ?? zero),
          unit: m.uom?.name ?? null,
          tracking: m.product.tracking as 'none' | 'lot' | 'serial',
          package: m.resultPackage?.name ?? null,
          from: (places.get(m.id as number) ?? [])
            .sort((a, b) => a.order - b.order || a.location.localeCompare(b.location))
            .map(({ location, lot, quantity }) => ({ location, lot, quantity })),
        })),
    })),
  };
}

/** What a scanned transfer still misses, line by line. */
export interface Missing {
  readonly line: number;
  readonly product: string;
  readonly quantity: string;
  readonly done: string;
}

/**
 * What validating would leave behind (`preview`), or the transfer validated **as the user**: a line nobody scanned
 * is done for nothing — it goes to the backorder with the rest —, never for all of it as an empty *Done* means in
 * Stockroom. Returns what was missing and the backorder made.
 */
export async function validateScanned(
  env: Env,
  id: number,
  preview: boolean,
): Promise<{
  state: string;
  missing: Missing[];
  backorder: { id: number; name: string } | null;
} | null> {
  const [picking] = await (
    await env.model('stock.picking').search({ where: { id: id as never }, limit: 1 })
  ).load({ moves: { product: true } });
  if (picking === undefined) return null;
  const moves = [...picking.moves].sort((a, b) => a.id - b.id);
  const missing = moves
    .filter((m) => (m.quantityDone ?? zero).lt(m.quantity))
    .map((m) => ({
      line: m.id as number,
      product: m.product.name,
      quantity: text(m.quantity),
      done: text(m.quantityDone ?? zero),
    }));
  if (preview) return { state: picking.state, missing, backorder: null };
  const untouched = moves.filter((m) => m.quantityDone === null || m.quantityDone === undefined);
  if (untouched.length > 0)
    await env
      .model('stock.move')
      .browse(untouched.map((m) => m.id) as never)
      .write({ quantityDone: '0' } as never);
  await env.flush();
  await env
    .model('stock.picking')
    .browse([picking.id] as never)
    .validate();
  await env.flush();
  const [backorder] = await env
    .model('stock.picking')
    .search({ where: { backorderOf: picking.id }, order: ['id desc'], limit: 1 });
  return {
    state: 'done',
    missing,
    backorder:
      backorder === undefined ? null : { id: backorder.id as number, name: backorder.name },
  };
}
