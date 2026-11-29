/**
 * How a payroll run scales (asked 2026-11-25: "more than 30 000 employees?"). On PostgreSQL 18 in a container,
 * through the real server: employees with a running contract on the standard structure and a month of attendance
 * days, then the run computed by the API as a payroll officer does — once with a first group of people, once
 * with all of them, so the time per person at two sizes says whether it grows with the size.
 *
 * `KOSH_BENCH_EMPLOYEES` (default 2 000; the first run takes a quarter of them) · `KOSH_BENCH_DAYS` (default 26).
 * Run with `pnpm bench payroll` (not part of `pnpm test`).
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { accounting } from '@kosh/accounting';
import { payroll, payrollWorker, STANDARD_RULES } from '@kosh/payroll';
import { payrollAccount } from '@kosh/payroll_account';
import {
  type AppHost,
  applyApps,
  base,
  createAppHost,
  installBase,
  installDefaults,
  prepareApps,
  recordInstalledApps,
} from '@kosh/server';
import { type Driver, orm, pg } from '@kosh/server/orm';
import { settings } from '@kosh/settings';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { reportScans, resetScans } from './scans.js';

const EMPLOYEES = Number(process.env['KOSH_BENCH_EMPLOYEES'] ?? 2_000);
const DAYS = Number(process.env['KOSH_BENCH_DAYS'] ?? 26);
const FIRST = Math.max(1, Math.floor(EMPLOYEES / 4));
const PASSWORD = 'correct horse battery';
// With Accounting: an approved run is booked as one entry, and paid from the bank (`payroll_account`).
const catalogue = [base, settings, accounting, payroll, payrollAccount];
let bank = 0;

let container: StartedPostgreSqlContainer;
let driver: Driver;
let host: AppHost;
let company: number;
let structure: number;
let token = '';
const results: Record<string, number | string> = {};

// biome-ignore lint/suspicious/noExplicitAny: the benchmark reads untyped JSON responses
type Json = any;
async function call(method: 'GET' | 'POST', url: string, payload?: unknown) {
  const res = await host.server.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return { status: res.statusCode, json: (res.body === '' ? null : res.json()) as Json };
}
type Model = {
  create(rows: readonly unknown[]): Promise<{ ids: number[] }>;
  browse(ids: readonly number[]): { start(): Promise<void> };
};
/** Seeding as the system, without the activity log: what is measured is the run, not the seed. */
const seed = <T>(fn: (model: (name: string) => Model) => Promise<T>): Promise<T> =>
  host.server.shutro.bootstrap({ reason: 'bench seed', company }, (env) => {
    const quiet = (
      env as unknown as { withFlags(flags: unknown): { model(name: string): unknown } }
    ).withFlags({ tracking: false });
    return fn((name) => quiet.model(name) as Model);
  });

/** Employees `from`…`to` (exclusive) with a running contract and their attendance days of two months. */
async function people(from: number, to: number): Promise<void> {
  for (let start = from; start < to; start += 250) {
    const n = Math.min(250, to - start);
    await seed(async (model) => {
      const employees = (
        await model('hr.employee').create(
          Array.from({ length: n }, (_, i) => ({
            name: `Employee ${start + i + 1}`,
            hireDate: '2024-01-01',
            payMethod: 'bank',
            bankName: 'Sonali Bank',
            bankAccount: String(1_000_000 + start + i),
          })),
        )
      ).ids;
      const contracts = (
        await model('hr.contract').create(
          employees.map((employee, i) => ({
            name: `Employment ${start + i + 1}`,
            employee,
            dateStart: '2024-01-01',
            wage: String(20_000 + ((start + i) % 40) * 1_000),
            structure,
          })),
        )
      ).ids;
      await model('hr.contract').browse(contracts).start();
      for (const month of ['10', '11'])
        await model('attendance.day').create(
          employees.flatMap((employee) =>
            Array.from({ length: DAYS }, (_, d) => ({
              employee,
              date: `2026-${month}-${String(d + 1).padStart(2, '0')}`,
              status: 'present',
            })),
          ),
        );
    });
  }
}

