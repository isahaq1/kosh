/**
 * Engineering change orders (RFC 0041 item 5): the document around a bill's change. An ECO says **why** a bill
 * changes and from **when**; *Draft the change* makes the bill's next version (Production's own *Revise*), the
 * engineer edits that draft, and the server writes down the **difference** — components and operations added,
 * removed and changed, and what it does to the unit cost. Submitted, the new version goes through the bill's own
 * review and approval; approved, it is in use from the ECO's date and the old version ends the day before.
 *
 * Nobody types the difference or the costs: they are the system's.
 */
import { emitting } from '@kosh/server';
import { type Decimal, orm } from '@kosh/server/orm';
import { defineModel, type Env, f, records } from './.kosh/bindings.js';

const READ = ['read'] as const;
const ALL = ['read', 'write', 'create', 'unlink'] as const;
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;
const zero: Decimal = orm.toDecimal(0);

/** A date-only value as `YYYY-MM-DD`. */
function isoDay(v: unknown): string {
  if (!(v instanceof Date)) return String(v ?? '').slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
}

export const ProductionEco = defineModel('production.eco', {
  label: 'Engineering change order',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'effectiveDate', 'bom'],
  access: {
    'production.user': ['read', 'write', 'create'],
    'production.manager': [...ALL, 'export'],
  },
  fields: {
    name: f.char({
      required: true,
      readonly: true,
      sequence: { code: 'production.eco' },
      label: 'Reference',
    }),
    title: f.char({ required: true, label: 'Change' }),
    reason: f.selection(
      {
        cost: 'Cost',
        quality: 'Quality',
        supply: 'Supply',
        regulation: 'Regulation',
        customer: 'A customer’s request',
        other: 'Other',
      },
      {
        required: true,
        default: 'quality',
        label: 'Reason',
        help: 'Why the bill changes: what the approver and, later, anybody reading the bill’s history is told.',
      },
    ),
    bom: f.many2one('production.bom', {
      required: true,
      ondelete: 'restrict',
      label: 'Bill in use',
      help: 'The version this order changes: the active bill of the product.',
    }),
    newBom: f.many2one('production.bom', {
      ondelete: 'set null',
      label: 'New version',
      help: 'The next version, made by Draft the change: edit it, then submit the order.',
      groups: { write: [...SYSTEM] },
    }),
    requestedBy: f.many2one('res.users', {
      ondelete: 'set null',
      default: (env: Env) => (Number(env.uid) > 0 ? env.uid : null) as never,
      label: 'Asked by',
    }),
    effectiveDate: f.date({
      required: true,
      default: (env: Env) => env.today(),
      label: 'In use from',
      help: 'The day the new version is used from; the version in use ends the day before.',
    }),
    note: f.text({ label: 'Why' }),
    changes: f.one2many('production.eco.change', 'eco', { label: 'What changes' }),
    costBefore: f.decimal({
      scale: 4,
      label: 'Unit cost now',
      help: 'The unit cost of the bill in use, rolled up from today’s costs.',
      groups: { write: [...SYSTEM] },
    }),
    costAfter: f.decimal({
      scale: 4,
      label: 'Unit cost after',
      help: 'The unit cost of the new version, rolled up from today’s costs.',
      groups: { write: [...SYSTEM] },
    }),
    openOrders: f.integer({
      label: 'Open orders on the bill in use',
      help: 'Production orders not done yet that were made with the version in use: they keep it.',
      groups: { write: [...SYSTEM] },
    }),
    state: f.state({
      states: { draft: 'Draft', review: 'Under review', approved: 'Approved', cancel: 'Cancelled' },
      initial: 'draft',
      help: 'Draft while the new version is written; under review with the bill’s approvers; approved, the new version is in use from its date.',
      transitions: {
        /** The bill's next version, in draft, tied to this order. */
        prepare: {
          from: ['draft'],
          to: 'draft',
          guard: records('production.eco', async (ecos) =>
            (await ecos.load({ bom: true }))
              .filter((e) => e.newBom !== null || !['active', 'draft'].includes(e.bom.state))
              .map((e) => e.id),
          ),
          message:
            'The change is drafted once, from a bill in use: this order has its new version already, or its bill is under review or inactive.',
          after: records('production.eco', async (ecos): Promise<void> => {
            const env = ecos.env as unknown as Env;
            for (const id of ecos.ids) await draftChange(env, id as number);
          }),
        },
        submit: emitting('production.eco.submitted', {
          from: ['draft'],
          to: 'review',
          guard: records('production.eco', async (ecos) => {
            const env = ecos.env as unknown as Env;
            const out: number[] = [];
            for (const e of await ecos.load({ newBom: true })) {
              if (e.newBom === null || e.newBom.state !== 'draft') out.push(e.id as number);
              else if (
                (await compareBills(env, e.bom.id as number, e.newBom.id as number)).length === 0
              )
                out.push(e.id as number);
            }
            return out as never;
          }),
          message:
            'Draft the change and edit the new version first: an order is submitted with a draft version that differs from the bill in use.',
          // The difference is frozen, and the new version goes to the bill's own review, dated.
          after: records('production.eco', async (ecos): Promise<void> => {
            const env = ecos.env as unknown as Env;
            for (const e of await ecos.load({ newBom: true })) {
              await refreshEco(env, e.id as number);
              if (e.newBom === null) continue;
              await env.asSuperuser(
                { reason: 'a change order dates its new version' },
                async (su) => {
                  await su
                    .model('production.bom')
                    .browse([e.newBom?.id as never])
                    .write({ validFrom: e.effectiveDate } as never);
                  await su.flush();
                  // Submitted with its order, by whoever may submit the order.
                  await su
                    .model('production.bom')
                    .browse([e.newBom?.id as never])
                    .submit();
                  await su.flush();
                },
              );
            }
          }),
        }),
        /** By the server, when the new version is approved or sent back (see `billDecided`). */
        approve: {
          from: ['review'],
          to: 'approved',
          guard: records('production.eco', async (ecos) =>
            (await ecos.load({ newBom: true }))
              .filter((e) => e.newBom === null || e.newBom.state !== 'active')
              .map((e) => e.id),
          ),
          message: 'An order is approved by approving its new version: it is still under review.',
        },
        reject: {
          from: ['review'],
          to: 'draft',
          guard: records('production.eco', async (ecos) =>
            (await ecos.load({ newBom: true }))
              .filter((e) => e.newBom !== null && e.newBom.state === 'review')
              .map((e) => e.id),
          ),
          message: 'An order goes back to draft when its new version is sent back from review.',
        },
        cancel: { from: ['draft'], to: 'cancel' },
      },
    }),
  },
  sqlConstraints: {
    versions: {
      check: orm.sql`new_bom_id IS NULL OR new_bom_id <> bom_id`,
      message: 'The new version is another bill than the one in use.',
    },
  },
});

