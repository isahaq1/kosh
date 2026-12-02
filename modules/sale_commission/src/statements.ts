/**
 * Commission statements (RFC 0041 item 3): for a period, each salesperson with a plan gets a statement made by
 * the server from the posted invoices of their orders.
 *
 * - An **invoice** counts when the plan says: in the period its last payment came in, once it is paid in full —
 *   commission follows money received —, or in the period it was invoiced.
 * - A **credit note** takes commission back. Of an invoice counted in the same statement, it simply counts against
 *   it. Of an invoice an **earlier** statement paid, it takes back at the rate that statement paid — whatever the
 *   new period reaches —, and does not lower the new period's tier. Of an invoice not counted yet, it waits for it.
 * - What was not counted in its own period is **caught up** by the next statement: nothing is lost by being late.
 * - A document is on **one** statement, ever.
 * - The **rate** is the one of the tier the period's total reached, applied to the whole period.
 */
import type { Decimal } from '@kosh/server/orm';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

export type PlanPeriod = 'month' | 'quarter';

/** The period of `date`: its month, or its quarter. */
export function periodOf(period: PlanPeriod, date: string): { from: string; to: string } {
  const [y = 1970, m = 1] = date.split('-').map(Number);
  const first = period === 'month' ? m : m - ((m - 1) % 3);
  const months = period === 'month' ? 1 : 3;
  const iso = (year: number, month0: number, day: number) =>
    new Date(Date.UTC(year, month0, day)).toISOString().slice(0, 10);
  return { from: iso(y, first - 1, 1), to: iso(y, first - 1 + months, 0) };
}

export interface Tier {
  readonly from: number;
  readonly rate: number;
}

/**
 * The tier a period's total reached: the highest whose start it meets — the total itself, or its share of the
 * target in percent. None reached: no commission.
 */
export function tierFor(
  tiers: readonly Tier[],
  total: number,
  on: 'amount' | 'target',
  target: number | null,
): { readonly rate: number; readonly reached: string } {
  const value =
    on === 'amount' ? total : target === null || target <= 0 ? 0 : (total * 100) / target;
  const met = [...tiers].filter((t) => value >= t.from).sort((a, b) => b.from - a.from)[0];
  if (met === undefined) return { rate: 0, reached: 'No tier reached' };
  return {
    rate: met.rate,
    reached:
      on === 'amount'
        ? `From ${met.from.toFixed(2)}: ${met.rate} %`
        : `From ${met.from} % of the target (${value.toFixed(1)} % reached): ${met.rate} %`,
  };
}

const ZERO = orm.toDecimal(0);
const dec = (value: unknown): Decimal =>
  value === null || value === undefined
    ? ZERO
    : typeof value === 'object' && 'amount' in (value as object)
      ? orm.toDecimal(String((value as { amount: unknown }).amount))
      : orm.toDecimal(String(value));

interface Counted {
  readonly move: number;
  readonly document: string;
  readonly customer: string;
  readonly date: string;
  readonly kind: 'invoice' | 'credit';
  readonly base: Decimal;
  /** A credit note of an invoice an earlier statement paid: taken back at that statement's rate. */
  readonly rateThen?: number;
}

/**
 * What counts for a salesperson up to `to`, and is on no statement yet: their orders' posted invoices and credit
 * notes since `since`. **As the system.**
 */
async function countedFor(
  su: Env,
  user: number,
  plan: { readonly basis: string; readonly counted: string },
  since: string,
  to: string,
): Promise<Counted[]> {
  const moves = await su
    .model('account.move')
    .search({
      where: {
        state: 'posted',
        kind: { in: ['out_invoice', 'out_refund'] },
        date: { gte: since, lte: to },
        or: [{ 'saleOrder.user': user }, { 'reversalOf.saleOrder.user': user }],
      } as never,
      order: ['date asc', 'id asc'] as never,
      limit: 20_000,
    })
    .then((r) =>
      r.load({
        partner: true,
        saleOrder: true,
        reversalOf: { saleOrder: true },
        lines: true,
        payments: true,
      } as never),
    );
  if (moves.length === 0) return [];
  const taken = new Set(
    [
      ...(await su
        .model('commission.line')
        .search({ where: { move: { in: moves.ids } } as never })
        .then((r) => r.load({ move: true }))),
    ].map((l) => l.move.id as number),
  );
  type Move = {
    id: number;
    name: string | null;
    kind: string;
    date: string;
    paymentState: string;
    partner: { name: string } | null;
    saleOrder: { marginPercent: unknown } | null;
    reversalOf: { id: number; saleOrder: { marginPercent: unknown } | null } | null;
    lines: Iterable<{ lineKind: string; debit: unknown; credit: unknown }>;
    payments: Iterable<{ date: string }>;
  };
  const all = [...moves] as unknown as Move[];
  /** What a document counts for: its untaxed amount in the company's currency (a credit note's is negative). */
  const baseOf = (m: Move): Decimal => {
    let base = ZERO;
    for (const l of m.lines)
      if (l.lineKind === 'product') base = base.plus(dec(l.credit)).minus(dec(l.debit));
    if (plan.basis === 'margin') {
      const order = m.saleOrder ?? m.reversalOf?.saleOrder ?? null;
      base = base.times(dec(order?.marginPercent)).div(100);
    }
    return base.toDecimalPlaces(2);
  };
  const line = (m: Move, date: string, more: Partial<Counted> = {}): Counted => ({
    move: m.id,
    document: m.name ?? `#${m.id}`,
    customer: m.partner?.name ?? '',
    date,
    kind: m.kind === 'out_refund' ? 'credit' : 'invoice',
    base: baseOf(m),
    ...more,
  });
  const out: Counted[] = [];
  // The invoices that count now.
  const now = new Set<number>();
  for (const m of all) {
    if (m.kind !== 'out_invoice' || taken.has(m.id)) continue;
    let date = String(m.date);
    if (plan.counted === 'paid') {
      // Paid in full, on the day its last payment came in.
      if (m.paymentState !== 'paid') continue;
      const paidOn = [...m.payments].map((p) => String(p.date)).sort();
      date = paidOn[paidOn.length - 1] ?? date;
      if (date > to) continue;
    }
    now.add(m.id);
    out.push(line(m, date));
  }
  // The credit notes: with their invoice when it counts now; against an earlier statement at the rate it paid;
  // waiting when their invoice has not counted yet.
  const credits = all.filter((m) => m.kind === 'out_refund' && !taken.has(m.id));
  const earlier = credits
    .map((c) => c.reversalOf?.id)
    .filter((id): id is number => id !== undefined && !now.has(id));
  const paidAt = new Map<number, number>();
  if (earlier.length > 0)
    for (const l of await su
      .model('commission.line')
      .search({ where: { move: { in: earlier } } as never })
      .then((r) => r.load({ move: true, statement: true })))
      paidAt.set(l.move.id as number, Number(l.statement.rate));
  for (const c of credits) {
    const invoice = c.reversalOf?.id;
    if (invoice === undefined || now.has(invoice)) out.push(line(c, String(c.date)));
    else if (paidAt.has(invoice))
      out.push(line(c, String(c.date), { rateThen: paidAt.get(invoice) ?? 0 }));
  }
  return out;
}

