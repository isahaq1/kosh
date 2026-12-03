/**
 * The books of deferrals (RFC 0041 item 8, part 1), **as the system**: a posted invoice's or bill's lines with a
 * period get their schedule and the entry that defers what is still to come; each month that falls due is
 * recognised by an entry, once — never in a locked period, where it waits and says so —; a credit note of the
 * document stops its schedules with one entry for what was left.
 */
import type { Decimal } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import { monthlyShares, ZERO } from './schedule.js';

/** A date-only value as `YYYY-MM-DD`. */
export function isoDate(v: unknown): string {
  if (!(v instanceof Date)) return String(v ?? '').slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
}

interface Line {
  readonly account: number;
  readonly debit: Decimal;
  readonly credit: Decimal;
  readonly name: string;
  readonly analytic?: number | null;
}

/** A posted entry of the deferrals journal. */
async function post(
  su: Env,
  company: number,
  journal: number,
  date: string,
  ref: string,
  lines: readonly Line[],
): Promise<number> {
  const [c] = await su
    .model('res.company')
    .browse([company as never])
    .load({});
  const made = await su.model('account.move').create([
    {
      kind: 'entry',
      journal,
      company,
      currency: c?.currency.id,
      date,
      ref,
      lines: {
        create: lines
          .filter((l) => !l.debit.isZero() || !l.credit.isZero())
          .map((l) => ({
            account: l.account,
            name: l.name,
            analytic: l.analytic ?? null,
            debit: l.debit.toDecimalPlaces(2).toString(),
            credit: l.credit.toDecimalPlaces(2).toString(),
          })),
      },
    } as never,
  ]);
  await su.withGrants({ grants: ['account.post'], reason: `deferral ${ref}` }, (e) =>
    e.model('account.move').browse(made.ids).post(),
  );
  return made.ids[0] as number;
}

/**
 * The company's deferred accounts and journal, made when missing (codes 2400 and 1400, journal DEF) and kept on
 * the company. Null when it has no chart of accounts yet.
 */
export async function deferralAccountsOf(
  su: Env,
  company: number,
): Promise<{ revenue: number; expense: number; journal: number } | null> {
  const [c] = await su
    .model('res.company')
    .browse([company as never])
    .load({});
  if (c === undefined) return null;
  const chart = await su.model('account.account').search({ where: { company } as never, limit: 1 });
  if (chart.length === 0) return null;
  const account = async (spec: { code: string; name: string; type: string }) =>
    ((
      await su
        .model('account.account')
        .search({ where: { company, code: spec.code } as never, limit: 1 })
    ).ids[0] ??
      (await su.model('account.account').create([{ ...spec, company } as never])).ids[0]) as number;
  const revenue =
    (c.deferredRevenueAccount?.id as number | undefined) ??
    (await account({ code: '2400', name: 'Deferred revenue', type: 'liability_current' }));
  const expense =
    (c.deferredExpenseAccount?.id as number | undefined) ??
    (await account({ code: '1400', name: 'Prepaid expenses', type: 'asset_current' }));
  const journal =
    (c.deferralJournal?.id as number | undefined) ??
    ((
      await su
        .model('account.journal')
        .search({ where: { company, code: 'DEF' } as never, limit: 1 })
    ).ids[0] as number | undefined) ??
    ((
      await su
        .model('account.journal')
        .create([{ name: 'Deferrals', code: 'DEF', type: 'general', company } as never])
    ).ids[0] as number);
  if (
    c.deferredRevenueAccount === null ||
    c.deferredExpenseAccount === null ||
    c.deferralJournal === null
  )
    await su
      .model('res.company')
      .browse([company as never])
      .write({
        deferredRevenueAccount: revenue,
        deferredExpenseAccount: expense,
        deferralJournal: journal,
      } as never);
  await su.flush();
  return { revenue, expense, journal };
}

