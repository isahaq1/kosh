/**
 * Batches and waves (RFC 0041 item 4, part 2): several transfers picked in **one walk** — the reserved quantities
 * of all of them by location in walking order, each stop saying how many go into **which tote** —; a scan in a
 * batch finds the transfer it is for; a **wave** is a batch a rule makes of what is ready, saying what it left
 * out and why.
 *
 * Reading and scanning are done **as the user**; a wave made by the hourly run is the system's.
 */
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import { applyScan, type ScanIn, type ScanOut, validateScanned } from './scans.js';

type Decimal = ReturnType<typeof orm.toDecimal>;
const zero: Decimal = orm.toDecimal('0');
const text = (d: Decimal): string => d.toString();

/** One stop of the walk: a place, a product (and its lot), and what goes into which tote. */
export interface Stop {
  readonly location: string;
  readonly barcode: string | null;
  readonly product: string;
  readonly productBarcode: string | null;
  readonly lot: string | null;
  readonly quantity: string;
  readonly unit: string | null;
  readonly totes: readonly {
    readonly tote: number | null;
    readonly transfer: string;
    readonly picking: number;
    readonly line: number;
    readonly quantity: string;
  }[];
}

/** A batch as the Scanner shows it. */
export interface Walk {
  readonly id: number;
  readonly name: string;
  readonly state: string;
  readonly kind: string;
  readonly transfers: readonly {
    readonly id: number;
    readonly name: string;
    readonly tote: number | null;
    readonly state: string;
    readonly partner: string | null;
    readonly lines: readonly {
      readonly id: number;
      readonly product: string;
      readonly quantity: string;
      readonly done: string;
    }[];
  }[];
  /** By location in walking order; what comes from outside (a receipt) has no stop. */
  readonly stops: readonly Stop[];
}

/** The walk of a batch, **as the user**: null when they may not read it. */
export async function walkOf(env: Env, id: number): Promise<Walk | null> {
  const [batch] = await (
    await env.model('stock.batch').search({ where: { id: id as never }, limit: 1 })
  ).load({ pickings: { partner: true, moves: { product: true, uom: true } } });
  if (batch === undefined) return null;
  const pickings = [...batch.pickings].sort((a, b) => (a.tote ?? 0) - (b.tote ?? 0) || a.id - b.id);
  const lineOf = new Map<
    number,
    {
      picking: (typeof pickings)[number];
      product: string;
      code: string | null;
      unit: string | null;
    }
  >();
  for (const p of pickings)
    if (p.state === 'confirmed')
      for (const m of p.moves)
        lineOf.set(m.id as number, {
          picking: p,
          product: m.product.name,
          code: m.product.barcode ?? null,
          unit: m.uom?.name ?? null,
        });
  const reserved =
    lineOf.size === 0
      ? []
      : await (
          await env
            .model('stock.reservation')
            .search({ where: { move: { in: [...lineOf.keys()] as never } } })
        ).load({ move: true, quant: { location: true, lot: true } });
  const stops = new Map<string, { order: number; stop: Stop; total: Decimal }>();
  for (const r of reserved) {
    const line = lineOf.get(r.move.id as number);
    if (line === undefined) continue;
    const place = r.quant.location;
    const lot = r.quant.lot?.name ?? null;
    const key = `${String(place.id)}:${line.product}:${lot ?? ''}`;
    const at = stops.get(key) ?? {
      order: place.walkOrder ?? 0,
      total: zero,
      stop: {
        location: place.fullName ?? place.name,
        barcode: place.barcode ?? null,
        product: line.product,
        productBarcode: line.code,
        lot,
        quantity: '0',
        unit: line.unit,
        totes: [],
      },
    };
    at.total = at.total.plus(r.quantity);
    at.stop = {
      ...at.stop,
      quantity: text(at.total),
      totes: [
        ...at.stop.totes,
        {
          tote: line.picking.tote ?? null,
          transfer: line.picking.name,
          picking: line.picking.id as number,
          line: r.move.id as number,
          quantity: text(r.quantity),
        },
      ].sort((a, b) => (a.tote ?? 0) - (b.tote ?? 0)),
    };
    stops.set(key, at);
  }
  return {
    id: batch.id as number,
    name: batch.name,
    state: batch.state,
    kind: batch.kind,
    transfers: pickings.map((p) => ({
      id: p.id as number,
      name: p.name,
      tote: p.tote ?? null,
      state: p.state,
      partner: p.partner?.name ?? null,
      lines: [...p.moves]
        .sort((a, b) => a.id - b.id)
        .map((m) => ({
          id: m.id as number,
          product: m.product.name,
          quantity: text(m.quantity),
          done: text(m.quantityDone ?? zero),
        })),
    })),
    stops: [...stops.values()]
      .sort(
        (a, b) =>
          a.order - b.order ||
          a.stop.location.localeCompare(b.stop.location) ||
          a.stop.product.localeCompare(b.stop.product),
      )
      .map((s) => s.stop),
  };
}

