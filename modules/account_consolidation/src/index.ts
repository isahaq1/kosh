/**
 * @packageDocumentation
 * `@kosh/account_consolidation` (RFC 0041 item 8, part 3): the group's figures, installed with Accounting. A
 * consolidation names its companies with the share held and their rates, the period and the account codes that
 * differ; *Compute* writes the consolidated trial balance — translated, inter-company balances and transactions
 * eliminated from the partners themselves with what does not agree listed, the translation reserve, the minority's
 * share —, posting nothing; *Close* keeps the figures.
 *
 * - `GET /api/v1/accounting/consolidations/:id/entries?company=&code=`  the posted lines behind one company's figure
 */
import { accounting } from '@kosh/accounting';
import { type DemoContext, defineModule } from '@kosh/modules-sdk';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { action, form, list, pivot, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import { entriesOf, isoDate, mayConsolidate } from './books.js';
import {
  AccountConsolidation,
  AccountConsolidationMapping,
  AccountConsolidationPair,
  AccountConsolidationRow,
  accountConsolidationShutro,
} from './module.js';

export {
  type Computed,
  computeConsolidation,
  EARLIER,
  type Entry,
  entriesOf,
  mayConsolidate,
  RESERVE,
  RESULT_TYPES,
} from './books.js';
export {
  AccountConsolidation,
  AccountConsolidationMapping,
  AccountConsolidationMember,
  AccountConsolidationPair,
  AccountConsolidationRow,
  accountConsolidationShutro,
} from './module.js';

const positive = (value: unknown, name: string): number => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new HttpProblem(400, 'invalid-query', 'Invalid request', `${name} is a record id.`);
  return id;
};

function registerConsolidationRoutes(context: ModuleContext): void {
  context.app.get('/api/v1/accounting/consolidations/:id/entries', async (request) => {
    const id = positive((request.params as { id?: unknown }).id, 'id');
    const query = (request.query ?? {}) as { company?: unknown; code?: unknown };
    const company = positive(query.company, 'company');
    const code = typeof query.code === 'string' ? query.code.trim() : '';
    if (code === '' || code.length > 64)
      throw new HttpProblem(400, 'invalid-query', 'Invalid request', 'code is a group code.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        // The consolidation as the caller sees it: its record rules decide whether it exists for them.
        const [mine] = await env
          .model('account.consolidation')
          .browse([id as never])
          .load({});
        if (mine === undefined)
          throw new HttpProblem(404, 'not-found', 'Not found', 'No such consolidation.');
        const companies = await env.asSuperuser(
          { reason: 'the companies of a consolidation' },
          async (su) =>
            [
              ...(await (
                await (su as unknown as Env)
                  .model('account.consolidation.member')
                  .search({ where: { consolidation: id } as never })
              ).load(['company'])),
            ].map((m) => m.company.id as number),
        );
        if (!companies.includes(company))
          throw new HttpProblem(
            404,
            'not-found',
            'Not found',
            'That company is not in the consolidation.',
          );
        if (!mayConsolidate(env, companies))
          throw new HttpProblem(
            403,
            'access',
            'Forbidden',
            'The entries of a consolidation are read by an Administrator, or by an Accounting manager allowed in each of its companies.',
          );
        const entries = await env.asSuperuser(
          { reason: 'the entries behind a consolidation figure' },
          (su) => entriesOf(su as unknown as Env, id, company, code),
        );
        return { consolidation: id, company, code, entries };
        // Read-write: reading past the record rules as the system is itself audited.
      },
      { write: true },
    );
  });
}

/** The demo: this year so far, the company on its own, computed — the figures and the mapping on screen. */
async function consolidationDemo(ctx: DemoContext): Promise<string> {
  const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['account.manager'] } as const;
  const made = await ctx.as(DINA, async (raw) => {
    const env = raw as unknown as Env;
    const [company] = await env
      .model('res.company')
      .browse([ctx.company as never])
      .load({ currency: true });
    const [chart] = (await env.model('account.account').search({ limit: 1 })).ids;
    if (company === undefined || chart === undefined) return false;
    const today = isoDate(env.today());
    const created = await env.model('account.consolidation').create([
      {
        name: `Group ${today.slice(0, 4)} to date`,
        currency: company.currency.id,
        dateFrom: `${today.slice(0, 4)}-01-01`,
        dateTo: today,
        members: { create: [{ company: ctx.company, share: '100' }] },
        mappings: { create: [{ code: '1000', groupCode: 'CASH' }] },
      },
    ] as never);
    await env.flush();
    await created.calculate();
    await env.flush();
    return true;
  });
  return made
    ? 'Consolidation: this year to date, the company on its own, computed with a mapping'
    : 'Consolidation: no chart of accounts, nothing made.';
}