export const ProductionEcoChange = defineModel('production.eco.change', {
  label: 'Change',
  order: ['eco asc', 'id asc'],
  access: { 'production.user': READ, 'production.manager': READ },
  fields: {
    eco: f.many2one('production.eco', { required: true, ondelete: 'cascade', label: 'Order' }),
    part: f.selection(
      { bill: 'The bill', component: 'Component', operation: 'Operation' },
      { required: true, label: 'Part', help: 'What of the bill the line is about.' },
    ),
    change: f.selection(
      { added: 'Added', removed: 'Removed', changed: 'Changed' },
      { required: true, label: 'Change', help: 'Whether it is new, gone, or different.' },
    ),
    what: f.char({ required: true, label: 'What' }),
    before: f.char({ label: 'Now' }),
    after: f.char({ label: 'After' }),
  },
});

/** One difference between two versions of a bill. */
export interface BillChange {
  readonly part: 'bill' | 'component' | 'operation';
  readonly change: 'added' | 'removed' | 'changed';
  readonly what: string;
  readonly before: string | null;
  readonly after: string | null;
}

const num = (d: Decimal | null | undefined): string => (d ?? zero).toString();

/**
 * What differs between two versions of a bill: its own figures, its components (by product — quantity, unit,
 * ratio, loss) and its operations (by name and work centre — minutes). Empty when nothing does.
 */
