/**
 * Consolidation (RFC 0041 item 8, part 3) on real PostgreSQL: two companies in two currencies — Padma Traders in
 * BDT, Meghna Mills in USD, 80 % held —; balance sheet accounts translated at the closing rate and profit and loss
 * at the average rate, earlier results as equity; Padma's sale to Meghna eliminated on both sides, the balances
 * agreeing and the transactions not (the exchange difference listed); the translation reserve and the minority's
 * share; an account mapped to a group code; the entries behind a figure; closed figures kept; who may.
 */
import { installChart } from '@kosh/accounting';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';
import type { Env } from '../src/.kosh/bindings.js';
import { accountConsolidation } from '../src/index.js';

let erp: TestInstallation;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const K = '/api/v1/models/account.consolidation';
const ids: Record<string, number> = {};
const year = new Date().getFullYear();
const inPeriod = `${year}-01-15`;
const earlier = `${year - 1}-06-30`;

/** As the system in a company. */
const inCompany = <T>(company: number, fn: (env: Env) => Promise<T>) =>
  erp.host.server.shutro.bootstrap({ reason: 'consolidation test', company }, (env) =>
    fn(env as unknown as Env),
  );
/** The company's account of a type. */
const accountOf = async (company: number, type: string) =>
  Number(
    (
      await sql<{ id: number }>(
        'SELECT id FROM account_account WHERE company_id = $1 AND type = $2 ORDER BY code LIMIT 1',
        [company, type],
      )
    )[0]?.id,
  );
const codeOf = async (account: number) =>
  String(
    (await sql<{ code: string }>('SELECT code FROM account_account WHERE id = $1', [account]))[0]
      ?.code,
  );
/** A posted journal entry in a company: [account, debit, credit, partner?] lines. */
const entry = async (
  company: number,
  date: string,
  lines: readonly (readonly [number, string, string, (number | undefined)?])[],
) =>
  inCompany(company, async (env) => {
    const [journal] = (
      await env.model('account.journal').search({ where: { type: 'general' } as never, limit: 1 })
    ).ids;
    const [c] = await env
      .model('res.company')
      .browse([company as never])
      .load({});
    const made = await env.model('account.move').create([
      {
        kind: 'entry',
        journal,
        company,
        currency: c?.currency.id,
        date,
        lines: {
          create: lines.map(([account, debit, credit, partner]) => ({
            account,
            debit,
            credit,
            name: 'Test',
            partner: partner ?? null,
          })),
        },
      } as never,
    ]);
    await env.flush();
    await env.withGrants({ grants: ['account.post'], reason: 'test' }, (e) =>
      e.model('account.move').browse(made.ids).post(),
    );
    await env.flush();
    return made.ids[0] as number;
  });
const rows = async (consolidation: number) =>
  sql<{
    company: number;
    code: string;
    section: string;
    local: string;
    translated: string;
    eliminated: string;
    consolidated: string;
  }>(
    `SELECT company_id AS company, group_code AS code, section, local::text, translated::text,
            eliminated::text, consolidated::text
       FROM account_consolidation_row WHERE consolidation_id = $1 ORDER BY company_id, group_code`,
    [consolidation],
  );
