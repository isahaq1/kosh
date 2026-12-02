/**
 * Commissions (RFC 0041 item 3) on real PostgreSQL, with Sales and Accounting: a period and a tier, worked out;
 * an invoice counts once it is paid, in the period of its last payment, an unpaid one does not; the tier reached
 * sets the rate of the whole period; a statement is the salesperson's to read and nobody's to type, approved by a
 * manager who is not its salesperson and then left as it is; what is paid later is caught up; a credit note of an
 * invoice an earlier statement paid takes commission back at the rate that statement paid.
 */
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { periodOf, saleCommission, tierFor } from '../src/index.js';

let erp: TestInstallation;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const make = async (model: string, as: string, values: Record<string, unknown>) => {
  const made = await call('POST', `/api/v1/models/${model}`, as, values);
  expect(made.status, `${model}: ${JSON.stringify(made.json)}`).toBe(201);
  return made.json.id as number;
};

const S = '/api/v1/models/commission.statement';
const ids: Record<string, number> = {};
const users: Record<string, number> = {};

/** An order of `as` for `amount`, confirmed, invoiced on `date` and posted. Returns the invoice. */
async function invoiced(as: string, amount: string, date: string): Promise<number> {
  const order = await make('sale.order', as, {
    partner: ids['customer'],
    currency: ids['bdt'],
    lines: {
      create: [{ product: ids['product'], name: 'Steel beam', quantity: '1', priceUnit: amount }],
    },
  });
  const confirmed = await call(
    'POST',
    `/api/v1/models/sale.order/${order}/transitions/confirm`,
    as,
  );
  expect(confirmed.status, JSON.stringify(confirmed.json)).toBe(200);
  const made = await call('POST', `/api/v1/models/sale.order/${order}/transitions/invoice`, as);
  expect(made.status, JSON.stringify(made.json)).toBe(200);
  const found = await call(
    'GET',
    `/api/v1/models/account.move?filter=${encodeURIComponent(JSON.stringify({ saleOrder: order }))}&fields=id`,
    'mona',
  );
  const invoice = found.json.items[0].id as number;
  expect(
    (await call('PATCH', `/api/v1/models/account.move/${invoice}`, 'mona', { date })).status,
  ).toBe(200);
  const posted = await call(
    'POST',
    `/api/v1/models/account.move/${invoice}/transitions/post`,
    'mona',
  );
  expect(posted.status, JSON.stringify(posted.json)).toBe(200);
  return invoice;
}
const pay = async (invoice: number, date: string) => {
  const paid = await call('POST', '/api/v1/accounting/payments/register', 'mona', {
    moves: [invoice],
    journal: ids['bank'],
    date,
  });
  expect(paid.status, JSON.stringify(paid.json)).toBeLessThan(300);
};
const compute = async (date: string, as = 'mona') =>
  call('POST', '/api/v1/commissions/statements/compute', as, { date });