/** The open batches of a warehouse, **as the user**, for the Scanner's first screen. */
export async function openBatches(
  env: Env,
  warehouse: number,
): Promise<
  {
    id: number;
    name: string;
    kind: string;
    state: string;
    transfers: number;
    pickedBy: string | null;
  }[]
> {
  const batches = await (
    await env.model('stock.batch').search({
      where: { warehouse: warehouse as never, state: { in: ['draft', 'progress'] } },
      order: ['id asc'],
      limit: 100,
    })
  ).load({ pickings: true, responsible: true });
  return batches.map((b) => ({
    id: b.id as number,
    name: b.name,
    kind: b.kind,
    state: b.state,
    transfers: [...b.pickings].length,
    pickedBy: b.responsible?.name ?? null,
  }));
}

/**
 * A scan in a batch, **as the user**: it counts on the first transfer — by tote — that still misses this product,
 * and the answer says which tote. Counted once by its device reference, like any scan.
 */
export async function scanInBatch(
  env: Env,
  id: number,
  scan: Omit<ScanIn, 'picking'>,
): Promise<(ScanOut & { tote?: number | null; transfer?: string }) | null> {
  const [batch] = await (
    await env.model('stock.batch').search({ where: { id: id as never }, limit: 1 })
  ).load({ pickings: { moves: { product: true } } });
  if (batch === undefined) return null;
  const barcode = scan.barcode.trim();
  const open = [...batch.pickings]
    .filter((p) => p.state === 'confirmed')
    .sort((a, b) => (a.tote ?? 0) - (b.tote ?? 0) || a.id - b.id);
  if (batch.state !== 'progress' || open.length === 0)
    return {
      clientId: scan.clientId,
      applied: false,
      refusal: 'closed',
      reason:
        batch.state === 'draft'
          ? `${batch.name} has not started: start the batch first.`
          : `${batch.name} has nothing left to scan.`,
    };
  // A lot or serial number names its product; otherwise the product's own barcode.
  const products = [...new Set(open.flatMap((p) => [...p.moves].map((m) => m.product.id)))];
  const [lot] =
    products.length === 0
      ? []
      : await (
          await env
            .model('stock.lot')
            .search({ where: { name: barcode, product: { in: products as never } }, limit: 1 })
        ).load({ product: true });
  const wanted = (m: { product: { id: unknown; barcode?: string | null } }): boolean =>
    lot === undefined ? m.product.barcode === barcode : m.product.id === lot.product.id;
  const quantity = /^\d{1,9}(\.\d{1,4})?$/.test(scan.quantity ?? '1')
    ? orm.toDecimal(scan.quantity ?? '1')
    : orm.toDecimal('1');
  const target =
    open.find((p) =>
      [...p.moves].some(
        (m) => wanted(m) && (m.quantityDone ?? zero).plus(quantity).lte(m.quantity),
      ),
    ) ??
    open.find((p) => [...p.moves].some(wanted)) ??
    open[0];
  if (target === undefined) return null;
  const out = await applyScan(env, { ...scan, picking: target.id as number });
  return out.applied ? { ...out, tote: target.tote ?? null, transfer: target.name } : out;
}

/**
 * What finishing a batch would do (`preview`), or done **as the user**: each transfer with something picked is
 * validated — what is short goes to its own backorder —; a transfer with nothing picked leaves the batch and
 * waits for another; then the batch is done.
 */
export async function finishBatch(
  env: Env,
  id: number,
  preview: boolean,
): Promise<{
  state: string;
  validate: { id: number; name: string; short: number }[];
  release: { id: number; name: string }[];
  backorders: string[];
} | null> {
  const [batch] = await (
    await env.model('stock.batch').search({ where: { id: id as never }, limit: 1 })
  ).load({ pickings: { moves: true } });
  if (batch === undefined) return null;
  const open = [...batch.pickings]
    .filter((p) => p.state === 'confirmed')
    .sort((a, b) => (a.tote ?? 0) - (b.tote ?? 0) || a.id - b.id);
  const picked = open.filter((p) => [...p.moves].some((m) => (m.quantityDone ?? zero).gt(zero)));
  const untouched = open.filter((p) => !picked.includes(p));
  const plan = {
    validate: picked.map((p) => ({
      id: p.id as number,
      name: p.name,
      short: [...p.moves].filter((m) => (m.quantityDone ?? zero).lt(m.quantity)).length,
    })),
    release: untouched.map((p) => ({ id: p.id as number, name: p.name })),
  };
  if (preview || batch.state !== 'progress') return { state: batch.state, ...plan, backorders: [] };
  const backorders: string[] = [];
  for (const p of picked) {
    const done = await validateScanned(env, p.id as number, false);
    if (done?.backorder != null) backorders.push(done.backorder.name);
  }
  if (untouched.length > 0)
    await env.asSuperuser({ reason: 'transfers nobody picked leave their batch' }, async (su) => {
      await su
        .model('stock.picking')
        .browse(untouched.map((p) => p.id))
        .write({ batch: null, tote: null } as never);
      await su.flush();
    });
  await env.flush();
  await env.model('stock.batch').browse([batch.id]).finish();
  await env.flush();
  return { state: 'done', ...plan, backorders };
}

