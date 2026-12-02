/**
 * Commissions ↔ Payroll (RFC 0041 item 3, part 3) on real PostgreSQL: an approved statement becomes a payroll
 * input of its salesperson's employee record, once, under the plan's code; reopened, it takes the input back;
 * approved again, a new one; the payroll run that carries it, approved, pays the statement — and only then.
 */
import type { Env } from '@kosh/server/orm';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { payFromRun, saleCommissionPayroll, saleCommissionPayrollWorkers } from '../src/index.js';

let erp: TestInstallation;
let drain: () => Promise<void>;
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
type Loose = { create(v: unknown): Promise<{ ids: number[] }> };
const system = <T>(fn: (env: Env) => Promise<T>) =>
  erp.host.server.shutro.bootstrap({ reason: 'test', company: erp.company }, (env) =>
    fn(env as unknown as Env),
  );
const model = (env: Env, name: string) => env.model(name as never) as unknown as Loose;

const S = '/api/v1/models/commission.statement';
const today = new Date().toISOString().slice(0, 10);
const month = { from: `${today.slice(0, 8)}01`, to: today };
const ids: Record<string, number> = {};
const inputs = () =>
  sql<{ id: number; code: string; amount: string; employee: number }>(
    'SELECT id, code, amount::text, employee_id AS employee FROM payroll_input ORDER BY id',
  );
const state = async (): Promise<{ state: string; input: number | null }> => {
  const [row] = await sql<{ state: string; input: number | null }>(
    'SELECT state, payroll_input_id AS input FROM commission_statement WHERE id = $1',
    [ids['statement']],
  );
  return { state: String(row?.state), input: row?.input ?? null };
};

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [saleCommissionPayroll],
    users: {
      mona: ['sale_commission.manager', 'account.manager'],
      rahim: ['sale_commission.user', 'sale_account.user'],
      sumi: ['sale_commission.user', 'sale_account.user'],
    },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const workers = saleCommissionPayrollWorkers({ shutro: erp.host.server.shutro });
  drain = async () => {
    for (let round = 0; round < 2; round += 1) for (const w of workers) await w.drain();
  };
  const user = async (login: string) =>
    Number(
      (await sql<{ id: number }>('SELECT id FROM res_users WHERE login = $1', [login]))[0]?.id,
    );
  ids['rahim'] = await user('rahim');
  ids['sumi'] = await user('sumi');
  expect(
    (await call('POST', '/api/v1/accounting/charts/install', 'mona', { template: 'generic' }))
      .status,
  ).toBe(200);
  const bdt = Number(
    (await sql<{ id: number }>("SELECT id FROM res_currency WHERE name = 'BDT'"))[0]?.id,
  );
  const product = await make('product.product', 'mona', { name: 'Steel beam', listPrice: '1000' });
  const customer = await make('res.partner', 'mona', { name: 'Bengal Steel', isCompany: true });
  // Rahim is an employee; Sumi sells too, and is not.
  ids['employee'] = await system(async (env) => {
    const made = await model(env, 'hr.employee').create([
      { name: 'Rahim Uddin', user: ids['rahim'] },
    ]);
    await env.flush();
    return made.ids[0] as number;
  });
  const plan = await make('commission.plan', 'mona', {
    name: 'Field sales',
    counted: 'invoiced',
    payrollCode: 'SALES_COMMISSION',
    tiers: { create: [{ from: '0', rate: '5' }] },
  });
  for (const who of ['rahim', 'sumi']) {
    await make('commission.assignment', 'mona', { plan, user: ids[who], dateFrom: month.from });
    const order = await make('sale.order', who, {
      partner: customer,
      currency: bdt,
      lines: { create: [{ product, name: 'Steel beam', quantity: '1', priceUnit: '40000' }] },
    });
    await call('POST', `/api/v1/models/sale.order/${order}/transitions/confirm`, who);
    await call('POST', `/api/v1/models/sale.order/${order}/transitions/invoice`, who);
    const found = await call(
      'GET',
      `/api/v1/models/account.move?filter=${encodeURIComponent(JSON.stringify({ saleOrder: order }))}&fields=id`,
      'mona',
    );
    const posted = await call(
      'POST',
      `/api/v1/models/account.move/${found.json.items[0].id}/transitions/post`,
      'mona',
    );
    expect(posted.status, JSON.stringify(posted.json)).toBe(200);
  }
  const made = await call('POST', '/api/v1/commissions/statements/compute', 'mona', {
    date: today,
  });
  expect(made.status, JSON.stringify(made.json)).toBe(200);
  for (const who of ['rahim', 'sumi'])
    ids[who === 'rahim' ? 'statement' : 'hers'] = Number(
      (
        await sql<{ id: number }>('SELECT id FROM commission_statement WHERE user_id = $1', [
          ids[who],
        ])
      )[0]?.id,
    );
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('an approved statement becomes a payroll input of the employee, once, under the plan’s code', async () => {
  expect(await inputs()).toEqual([]);
  expect((await call('POST', `${S}/${ids['statement']}/transitions/approve`, 'mona')).status).toBe(
    200,
  );
  expect((await state()).input).toBeNull(); // not yet: it follows the approval
  await drain();
  const [input] = await inputs();
  expect(input).toMatchObject({ code: 'SALES_COMMISSION', employee: ids['employee'] });
  expect(Number(input?.amount)).toBe(2000); // 40 000 at 5 %
  expect(await state()).toEqual({ state: 'approved', input: input?.id });
  // Handled once.
  await drain();
  expect(await inputs()).toHaveLength(1);
  // Nobody points a statement at another input.
  expect(
    (await call('PATCH', `${S}/${ids['statement']}`, 'mona', { payrollInput: null })).status,
  ).toBe(403);
});