/**
 * The schedules of a posted customer invoice or vendor bill: one per product line with a period and none yet. The
 * months already over on the document's date stay where the document put them; the rest is moved to the deferred
 * account by one entry dated the document's day. Returns the schedules made.
 */
export async function schedulesFor(su: Env, moveId: number): Promise<number[]> {
  const [move] = await su
    .model('account.move')
    .browse([moveId as never])
    .load({ lines: { account: true, analytic: true }, company: true, partner: true });
  if (move === undefined || move.state !== 'posted') return [];
  const kind =
    move.kind === 'out_invoice' ? 'revenue' : move.kind === 'in_invoice' ? 'expense' : null;
  if (kind === null) return [];
  const made: number[] = [];
  const day = isoDate(move.date);
  for (const line of move.lines) {
    if (line.lineKind !== 'product' || line.deferFrom === null || line.deferTo === null) continue;
    if (line.account === null) continue;
    const [already] = await su
      .model('account.deferral')
      .search({ where: { line: line.id } as never, limit: 1 });
    if (already !== undefined) continue;
    // What the line booked on its account, in the company's currency: revenue is a credit, an expense a debit.
    const amount =
      kind === 'revenue'
        ? line.credit.amount.minus(line.debit.amount)
        : line.debit.amount.minus(line.credit.amount);
    if (amount.isZero()) continue;
    const accounts = await deferralAccountsOf(su, move.company.id as number);
    if (accounts === null) continue;
    const shares = monthlyShares(amount, isoDate(line.deferFrom), isoDate(line.deferTo));
    if (shares.length === 0) continue;
    const deferred = kind === 'revenue' ? accounts.revenue : accounts.expense;
    const toCome = shares.filter((s) => s.date > day).reduce((s, x) => s.plus(x.amount), ZERO);
    const schedule = await su.model('account.deferral').create([
      {
        kind,
        move: move.id,
        line: line.id,
        partner: move.partner?.id ?? null,
        company: move.company.id,
        account: line.account.id,
        deferredAccount: deferred,
        analytic: line.analytic?.id ?? null,
        dateFrom: isoDate(line.deferFrom),
        dateTo: isoDate(line.deferTo),
        amount: amount.toFixed(2),
        state: toCome.isZero() ? 'done' : 'running',
        lines: {
          create: shares.map((s) => ({
            date: s.date,
            days: s.days,
            amount: s.amount.toFixed(2),
            posted: s.date <= day,
          })),
        },
      } as never,
    ]);
    await su.flush();
    const id = schedule.ids[0] as number;
    if (!toCome.isZero()) {
      const [named] = await schedule.load({});
      const label = `${named?.name ?? ''} ${move.name} ${line.name ?? ''}`.trim();
      const entry = await post(su, move.company.id as number, accounts.journal, day, label, [
        // Out of the line's account …
        {
          account: line.account.id as number,
          debit: kind === 'revenue' ? toCome : ZERO,
          credit: kind === 'revenue' ? ZERO : toCome,
          name: label,
          analytic: (line.analytic?.id as number | undefined) ?? null,
        },
        // … onto the deferred one.
        {
          account: deferred,
          debit: kind === 'revenue' ? ZERO : toCome,
          credit: kind === 'revenue' ? toCome : ZERO,
          name: label,
        },
      ]);
      await schedule.write({ startEntry: entry } as never);
    }
    await su.flush();
    made.push(id);
  }
  return made;
}

/**
 * The months due by `upTo` recognised: one posted entry each, dated the month's day, on the line's account and cost
 * centre. A month in a locked period waits, saying so. Returns how many were recognised.
 */