export const accountConsolidation: ReturnType<typeof defineModule> = defineModule({
  shutro: accountConsolidationShutro,
  kosh: '^0.1.0',
  hooks: { demo: consolidationDemo },
  depends: [accounting],
  // Installed with Accounting: a group of companies is a matter of the books.
  bridge: [accounting],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    manager: { label: 'Consolidations (Accounting managers)', groups: ['account.manager'] },
  },
  routes: (context: ModuleContext) => registerConsolidationRoutes(context),
  events: [
    {
      topic: 'account.consolidation.computed',
      model: 'account.consolidation',
      label: 'Consolidation computed',
    },
    {
      topic: 'account.consolidation.closed',
      model: 'account.consolidation',
      label: 'Consolidation closed',
    },
  ],
  documents: [
    {
      key: 'consolidation',
      name: 'Consolidated trial balance',
      model: 'account.consolidation',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: '{{name}}', level: 1 },
          {
            kind: 'fields',
            id: 'period',
            items: [
              { label: 'Period from', bind: 'dateFrom' },
              { label: 'Period to', bind: 'dateTo' },
              { label: 'Reporting currency', bind: 'currency.name' },
              { label: 'Computed at', bind: 'computedAt' },
            ],
          },
          {
            kind: 'table',
            id: 'rows',
            bind: 'rows',
            columns: [
              { label: 'Group code', bind: 'groupCode' },
              { label: 'Account', bind: 'name' },
              { label: 'Company', bind: 'company.name' },
              { label: 'Translated', bind: 'translated' },
              { label: 'Eliminated', bind: 'eliminated' },
              { label: 'Consolidated', bind: 'consolidated' },
            ],
          },
          {
            kind: 'fields',
            id: 'figures',
            items: [
              { label: 'Group profit', bind: 'profit' },
              { label: 'Translation reserve', bind: 'translationReserve' },
              { label: 'Minority’s share of profit', bind: 'minorityProfit' },
              { label: 'Minority interest', bind: 'minorityNetAssets' },
              { label: 'Pairs that do not agree', bind: 'disagreements' },
            ],
          },
          {
            kind: 'table',
            id: 'pairs',
            bind: 'mismatches',
            columns: [
              { label: 'Company', bind: 'company.name' },
              { label: 'With', bind: 'other.name' },
              { label: 'Section', bind: 'section' },
              { label: 'In its books', bind: 'ours' },
              { label: 'In theirs', bind: 'theirs' },
              { label: 'Difference', bind: 'difference' },
            ],
          },
        ],
      },
    },
  ],
  importTemplates: [
    {
      key: 'consolidation_mapping',
      model: 'account.consolidation.mapping',
      label: 'Consolidation account mapping',
      columns: [
        { header: 'Consolidation', field: 'consolidation' },
        { header: 'Company', field: 'memberCompany' },
        { header: 'Account code', field: 'code' },
        { header: 'Group code', field: 'groupCode' },
      ],
    },
  ],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'account.consolidation',
        reason: 'A consolidation is set up on screen: its companies, rates and period.',
      },
      {
        rule: 'I1',
        model: 'account.consolidation.member',
        reason: 'A consolidation’s companies are chosen on its form.',
      },
      {
        rule: 'I1',
        model: 'account.consolidation.row',
        reason: 'The figures are computed by the server from the books.',
      },
      {
        rule: 'I1',
        model: 'account.consolidation.pair',
        reason: 'Inter-company balances are computed by the server from the books.',
      },
    ],
  },
  actions: {
    'accounting.action_consolidations': action(AccountConsolidation, {
      label: 'Consolidations',
      views: ['list', 'form'],
    }),
    'accounting.action_consolidation_rows': action(AccountConsolidationRow, {
      label: 'Consolidated trial balance',
      views: ['pivot', 'list'],
    }),
    'accounting.action_consolidation_pairs': action(AccountConsolidationPair, {
      label: 'Inter-company balances',
      views: ['list'],
      defaultFilters: ['disagree'],
    }),
    'accounting.action_consolidation_mappings': action(AccountConsolidationMapping, {
      label: 'Consolidation account mapping',
      views: ['list'],
    }),
  },
  menus: [
    {
      id: 'accounting.consolidations',
      parent: 'accounting.reporting',
      label: 'Consolidations',
      action: 'accounting.action_consolidations',
      sequence: 20,
    },
    {
      id: 'accounting.consolidation_rows',
      parent: 'accounting.reporting',
      label: 'Consolidated trial balance',
      action: 'accounting.action_consolidation_rows',
      sequence: 21,
    },
    {
      id: 'accounting.consolidation_pairs',
      parent: 'accounting.reporting',
      label: 'Inter-company balances',
      action: 'accounting.action_consolidation_pairs',
      sequence: 22,
    },
  ],
  views: {
    'account.consolidation.list': list(AccountConsolidation, {
      columns: [
        'name',
        'dateFrom',
        'dateTo',
        'currency',
        'profit',
        'minorityNetAssets',
        'disagreements',
        'computedAt',
        { field: 'state', widget: 'badge' },
      ],
      decorations: { warning: { disagreements: { gt: 0 } }, neutral: { state: 'closed' } },
    }),
    'account.consolidation.form': form(AccountConsolidation, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('calculate', { primary: true, label: 'Compute' }),
          k.button('close', {
            label: 'Close',
            confirm: 'Closed, the consolidation keeps these figures.',
          }),
        ],
      },
      readonlyWhen: { state: 'closed' },
      sheet: [
        k.group('main', ['name', 'currency', 'dateFrom', 'dateTo'], {
          description:
            'Compute writes the group’s figures from the companies’ posted books, as often as needed; nothing is posted. Balance sheet accounts are translated at each company’s closing rate, income and expenses at its average rate.',
        }),
        k.lines('members', [
          { field: 'company', id: 'member_company' },
          { field: 'share', id: 'member_share' },
          { field: 'closingRate', id: 'member_closing' },
          { field: 'averageRate', id: 'member_average' },
          { field: 'partners', id: 'member_partners' },
          { field: 'minorityProfit', id: 'member_minority_profit' },
          { field: 'minorityNetAssets', id: 'member_minority' },
        ]),
        k.group(
          'figures',
          [
            'profit',
            'translationReserve',
            'minorityProfit',
            'minorityNetAssets',
            'disagreements',
            'computedAt',
          ],
          {
            description:
              'Entries with a contact that stands for another company of the group are inter-company: eliminated on both sides, each pair’s two sides set side by side under Inter-company balances.',
          },
        ),
        k.lines('mappings', [
          { field: 'memberCompany', id: 'mapping_company' },
          { field: 'code', id: 'mapping_code' },
          { field: 'groupCode', id: 'mapping_group' },
        ]),
      ],
      chatter: true,
    })),
    'account.consolidation.row.pivot': pivot(AccountConsolidationRow, {
      rows: ['groupCode'],
      cols: ['company'],
      measures: [{ sum: 'consolidated' }],
    }),
    'account.consolidation.row.list': list(AccountConsolidationRow, {
      columns: [
        'consolidation',
        'groupCode',
        'name',
        'company',
        'section',
        'local',
        'rate',
        { field: 'translated', sum: true },
        { field: 'eliminated', sum: true },
        { field: 'consolidated', sum: true },
      ],
    }),
    'account.consolidation.pair.list': list(AccountConsolidationPair, {
      columns: [
        'consolidation',
        'section',
        'company',
        'other',
        'ours',
        'theirs',
        'difference',
        'agrees',
      ],
      decorations: { danger: { agrees: false } },
    }),
    'account.consolidation.mapping.list': list(AccountConsolidationMapping, {
      columns: ['consolidation', 'memberCompany', 'code', 'groupCode'],
    }),
  },
  search: {
    'account.consolidation': search(AccountConsolidation, {
      fields: ['name'],
      filters: {
        draft: { label: 'Draft', domain: { state: 'draft' }, group: 'state' },
        disagreeing: {
          label: 'With pairs that do not agree',
          domain: { disagreements: { gt: 0 } },
          group: 'pairs',
        },
      },
      groupBy: ['state', 'currency'],
    }),
    'account.consolidation.row': search(AccountConsolidationRow, {
      fields: ['groupCode', 'name', 'consolidation.name'],
      filters: {
        balance: { label: 'Balance sheet', domain: { section: 'balance' }, group: 'section' },
        result: { label: 'Profit and loss', domain: { section: 'result' }, group: 'section' },
        eliminated: {
          label: 'With eliminations',
          domain: { eliminated: { ne: '0' } },
          group: 'eliminated',
        },
      },
      groupBy: ['consolidation', 'company', 'section', 'groupCode'],
    }),
    'account.consolidation.pair': search(AccountConsolidationPair, {
      fields: ['consolidation.name'],
      filters: {
        disagree: { label: 'Does not agree', domain: { agrees: false }, group: 'agrees' },
      },
      groupBy: ['consolidation', 'section', 'company'],
    }),
    'account.consolidation.mapping': search(AccountConsolidationMapping, {
      fields: ['code', 'groupCode', 'consolidation.name'],
      groupBy: ['consolidation', 'memberCompany'],
    }),
  },
});
