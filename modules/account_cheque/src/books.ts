/**
 * The books of cheques (RFC 0041 item 8, part 2), **as the system**: a leaf of the book taken once; the payment of
 * a cheque made on the cheque's own date — at once when that day has come, by the daily run when it is post-dated
 * —; a bounce or a cancellation undoing exactly that payment, so that what it paid is owed again; and the bank
 * statement clearing a cheque it names.
 */
import { reconcile, reverseMove, unreconcile } from '@kosh/accounting';
import { renderBody } from '@kosh/messaging';
import { HttpProblem } from '@kosh/server';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

/** A date-only value as `YYYY-MM-DD`. */
export function isoDate(v: unknown): string {
  if (!(v instanceof Date)) return String(v ?? '').slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
}

const refuse = (code: string, title: string, detail: string) =>
  new HttpProblem(409, code, title, detail);

/** A cheque number as its leaf: digits only, without leading zeros; null when it is not a number. */
export function leafOf(number: string | null | undefined): number | null {
  const text = (number ?? '').trim();
  if (!/^\d{1,15}$/.test(text)) return null;
  return Number(text);
}

/**
 * The numbers of cheques about to be issued: a typed one must be a leaf of the book nobody used; an empty one
 * takes the book's lowest free leaf. Numbers typed on drafts are not taken yet.
 */
export async function takeNumbers(su: Env, ids: readonly number[]): Promise<void> {
  const cheques = await su
    .model('account.cheque')
    .browse(ids as never)
    .load({ book: true, partner: true });
  for (const c of cheques) {
    // The name written on the cheque is the partner's unless another was typed.
    if ((c.payee ?? '').trim() === '')
      await su
        .model('account.cheque')
        .browse([c.id])
        .write({ payee: c.partner.name } as never);
    const book = c.book;
    if (book === null) continue;
    const from = book.numberFrom ?? 1;
    const to = book.numberTo ?? from;
    const digits = book.digits ?? 6;
    const used = new Set(
      [
        ...(await (
          await su
            .model('account.cheque')
            .search({ where: { book: book.id, id: { ne: c.id }, state: { ne: 'draft' } } as never })
        ).load(['number'])),
      ]
        .map((o) => leafOf(o.number))
        .filter((n): n is number => n !== null),
    );
    let leaf = leafOf(c.number);
    if ((c.number ?? '').trim() !== '') {
      if (leaf === null || leaf < from || leaf > to)
        throw refuse(
          'not-a-leaf',
          'Not a leaf of the book',
          `${c.number} is not a number of ${book.name} (${from} to ${to}).`,
        );
      if (used.has(leaf))
        throw refuse('leaf-used', 'Used already', `Cheque ${c.number} of ${book.name} is used.`);
    } else {
      leaf = from;
      while (leaf <= to && used.has(leaf)) leaf += 1;
      if (leaf > to)
        throw refuse(
          'book-finished',
          'The book is finished',
          `${book.name} has no free cheque left. Start a new cheque book.`,
        );
    }
    await su
      .model('account.cheque')
      .browse([c.id])
      .write({ number: String(leaf).padStart(digits, '0') } as never);
    // The book proposes its lowest leaf still free.
    used.add(leaf);
    let next = from;
    while (next <= to && used.has(next)) next += 1;
    if (next !== book.nextNumber)
      await su
        .model('account.cheque.book')
        .browse([book.id])
        .write({ nextNumber: next } as never);
    await su.flush();
  }
}

/** The states in which a cheque's payment is owed to the books. */
const LIVE = ['issued', 'handed', 'received', 'deposited'] as const;

/**
 * The payments of the cheques whose date has come (`upTo`) and which have none yet: one posted payment each, dated
 * the cheque's date, in its bank journal, matched with the documents it pays. Returns how many were made.
 */
export async function settle(su: Env, upTo: string, only?: readonly number[]): Promise<number> {
  const due = await (
    await su.model('account.cheque').search({
      where: {
        state: { in: [...LIVE] },
        payment: { isNull: true },
        date: { lte: upTo },
        ...(only === undefined ? {} : { id: { in: only } }),
      } as never,
      order: ['date asc', 'id asc'],
      limit: 2000,
    })
  ).load({ documents: true, partner: true, journal: true, currency: true, company: true });
  let made = 0;
  for (const c of due) {
    const open = [...c.documents].filter((d) => d.state === 'posted');
    const payment = await su.withGrants(
      { grants: ['account.post', 'account.reconcile'], reason: `cheque ${c.name}` },
      async (e) => {
        const created = await (e as unknown as Env).model('account.payment').create([
          {
            kind: c.direction === 'issued' ? 'outbound' : 'inbound',
            partner: c.partner.id,
            journal: c.journal.id,
            date: isoDate(c.date),
            currency: c.currency.id,
            amount: c.amount.amount.toFixed(2),
            memo: `Cheque ${c.number ?? ''} ${c.name}`.trim(),
            company: c.company.id,
            documents: { set: open.map((d) => d.id) },
          } as never,
        ]);
        await created.post();
        return created.ids[0] as number;
      },
    );
    await su
      .model('account.cheque')
      .browse([c.id])
      .write({ payment } as never);
    await su.flush();
    made += 1;
  }
  return made;
}

