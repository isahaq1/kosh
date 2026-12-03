/**
 * Deferrals (RFC 0041 item 8, part 1) on real PostgreSQL through the HTTP API: the months of a period by days, to
 * the cent; a posted invoice's line with a period scheduled once and what is to come moved to deferred revenue;
 * each month due recognised by a posted entry, once; a month in a locked period waiting; a credit note stopping
 * the schedule with the books back to nothing; a bill whose period began before it keeping the months already
 * over; who may.
 */
import { orm } from '@kosh/server/orm';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { accountDeferral, deferralWorker, monthEnd, monthlyShares } from '../src/index.js';

let erp: TestInstallation;
let drain: () => Promise<void>;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const M = '/api/v1/models/account.move';
const ids: Record<string, number> = {};
/** The balance (debit − credit) of an account by its code, over posted entries. */
const balance = async (code: string) =>
  Number(
    (
      await sql<{ b: string }>(
        `SELECT coalesce(sum(l.debit - l.credit), 0)::text AS b
           FROM account_move_line l JOIN account_account a ON a.id = l.account_id
           JOIN account_move m ON m.id = l.move_id
          WHERE a.code = $1 AND m.state = 'posted'`,
        [code],
      )
    )[0]?.b,
  );
/** The balance of the account a document's product line was booked on. */
const lineAccount = async (move: number | undefined) =>
  String(
    (
      await sql<{ code: string }>(
        `SELECT a.code FROM account_move_line l JOIN account_account a ON a.id = l.account_id
          WHERE l.move_id = $1 AND l.line_kind = 'product' LIMIT 1`,
        [move],
      )
    )[0]?.code,
  );