/** What a wave of a rule would take, and what it leaves with the reason. */
export interface WavePlan {
  readonly take: readonly { id: number; name: string; lines: number; scheduled: string }[];
  readonly left: readonly { id: number; name: string; why: string }[];
}

const isoDay = (v: unknown): string =>
  v instanceof Date
    ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`
    : String(v ?? '').slice(0, 10);

/**
 * What a rule's wave would take now: the confirmed transfers of its warehouse, kind and carrier scheduled within
 * its days, not in an open batch — the oldest first, up to its sizes —; those whose stock is not all reserved,
 * and those beyond the sizes, are left and say why.
 */
export async function planWave(env: Env, ruleId: number): Promise<WavePlan | null> {
  const [rule] = await env
    .model('stock.wave.rule')
    .search({ where: { id: ruleId as never }, limit: 1 });
  if (rule === undefined) return null;
  const until = new Date(`${isoDay(env.today())}T00:00:00Z`);
  until.setUTCDate(until.getUTCDate() + rule.daysAhead);
  const carrier = (rule.carrier ?? '').trim();
  const candidates = await (
    await env.model('stock.picking').search({
      where: {
        state: 'confirmed',
        kind: rule.kind,
        warehouse: rule.warehouse.id as never,
        scheduledDate: { lte: until.toISOString().slice(0, 10) as never },
        ...(carrier === '' ? {} : { carrier }),
      },
      order: ['scheduledDate asc', 'id asc'],
      limit: 1000,
    })
  ).load({ batch: true, moves: true });
  const take: { id: number; name: string; lines: number; scheduled: string }[] = [];
  const left: { id: number; name: string; why: string }[] = [];
  let lines = 0;
  for (const p of candidates) {
    const id = p.id as number;
    if (p.batch !== null && (p.batch.state === 'draft' || p.batch.state === 'progress')) continue;
    const count = [...p.moves].length;
    if (p.kind !== 'receipt' && p.availability !== 'full')
      left.push({ id, name: p.name, why: 'Not everything is reserved: it waits for stock.' });
    else if (take.length >= rule.maxTransfers || lines + count > rule.maxLines)
      left.push({
        id,
        name: p.name,
        why: 'Beyond the size of the wave: it goes into the next one.',
      });
    else {
      take.push({ id, name: p.name, lines: count, scheduled: isoDay(p.scheduledDate) });
      lines += count;
    }
  }
  return { take, left };
}

/** A wave made of what the rule takes now — a draft batch with its transfers —, or null when it takes nothing. */
export async function makeWave(
  env: Env,
  ruleId: number,
): Promise<{ batch: { id: number; name: string } | null; plan: WavePlan } | null> {
  const plan = await planWave(env, ruleId);
  if (plan === null) return null;
  if (plan.take.length === 0) return { batch: null, plan };
  const [rule] = await env
    .model('stock.wave.rule')
    .search({ where: { id: ruleId as never }, limit: 1 });
  if (rule === undefined) return null;
  const made = await env.model('stock.batch').create([
    {
      warehouse: rule.warehouse.id,
      kind: rule.kind,
      rule: rule.id,
      company: rule.company,
    } as never,
  ]);
  await env
    .model('stock.picking')
    .browse(plan.take.map((t) => t.id) as never)
    .write({ batch: made.ids[0] } as never);
  await env.flush();
  const [batch] = await made.load({});
  return { batch: { id: made.ids[0] as number, name: batch?.name ?? '' }, plan };
}

/** The hourly run, **as the system**: a wave for each automatic rule that has none open. Returns the batches made. */
export async function runWaves(su: Env): Promise<number[]> {
  const rules = await (await su.model('stock.wave.rule').search({ where: { auto: true } })).load({
    batches: true,
  });
  const made: number[] = [];
  for (const rule of rules) {
    if ([...rule.batches].some((b) => b.state === 'draft' || b.state === 'progress')) continue;
    const wave = await makeWave(su, rule.id as number);
    if (wave?.batch != null) made.push(wave.batch.id);
  }
  return made;
}
