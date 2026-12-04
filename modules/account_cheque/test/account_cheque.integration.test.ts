/**
 * Cheques (RFC 0041 item 8, part 2) on real PostgreSQL through the HTTP API: a book's leaves taken once; an issued
 * cheque paying a bill on its date, handed over and cleared by the bank statement that names it; a post-dated
 * received cheque held, then paid on its day and deposited on a slip; a bounce undoing exactly the payment, the
 * invoice owed again and told so; a cancellation; who may.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { accountCheque, leafOf } from '../src/index.js';

let erp: TestInstallation;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const M = '/api/v1/models/account.move';
const C = '/api/v1/models/account.cheque';
const ids: Record<string, number> = {};
const pad = (n: number) => String(n).padStart(2, '0');
const day = (offset: number) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const today = day(0);
const idOf = (v: Json): number => Number(v?.id ?? v);

/** A posted document of one line. */
const document = async (kind: 'out_invoice' | 'in_invoice', amount: string) => {
  const made = await call('POST', M, 'maria', {
    kind,
    journal: ids[kind === 'out_invoice' ? 'INV' : 'BILL'],
    partner: ids['partner'],
    currency: ids['bdt'],
    date: today,
    lines: { create: [{ lineKind: 'product', name: 'Goods', quantity: '1', priceUnit: amount }] },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  if (kind === 'in_invoice')
    expect((await call('POST', `${M}/${made.json.id}/transitions/submit`, 'maria')).status).toBe(
      200,
    );
  const posted = await call('POST', `${M}/${made.json.id}/transitions/post`, 'maria');
  expect(posted.status, JSON.stringify(posted.json)).toBe(200);
  return made.json.id as number;
};
const owed = async (move: number | undefined) =>
  (await call('GET', `${M}/${move}?fields=paymentState,amountResidual`, 'maria')).json as Json;
const cheque = async (id: number | undefined) =>
  (
    await call(
      'GET',
      `${C}/${id}?fields=name,number,state,payment,reversal,clearedOn,amount,slip`,
      'maria',
    )
  ).json as Json;
const step = (id: number | undefined, name: string, as = 'maria') =>
  call('POST', `${C}/${id}/transitions/${name}`, as);
const make = async (values: Record<string, unknown>, as = 'maria') => {
  const made = await call('POST', C, as, {
    journal: ids['BNK'],
    partner: ids['partner'],
    currency: ids['bdt'],
    date: today,
    ...values,
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  return made.json.id as number;
};
const statement = async (rows: readonly string[]) => {
  const imported = await call('POST', '/api/v1/accounting/statements/import', 'maria', {
    journal: ids['BNK'],
    format: 'csv',
    content: ['Date,Details,Amount,Ref', ...rows].join('\n'),
    mapping: { date: 'Date', label: 'Details', amount: 'Amount', reference: 'Ref' },
  });
  expect(imported.status, JSON.stringify(imported.json)).toBe(200);
  return sql<{ id: number; statement: number; label: string }>(
    `SELECT id, statement_id AS statement, label
       FROM account_bank_statement_line WHERE reference = ANY($1) ORDER BY id`,
    [rows.map((r) => r.split(',').at(-1))],
  );
};

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [accountCheque],
    users: { maria: ['account.manager'], karim: ['account.user'], eve: ['account.invoicing'] },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  expect(
    (await call('POST', '/api/v1/accounting/charts/install', 'maria', { template: 'generic' }))
      .status,
  ).toBe(200);
  ids['bdt'] = Number(
    (await sql<{ id: number }>("SELECT id FROM res_currency WHERE name = 'BDT'"))[0]?.id,
  );
  for (const j of await sql<{ id: number; code: string }>('SELECT id, code FROM account_journal'))
    ids[j.code] = Number(j.id);
  const partner = await call('POST', '/api/v1/models/res.partner', 'maria', {
    name: 'Bengal Steel',
    isCompany: true,
  });
  expect(partner.status, JSON.stringify(partner.json)).toBe(201);
  ids['partner'] = partner.json.id;
  const book = await call('POST', '/api/v1/models/account.cheque.book', 'maria', {
    name: 'Current account',
    journal: ids['BNK'],
    numberFrom: 501,
    numberTo: 503,
  });
  expect(book.status, JSON.stringify(book.json)).toBe(201);
  ids['book'] = book.json.id;
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a cheque book: of a bank journal, its numbers in order; a leaf is a number', async () => {
  expect(leafOf('000501')).toBe(501);
  expect(leafOf(' 77 ')).toBe(77);
  expect(leafOf('A-77')).toBeNull();
  const wrong = await call('POST', '/api/v1/models/account.cheque.book', 'maria', {
    name: 'Not a bank',
    journal: ids['INV'],
    numberFrom: 1,
    numberTo: 10,
  });
  expect(wrong.status).toBeGreaterThanOrEqual(400);
  const backwards = await call('POST', '/api/v1/models/account.cheque.book', 'maria', {
    name: 'Backwards',
    journal: ids['BNK'],
    numberFrom: 10,
    numberTo: 1,
  });
  expect(backwards.status).toBeGreaterThanOrEqual(400);
});

test('an issued cheque takes the next leaf, pays its bill on its date, and is cleared by the statement that names it', async () => {
  ids['bill'] = await document('in_invoice', '4000');
  ids['issued'] = await make({
    direction: 'issued',
    book: ids['book'],
    amount: '4000',
    documents: { set: [ids['bill']] },
  });
  // A customer's cheque is not issued; ours is not received.
  expect((await step(ids['issued'], 'receive')).status).toBe(409);
  const issued = await step(ids['issued'], 'issue');
  expect(issued.status, JSON.stringify(issued.json)).toBe(200);
  const c = await cheque(ids['issued']);
  expect(c).toMatchObject({ number: '000501', state: 'issued' });
  // The name written on it is the partner's.
  expect((await call('GET', `${C}/${ids['issued']}?fields=payee`, 'maria')).json.payee).toBe(
    'Bengal Steel',
  );
  expect(c.payment).not.toBeNull();
  expect(await owed(ids['bill'])).toMatchObject({ paymentState: 'paid' });
  expect(
    Number((await sql<{ n: number }>('SELECT next_number AS n FROM account_cheque_book'))[0]?.n),
  ).toBe(502);
  // One payment, however often it is asked for.
  expect((await call('POST', '/api/v1/accounting/cheques/run', 'maria', {})).json.paid).toBe(0);
  expect((await step(ids['issued'], 'hand')).status).toBe(200);

  const lines = await statement([
    `${today},Cheque 000501 Bengal Steel,-4000.00,CHQ-A`,
    `${today},Cheque 000777 somebody,-4000.00,CHQ-B`,
  ]);
  const [named, other] = lines;
  const proposals = await call(
    'GET',
    `/api/v1/accounting/cheques/proposals?line=${named?.id}`,
    'maria',
  );
  expect(proposals.status, JSON.stringify(proposals.json)).toBe(200);
  expect(proposals.json.proposals[0]).toMatchObject({ cheque: ids['issued'], certain: true });
  // The other line has the amount, not the number: proposed, not certain.
  const unsure = await call(
    'GET',
    `/api/v1/accounting/cheques/proposals?line=${other?.id}`,
    'maria',
  );
  expect(unsure.json.proposals[0]).toMatchObject({ cheque: ids['issued'], certain: false });
  // Invoicing users do not reconcile the bank.
  expect(
    (
      await call('POST', '/api/v1/accounting/cheques/clear-statement', 'eve', {
        statement: named?.statement,
      })
    ).status,
  ).toBe(403);
  const cleared = await call('POST', '/api/v1/accounting/cheques/clear-statement', 'maria', {
    statement: named?.statement,
  });
  expect(cleared.status, JSON.stringify(cleared.json)).toBe(200);
  expect(cleared.json.cleared).toEqual([{ line: Number(named?.id), cheque: ids['issued'] }]);
  const after = await cheque(ids['issued']);
  expect(after).toMatchObject({ state: 'cleared', clearedOn: today });
  // The line is matched with the cheque's own payment: no second one.
  const [line] = await sql<{ state: string; payment: number }>(
    'SELECT state, payment_id AS payment FROM account_bank_statement_line WHERE id = $1',
    [named?.id],
  );
  expect(line).toMatchObject({ state: 'matched' });
  expect(Number(line?.payment)).toBe(idOf(after.payment));
  expect(
    Number((await sql<{ n: string }>('SELECT count(*)::text AS n FROM account_payment'))[0]?.n),
  ).toBe(1);
  // A cleared cheque does not bounce.
  expect((await step(ids['issued'], 'bounce')).status).toBe(409);
});

test('a leaf is used once: a typed number must be free and of the book; a finished book says so', async () => {
  const book = { direction: 'issued', book: ids['book'], amount: '10' };
  const taken = await make({ ...book, number: '501' });
  expect((await step(taken, 'issue')).status).toBe(409);
  const outside = await make({ ...book, number: '900' });
  expect((await step(outside, 'issue')).status).toBe(409);
  const typed = await make({ ...book, number: '503' });
  expect((await step(typed, 'issue')).status).toBe(200);
  expect((await cheque(typed)).number).toBe('000503');
  // 502 is still free: the next one takes it; then the book is finished.
  const next = await make(book);
  expect((await step(next, 'issue')).status).toBe(200);
  expect((await cheque(next)).number).toBe('000502');
  const none = await make(book);
  const refused = await step(none, 'issue');
  expect(refused.status).toBe(409);
  expect(JSON.stringify(refused.json)).toContain('no free cheque left');
  // Cancelled with a reason, a written cheque undoes its payment; its leaf stays used.
  expect((await step(typed, 'cancel')).status).toBe(409);
  expect(
    (await call('PATCH', `${C}/${typed}`, 'maria', { reason: 'Written by mistake' })).status,
  ).toBe(200);
  expect((await step(typed, 'cancel')).status).toBe(200);
  const gone = await cheque(typed);
  expect(gone.state).toBe('cancelled');
  expect(gone.reversal).not.toBeNull();
});

test('a post-dated cheque received: held, paid on its day', async () => {
  ids['invoice'] = await document('out_invoice', '2500');
  ids['held'] = await make({
    direction: 'received',
    number: '0048213',
    bank: 'Sonali Bank',
    amount: '2500',
    date: day(30),
    documents: { set: [ids['invoice']] },
  });
  expect((await step(ids['held'], 'issue')).status).toBe(409);
  expect((await step(ids['held'], 'receive')).status).toBe(200);
  // Held: no payment, the invoice still owed, no deposit before its date.
  expect((await cheque(ids['held'])).payment).toBeNull();
  expect(await owed(ids['invoice'])).toMatchObject({ paymentState: 'not_paid' });
  expect((await step(ids['held'], 'deposit')).status).toBe(409);
  expect((await call('POST', '/api/v1/accounting/cheques/run', 'maria', {})).json.paid).toBe(0);
  // Users do not run the day.
  expect(
    (await call('POST', '/api/v1/accounting/cheques/run', 'karim', { date: day(30) })).status,
  ).toBe(403);
  // Its day comes: paid once, dated the cheque's date.
  const run = await call('POST', '/api/v1/accounting/cheques/run', 'maria', { date: day(30) });
  expect(run.status, JSON.stringify(run.json)).toBe(200);
  expect(run.json.paid).toBe(1);
  expect(
    (await call('POST', '/api/v1/accounting/cheques/run', 'maria', { date: day(30) })).json.paid,
  ).toBe(0);
  const paid = await cheque(ids['held']);
  expect(paid.payment).not.toBeNull();
  const [payment] = await sql<{ date: string }>(
    'SELECT date::text FROM account_payment WHERE id = $1',
    [idOf(paid.payment)],
  );
  expect(payment?.date).toBe(day(30));
  expect(await owed(ids['invoice'])).toMatchObject({ paymentState: 'paid' });
});

test('a deposit slip deposits its cheques; a bounce undoes the payment and the invoice is owed again', async () => {
  ids['invoice2'] = await document('out_invoice', '900');
  ids['inHand'] = await make({
    direction: 'received',
    number: '7001',
    amount: '900',
    documents: { set: [ids['invoice2']] },
  });
  // An empty slip is not deposited; nor one with a cheque not in hand yet.
  const slip = await call('POST', '/api/v1/models/account.cheque.deposit', 'karim', {
    journal: ids['BNK'],
  });
  expect(slip.status, JSON.stringify(slip.json)).toBe(201);
  const lodge = () =>
    call(
      'POST',
      `/api/v1/models/account.cheque.deposit/${slip.json.id}/transitions/lodge`,
      'karim',
    );
  expect((await lodge()).status).toBe(409);
  expect(
    (await call('PATCH', `${C}/${ids['inHand']}`, 'karim', { slip: slip.json.id })).status,
  ).toBe(200);
  expect((await lodge()).status).toBe(409);
  expect((await step(ids['inHand'], 'receive', 'karim')).status).toBe(200);
  expect(await owed(ids['invoice2'])).toMatchObject({ paymentState: 'paid' });
  const lodged = await lodge();
  expect(lodged.status, JSON.stringify(lodged.json)).toBe(200);
  expect((await cheque(ids['inHand'])).state).toBe('deposited');
  const [totals] = await sql<{ count: number; total: string }>(
    'SELECT count, total::text FROM account_cheque_deposit WHERE id = $1',
    [slip.json.id],
  );
  expect(Number(totals?.count)).toBe(1);
  expect(Number(totals?.total)).toBe(900);

  // The bank returns it: a reason is asked; then the payment is reversed and the invoice owed again.
  expect((await step(ids['inHand'], 'bounce')).status).toBe(409);
  expect(
    (await call('PATCH', `${C}/${ids['inHand']}`, 'maria', { reason: 'Insufficient funds' }))
      .status,
  ).toBe(200);
  const bounced = await step(ids['inHand'], 'bounce');
  expect(bounced.status, JSON.stringify(bounced.json)).toBe(200);
  const c = await cheque(ids['inHand']);
  expect(c.state).toBe('bounced');
  expect(c.reversal).not.toBeNull();
  expect(await owed(ids['invoice2'])).toMatchObject({
    paymentState: 'not_paid',
    amountResidual: { amount: '900.00' },
  });
  // Said on the invoice, where the people who follow it look.
  const notes = await sql<{ text: string }>(
    "SELECT text FROM mail_message WHERE res_model = 'account.move' AND res_id = $1",
    [ids['invoice2']],
  );
  expect(notes.some((n) => n.text.includes('bounced: Insufficient funds'))).toBe(true);
  // The bank account is back where it was: the payment and its reversal cancel out.
  const [bank] = await sql<{ b: string }>(
    `SELECT coalesce(sum(l.debit - l.credit), 0)::text AS b
       FROM account_move_line l JOIN account_move m ON m.id = l.move_id
      WHERE m.state = 'posted'
        AND m.id IN (SELECT move_id FROM account_payment WHERE id = $1 UNION SELECT $2::int)
        AND l.account_id = (SELECT default_account_id FROM account_journal WHERE id = $3)`,
    [idOf(c.payment), idOf(c.reversal), ids['BNK']],
  );
  expect(Number(bank?.b)).toBe(0);
});

test('who may: invoicing users read cheques and write none', async () => {
  expect((await call('GET', `${C}/${ids['issued']}?fields=name`, 'eve')).status).toBe(200);
  expect(
    (
      await call('POST', C, 'eve', {
        direction: 'received',
        number: '1',
        journal: ids['BNK'],
        partner: ids['partner'],
        currency: ids['bdt'],
        amount: '5',
      })
    ).status,
  ).toBe(403);
  expect((await step(ids['held'], 'deposit', 'eve')).status).toBe(403);
});

test('a new cheque on screen: the book names the bank, the bank the currency', async () => {
  const draft = await call('POST', `${C}/onchange`, 'maria', {
    values: { direction: 'issued', book: ids['book'] },
    changed: ['book'],
  });
  expect(draft.status, JSON.stringify(draft.json)).toBe(200);
  expect(JSON.stringify(draft.json.values.journal)).toContain(String(ids['BNK']));
  const second = await call('POST', `${C}/onchange`, 'maria', {
    values: { direction: 'issued', journal: ids['BNK'] },
    changed: ['journal'],
  });
  expect(second.status, JSON.stringify(second.json)).toBe(200);
  expect(JSON.stringify(second.json.values.currency)).toContain(String(ids['bdt']));
});