export async function compareBills(env: Env, oldId: number, newId: number): Promise<BillChange[]> {
  const bills = await env
    .model('production.bom')
    .browse([oldId, newId] as never)
    .load({ lines: { product: true, uom: true }, operations: { workcenter: true } });
  const was = [...bills].find((b) => b.id === oldId);
  const now = [...bills].find((b) => b.id === newId);
  if (was === undefined || now === undefined) return [];
  const out: BillChange[] = [];
  for (const [label, a, b] of [
    ['Makes', num(was.quantity), num(now.quantity)],
    ['Kind', was.kind, now.kind],
    ['Pack size', num(was.packSize), num(now.packSize)],
    ['Expected loss (%)', num(was.expectedLoss), num(now.expectedLoss)],
    ['Tolerance (±%)', num(was.tolerance), num(now.tolerance)],
  ] as const)
    if (a !== b) out.push({ part: 'bill', change: 'changed', what: label, before: a, after: b });

  const wasLines = [...was.lines];
  type Line = (typeof wasLines)[number];
  const say = (l: Line): string =>
    [
      `${num(l.quantity)}${l.uom ? ` ${l.uom.name}` : ''}`,
      l.ratio === null || l.ratio === undefined ? '' : `${num(l.ratio)} %`,
      l.loss === null || l.loss === undefined || l.loss.isZero() ? '' : `loss ${num(l.loss)} %`,
    ]
      .filter((s) => s !== '')
      .join(', ');
  // A product listed twice is compared as the lines' sum of words: rare, and still shown when it differs.
  const lines = (list: Iterable<Line>): Map<number, { name: string; text: string }> => {
    const map = new Map<number, { name: string; text: string }>();
    for (const l of [...list].sort((x, y) => x.id - y.id)) {
      const at = map.get(l.product.id as number);
      map.set(l.product.id as number, {
        name: l.product.name,
        text: at === undefined ? say(l) : `${at.text} + ${say(l)}`,
      });
    }
    return map;
  };
  const before = lines(was.lines);
  const after = lines(now.lines);
  for (const [id, l] of before) {
    const next = after.get(id);
    if (next === undefined)
      out.push({ part: 'component', change: 'removed', what: l.name, before: l.text, after: null });
    else if (next.text !== l.text)
      out.push({
        part: 'component',
        change: 'changed',
        what: l.name,
        before: l.text,
        after: next.text,
      });
  }
  for (const [id, l] of after)
    if (!before.has(id))
      out.push({ part: 'component', change: 'added', what: l.name, before: null, after: l.text });

  const wasOperations = [...was.operations];
  type Operation = (typeof wasOperations)[number];
  const operations = (list: Iterable<Operation>): Map<string, { name: string; text: string }> =>
    new Map(
      [...list].map((o) => [
        `${o.name}\u0000${String(o.workcenter.id)}`,
        { name: `${o.name} (${o.workcenter.name})`, text: `${num(o.minutes)} min` },
      ]),
    );
  const opsBefore = operations(was.operations);
  const opsAfter = operations(now.operations);
  for (const [key, o] of opsBefore) {
    const next = opsAfter.get(key);
    if (next === undefined)
      out.push({ part: 'operation', change: 'removed', what: o.name, before: o.text, after: null });
    else if (next.text !== o.text)
      out.push({
        part: 'operation',
        change: 'changed',
        what: o.name,
        before: o.text,
        after: next.text,
      });
  }
  for (const [key, o] of opsAfter)
    if (!opsBefore.has(key))
      out.push({ part: 'operation', change: 'added', what: o.name, before: null, after: o.text });
  return out;
}