test('a salesperson who is not an employee gets no input: the manager marks it paid', async () => {
  expect((await call('POST', `${S}/${ids['hers']}/transitions/approve`, 'mona')).status).toBe(200);
  await drain();
  expect(await inputs()).toHaveLength(1);
  expect((await call('POST', `${S}/${ids['hers']}/transitions/pay`, 'mona')).status).toBe(200);
});

test('reopened, the statement takes its input back; approved again, a new one', async () => {
  const [before] = await inputs();
  expect((await call('POST', `${S}/${ids['statement']}/transitions/reopen`, 'mona')).status).toBe(
    200,
  );
  await drain();
  expect(await inputs()).toEqual([]);
  expect(await state()).toEqual({ state: 'draft', input: null });
  expect((await call('POST', `${S}/${ids['statement']}/transitions/approve`, 'mona')).status).toBe(
    200,
  );
  await drain();
  const [again] = await inputs();
  expect(again?.id).not.toBe(before?.id);
  expect(Number(again?.amount)).toBe(2000);
});

test('the payroll run that carries the input pays the statement — a run that does not, does not', async () => {
  const run = async (from: string, to: string, employee: number | null) =>
    system(async (env) => {
      const made = await model(env, 'payroll.run').create([{ dateFrom: from, dateTo: to }]);
      if (employee !== null)
        await model(env, 'payroll.slip').create([
          { name: 'Payslip', run: made.ids[0], employee, dateFrom: from, dateTo: to },
        ]);
      await env.flush();
      return made.ids[0] as number;
    });
  // Another period; then this month's without this person: neither pays it.
  const earlier = await run('2020-01-01', '2020-01-31', ids['employee'] ?? 0);
  expect(await system((env) => payFromRun(env as never, earlier))).toBe(0);
  const without = await run(month.from, month.to, null);
  expect(await system((env) => payFromRun(env as never, without))).toBe(0);
  expect((await state()).state).toBe('approved');
  // This month's run with the person's payslip.
  const carrying = await run(month.from, month.to, ids['employee'] ?? 0);
  expect(await system((env) => payFromRun(env as never, carrying))).toBe(1);
  expect((await state()).state).toBe('paid');
  // Once.
  expect(await system((env) => payFromRun(env as never, carrying))).toBe(0);
});
