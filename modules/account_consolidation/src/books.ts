/**
 * The figures of a consolidation (RFC 0041 item 8, part 3), **as the system**, posting nothing: each company's
 * posted lines summed by account by the database — balance sheet accounts up to the period's end, income and
 * expenses over the period, earlier results as equity —, mapped to the group's codes, translated (closing rate for
 * the balance sheet, average rate for profit and loss), the part with the group's other companies eliminated, and
 * what translation leaves over as the reserve. Each pair of companies' inter-company balances is set side by side.
 */
import { HttpProblem } from '@kosh/server';
import { type Decimal, orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

const ZERO: Decimal = orm.toDecimal(0);
const HUNDRED: Decimal = orm.toDecimal(100);
const ONE: Decimal = orm.toDecimal(1);
const round = (d: Decimal): Decimal => d.toDecimalPlaces(2);

/** Account types read over the period (profit and loss); every other type is a balance at the period's end. */
export const RESULT_TYPES: readonly string[] = [
  'income',
  'income_other',
  'expense',
  'expense_direct_cost',
  'expense_depreciation',
];
/** The group code results of earlier periods are reported under when the books were not closed into equity. */
export const EARLIER = 'EARLIER';
export const RESERVE = 'TRANSLATION';

/** A date-only value as `YYYY-MM-DD`. */
export function isoDate(v: unknown): string {
  if (!(v instanceof Date)) return String(v ?? '').slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
}

/**
 * Who may compute a consolidation or read its entries: an Administrator, or an Accounting manager whose companies
 * include every company of it — figures of a company nobody let them see are not shown to them through the group.
 */
export function mayConsolidate(env: Env, companies: readonly number[]): boolean {
  if (env.administrator) return true;
  if (!env.groups.has('account.manager')) return false;
  const allowed = new Set(env.companyIds.map(Number));
  return companies.every((c) => allowed.has(c));
}

interface Balance {
  readonly code: string;
  readonly name: string;
  readonly type: string;
  readonly total: Decimal;
}

interface Inter extends Balance {
  readonly partner: number;
}

/** A company's posted balances by account for the consolidation's period; earlier results folded into EARLIER. */
async function balancesOf(
  su: Env,
  company: number,
  dateFrom: string,
  dateTo: string,
  partners: readonly number[] | null,
): Promise<Inter[]> {
  const all = partners === null;
  const rows = await su.sql<{
    code: string;
    name: string;
    type: string;
    partner: number | null;
    total: string;
  }>`
    SELECT code, name, type, partner, coalesce(sum(amount), 0)::text AS total
      FROM (
        SELECT CASE WHEN early THEN ${EARLIER} ELSE a.code END AS code,
               CASE WHEN early THEN 'Results of earlier periods'
                    ELSE coalesce(a.name->>'en_US', a.code) END AS name,
               CASE WHEN early THEN 'equity' ELSE a.type END AS type,
               CASE WHEN ${all}::boolean THEN NULL ELSE l.partner_id END AS partner,
               l.debit - l.credit AS amount
          FROM account_move_line l
          JOIN account_move m ON m.id = l.move_id
          JOIN account_account a ON a.id = l.account_id
          CROSS JOIN LATERAL (
            SELECT a.type = ANY(${RESULT_TYPES as string[]}::text[]) AND m.date < ${dateFrom}::date AS early
          ) e
         WHERE m.company_id = ${company}
           AND m.state = 'posted'
           AND m.date <= ${dateTo}::date
           AND a.type <> 'off_balance'
           AND (${all}::boolean OR l.partner_id = ANY(${(partners ?? []) as number[]}::int[]))
      ) x
     GROUP BY code, name, type, partner
  `;
  // Folded by code and partner (an account's name is its code's).
  const out = new Map<string, Inter>();
  for (const r of rows) {
    const partner = Number(r.partner ?? 0);
    const key = `${r.code}\u0000${partner}`;
    const was = out.get(key);
    out.set(key, {
      code: r.code,
      name: was?.name ?? String(r.name ?? r.code),
      type: was?.type ?? r.type,
      partner,
      total: (was?.total ?? ZERO).plus(orm.toDecimal(r.total)),
    });
  }
  return [...out.values()].filter((b) => !b.total.isZero());
}

/** The section an account type is reported in, and so the rate it is translated at. */
const sectionOf = (type: string): 'balance' | 'result' =>
  RESULT_TYPES.includes(type) ? 'result' : 'balance';

export interface Computed {
  readonly rows: number;
  readonly pairs: number;
  readonly disagreements: number;
  readonly profit: string;
  readonly translationReserve: string;
  readonly minorityProfit: string;
  readonly minorityNetAssets: string;
}

/** The figures of a consolidation, written again from the books. Refused when closed or when a rate is missing. */
export async function computeConsolidation(su: Env, id: number): Promise<Computed> {
  const [c] = await su
    .model('account.consolidation')
    .browse([id as never])
    .load({
      currency: true,
      members: { company: { knownAs: true }, partners: true },
      mappings: true,
    });
  if (c === undefined)
    throw new HttpProblem(404, 'not-found', 'Not found', 'No such consolidation.');
  if (c.state === 'closed')
    throw new HttpProblem(409, 'closed', 'Closed', 'A closed consolidation keeps its figures.');
  const members = [...c.members];
  if (members.length === 0)
    throw new HttpProblem(409, 'no-companies', 'No companies', 'Add the group’s companies first.');
  const dateFrom = isoDate(c.dateFrom);
  const dateTo = isoDate(c.dateTo);
  // The companies' currencies, read past the record rules (the caller was checked for every company).
  const currencies = new Map<number, { id: number; name: string }>();
  for (const m of members) {
    const [company] = await su
      .model('res.company')
      .browse([m.company.id as never])
      .load({ currency: true });
    currencies.set(m.company.id as number, {
      id: company?.currency.id as number,
      name: String(company?.currency.name ?? ''),
    });
  }
  const rateOf = (m: (typeof members)[number], section: 'balance' | 'result'): Decimal => {
    if (currencies.get(m.company.id as number)?.id === c.currency.id) return ONE;
    const rate = section === 'balance' ? m.closingRate : m.averageRate;
    if (rate === null || rate === undefined)
      throw new HttpProblem(
        409,
        'rate-missing',
        'A rate is missing',
        `${m.company.name} keeps its books in ${currencies.get(m.company.id as number)?.name}: give its ${section === 'balance' ? 'closing' : 'average'} rate to ${c.currency.name}.`,
      );
    return orm.toDecimal(String(rate));
  };
  // The contacts a member is known as: its own list here, else its company's *Known as* (Accounting).
  const partnersOf = (m: (typeof members)[number]): number[] => {
    const own = [...m.partners].map((p) => p.id as number);
    return own.length > 0 ? own : [...m.company.knownAs].map((p) => p.id as number);
  };
  // Whose contact a partner is: the member it stands for.
  const memberOfPartner = new Map<number, number>();
  for (const m of members)
    for (const p of partnersOf(m)) memberOfPartner.set(p, m.company.id as number);
  const groupCode = (company: number, code: string): string => {
    const own = [...c.mappings].find((x) => x.memberCompany?.id === company && x.code === code);
    const all = [...c.mappings].find((x) => x.memberCompany === null && x.code === code);
    return (own ?? all)?.groupCode ?? code;
  };

  const rows: Record<string, unknown>[] = [];
  // Inter-company figures: [company, other, section] → translated balance.
  const inter = new Map<string, Decimal>();
  let profit = ZERO;
  let reserveTotal = ZERO;
  let minorityProfit = ZERO;
  let minorityNetAssets = ZERO;
  const perMember: { id: number; minorityProfit: Decimal; minorityNetAssets: Decimal }[] = [];
  for (const m of members) {
    const company = m.company.id as number;
    const others = members
      .filter((o) => o.company.id !== m.company.id)
      .flatMap((o) => partnersOf(o));
    const totals = await balancesOf(su, company, dateFrom, dateTo, null);
    const withGroup =
      others.length === 0 ? [] : await balancesOf(su, company, dateFrom, dateTo, others);
    // Folded by group code: local, translated, eliminated.
    const byCode = new Map<
      string,
      {
        name: string;
        section: 'balance' | 'result';
        rate: Decimal;
        local: Decimal;
        translated: Decimal;
        eliminated: Decimal;
        assets: Decimal;
      }
    >();
    const add = (b: Balance, eliminatedLocal: Decimal) => {
      const section = sectionOf(b.type);
      const rate = rateOf(m, section);
      const code = groupCode(company, b.code);
      const was = byCode.get(code) ?? {
        name: b.name,
        section,
        rate,
        local: ZERO,
        translated: ZERO,
        eliminated: ZERO,
        assets: ZERO,
      };
      const translated = round(b.total.times(rate));
      byCode.set(code, {
        ...was,
        local: was.local.plus(b.total),
        translated: was.translated.plus(translated),
        eliminated: was.eliminated.plus(round(eliminatedLocal.times(rate))),
        assets:
          b.type.startsWith('asset_') || b.type.startsWith('liability_')
            ? was.assets.plus(translated)
            : was.assets,
      });
    };
    for (const b of totals) add(b, ZERO);
    for (const b of withGroup) {
      const section = sectionOf(b.type);
      const rate = rateOf(m, section);
      const code = groupCode(company, b.code);
      const was = byCode.get(code);
      if (was !== undefined)
        byCode.set(code, { ...was, eliminated: was.eliminated.plus(round(b.total.times(rate))) });
      const other = memberOfPartner.get(b.partner);
      if (other === undefined) continue;
      const key = `${company}:${other}:${section}`;
      inter.set(key, (inter.get(key) ?? ZERO).plus(round(b.total.times(rate))));
    }
    let translatedSum = ZERO;
    let ownProfit = ZERO;
    let netAssets = ZERO;
    for (const [code, v] of [...byCode.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      translatedSum = translatedSum.plus(v.translated);
      if (v.section === 'result') {
        ownProfit = ownProfit.minus(v.translated);
        profit = profit.minus(v.translated.minus(v.eliminated));
      }
      netAssets = netAssets.plus(v.assets);
      rows.push({
        consolidation: id,
        company,
        groupCode: code,
        name: v.name,
        section: v.section,
        local: v.local.toFixed(2),
        rate: v.rate.toString(),
        translated: v.translated.toFixed(2),
        eliminated: v.eliminated.toFixed(2),
        consolidated: v.translated.minus(v.eliminated).toFixed(2),
      });
    }
    // What translation leaves over, so that each company's translated figures still balance.
    const reserve = ZERO.minus(translatedSum);
    if (!reserve.isZero())
      rows.push({
        consolidation: id,
        company,
        groupCode: RESERVE,
        name: 'Translation reserve',
        section: 'reserve',
        local: '0.00',
        rate: null,
        translated: reserve.toFixed(2),
        eliminated: '0.00',
        consolidated: reserve.toFixed(2),
      });
    reserveTotal = reserveTotal.plus(reserve);
    const minority = HUNDRED.minus(orm.toDecimal(String(m.share))).dividedBy(HUNDRED);
    const mp = round(ownProfit.times(minority));
    const mn = round(netAssets.times(minority));
    minorityProfit = minorityProfit.plus(mp);
    minorityNetAssets = minorityNetAssets.plus(mn);
    perMember.push({ id: m.id as number, minorityProfit: mp, minorityNetAssets: mn });
  }

  // Each pair once: the lower company's balance with the higher, and the mirror; agreeing when they cancel.
  const pairs: Record<string, unknown>[] = [];
  const ids = members.map((m) => m.company.id as number).sort((a, b) => a - b);
  let disagreements = 0;
  for (const [i, a] of ids.entries())
    for (const b of ids.slice(i + 1))
      for (const section of ['balance', 'result'] as const) {
        const ours = inter.get(`${a}:${b}:${section}`) ?? ZERO;
        const theirs = inter.get(`${b}:${a}:${section}`) ?? ZERO;
        if (ours.isZero() && theirs.isZero()) continue;
        const difference = ours.plus(theirs);
        const agrees = difference.abs().lte(orm.toDecimal('0.01'));
        if (!agrees) disagreements += 1;
        pairs.push({
          consolidation: id,
          section,
          company: a,
          other: b,
          ours: ours.toFixed(2),
          theirs: theirs.toFixed(2),
          difference: difference.toFixed(2),
          agrees,
        });
      }

  // Written again whole: the figures are the books' as they are now.
  const old = await su
    .model('account.consolidation.row')
    .search({ where: { consolidation: id } as never });
  if (old.length > 0) await old.unlink();
  const oldPairs = await su
    .model('account.consolidation.pair')
    .search({ where: { consolidation: id } as never });
  if (oldPairs.length > 0) await oldPairs.unlink();
  if (rows.length > 0) await su.model('account.consolidation.row').create(rows as never);
  if (pairs.length > 0) await su.model('account.consolidation.pair').create(pairs as never);
  for (const p of perMember)
    await su
      .model('account.consolidation.member')
      .browse([p.id as never])
      .write({
        minorityProfit: p.minorityProfit.toFixed(2),
        minorityNetAssets: p.minorityNetAssets.toFixed(2),
      } as never);
  await su
    .model('account.consolidation')
    .browse([id as never])
    .write({
      computedAt: new Date(),
      profit: profit.toFixed(2),
      translationReserve: reserveTotal.toFixed(2),
      minorityProfit: minorityProfit.toFixed(2),
      minorityNetAssets: minorityNetAssets.toFixed(2),
      disagreements,
    } as never);
  await su.flush();
  return {
    rows: rows.length,
    pairs: pairs.length,
    disagreements,
    profit: profit.toFixed(2),
    translationReserve: reserveTotal.toFixed(2),
    minorityProfit: minorityProfit.toFixed(2),
    minorityNetAssets: minorityNetAssets.toFixed(2),
  };
}

export interface Entry {
  readonly move: string;
  readonly date: string;
  readonly account: string;
  readonly partner: string | null;
  readonly label: string | null;
  readonly balance: string;
}

/** The posted lines behind one company's figure of a group code, for the consolidation's period: at most 500. */
export async function entriesOf(
  su: Env,
  id: number,
  company: number,
  code: string,
): Promise<Entry[]> {
  const [c] = await su
    .model('account.consolidation')
    .browse([id as never])
    .load({ mappings: true });
  if (c === undefined)
    throw new HttpProblem(404, 'not-found', 'Not found', 'No such consolidation.');
  const dateFrom = isoDate(c.dateFrom);
  const dateTo = isoDate(c.dateTo);
  // The company's account codes the group code stands for.
  const mapped = [...c.mappings]
    .filter(
      (x) => x.groupCode === code && (x.memberCompany === null || x.memberCompany.id === company),
    )
    .map((x) => x.code);
  const codes = code === EARLIER ? [] : [...new Set([code, ...mapped])];
  const earlier = code === EARLIER;
  const rows = await su.sql<{
    move: string;
    date: string;
    account: string;
    partner: string | null;
    label: string | null;
    balance: string;
  }>`
    SELECT m.name AS move, m.date::text AS date, a.code AS account, p.name AS partner, l.name AS label,
           (l.debit - l.credit)::text AS balance
      FROM account_move_line l
      JOIN account_move m ON m.id = l.move_id
      JOIN account_account a ON a.id = l.account_id
      LEFT JOIN res_partner p ON p.id = l.partner_id
     WHERE m.company_id = ${company} AND m.state = 'posted' AND m.date <= ${dateTo}::date
       AND (
         (${earlier}::boolean AND a.type = ANY(${RESULT_TYPES as string[]}::text[]) AND m.date < ${dateFrom}::date)
         OR (NOT ${earlier}::boolean AND a.code = ANY(${codes}::text[])
             AND (a.type <> ALL(${RESULT_TYPES as string[]}::text[]) OR m.date >= ${dateFrom}::date))
       )
     ORDER BY m.date, m.id, l.id
     LIMIT 500
  `;
  return rows.map((r) => ({ ...r, balance: orm.toDecimal(r.balance).toFixed(2) }));
}