/** A salesperson's statement of the period that starts on `from`, with its lines. */
const statement = async (login: string, from: string) => {
  const [row] = await sql<{ id: number }>(
    'SELECT id FROM commission_statement WHERE user_id = $1 AND date_from = $2',
    [users[login], from],
  );
  if (row === undefined) return null;
  const read = await call('GET', `${S}/${row.id}`, 'mona');
  const lines = await call(
    'GET',
    `/api/v1/models/commission.line?filter=${encodeURIComponent(JSON.stringify({ statement: row.id }))}&order=id`,
    'mona',
  );
  // Figures as amounts with two decimals, however the API writes them.
  const fixed = (row: Json, keys: readonly string[]): Json => ({
    ...row,
    ...Object.fromEntries(
      keys
        .filter((k) => row[k] !== null && row[k] !== undefined)
        .map((k) => [k, Number(row[k]).toFixed(2)]),
    ),
  });
  return {
    ...fixed(read.json, ['base', 'rate', 'takenBack', 'amount']),
    lines: (lines.json.items as Json[]).map((l) => fixed(l, ['base', 'rateThen', 'amount'])),
  };
};

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [saleCommission],
    users: {
      mona: ['sale_commission.manager', 'account.manager'],
      pia: ['sale_commission.manager'],
      rahim: ['sale_commission.user', 'sale_account.user'],
      sumi: ['sale_commission.user', 'sale_account.user'],
    },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  for (const u of await sql<{ id: number; login: string }>('SELECT id, login FROM res_users'))
    users[u.login] = Number(u.id);
  expect(
    (await call('POST', '/api/v1/accounting/charts/install', 'mona', { template: 'generic' }))
      .status,
  ).toBe(200);
  ids['bdt'] = Number(
    (await sql<{ id: number }>("SELECT id FROM res_currency WHERE name = 'BDT'"))[0]?.id,
  );
  ids['bank'] = Number(
    (await sql<{ id: number }>("SELECT id FROM account_journal WHERE type = 'bank' LIMIT 1"))[0]
      ?.id,
  );
  ids['product'] = await make('product.product', 'mona', { name: 'Steel beam', listPrice: '1000' });
  ids['customer'] = await make('res.partner', 'mona', { name: 'Bengal Steel', isCompany: true });
  ids['plan'] = await make('commission.plan', 'mona', {
    name: 'Field sales 2027',
    basis: 'untaxed',
    counted: 'paid',
    period: 'month',
    tiersOn: 'amount',
    tiers: {
      create: [
        { from: '0', rate: '2' },
        { from: '50000', rate: '5' },
      ],
    },
  });
  for (const who of ['rahim', 'sumi'])
    await make('commission.assignment', 'mona', {
      plan: ids['plan'],
      user: users[who],
      dateFrom: '2027-01-01',
    });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a period is a month or a quarter; the tier reached is the highest whose start is met', () => {
  expect(periodOf('month', '2027-02-14')).toEqual({ from: '2027-02-01', to: '2027-02-28' });
  expect(periodOf('quarter', '2027-05-14')).toEqual({ from: '2027-04-01', to: '2027-06-30' });
  expect(periodOf('quarter', '2027-12-31')).toEqual({ from: '2027-10-01', to: '2027-12-31' });
  const tiers = [
    { from: 0, rate: 2 },
    { from: 50_000, rate: 5 },
  ];
  expect(tierFor(tiers, 30_000, 'amount', null).rate).toBe(2);
  expect(tierFor(tiers, 50_000, 'amount', null).rate).toBe(5);
  expect(tierFor(tiers, 70_000, 'amount', null)).toEqual({
    rate: 5,
    reached: 'From 50000.00: 5 %',
  });
  // By the share of the target reached.
  const shares = [
    { from: 80, rate: 3 },
    { from: 100, rate: 6 },
  ];
  expect(tierFor(shares, 90_000, 'target', 100_000).rate).toBe(3);
  expect(tierFor(shares, 120_000, 'target', 100_000).rate).toBe(6);
  expect(tierFor(shares, 50_000, 'target', 100_000)).toEqual({
    rate: 0,
    reached: 'No tier reached',
  });
  expect(tierFor(shares, 50_000, 'target', null).rate).toBe(0);
});

test('an invoice counts once it is paid; the tier reached sets the rate of the whole period', async () => {
  // Only Commissions managers make statements.
  expect((await compute('2027-01-31', 'rahim')).status).toBe(403);
  ids['a'] = await invoiced('rahim', '30000', '2027-01-10');
  ids['b'] = await invoiced('rahim', '40000', '2027-01-15');
  await pay(ids['a'], '2027-01-20');
  const made = await compute('2027-01-31');
  expect(made.status, JSON.stringify(made.json)).toBe(200);
  expect(made.json.statements).toHaveLength(2); // Rahim's and Sumi's
  let his = await statement('rahim', '2027-01-01');
  // B is not paid: it does not count yet.
  expect(his).toMatchObject({ state: 'draft', base: '30000.00', rate: '2.00', amount: '600.00' });
  expect(his?.reached).toBe('From 0.00: 2 %');
  expect(his?.lines.map((l: Json) => [l.customer, l.date, l.kind, l.base, l.amount])).toEqual([
    ['Bengal Steel', '2027-01-20', 'invoice', '30000.00', '600.00'],
  ]);
  expect(await statement('sumi', '2027-01-01')).toMatchObject({ base: '0.00', amount: '0.00' });

  // B is paid in January too: the draft is made again, the higher tier applies to all of it.
  await pay(ids['b'], '2027-01-28');
  await compute('2027-01-31');
  his = await statement('rahim', '2027-01-01');
  expect(his).toMatchObject({ base: '70000.00', rate: '5.00', amount: '3500.00' });
  expect(his?.lines.map((l: Json) => l.amount)).toEqual(['1500.00', '2000.00']);
});