const row = async (consolidation: number, company: number, code: string) =>
  (await rows(consolidation)).find((r) => Number(r.company) === company && r.code === code);

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [settings, accountConsolidation],
    users: { maria: ['account.manager'], karim: ['account.user'] },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  ids['padma'] = erp.company;
  expect(
    (await call('POST', '/api/v1/accounting/charts/install', 'maria', { template: 'generic' }))
      .status,
  ).toBe(200);
  await inCompany(ids['padma'] as number, async (env) => {
    await (
      env.model('res.currency' as never) as unknown as { create(rows: unknown[]): Promise<unknown> }
    ).create([{ name: 'USD', rounding: '0.01', decimalPlaces: 2 }]);
    await env.flush();
  });
  for (const c of await sql<{ id: number; name: string }>(
    "SELECT id, name FROM res_currency WHERE name IN ('BDT', 'USD')",
  ))
    ids[c.name] = Number(c.id);
  expect(ids['USD']).toBeGreaterThan(0);
  const second = await call('POST', '/api/v1/settings/companies', 'admin', {
    name: 'Meghna Mills',
    currency: ids['USD'],
  });
  expect(second.status, JSON.stringify(second.json)).toBe(201);
  ids['meghna'] = Number(second.json.id ?? second.json.company?.id);
  await inCompany(ids['meghna'], async (env) => {
    await installChart(env as never, 'generic');
    await env.flush();
  });
  // Shared contacts: each company as the other knows it.
  const [meghnaContact, padmaContact] = await inCompany(ids['padma'], async (env) => {
    const made = await env.model('res.partner').create([
      { name: 'Meghna Mills', isCompany: true, company: null },
      { name: 'Padma Traders', isCompany: true, company: null },
    ] as never);
    await env.flush();
    return made.ids as unknown as number[];
  });
  ids['meghnaContact'] = Number(meghnaContact);
  ids['padmaContact'] = Number(padmaContact);
  const outsider = await call('POST', '/api/v1/models/res.partner', 'maria', {
    name: 'Bengal Steel',
    isCompany: true,
  });
  ids['outsider'] = outsider.json.id;

  const p = ids['padma'];
  const m = ids['meghna'];
  ids['pReceivable'] = await accountOf(p, 'asset_receivable');
  ids['pIncome'] = await accountOf(p, 'income');
  ids['pBank'] = await accountOf(p, 'asset_cash');
  ids['pExpense'] = await accountOf(p, 'expense');
  ids['mExpense'] = await accountOf(m, 'expense');
  ids['mPayable'] = await accountOf(m, 'liability_payable');
  ids['mBank'] = await accountOf(m, 'asset_cash');
  ids['mEquity'] = await accountOf(m, 'equity');
  // Padma: a sale to Meghna and one to an outsider this year; an expense last year (an earlier result).
  await entry(p, inPeriod, [
    [ids['pReceivable'], '11000', '0', ids['meghnaContact']],
    [ids['pIncome'], '0', '11000', ids['meghnaContact']],
  ]);
  await entry(p, inPeriod, [
    [ids['pBank'], '5000', '0', ids['outsider']],
    [ids['pIncome'], '0', '5000', ids['outsider']],
  ]);
  await entry(p, earlier, [
    [ids['pExpense'], '1000', '0'],
    [ids['pBank'], '0', '1000'],
  ]);
  // Meghna, in dollars: the purchase from Padma, and its capital.
  await entry(m, inPeriod, [
    [ids['mExpense'], '100', '0', ids['padmaContact']],
    [ids['mPayable'], '0', '100', ids['padmaContact']],
  ]);
  await entry(m, inPeriod, [
    [ids['mBank'], '500', '0'],
    [ids['mEquity'], '0', '500'],
  ]);
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a consolidation of two companies: a rate is asked for the company in another currency', async () => {
  // Meghna's contact is declared once on the company (Accounting's *Known as*); its member names none of its own.
  await inCompany(ids['padma'] as number, async (env) => {
    await (
      env.model('res.company' as never) as unknown as {
        browse(ids: number[]): { write(v: unknown): Promise<void> };
      }
    )
      .browse([ids['meghna'] as number])
      .write({ knownAs: { set: [ids['meghnaContact']] } });
    await env.flush();
  });
  const made = await call('POST', K, 'admin', {
    name: 'Group',
    currency: ids['BDT'],
    dateFrom: `${year}-01-01`,
    dateTo: `${year}-12-31`,
    members: {
      create: [
        { company: ids['padma'], share: '100', partners: { set: [ids['padmaContact']] } },
        { company: ids['meghna'], share: '80' },
      ],
    },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  ids['group'] = made.json.id;
  const refused = await call('POST', `${K}/${ids['group']}/transitions/calculate`, 'admin');
  expect(refused.status).toBe(409);
  expect(JSON.stringify(refused.json)).toContain('Meghna Mills keeps its books in USD');
  // A share is more than nothing and at most all of it.
  const member = (
    await sql<{ id: number }>('SELECT id FROM account_consolidation_member WHERE company_id = $1', [
      ids['meghna'],
    ])
  )[0]?.id;
  ids['member'] = Number(member);
  expect(
    (
      await call('PATCH', `/api/v1/models/account.consolidation.member/${member}`, 'admin', {
        share: '120',
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  expect(
    (
      await call('PATCH', `/api/v1/models/account.consolidation.member/${member}`, 'admin', {
        closingRate: '110',
        averageRate: '100',
      })
    ).status,
  ).toBe(200);
});

test('computed: translated, eliminated on both sides, the reserve and the minority’s share', async () => {
  const computed = await call('POST', `${K}/${ids['group']}/transitions/calculate`, 'admin');
  expect(computed.status, JSON.stringify(computed.json)).toBe(200);
  const g = ids['group'] as number;
  const p = ids['padma'] as number;
  const m = ids['meghna'] as number;
  // Padma in its own currency: a rate of one; the sale to Meghna eliminated, the outsider's kept.
  const income = await row(g, p, await codeOf(ids['pIncome'] as number));
  expect(income).toMatchObject({
    section: 'result',
    translated: '-16000.00',
    eliminated: '-11000.00',
    consolidated: '-5000.00',
  });
  const receivable = await row(g, p, await codeOf(ids['pReceivable'] as number));
  expect(receivable).toMatchObject({
    section: 'balance',
    translated: '11000.00',
    eliminated: '11000.00',
    consolidated: '0.00',
  });
  // Last year's expense is an earlier result, in equity, not this year's profit.
  expect(await row(g, p, 'EARLIER')).toMatchObject({ section: 'balance', local: '1000.00' });
  // Meghna: the expense at the average rate, the payable and the bank at the closing rate.
  expect(await row(g, m, await codeOf(ids['mExpense'] as number))).toMatchObject({
    local: '100.00',
    translated: '10000.00',
    eliminated: '10000.00',
    consolidated: '0.00',
  });
  expect(await row(g, m, await codeOf(ids['mPayable'] as number))).toMatchObject({
    translated: '-11000.00',
    eliminated: '-11000.00',
  });
  expect(await row(g, m, await codeOf(ids['mBank'] as number))).toMatchObject({
    translated: '55000.00',
  });
  // What the two rates leave over: the reserve, so that Meghna's translated figures still balance.
  expect(await row(g, m, 'TRANSLATION')).toMatchObject({
    section: 'reserve',
    translated: '1000.00',
  });
  expect(await row(g, p, 'TRANSLATION')).toBeUndefined();
  for (const company of [p, m])
    expect(
      (await rows(g))
        .filter((r) => Number(r.company) === company)
        .reduce((s, r) => s + Number(r.translated), 0),
    ).toBeCloseTo(0, 2);

  const [c] = await sql<Record<string, string | number>>(
    `SELECT profit::text, translation_reserve::text AS reserve, minority_profit::text AS mp,
            minority_net_assets::text AS mn, disagreements FROM account_consolidation WHERE id = $1`,
    [g],
  );
  // The group earned the outsider's 5 000; 20 % of Meghna's loss and net assets are the minority's.
  expect(c).toMatchObject({ profit: '5000.00', reserve: '1000.00', mp: '-2000.00', mn: '8800.00' });
  expect(Number(c?.['disagreements'])).toBe(1);
  // Both sides of each pair: the balances mirror each other; the transactions differ by the exchange difference.
  const pairs = await sql<{
    section: string;
    ours: string;
    theirs: string;
    difference: string;
    agrees: boolean;
  }>(
    `SELECT section, ours::text, theirs::text, difference::text, agrees
       FROM account_consolidation_pair WHERE consolidation_id = $1 ORDER BY section`,
    [g],
  );
  expect(pairs).toEqual([
    { section: 'balance', ours: '11000.00', theirs: '-11000.00', difference: '0.00', agrees: true },
    {
      section: 'result',
      ours: '-11000.00',
      theirs: '10000.00',
      difference: '-1000.00',
      agrees: false,
    },
  ]);
  // Computed again: the same figures, not twice as many.
  const before = (await rows(g)).length;
  expect((await call('POST', `${K}/${g}/transitions/calculate`, 'admin')).status).toBe(200);
  expect((await rows(g)).length).toBe(before);
});

test('an account mapped to a group code; the entries behind a figure', async () => {
  const g = ids['group'] as number;
  const m = ids['meghna'] as number;
  const code = await codeOf(ids['mExpense'] as number);
  expect(
    (
      await call('POST', '/api/v1/models/account.consolidation.mapping', 'admin', {
        consolidation: g,
        memberCompany: m,
        code,
        groupCode: 'GROUP-COST',
      })
    ).status,
  ).toBe(201);
  expect((await call('POST', `${K}/${g}/transitions/calculate`, 'admin')).status).toBe(200);
  expect(await row(g, m, 'GROUP-COST')).toMatchObject({ translated: '10000.00' });
  expect(await row(g, m, code)).toBeUndefined();
  const entries = await call(
    'GET',
    `/api/v1/accounting/consolidations/${g}/entries?company=${m}&code=GROUP-COST`,
    'admin',
  );
  expect(entries.status, JSON.stringify(entries.json)).toBe(200);
  expect(entries.json.entries).toHaveLength(1);
  expect(entries.json.entries[0]).toMatchObject({
    account: code,
    balance: '100.00',
    partner: 'Padma Traders',
  });
  const earlierOnes = await call(
    'GET',
    `/api/v1/accounting/consolidations/${g}/entries?company=${ids['padma']}&code=EARLIER`,
    'admin',
  );
  expect(earlierOnes.json.entries).toHaveLength(1);
  expect(earlierOnes.json.entries[0]).toMatchObject({ date: earlier, balance: '1000.00' });
});

test('who may: a manager not allowed in Meghna neither computes nor reads its entries; users see none', async () => {
  const g = ids['group'] as number;
  // Maria manages Padma's books only. The consolidation is Padma's, so she sees it…
  expect((await call('GET', `${K}/${g}?fields=name`, 'maria')).status).toBe(200);
  // … but Meghna's figures are not hers to compute or open.
  expect((await call('POST', `${K}/${g}/transitions/calculate`, 'maria')).status).toBe(403);
  expect(
    (
      await call(
        'GET',
        `/api/v1/accounting/consolidations/${g}/entries?company=${ids['meghna']}&code=GROUP-COST`,
        'maria',
      )
    ).status,
  ).toBe(403);
  // Accounting users do not see consolidations.
  expect((await call('GET', `${K}/${g}?fields=name`, 'karim')).status).toBeGreaterThanOrEqual(403);
});

test('closed: the figures are kept and not computed again', async () => {
  const g = ids['group'] as number;
  const before = await rows(g);
  expect((await call('POST', `${K}/${g}/transitions/close`, 'admin')).status).toBe(200);
  // A new entry in Meghna's books changes nothing in a closed consolidation.
  await entry(ids['meghna'] as number, inPeriod, [
    [ids['mBank'] as number, '50', '0'],
    [ids['mEquity'] as number, '0', '50'],
  ]);
  expect((await call('POST', `${K}/${g}/transitions/calculate`, 'admin')).status).toBe(409);
  expect(await rows(g)).toEqual(before);
});
