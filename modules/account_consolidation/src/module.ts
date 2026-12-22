/**
 * The data layer of consolidation (RFC 0041 item 8, part 3). A **consolidation** names the group's companies — each
 * with the share held, and the rates that translate its books into the reporting currency —, the period, and the
 * account codes that differ between charts. *Compute* has the server write its figures: each company's balances
 * translated, inter-company balances and transactions eliminated (both sides shown, what does not agree listed),
 * the translation reserve and the minority's share. Nothing is posted. Closed, a consolidation keeps its figures.
 */
import { accountingShutro } from '@kosh/accounting';
import { emitting, HttpProblem } from '@kosh/server';
import type { Module, ModuleBase } from '@kosh/server/orm';
import { check, defineModel, defineModule, type Env, f, records } from './.kosh/bindings.js';
import { computeConsolidation, mayConsolidate } from './books.js';

/** The companies of consolidations, read past the record rules: the caller's own are checked against them. */
async function companiesOf(env: Env, ids: readonly number[]): Promise<Map<number, number[]>> {
  return env.asSuperuser({ reason: 'the companies of a consolidation' }, async (su) => {
    const members = await (
      await (su as unknown as Env)
        .model('account.consolidation.member')
        .search({ where: { consolidation: { in: ids } } as never })
    ).load(['consolidation', 'company']);
    const out = new Map<number, number[]>(ids.map((id) => [id, []]));
    for (const m of members) out.get(m.consolidation.id as number)?.push(m.company.id as number);
    return out;
  });
}

const ALL = ['read', 'write', 'create', 'unlink'] as const;
const READ = ['read'] as const;
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;
const figure = (label: string, help: string) =>
  f.decimal({ scale: 2, label, help, groups: { write: [...SYSTEM] } });