/** The lines of an entry that can be matched (receivable, payable). */
async function reconcilable(su: Env, moveId: number): Promise<number[]> {
  return [
    ...(await (
      await su.model('account.move.line').search({ where: { move: moveId } as never })
    ).load({ account: true })),
  ]
    .filter((l) => l.account?.reconcile === true)
    .map((l) => l.id as number);
}

/**
 * What a bounced or cancelled cheque did, undone: its payment's entry is unmatched from what it paid, reversed by a
 * posted entry, and the two matched with each other — the documents are owed again. A cheque still held (no
 * payment yet) has nothing to undo. Returns the cheques whose payment was reversed.
 */
export async function undo(su: Env, ids: readonly number[]): Promise<number[]> {
  const cheques = await su
    .model('account.cheque')
    .browse(ids as never)
    .load({ payment: { move: true } });
  const undone: number[] = [];
  for (const c of cheques) {
    const move = c.payment?.move?.id as number | undefined;
    if (move === undefined || c.reversal !== null) continue;
    const reversed = await su.withGrants(
      { grants: ['account.post', 'account.reconcile'], reason: `cheque ${c.name} undone` },
      async (raw) => {
        const e = raw as unknown as Env;
        const own = await reconcilable(e, move);
        if (own.length > 0) await unreconcile(e as never, own);
        const back = await reverseMove(e as never, move, { post: true });
        const mirrored = await reconcilable(e, back.id);
        if (own.length + mirrored.length > 1) await reconcile(e as never, [...own, ...mirrored]);
        return back.id;
      },
    );
    await su
      .model('account.cheque')
      .browse([c.id])
      .write({ reversal: reversed } as never);
    await su.flush();
    undone.push(c.id as number);
  }
  return undone;
}

/** A bounce noted on each document the cheque paid, where the people who follow them look. */
export async function noteBounce(su: Env, ids: readonly number[]): Promise<void> {
  const cheques = await su
    .model('account.cheque')
    .browse(ids as never)
    .load({ documents: true, partner: true });
  const notes: Record<string, unknown>[] = [];
  for (const c of cheques) {
    const text = `Cheque ${c.number ?? ''} (${c.name}) of ${c.partner.name} for ${c.amount.amount.toFixed(2)} bounced: ${c.reason ?? ''}. Its payment is reversed; this document is owed again.`;
    for (const d of c.documents)
      notes.push({
        resModel: 'account.move',
        resId: d.id,
        kind: 'note',
        author: null,
        authorName: 'Cheques',
        text,
        body: renderBody(text, new Map()),
      });
  }
  if (notes.length > 0)
    await (su as unknown as { model(name: string): { create(rows: unknown[]): Promise<unknown> } })
      .model('mail.message')
      .create(notes);
  await su.flush();
}

/** A cheque a statement line may clear, and why. */
export interface ChequeProposal {
  readonly cheque: number;
  readonly name: string;
  readonly number: string;
  readonly partner: string;
  readonly amount: string;
  readonly reasons: readonly string[];
  /** The line names the cheque's number and has its amount: safe to clear without a person. */
  readonly certain: boolean;
}

/** The numbers written in a statement line's label and reference. */
function numbersIn(text: string): Set<number> {
  const out = new Set<number>();
  for (const m of text.matchAll(/\d{3,15}/g)) out.add(Number(m[0]));
  return out;
}

const mayReconcile = (env: Env): boolean =>
  env.su || env.administrator || env.access.has('account.reconcile');

async function openLine(env: Env, lineId: number) {
  if (!mayReconcile(env))
    throw new HttpProblem(
      403,
      'access',
      'Reconciliation',
      'Clearing needs the reconcile permission.',
    );
  const [line] = await env
    .model('account.bank.statement.line')
    .browse([lineId as never])
    .load({ statement: { journal: true } });
  if (line === undefined) throw new HttpProblem(404, 'not-found', 'Not found', 'No such line.');
  return line;
}

/**
 * The cheques a statement line may clear: of the statement's bank journal, with their payment made and not cleared
 * yet — money out clears issued cheques, money in deposited ones —, for the line's amount; best first, the ones
 * whose number the line names.
 */