const schedule = async (move: number | undefined) => {
  const [d] = await sql<{
    id: number;
    kind: string;
    state: string;
    amount: string;
    recognised: string;
    remaining: string;
  }>(
    'SELECT id, kind, state, amount::text, recognised::text, remaining::text FROM account_deferral WHERE move_id = $1',
    [move],
  );
  const months = await sql<{
    date: string;
    amount: string;
    posted: boolean;
    entry: number | null;
    waiting: string | null;
  }>(
    'SELECT date::text, amount::text, posted, entry_id AS entry, waiting FROM account_deferral_line WHERE deferral_id = $1 ORDER BY date',
    [d?.id],
  );
  return { ...d, months };
};
/** A posted document with one line of `amount`, for a period when given. */
const document = async (
  kind: 'out_invoice' | 'in_invoice',
  date: string,
  amount: string,
  period?: readonly [string, string],
) => {
  const made = await call('POST', M, 'maria', {
    kind,
    journal: ids[kind === 'out_invoice' ? 'INV' : 'BILL'],
    partner: ids['partner'],
    currency: ids['bdt'],
    date,
    lines: {
      create: [
        {
          lineKind: 'product',
          name: 'A year of support',
          quantity: '1',
          priceUnit: amount,
          ...(period === undefined ? {} : { deferFrom: period[0], deferTo: period[1] }),
        },
      ],
    },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  if (kind === 'in_invoice')
    expect((await call('POST', `${M}/${made.json.id}/transitions/submit`, 'maria')).status).toBe(
      200,
    );
  const posted = await call('POST', `${M}/${made.json.id}/transitions/post`, 'maria');
  expect(posted.status, JSON.stringify(posted.json)).toBe(200);
  await drain();
  return made.json.id as number;
};
const run = (date: string, as = 'maria') =>
  call('POST', '/api/v1/accounting/deferrals/run', as, { date });

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [accountDeferral],
    users: { maria: ['account.manager'], karim: ['account.user'] },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const worker = deferralWorker({ shutro: erp.host.server.shutro });
  drain = async () => {
    for (let round = 0; round < 3; round += 1) if ((await worker.drain()) === 0) break;
  };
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
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('the months of a period: by days, to the cent, the last taking what is left', () => {
  const shares = (amount: string, from: string, to: string) =>
    monthlyShares(orm.toDecimal(amount), from, to).map((s) => [
      s.date,
      s.days,
      s.amount.toFixed(2),
    ]);
  expect(monthEnd('2032-02-10')).toBe('2032-02-29');
  // A whole year of 365 days: 31 days are 1019.18, 28 are 920.55, 30 are 986.30.
  const year = shares('12000', '2031-01-01', '2031-12-31');
  expect(year).toHaveLength(12);
  expect(year.slice(0, 4)).toEqual([
    ['2031-01-31', 31, '1019.18'],
    ['2031-02-28', 28, '920.55'],
    ['2031-03-31', 31, '1019.18'],
    ['2031-04-30', 30, '986.30'],
  ]);
  expect(year.reduce((s, m) => s + Number(m[2]), 0).toFixed(2)).toBe('12000.00');
  // Part months take their share; the last one is dated the period's last day.
  expect(shares('300', '2031-01-16', '2031-03-15')).toEqual([
    ['2031-01-31', 16, '81.36'],
    ['2031-02-28', 28, '142.37'],
    ['2031-03-15', 15, '76.27'],
  ]);
  expect(shares('100', '2031-05-10', '2031-05-20')).toEqual([['2031-05-20', 11, '100.00']]);
  expect(shares('100', '2031-05-10', '2031-05-01')).toEqual([]);
});

test('a posted invoice’s line with a period: scheduled once, what is to come moved to deferred revenue', async () => {
  ids['invoice'] = await document('out_invoice', '2031-01-10', '12000', [
    '2031-01-01',
    '2031-12-31',
  ]);
  const s = await schedule(ids['invoice']);
  expect(s).toMatchObject({ kind: 'revenue', state: 'running' });
  expect(Number(s.amount)).toBe(12000);
  expect(Number(s.remaining)).toBe(12000);
  expect(s.months).toHaveLength(12);
  expect(s.months.every((m) => !m.posted && m.entry === null)).toBe(true);
  ids['revenue'] = Number(await lineAccount(ids['invoice']));
  // The whole year is still to come: nothing is revenue yet, all of it is deferred.
  expect(await balance(String(ids['revenue']))).toBe(0);
  expect(await balance('2400')).toBe(-12000);
  // Drained again: once. A line without a period makes none.
  await drain();
  expect(
    (await sql('SELECT 1 FROM account_deferral WHERE move_id = $1', [ids['invoice']])).length,
  ).toBe(1);
  const plain = await document('out_invoice', '2031-01-11', '500');
  expect((await sql('SELECT 1 FROM account_deferral WHERE move_id = $1', [plain])).length).toBe(0);
});

test('each month due is recognised by a posted entry, once', async () => {
  const first = await run('2031-03-31');
  expect(first.status, JSON.stringify(first.json)).toBe(200);
  expect(first.json.recognised).toBe(3);
  const s = await schedule(ids['invoice']);
  expect(Number(s.recognised)).toBe(2958.91); // 1019.18 + 920.55 + 1019.18
  expect(s.months.slice(0, 3).every((m) => m.posted && m.entry !== null)).toBe(true);
  expect(await balance('2400')).toBe(-(12000 - 2958.91));
  // The plain invoice's 500 and the three months.
  expect(await balance(String(ids['revenue']))).toBe(-(500 + 2958.91));
  const [entry] = await sql<{ date: string; state: string }>(
    'SELECT date::text, state FROM account_move WHERE id = $1',
    [s.months[1]?.entry],
  );
  expect(entry).toEqual({ date: '2031-02-28', state: 'posted' });
  // Asked again for the same day: nothing more.
  expect((await run('2031-03-31')).json.recognised).toBe(0);
});

test('a month in a locked period waits and says so; unlocked, it is recognised', async () => {
  await sql("UPDATE res_company SET lock_date = '2031-04-30' WHERE id = $1", [erp.company]);
  const locked = await run('2031-05-31');
  expect(locked.json.recognised).toBe(1); // May; April waits
  let s = await schedule(ids['invoice']);
  expect(s.months[3]).toMatchObject({ date: '2031-04-30', posted: false });
  expect(s.months[3]?.waiting).toContain('locked up to 2031-04-30');
  expect(s.months[4]).toMatchObject({ date: '2031-05-31', posted: true });
  await sql('UPDATE res_company SET lock_date = NULL WHERE id = $1', [erp.company]);
  expect((await run('2031-05-31')).json.recognised).toBe(1);
  s = await schedule(ids['invoice']);
  expect(s.months[3]).toMatchObject({ posted: true, waiting: null });
});

test('a credit note of the document stops the schedule: nothing is left deferred, nothing is revenue', async () => {
  const before = await schedule(ids['invoice']);
  const reversed = await call(
    'POST',
    `/api/v1/accounting/moves/${ids['invoice']}/reverse`,
    'maria',
    {
      post: true,
      date: '2031-06-15',
    },
  );
  expect(reversed.status, JSON.stringify(reversed.json)).toBe(200);
  await drain();
  const s = await schedule(ids['invoice']);
  expect(s.state).toBe('stopped');
  // The months to come are gone; the five recognised stay with their months.
  expect(s.months).toHaveLength(5);
  expect(Number(s.recognised)).toBe(Number(before.recognised));
  expect(await balance('2400')).toBe(0);
  // The invoice, its five months, the stop and the credit note come to nothing; the plain 500 remains.
  expect(await balance(String(ids['revenue']))).toBe(-500);
  // Nothing more is ever recognised for it.
  expect((await run('2031-12-31')).json.recognised).toBe(0);
});

test('a bill whose period began before it: the months already over stay, the rest is prepaid', async () => {
  // 183 days from 1 April to 30 September: 30 days are 98.36, 31 are 101.64.
  const bill = await document('in_invoice', '2031-06-20', '600', ['2031-04-01', '2031-09-30']);
  const s = await schedule(bill);
  expect(s).toMatchObject({ kind: 'expense', state: 'running' });
  expect(s.months.map((m) => [m.date, Number(m.amount), m.posted, m.entry === null])).toEqual([
    ['2031-04-30', 98.36, true, true],
    ['2031-05-31', 101.64, true, true],
    ['2031-06-30', 98.36, false, true],
    ['2031-07-31', 101.64, false, true],
    ['2031-08-31', 101.64, false, true],
    ['2031-09-30', 98.36, false, true],
  ]);
  expect(Number(s.recognised)).toBe(200);
  expect(await balance('1400')).toBe(400);
  expect((await run('2031-09-30')).json.recognised).toBe(4);
  expect(await balance('1400')).toBe(0);
  expect((await schedule(bill)).state).toBe('done');
  // The expense account carries the whole 600 in the end.
  expect(await balance(await lineAccount(bill))).toBe(600);
});

test('who may: accountants read the schedules; nobody rewrites one; half a period is refused', async () => {
  expect((await call('GET', '/api/v1/models/account.deferral', 'karim')).status).toBe(200);
  expect((await run('2031-12-31', 'karim')).status).toBe(403);
  const [d] = await sql<{ id: number }>('SELECT id FROM account_deferral LIMIT 1');
  expect(
    (await call('PATCH', `/api/v1/models/account.deferral/${d?.id}`, 'maria', { amount: '1' }))
      .status,
  ).toBe(403);
  expect((await run('soon')).status).toBe(400);
  const half = await call('POST', M, 'maria', {
    kind: 'out_invoice',
    journal: ids['INV'],
    partner: ids['partner'],
    currency: ids['bdt'],
    lines: {
      create: [
        {
          lineKind: 'product',
          name: 'Half',
          quantity: '1',
          priceUnit: '10',
          deferFrom: '2031-01-01',
        },
      ],
    },
  });
  expect(half.status).toBeGreaterThanOrEqual(400);
});

test('the invoice form asks each line for its period', async () => {
  const form = await call('GET', '/api/v1/views/account.move.invoice.form', 'maria');
  expect(form.status, JSON.stringify(form.json)).toBe(200);
  const text = JSON.stringify(form.json);
  expect(text).toContain('deferFrom');
  expect(text).toContain('deferTo');
});