export async function recogniseDue(
  su: Env,
  upTo: string,
  only?: readonly number[],
): Promise<number> {
  const due = await (
    await su.model('account.deferral.line').search({
      where: {
        posted: false,
        date: { lte: upTo },
        'deferral.state': 'running',
        ...(only === undefined ? {} : { deferral: { in: only } }),
      } as never,
      order: ['date asc', 'id asc'],
      limit: 5000,
    })
  ).load({ deferral: { company: true, move: true } });
  let count = 0;
  const touched = new Set<number>();
  for (const l of due) {
    const d = l.deferral;
    const day = isoDate(l.date);
    const lock = d.company.lockDate;
    if (lock !== null && day <= isoDate(lock)) {
      const why = `The period is locked up to ${isoDate(lock)}.`;
      if (l.waiting !== why)
        await su
          .model('account.deferral.line')
          .browse([l.id])
          .write({ waiting: why } as never);
      continue;
    }
    const accounts = await deferralAccountsOf(su, d.company.id as number);
    if (accounts === null) continue;
    const label = `${d.name} ${d.move.name}`;
    const revenue = d.kind === 'revenue';
    const entry = await post(su, d.company.id as number, accounts.journal, day, label, [
      {
        account: d.deferredAccount.id as number,
        debit: revenue ? l.amount : ZERO,
        credit: revenue ? ZERO : l.amount,
        name: label,
      },
      {
        account: d.account.id as number,
        debit: revenue ? ZERO : l.amount,
        credit: revenue ? l.amount : ZERO,
        name: label,
        analytic: (d.analytic?.id as number | undefined) ?? null,
      },
    ]);
    await su
      .model('account.deferral.line')
      .browse([l.id])
      .write({ posted: true, entry, waiting: null } as never);
    touched.add(d.id as number);
    count += 1;
  }
  await su.flush();
  // A schedule whose last month is recognised is done.
  if (touched.size > 0)
    for (const d of await su
      .model('account.deferral')
      .browse([...touched] as never)
      .load({ lines: true }))
      if ([...d.lines].every((l) => l.posted === true))
        await su
          .model('account.deferral')
          .browse([d.id])
          .write({ state: 'done' } as never);
  await su.flush();
  return count;
}

/**
 * A posted credit note that reverses a document stops that document's running schedules: what was still deferred
 * goes back to the line's account in one entry on the credit note's date — the credit note itself takes the whole
 * line off —, and the months to come are dropped. Returns the schedules stopped.
 */
export async function stopFor(su: Env, creditNoteId: number): Promise<number[]> {
  const [note] = await su
    .model('account.move')
    .browse([creditNoteId as never])
    .load({ reversalOf: true, company: true });
  if (note === undefined || note.state !== 'posted' || note.reversalOf === null) return [];
  if (note.kind !== 'out_refund' && note.kind !== 'in_refund') return [];
  const running = await (
    await su.model('account.deferral').search({
      where: { move: note.reversalOf.id, state: 'running' } as never,
    })
  ).load({ lines: true });
  const stopped: number[] = [];
  for (const d of running) {
    const left = [...d.lines].filter((l) => l.posted !== true);
    const amount = left.reduce((s, l) => s.plus(l.amount), ZERO);
    const accounts = await deferralAccountsOf(su, note.company.id as number);
    if (accounts === null) continue;
    let entry: number | null = null;
    if (!amount.isZero()) {
      const label = `${d.name} stopped by ${note.name}`;
      const revenue = d.kind === 'revenue';
      entry = await post(
        su,
        note.company.id as number,
        accounts.journal,
        isoDate(note.date),
        label,
        [
          {
            account: d.deferredAccount.id as number,
            debit: revenue ? amount : ZERO,
            credit: revenue ? ZERO : amount,
            name: label,
          },
          {
            account: d.account.id as number,
            debit: revenue ? ZERO : amount,
            credit: revenue ? amount : ZERO,
            name: label,
            analytic: (d.analytic?.id as number | undefined) ?? null,
          },
        ],
      );
    }
    if (left.length > 0)
      await su
        .model('account.deferral.line')
        .browse(left.map((l) => l.id))
        .unlink();
    await su
      .model('account.deferral')
      .browse([d.id])
      .write({ state: 'stopped', stopEntry: entry } as never);
    stopped.push(d.id as number);
  }
  await su.flush();
  return stopped;
}