/**
 * Makes or refreshes the statements of the period of `date`, **as the system**: one per assignment that runs in
 * it. A statement already approved or paid is left as it is — what comes later is caught up by the next one.
 * Returns the statements made or refreshed.
 */
export async function computeStatements(su: Env, date: string): Promise<number[]> {
  const assignments = await su
    .model('commission.assignment')
    .search({ where: { dateFrom: { lte: date } } as never, limit: 5000 })
    .then((r) => r.load({ plan: { tiers: true }, user: true }));
  const done: number[] = [];
  for (const a of assignments) {
    const period = periodOf(a.plan.period as PlanPeriod, date);
    if (String(a.dateFrom) > period.to) continue;
    if (a.dateTo !== null && a.dateTo !== undefined && String(a.dateTo) < period.from) continue;
    const [existing] = await su
      .model('commission.statement')
      .search({ where: { assignment: a.id, dateFrom: period.from } as never, limit: 1 })
      .then((r) => r.load(['state']));
    if (existing !== undefined && existing.state !== 'draft') continue;
    let id = existing?.id as number | undefined;
    if (id === undefined) {
      const made = await su.model('commission.statement').create([
        {
          user: a.user.id,
          assignment: a.id,
          dateFrom: period.from,
          dateTo: period.to,
        },
      ] as never);
      await su.flush();
      id = made.ids[0] as number;
    }
    // A draft is made again from what counts now: an invoice paid since comes in, one cancelled goes out.
    const before = await su.model('commission.line').search({ where: { statement: id } as never });
    if (before.length > 0) await before.unlink();
    await su.flush();
    const counted = await countedFor(
      su,
      a.user.id as number,
      { basis: a.plan.basis, counted: a.plan.counted },
      String(a.dateFrom),
      period.to,
    );
    // The period's total is what counts now; what is taken back from earlier periods does not lower its tier.
    const total = counted
      .filter((c) => c.rateThen === undefined)
      .reduce((sum, c) => sum.plus(c.base), ZERO);
    const takenBack = counted
      .filter((c) => c.rateThen !== undefined)
      .reduce((sum, c) => sum.plus(c.base.times(c.rateThen ?? 0).div(100)), ZERO);
    const { rate, reached } = tierFor(
      [...a.plan.tiers].map((t) => ({ from: Number(t.from), rate: Number(t.rate) })),
      Number(total),
      a.plan.tiersOn as 'amount' | 'target',
      a.target === null || a.target === undefined ? null : Number(a.target),
    );
    if (counted.length > 0)
      await su.model('commission.line').create(
        counted.map((c) => ({
          statement: id,
          move: c.move,
          document: c.document,
          customer: c.customer,
          date: c.date,
          kind: c.kind,
          base: c.base.toFixed(2),
          amount: c.base
            .times(c.rateThen ?? rate)
            .div(100)
            .toFixed(2),
          ...(c.rateThen === undefined ? {} : { rateThen: c.rateThen.toFixed(2) }),
        })) as never,
      );
    await su
      .model('commission.statement')
      .browse([id] as never)
      .write({
        base: total.toFixed(2),
        rate: rate.toFixed(2),
        reached,
        takenBack: takenBack.toFixed(2),
        // It may be negative: a period of credit notes takes back what an earlier one paid.
        amount: total.times(rate).div(100).plus(takenBack).toFixed(2),
      } as never);
    await su.flush();
    done.push(id);
  }
  return done;
}