test('a statement is its salesperson’s to read and nobody’s to type; approved by a manager who is not on it', async () => {
  const his = await statement('rahim', '2027-01-01');
  const id = his?.id as number;
  // Rahim reads his own, with its lines; not Sumi's.
  const mine = await call('GET', S, 'rahim');
  expect(mine.json.items.map((s: Json) => s.id)).toEqual([id]);
  expect((await call('GET', '/api/v1/models/commission.line', 'rahim')).json.items).toHaveLength(2);
  expect((await call('GET', `${S}/${id}`, 'sumi')).status).toBe(403);
  // Nobody types a figure, makes a statement by hand, or approves as a salesperson.
  for (const who of ['rahim', 'mona']) {
    expect((await call('PATCH', `${S}/${id}`, who, { amount: '99999' })).status, who).toBe(403);
    expect(
      (
        await call('POST', S, who, {
          user: users['rahim'],
          assignment: 1,
          dateFrom: '2027-03-01',
          dateTo: '2027-03-31',
        })
      ).status,
      who,
    ).toBe(403);
  }
  expect((await call('POST', `${S}/${id}/transitions/approve`, 'rahim')).status).toBe(403);

  // A manager who is a salesperson too does not approve their own.
  await make('commission.assignment', 'pia', {
    plan: ids['plan'],
    user: users['mona'],
    dateFrom: '2027-01-01',
  });
  await compute('2027-01-31');
  const hers = await statement('mona', '2027-01-01');
  const own = await call('POST', `${S}/${hers?.id}/transitions/approve`, 'mona');
  expect(own.status).toBe(409);
  expect(JSON.stringify(own.json)).toContain('other than its salesperson');
  expect((await call('POST', `${S}/${hers?.id}/transitions/approve`, 'pia')).status).toBe(200);

  const approved = await call('POST', `${S}/${id}/transitions/approve`, 'mona');
  expect(approved.status, JSON.stringify(approved.json)).toBe(200);
  expect(approved.json.state).toBe('approved');
  expect(Number(approved.json.amount)).toBe(3500);
  expect(
    await sql("SELECT 1 FROM shutro_outbox WHERE topic = 'commission.statement.approved'"),
  ).toHaveLength(2);
});

test('an approved statement stays as it is; what is paid later is caught up by the next one', async () => {
  // Invoiced in January, paid in February.
  ids['c'] = await invoiced('rahim', '20000', '2027-01-30');
  await pay(ids['c'], '2027-02-05');
  await compute('2027-01-31');
  expect(await statement('rahim', '2027-01-01')).toMatchObject({
    state: 'approved',
    base: '70000.00',
    amount: '3500.00',
  });
  await compute('2027-02-28');
  const february = await statement('rahim', '2027-02-01');
  expect(february).toMatchObject({ base: '20000.00', rate: '2.00', amount: '400.00' });
  expect(february?.lines.map((l: Json) => [l.date, l.base])).toEqual([['2027-02-05', '20000.00']]);
  // An invoice is on one statement, ever: made again, February has the same one line.
  await compute('2027-02-28');
  expect((await statement('rahim', '2027-02-01'))?.lines).toHaveLength(1);
});

test('a credit note of an invoice an earlier statement paid takes commission back at the rate it paid', async () => {
  // Invoice A (30 000, paid in January at 5 %) is credited in full in February.
  const reversed = await call('POST', `/api/v1/accounting/moves/${ids['a']}/reverse`, 'mona', {
    date: '2027-02-10',
    post: true,
  });
  expect(reversed.status, JSON.stringify(reversed.json)).toBeLessThan(300);
  await compute('2027-02-28');
  const february = await statement('rahim', '2027-02-01');
  // February's own total and tier are untouched (20 000 at 2 %); 30 000 × 5 % is taken back.
  expect(february).toMatchObject({
    base: '20000.00',
    rate: '2.00',
    takenBack: '-1500.00',
    amount: '-1100.00',
  });
  expect(february?.lines.map((l: Json) => [l.kind, l.base, l.rateThen ?? null, l.amount])).toEqual([
    ['invoice', '20000.00', null, '400.00'],
    ['credit', '-30000.00', '5.00', '-1500.00'],
  ]);
  // January, approved, did not change.
  expect((await statement('rahim', '2027-01-01'))?.amount).toBe('3500.00');
});

test('a credit note of an invoice counted in the same statement simply counts against it', async () => {
  ids['d'] = await invoiced('sumi', '60000', '2027-03-05');
  await pay(ids['d'], '2027-03-10');
  // Partly credited before the statement is made: here, in full, the same month.
  const reversed = await call('POST', `/api/v1/accounting/moves/${ids['d']}/reverse`, 'mona', {
    date: '2027-03-12',
    post: true,
  });
  expect(reversed.status, JSON.stringify(reversed.json)).toBeLessThan(300);
  ids['e'] = await invoiced('sumi', '10000', '2027-03-15');
  await pay(ids['e'], '2027-03-20');
  await compute('2027-03-31');
  const march = await statement('sumi', '2027-03-01');
  // 60 000 − 60 000 + 10 000: the lower tier, nothing taken back from an earlier period.
  expect(march).toMatchObject({
    base: '10000.00',
    rate: '2.00',
    takenBack: '0.00',
    amount: '200.00',
  });
  expect(march?.lines).toHaveLength(3);
});