/** *Draft the change*: the bill's next version through Production's own *Revise*, tied to the order. */
export async function draftChange(env: Env, id: number): Promise<number | null> {
  const [eco] = await env
    .model('production.eco')
    .browse([id as never])
    .load({ bom: true });
  if (eco === undefined || eco.newBom !== null) return null;
  // Imported here: `module.ts` registers this file's models.
  const { reviseBom } = await import('./module.js');
  // As the system: whoever may write a change order drafts its version, also without the right to make bills.
  const made = await env.asSuperuser(
    { reason: 'a change order drafts its new version' },
    async (su) => {
      const id = await reviseBom(su as never, eco.bom.id as number);
      await su.flush();
      return id;
    },
  );
  if (made === null) return null;
  await env.asSuperuser({ reason: 'a change order’s new version' }, async (su) => {
    await su
      .model('production.eco')
      .browse([id as never])
      .write({ newBom: made } as never);
    await su.flush();
  });
  await refreshEco(env, id);
  return made;
}

/**
 * The order's difference, costs and open orders written down again, **as the system**, from the two versions as
 * they are now. Left alone once the order is no longer a draft: what was approved is what is kept.
 */
export async function refreshEco(env: Env, id: number): Promise<BillChange[] | null> {
  const [eco] = await env
    .model('production.eco')
    .browse([id as never])
    .load({ bom: true, newBom: true, changes: true });
  if (eco === undefined) return null;
  if (eco.newBom === null) return [];
  const changes = await compareBills(env, eco.bom.id as number, eco.newBom.id as number);
  if (eco.state !== 'draft' && eco.state !== 'review') return changes;
  const open = await env.model('production.order').search({
    where: { bom: eco.bom.id, state: { in: ['draft', 'confirmed', 'progress'] } } as never,
  });
  await env.asSuperuser({ reason: 'a change order’s difference' }, async (su) => {
    const old = [...eco.changes].map((c) => c.id);
    if (old.length > 0)
      await su
        .model('production.eco.change')
        .browse(old as never)
        .unlink();
    if (changes.length > 0)
      await su
        .model('production.eco.change')
        .create(changes.map((c) => ({ eco: id, ...c })) as never);
    await su
      .model('production.eco')
      .browse([id as never])
      .write({
        costBefore: num(eco.bom.unitCost),
        costAfter: num(eco.newBom?.unitCost),
        openOrders: open.length,
      } as never);
    await su.flush();
  });
  return changes;
}

/**
 * A bill was approved or sent back from review: the change order it is the new version of follows, **as the
 * system**. Approved, the version in use ends the day before the new one starts.
 */
export async function billDecided(
  env: Env,
  bill: number,
  decision: 'approved' | 'rejected',
): Promise<void> {
  await env.asSuperuser({ reason: 'a change order follows its new version' }, async (su) => {
    const ecos = await (
      await su.model('production.eco').search({ where: { newBom: bill, state: 'review' } as never })
    ).load({ bom: true });
    for (const eco of ecos) {
      const one = su.model('production.eco').browse([eco.id]);
      if (decision === 'rejected') {
        await one.reject();
        continue;
      }
      const start = isoDay(eco.effectiveDate);
      const end = new Date(`${start}T00:00:00Z`);
      end.setUTCDate(end.getUTCDate() - 1);
      const last = end.toISOString().slice(0, 10);
      // A version that started after the day before the new one is simply set inactive.
      if (eco.bom.validFrom !== null && isoDay(eco.bom.validFrom) > last) {
        if (eco.bom.state === 'active')
          await su.model('production.bom').browse([eco.bom.id]).deactivate();
      } else
        await su
          .model('production.bom')
          .browse([eco.bom.id])
          .write({ validTo: last } as never);
      await one.approve();
      await su.emit('production.eco.approved', { id: eco.id });
    }
    await su.flush();
  });
}