async function computeRun(title: string, from: string, to: string): Promise<number> {
  const created = await call('POST', '/api/v1/models/payroll.run', {
    title,
    dateFrom: from,
    dateTo: to,
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  const start = performance.now();
  const computed = await call(
    'POST',
    `/api/v1/models/payroll.run/${created.json.id}/transitions/compute`,
  );
  expect(computed.status, JSON.stringify(computed.json).slice(0, 400)).toBe(200);
  results[`${title}: the request answered in ms`] = Math.round(performance.now() - start);
  // A large run is computed by the job, a batch per job (RFC 0039 §2): the worker is driven here.
  const worker = payrollWorker({ shutro: host.server.shutro });
  let batches = 0;
  for (;;) {
    const did = await worker.drain();
    if (did === 0) break;
    batches += did;
  }
  const ms = Math.round(performance.now() - start);
  results[`${title}: batches`] = batches;
  const run = await call(
    'GET',
    `/api/v1/models/payroll.run/${created.json.id}?fields=slipCount,toCompute,computedCount,computeError`,
  );
  expect(run.json.computeError).toBeNull();
  expect(run.json.computedCount).toBe(run.json.toCompute);
  results[`${title}: payslips`] = run.json.slipCount;
  results[`${title}: seconds`] = Math.round(ms / 100) / 10;
  results[`${title}: ms per person`] = Math.round((ms / run.json.slipCount) * 10) / 10;
  // The proof, over every payslip (RFC 0039 §2): everybody paid once, each payslip the sum of its lines, the
  // run's figures its payslips' — and each person paid what their wage makes on the standard structure.
  const proving = performance.now();
  const proof = await call('GET', `/api/v1/payroll/runs/${created.json.id}/check`);
  expect(proof.status, JSON.stringify(proof.json).slice(0, 400)).toBe(200);
  expect(proof.json.checks.filter((c: Json) => !c.ok)).toEqual([]);
  results[`${title}: proved in ms`] = Math.round(performance.now() - proving);
  expect(Number(results[`${title}: proved in ms`])).toBeLessThan(10_000);
  // Independently of the engine: the gross is the contract's wage (basic 60 %, house rent 24 %, other 16 %),
  // for every one of them, worked out by the database from the contracts.
  const [off] = await driver.query<{ n: string }>({
    text: `SELECT count(*)::text AS n
             FROM payroll_slip s JOIN hr_contract c ON c.id = s.contract_id
            WHERE s.run_id = $1 AND s.gross <> c.wage`,
    params: [created.json.id],
  });
  results[`${title}: payslips whose gross is not the wage`] = Number(off?.n);
  expect(Number(off?.n)).toBe(0);
  // What follows the computation: the approval (loan repayments recorded) and the bank's file.
  const approving = performance.now();
  const approved = await call(
    'POST',
    `/api/v1/models/payroll.run/${created.json.id}/transitions/approve`,
  );
  expect(approved.status, JSON.stringify(approved.json).slice(0, 400)).toBe(200);
  results[`${title}: approved in ms`] = Math.round(performance.now() - approving);
  // Booked: one balanced entry whose payable is what the payslips pay; then paid from the bank.
  const booked = await call(
    'GET',
    `/api/v1/models/payroll.run/${created.json.id}?fields=entry,net`,
  );
  const entryId = booked.json.entry?.id ?? booked.json.entry;
  expect(entryId, 'the run has its journal entry').toBeTruthy();
  const [entry] = await driver.query<{ debit: string; credit: string; lines: string }>({
    text: `SELECT sum(debit)::text AS debit, sum(credit)::text AS credit, count(*)::text AS lines
             FROM account_move_line WHERE move_id = $1`,
    params: [entryId],
  });
  expect(Number(entry?.debit)).toBe(Number(entry?.credit));
  expect(Number(entry?.debit)).toBeGreaterThanOrEqual(Number(booked.json.net));
  results[`${title}: entry lines`] = Number(entry?.lines);
  const paying = performance.now();
  expect(
    (
      await host.server.app.inject({
        method: 'PATCH',
        url: `/api/v1/models/payroll.run/${created.json.id}`,
        headers: { authorization: `Bearer ${token}` },
        payload: { paymentJournal: bank },
      })
    ).statusCode,
  ).toBe(200);
  const paidOut = await call(
    'POST',
    `/api/v1/models/payroll.run/${created.json.id}/transitions/pay`,
  );
  expect(paidOut.status, JSON.stringify(paidOut.json).slice(0, 400)).toBe(200);
  results[`${title}: paid in ms`] = Math.round(performance.now() - paying);
  expect(Number(results[`${title}: paid in ms`])).toBeLessThan(5_000);
  const filing = performance.now();
  const file = await host.server.app.inject({
    method: 'GET',
    url: `/api/v1/payroll/runs/${created.json.id}/payment-file?format=bank`,
    headers: { authorization: `Bearer ${token}` },
  });
  expect(file.statusCode, file.body.slice(0, 300)).toBe(200);
  results[`${title}: bank file in ms`] = Math.round(performance.now() - filing);
  results[`${title}: bank file rows`] = file.body.split('\r\n').length - 1;
  // Budgets (RFC 0039 §2): approving and the bank's file each under five seconds, whatever the size. (Without
  // an index on a payslip line's payslip, approving thirty thousand people took 172 seconds.)
  expect(Number(results[`${title}: approved in ms`])).toBeLessThan(5_000);
  expect(Number(results[`${title}: bank file in ms`])).toBeLessThan(5_000);
  return ms / run.json.slipCount;
}

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  container = await new PostgreSqlContainer('postgres:18')
    .withCommand(['postgres', '-c', 'shared_buffers=512MB', '-c', 'work_mem=64MB'])
    .start();
  driver = pg.createDriver({
    url: container.getConnectionUri(),
    max: 4,
    parseNumeric: orm.toDecimal,
  });
  const dir = mkdtempSync(join(tmpdir(), 'kosh-bench-payroll-'));
  await recordInstalledApps(driver, [], [], 'bench');
  await applyApps(
    await prepareApps({
      driver,
      catalogue,
      change: { install: ['settings', 'accounting', 'payroll'] },
      dir,
    }),
    { driver, dir, actor: 'bench' },
  );
  host = await createAppHost({
    databaseUrl: container.getConnectionUri(),
    catalogue,
    migrationsDir: dir,
    logger: false,
    listen: false,
    auth: { secureCookies: false, cacheMs: 0, loginLimit: 0 },
    rateLimit: { max: 0, timeWindow: '1 minute' },
  });
  const auth = host.server.auth;
  if (auth === undefined) throw new Error('base is installed');
  ({ company } = await installBase(host.server.shutro, auth, {
    company: { name: 'Padma Traders', currency: 'BDT' },
    admin: { login: 'admin', name: 'Administrator', password: PASSWORD },
  }));
  await installDefaults(host.server.shutro, host.server.registry.loaded.modules, { company });
  await auth.createUser({
    login: 'pia',
    name: 'Pia',
    password: PASSWORD,
    company,
    companies: [company],
    groups: ['payroll.manager', 'hr.manager', 'attendance.manager', 'account.manager'],
  });
  const login = await host.server.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { login: 'pia', password: PASSWORD },
  });
  token = (login.json() as { token: string }).token;
  const chart = await call('POST', '/api/v1/accounting/charts/install', { template: 'generic' });
  expect(chart.status, JSON.stringify(chart.json).slice(0, 300)).toBe(200);
  const journals = (await call('GET', '/api/v1/models/account.journal?fields=id,type')).json
    .items as { id: number; type: string }[];
  bank = journals.find((j) => j.type === 'bank')?.id ?? 0;
  expect(bank).toBeGreaterThan(0);
  const made = await call('POST', '/api/v1/models/payroll.structure', {
    name: 'Standard',
    rules: { create: STANDARD_RULES.map((r) => ({ ...r })) },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  structure = made.json.id;
});

afterAll(async () => {
  process.stdout.write(`\npayroll bench\n${JSON.stringify(results, null, 2)}\n`);
  if (driver !== undefined) await reportScans(driver, 'payroll bench');
  await host?.close();
  await driver?.end();
  await container?.stop();
});

test(`a payroll run of ${FIRST} people, then of ${EMPLOYEES}: the time, and whether it grows with the size`, async () => {
  const seeded = performance.now();
  await people(0, FIRST);
  const small = await computeRun('October', '2026-10-01', '2026-10-31');
  await people(FIRST, EMPLOYEES);
  results['seeding: seconds'] = Math.round((performance.now() - seeded) / 1000);
  await resetScans(driver);
  const large = await computeRun('November', '2026-11-01', '2026-11-30');
  results['per person, large against small'] = `${Math.round((large / small) * 100)} %`;
  // RFC 0039 §2: the time per person does not grow with the size of the run, and 30 000 people take under ten
  // minutes (the budget is checked at the size asked for).
  expect(large / small).toBeLessThan(2);
  expect(large * EMPLOYEES).toBeLessThan((600_000 * EMPLOYEES) / 30_000);
});