export const AccountConsolidation = defineModel('account.consolidation', {
  label: 'Consolidation',
  recName: 'name',
  order: ['dateTo desc', 'id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'dateFrom', 'dateTo'],
  access: { 'account.manager': ALL },
  fields: {
    name: f.char({ required: true, label: 'Consolidation' }),
    currency: f.many2one('res.currency', {
      required: true,
      label: 'Reporting currency',
      help: 'The currency the group reports in; each company’s books are translated into it.',
    }),
    dateFrom: f.date({ required: true, label: 'Period from' }),
    dateTo: f.date({
      required: true,
      label: 'Period to',
      help: 'Balance sheet accounts are taken at this day; income and expenses over the period.',
    }),
    members: f.one2many('account.consolidation.member', 'consolidation', { label: 'Companies' }),
    mappings: f.one2many('account.consolidation.mapping', 'consolidation', {
      label: 'Account mapping',
    }),
    rows: f.one2many('account.consolidation.row', 'consolidation', { label: 'Figures' }),
    mismatches: f.one2many('account.consolidation.pair', 'consolidation', {
      label: 'Inter-company balances',
    }),
    computedAt: f.datetime({ label: 'Computed at', groups: { write: [...SYSTEM] } }),
    profit: figure(
      'Group profit',
      'Income less expenses, translated at the average rates, after eliminations.',
    ),
    minorityProfit: figure(
      'Minority’s share of profit',
      'The part of the companies’ profit that belongs to the other shareholders.',
    ),
    minorityNetAssets: figure(
      'Minority interest',
      'The part of the companies’ net assets that belongs to the other shareholders.',
    ),
    translationReserve: figure(
      'Translation reserve',
      'What translating at closing and average rates leaves over: shown in equity, never in profit.',
    ),
    disagreements: f.integer({
      label: 'Pairs that do not agree',
      help: 'Inter-company balances whose two sides differ after translation.',
      groups: { write: [...SYSTEM] },
    }),
    state: f.state({
      states: { draft: 'Draft', closed: 'Closed' },
      initial: 'draft',
      help: 'A draft is computed as often as needed; closed, it keeps the figures it had.',
      transitions: {
        // Compute: the figures written again from the books, as often as needed while it is a draft.
        calculate: emitting('account.consolidation.computed', {
          from: ['draft'],
          to: 'draft',
          before: records('account.consolidation', async (all): Promise<void> => {
            const env = all.env as unknown as Env;
            for (const [, companies] of await companiesOf(env, all.ids.map(Number)))
              if (!mayConsolidate(env, companies))
                throw new HttpProblem(
                  403,
                  'access',
                  'Forbidden',
                  'A consolidation is computed by an Administrator, or by an Accounting manager allowed in each of its companies.',
                );
          }),
          after: records('account.consolidation', async (all): Promise<void> => {
            const env = all.env as unknown as Env;
            await env.asSuperuser({ reason: 'consolidation computed' }, async (su) => {
              for (const id of all.ids.map(Number))
                await computeConsolidation(su as unknown as Env, id);
            });
          }),
        }),
        close: emitting('account.consolidation.closed', {
          from: ['draft'],
          to: 'closed',
          guard: records('account.consolidation', async (all) =>
            [...(await all.load(['computedAt']))]
              .filter((c) => c.computedAt === null)
              .map((c) => c.id),
          ),
          message: 'Compute the consolidation before closing it.',
        }),
      },
      tracking: true,
    }),
  },
  constraints: {
    period: {
      ...check('account.consolidation', ['dateFrom', 'dateTo'], async (all) =>
        [...all].filter((c) => c.dateTo < c.dateFrom).map((c) => c.id),
      ),
      message: 'The period ends on or after the day it starts.',
    },
  },
});

export const AccountConsolidationMember = defineModel('account.consolidation.member', {
  label: 'Consolidated company',
  order: ['consolidation asc', 'id asc'],
  access: { 'account.manager': ALL },
  fields: {
    consolidation: f.many2one('account.consolidation', { required: true, ondelete: 'cascade' }),
    company: f.many2one('res.company', { required: true, ondelete: 'restrict', label: 'Company' }),
    share: f.decimal({
      scale: 4,
      required: true,
      default: '100',
      label: 'Share held (%)',
      help: 'The part of the company the group holds; the rest is the minority’s.',
    }),
    closingRate: f.decimal({
      scale: 12,
      label: 'Closing rate',
      help: 'Reporting currency per unit of the company’s currency at the period’s end: for the balance sheet. Not needed when the currencies are the same.',
    }),
    averageRate: f.decimal({
      scale: 12,
      label: 'Average rate',
      help: 'Reporting currency per unit of the company’s currency over the period: for income and expenses.',
    }),
    partners: f.many2many('res.partner', {
      relation: 'consolidation_partner',
      label: 'Known as',
      help: 'The contacts that stand for this company in the other companies’ books: their entries with it are inter-company. Empty: the company’s own *Known as*, declared once for the group.',
    }),
    minorityProfit: figure('Minority’s share of profit', 'Of this company’s translated profit.'),
    minorityNetAssets: figure('Minority interest', 'Of this company’s translated net assets.'),
  },
  constraints: {
    share: {
      ...check('account.consolidation.member', ['share'], async (all) =>
        [...all].filter((m) => m.share.lte(0) || m.share.gt(100)).map((m) => m.id),
      ),
      message: 'A share held is more than 0 and at most 100 per cent.',
    },
    rates: {
      ...check('account.consolidation.member', ['closingRate', 'averageRate'], async (all) =>
        [...all]
          .filter((m) => m.closingRate?.lte(0) === true || m.averageRate?.lte(0) === true)
          .map((m) => m.id),
      ),
      message: 'A rate is positive.',
    },
  },
  sqlConstraints: {
    once: {
      unique: ['consolidation', 'company'],
      message: 'A company is in a consolidation once.',
    },
  },
});

export const AccountConsolidationMapping = defineModel('account.consolidation.mapping', {
  label: 'Account mapping',
  order: ['consolidation asc', 'code asc', 'id asc'],
  access: { 'account.manager': ALL },
  fields: {
    consolidation: f.many2one('account.consolidation', { required: true, ondelete: 'cascade' }),
    memberCompany: f.many2one('res.company', {
      ondelete: 'cascade',
      label: 'Company',
      help: 'Empty: the code of every company.',
    }),
    code: f.char({ required: true, size: 64, label: 'Account code' }),
    groupCode: f.char({
      required: true,
      size: 64,
      label: 'Group code',
      help: 'The account the group reports it under; accounts are matched by code otherwise.',
    }),
  },
});

export const AccountConsolidationRow = defineModel('account.consolidation.row', {
  label: 'Consolidation figure',
  order: ['consolidation asc', 'groupCode asc', 'company asc', 'id asc'],
  access: { 'account.manager': READ },
  fields: {
    consolidation: f.many2one('account.consolidation', { required: true, ondelete: 'cascade' }),
    company: f.many2one('res.company', { ondelete: 'cascade', label: 'Company' }),
    groupCode: f.char({ required: true, size: 64, label: 'Group code' }),
    name: f.char({ label: 'Account' }),
    section: f.selection(
      { balance: 'Balance sheet', result: 'Profit and loss', reserve: 'Translation reserve' },
      {
        required: true,
        label: 'Section',
        help: 'Balance sheet accounts are translated at the closing rate, profit and loss at the average rate; the reserve is what that leaves over.',
      },
    ),
    local: f.decimal({
      scale: 2,
      label: 'In its currency',
      help: 'Debit less credit in the company’s own books.',
    }),
    rate: f.decimal({ scale: 12, label: 'Rate' }),
    translated: f.decimal({ scale: 2, label: 'Translated' }),
    eliminated: f.decimal({
      scale: 2,
      label: 'Eliminated',
      help: 'The part with the group’s other companies, taken out.',
    }),
    consolidated: f.decimal({
      scale: 2,
      label: 'Consolidated',
      help: 'Translated less what is eliminated: the company’s part of the group’s figure.',
    }),
  },
});

export const AccountConsolidationPair = defineModel('account.consolidation.pair', {
  label: 'Inter-company balance',
  order: ['consolidation asc', 'agrees asc', 'id asc'],
  access: { 'account.manager': READ },
  fields: {
    consolidation: f.many2one('account.consolidation', { required: true, ondelete: 'cascade' }),
    section: f.selection(
      { balance: 'Balances', result: 'Transactions' },
      {
        required: true,
        label: 'Section',
        help: 'Balances: what the two companies owe each other. Transactions: what they sold to and bought from each other over the period.',
      },
    ),
    company: f.many2one('res.company', { required: true, ondelete: 'cascade', label: 'Company' }),
    other: f.many2one('res.company', { required: true, ondelete: 'cascade', label: 'With' }),
    ours: f.decimal({
      scale: 2,
      label: 'In its books',
      help: 'The company’s balance with the other one, translated.',
    }),
    theirs: f.decimal({
      scale: 2,
      label: 'In theirs',
      help: 'The other company’s balance with this one, translated: the mirror, opposite in sign.',
    }),
    difference: f.decimal({
      scale: 2,
      label: 'Difference',
      help: 'What the two sides do not agree by; nothing when they mirror each other.',
    }),
    agrees: f.boolean({ label: 'Agrees' }),
  },
});

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [accountingShutro];
const MODELS = [
  AccountConsolidation,
  AccountConsolidationMember,
  AccountConsolidationMapping,
  AccountConsolidationRow,
  AccountConsolidationPair,
] as const;

export const accountConsolidationShutro: Module<typeof MODELS, readonly ModuleBase[]> =
  defineModule({
    name: 'account_consolidation',
    version: '0.1.0',
    depends: DEPENDS,
    models: MODELS,
  });