export async function chequeProposals(env: Env, lineId: number): Promise<ChequeProposal[]> {
  const line = await openLine(env, lineId);
  if (line.state !== 'open') return [];
  const amount = orm.toDecimal(String(line.amount ?? '0'));
  const incoming = amount.gt(0);
  const named = numbersIn(`${line.label ?? ''} ${line.reference ?? ''}`);
  const cheques = await (
    await env.model('account.cheque').search({
      where: {
        journal: line.statement.journal.id,
        direction: incoming ? 'received' : 'issued',
        state: { in: incoming ? ['deposited'] : ['issued', 'handed'] },
        payment: { isNull: false },
      } as never,
      order: ['date asc', 'id asc'],
      limit: 500,
    })
  ).load({ partner: true });
  const out: ChequeProposal[] = [];
  for (const c of cheques) {
    const same = c.amount.amount.eq(amount.abs());
    const leaf = leafOf(c.number);
    const numbered = leaf !== null && named.has(leaf);
    if (!same && !numbered) continue;
    const reasons: string[] = [];
    if (numbered) reasons.push(`cheque ${c.number} in the label`);
    if (same) reasons.push('the same amount');
    if (line.partner !== null && line.partner.id === c.partner.id) reasons.push('the same partner');
    out.push({
      cheque: c.id as number,
      name: String(c.name),
      number: String(c.number ?? ''),
      partner: String(c.partner.name),
      amount: c.amount.amount.toFixed(2),
      reasons,
      certain: numbered && same,
    });
  }
  return out.sort(
    (a, b) =>
      Number(b.certain) - Number(a.certain) ||
      b.reasons.length - a.reasons.length ||
      a.cheque - b.cheque,
  );
}

/**
 * A statement line clears a cheque: the line is matched with the cheque's own payment — no second one is made —
 * and the cheque is cleared on the line's date. The amounts must agree.
 */
export async function clearByLine(
  env: Env,
  lineId: number,
  chequeId: number,
): Promise<{ line: number; cheque: number }> {
  const line = await openLine(env, lineId);
  if (line.state !== 'open')
    throw refuse('matched', 'Matched already', 'This line is matched already.');
  const [c] = await env
    .model('account.cheque')
    .browse([chequeId as never])
    .load({ journal: true });
  if (c === undefined) throw new HttpProblem(404, 'not-found', 'Not found', 'No such cheque.');
  const amount = orm.toDecimal(String(line.amount ?? '0'));
  if (c.journal.id !== line.statement.journal.id)
    throw refuse('other-bank', 'Another bank', 'The cheque is of another bank journal.');
  if ((c.direction === 'received') !== amount.gt(0) || !c.amount.amount.eq(amount.abs()))
    throw refuse(
      'amount',
      'Not the same amount',
      `The line is ${amount.toFixed(2)}; cheque ${c.number ?? c.name} is ${c.amount.amount.toFixed(2)} ${c.direction}.`,
    );
  if (c.payment === null)
    throw refuse('held', 'Held', 'The cheque is post-dated: its payment is not made yet.');
  await env.asSuperuser({ reason: 'cheque cleared by the bank statement' }, async (raw) => {
    const su = raw as unknown as Env;
    await su
      .model('account.cheque')
      .browse([c.id])
      .write({ clearedOn: isoDate(line.date) } as never);
    await su
      .model('account.bank.statement.line')
      .browse([line.id])
      .write({
        state: 'matched',
        payment: c.payment?.id,
        partner: c.partner?.id ?? null,
      } as never);
    await su.flush();
  });
  // The cheque's own step, as the person: guards, tracking and the event apply.
  await env.model('account.cheque').browse([c.id]).clear();
  await env.flush();
  return { line: lineId, cheque: chequeId };
}

/** Every open line of a statement that names one cheque's number with its amount clears it. Returns the pairs. */
export async function clearStatement(
  env: Env,
  statementId: number,
): Promise<{ line: number; cheque: number }[]> {
  if (!mayReconcile(env))
    throw new HttpProblem(
      403,
      'access',
      'Reconciliation',
      'Clearing needs the reconcile permission.',
    );
  const lines = await env.model('account.bank.statement.line').search({
    where: { statement: statementId, state: 'open' } as never,
    order: ['date asc', 'id asc'],
  });
  const done: { line: number; cheque: number }[] = [];
  for (const id of lines.ids as unknown as number[]) {
    const certain = (await chequeProposals(env, id)).filter((p) => p.certain);
    if (certain.length !== 1) continue;
    done.push(await clearByLine(env, id, (certain[0] as ChequeProposal).cheque));
  }
  return done;
}
