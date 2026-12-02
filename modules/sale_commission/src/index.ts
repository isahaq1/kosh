/**
 * @packageDocumentation
 * `@kosh/sale_commission`: Commissions (RFC 0041 item 3) — plans with tiers, given to salespeople with a target;
 * statements the server makes from the posted invoices of their orders, counted when paid (or when invoiced), a
 * line per invoice, credit notes taking commission back; approved by a Sales manager who is not their salesperson.
 *
 * - `POST /api/v1/commissions/statements/compute` `{ date? }`  Commissions managers: the statements of that
 *   day's period made or refreshed
 */
import { accounting } from '@kosh/accounting';
import { messaging } from '@kosh/messaging';
import { defineModule } from '@kosh/modules-sdk';
import { reporting } from '@kosh/reporting';
import { saleAccount } from '@kosh/sale_account';
import { sales } from '@kosh/sales';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { action, form, list, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import { saleCommissionDemo } from './demo.js';
import {
  CommissionAssignment,
  CommissionLine,
  CommissionPlan,
  CommissionStatement,
  CommissionTier,
  saleCommissionShutro,
} from './module.js';
import { computeStatements } from './statements.js';

export {
  CommissionAssignment,
  CommissionLine,
  CommissionPlan,
  CommissionStatement,
  CommissionTier,
  saleCommissionShutro,
} from './module.js';
export { computeStatements, type PlanPeriod, periodOf, type Tier, tierFor } from './statements.js';

function registerCommissionRoutes(context: ModuleContext): void {
  const { app } = context;
  app.post('/api/v1/commissions/statements/compute', async (request) => {
    const asked = (request.body as { date?: unknown } | null)?.date;
    if (
      asked !== undefined &&
      (typeof asked !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(asked) ||
        Number.isNaN(Date.parse(`${asked}T00:00:00Z`)))
    )
      throw new HttpProblem(400, 'invalid-date', 'Invalid request', 'date is a day: YYYY-MM-DD.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('sale_commission.manager'))
          throw new HttpProblem(
            403,
            'access',
            'Forbidden',
            'Commission statements are made by Commissions managers.',
          );
        const date = typeof asked === 'string' ? asked : env.today();
        const statements = await env.asSuperuser({ reason: 'commission statements made' }, (su) =>
          computeStatements(su as unknown as Env, date),
        );
        return { statements };
      },
      { write: true },
    );
  });
}

export const saleCommission: ReturnType<typeof defineModule> = defineModule({
  shutro: saleCommissionShutro,
  kosh: '^0.1.0',
  hooks: { demo: saleCommissionDemo },
  depends: [sales, accounting, saleAccount, messaging, reporting],
  app: {
    code: 'commissions',
    label: 'Commissions',
    icon: 'sales',
    sequence: 9,
    category: 'Sales',
    summary:
      'Commission by tiers on invoices that are paid, a statement per salesperson with its lines',
  },
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Salesperson (own statements)', groups: ['sale_commission.user'] },
    manager: {
      label: 'Commissions manager (plans, every statement)',
      groups: ['sale_commission.manager'],
      implies: ['user'],
    },
  },
  routes: (context: ModuleContext) => registerCommissionRoutes(context),
  events: [
    {
      topic: 'commission.statement.approved',
      model: 'commission.statement',
      label: 'Commission statement approved',
    },
    {
      topic: 'commission.statement.reopened',
      model: 'commission.statement',
      label: 'Commission statement reopened',
    },
  ],
  // Exceptions to the module standard (RFC 0023), each with its reason.
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'commission.statement',
        reason:
          'A statement is made by the server from invoices; an imported one would pay what nothing shows.',
      },
      {
        rule: 'I1',
        model: 'commission.line',
        reason: 'A line is an invoice the server counted.',
      },
    ],
  },
  importTemplates: [
    {
      key: 'commission_plans',
      model: 'commission.plan',
      label: 'Commission plans',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'Paid on', field: 'basis' },
        { header: 'Counted', field: 'counted' },
        { header: 'Every', field: 'period' },
        { header: 'Tiers start at', field: 'tiersOn' },
      ],
    },
    {
      key: 'commission_tiers',
      model: 'commission.plan.tier',
      label: 'Commission tiers',
      columns: [
        { header: 'Plan', field: 'plan' },
        { header: 'From', field: 'from' },
        { header: 'Rate %', field: 'rate' },
      ],
    },
    {
      key: 'commission_assignments',
      model: 'commission.assignment',
      label: 'Commission assignments',
      columns: [
        { header: 'Plan', field: 'plan' },
        { header: 'Salesperson', field: 'user' },
        { header: 'Target', field: 'target' },
        { header: 'From', field: 'dateFrom' },
      ],
    },
  ],
  documents: [
    {
      key: 'commission_statement',
      name: 'Commission statement',
      model: 'commission.statement',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Commission statement', level: 1 },
          {
            kind: 'fields',
            id: 'facts',
            items: [
              { label: 'Salesperson', bind: 'user.name' },
              { label: 'From', bind: 'dateFrom' },
              { label: 'To', bind: 'dateTo' },
              { label: 'Counts', bind: 'base' },
              { label: 'Tier reached', bind: 'reached' },
              { label: 'Commission', bind: 'amount' },
              { label: 'Status', bind: 'state' },
            ],
          },
          {
            kind: 'table',
            id: 'lines',
            bind: 'lines',
            columns: [
              { label: 'Document', bind: 'document' },
              { label: 'Customer', bind: 'customer' },
              { label: 'Counted on', bind: 'date' },
              { label: 'Counts', bind: 'base' },
              { label: 'Commission', bind: 'amount' },
            ],
          },
        ],
      },
    },
  ],
  overview: {
    cards: [
      {
        id: 'to_approve',
        title: 'Statements to approve',
        kind: 'kpi',
        model: 'commission.statement',
        measure: 'count',
        filter: { state: 'draft' },
        w: 3,
      },
      {
        id: 'approved',
        title: 'Approved, to pay',
        kind: 'kpi',
        model: 'commission.statement',
        measure: 'sum:amount',
        filter: { state: 'approved' },
        w: 3,
      },
      {
        id: 'paid',
        title: 'Commission paid',
        kind: 'kpi',
        model: 'commission.statement',
        measure: 'sum:amount',
        filter: { state: 'paid' },
        w: 3,
      },
      {
        id: 'plans',
        title: 'Plans',
        kind: 'kpi',
        model: 'commission.plan',
        measure: 'count',
        w: 3,
      },
      {
        id: 'by_person',
        title: 'Commission by salesperson',
        kind: 'pivot',
        model: 'commission.statement',
        measure: 'sum:amount',
        groupBy: 'user',
        w: 6,
      },
      {
        id: 'by_month',
        title: 'Commission by month',
        kind: 'chart',
        model: 'commission.statement',
        measure: 'sum:amount',
        groupBy: 'dateFrom:month',
        chart: 'bar',
        w: 6,
      },
    ],
  },
  actions: {
    'commissions.action_statements': action(CommissionStatement, {
      label: 'Statements',
      views: ['list', 'form'],
    }),
    'commissions.action_plans': action(CommissionPlan, { label: 'Plans', views: ['list', 'form'] }),
    'commissions.action_assignments': action(CommissionAssignment, {
      label: 'Assignments',
      views: ['list', 'form'],
    }),
    'commissions.action_tiers': action(CommissionTier, { label: 'Tiers', views: ['list', 'form'] }),
    'commissions.action_lines': action(CommissionLine, {
      label: 'Counted invoices',
      views: ['list', 'form'],
    }),
  },
  menus: [
    { id: 'commissions.root', label: 'Commissions', app: 'commissions' },
    {
      id: 'commissions.statements',
      parent: 'commissions.root',
      label: 'Statements',
      action: 'commissions.action_statements',
      sequence: 1,
    },
    {
      id: 'commissions.lines',
      parent: 'commissions.root',
      label: 'Counted invoices',
      action: 'commissions.action_lines',
      sequence: 2,
    },
    {
      id: 'commissions.configuration',
      parent: 'commissions.root',
      label: 'Configuration',
      sequence: 9,
    },
    {
      id: 'commissions.plans',
      parent: 'commissions.configuration',
      label: 'Plans',
      action: 'commissions.action_plans',
      sequence: 1,
      visibleTo: ['sale_commission.manager'],
    },
    {
      id: 'commissions.assignments',
      parent: 'commissions.configuration',
      label: 'Assignments',
      action: 'commissions.action_assignments',
      sequence: 2,
    },
    {
      id: 'commissions.tiers',
      parent: 'commissions.configuration',
      label: 'Tiers',
      action: 'commissions.action_tiers',
      sequence: 3,
      visibleTo: ['sale_commission.manager'],
    },
  ],
  views: {
    'commission.statement.list': list(CommissionStatement, {
      columns: [
        'user',
        'dateFrom',
        'dateTo',
        { field: 'base', sum: true },
        'rate',
        { field: 'amount', sum: true },
        'state',
      ],
      decorations: { success: { state: 'paid' }, info: { state: 'approved' } },
    }),
    'commission.statement.form': form(CommissionStatement, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('approve', { primary: true, label: 'Approve' }),
          k.button('pay', { primary: true, label: 'Mark as paid' }),
          k.button('reopen', { label: 'Reopen' }),
        ],
      },
      sheet: [
        k.group('main', ['user', 'assignment', 'dateFrom', 'dateTo']),
        k.group('figures', ['base', 'reached', 'rate', 'takenBack', 'amount', 'approvedBy'], {
          label: 'Commission',
          description:
            'Made by the server from the invoices below: what counts, the tier the period reached, and the commission at its rate. Nobody types these.',
        }),
        k.lines('lines', [
          { field: 'document', id: 'line_document' },
          { field: 'customer', id: 'line_customer' },
          { field: 'date', id: 'line_date' },
          { field: 'kind', id: 'line_kind' },
          { field: 'base', id: 'line_base' },
          { field: 'rateThen', id: 'line_rate_then' },
          { field: 'amount', id: 'line_amount' },
        ]),
      ],
      chatter: true,
    })),
    'commission.plan.list': list(CommissionPlan, {
      columns: ['name', 'basis', 'counted', 'period', 'tiersOn'],
    }),
    'commission.plan.form': form(CommissionPlan, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'basis', 'counted', 'period', 'tiersOn']),
        k.lines('tiers', [
          { field: 'from', id: 'tier_from' },
          { field: 'rate', id: 'tier_rate' },
        ]),
        k.lines('assignments', [
          { field: 'user', id: 'assigned_user' },
          { field: 'target', id: 'assigned_target' },
          { field: 'dateFrom', id: 'assigned_from' },
          { field: 'dateTo', id: 'assigned_to' },
        ]),
      ],
      chatter: true,
    })),
    'commission.plan.tier.list': list(CommissionTier, { columns: ['plan', 'from', 'rate'] }),
    'commission.plan.tier.form': form(CommissionTier, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['plan', 'from', 'rate'])],
    })),
    'commission.assignment.list': list(CommissionAssignment, {
      columns: ['user', 'plan', 'target', 'dateFrom', 'dateTo'],
    }),
    'commission.assignment.form': form(CommissionAssignment, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['user', 'plan', 'target', 'dateFrom', 'dateTo'])],
    })),
    'commission.line.list': list(CommissionLine, {
      columns: [
        'statement',
        'document',
        'customer',
        'date',
        { field: 'kind', widget: 'badge' },
        { field: 'base', sum: true },
        { field: 'amount', sum: true },
      ],
      decorations: { warning: { kind: 'credit' } },
    }),
    'commission.line.form': form(CommissionLine, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', [
          'statement',
          'move',
          'document',
          'customer',
          'date',
          'kind',
          'base',
          'amount',
        ]),
      ],
    })),
  },
  search: {
    'commission.statement': search(CommissionStatement, {
      fields: ['user.name'],
      filters: {
        mine: { label: 'Mine', domain: { user: { $env: 'uid' } }, group: 'who' },
        draft: { label: 'To approve', domain: { state: 'draft' }, group: 'state' },
        approved: { label: 'Approved', domain: { state: 'approved' }, group: 'state' },
      },
      groupBy: ['user', 'state', 'dateFrom:month'],
    }),
    'commission.plan': search(CommissionPlan, { fields: ['name'], groupBy: ['basis', 'counted'] }),
    'commission.plan.tier': search(CommissionTier, { fields: ['plan.name'], groupBy: ['plan'] }),
    'commission.assignment': search(CommissionAssignment, {
      fields: ['user.name', 'plan.name'],
      groupBy: ['plan', 'user'],
    }),
    'commission.line': search(CommissionLine, {
      fields: ['document', 'customer'],
      groupBy: ['statement', 'kind', 'date:month'],
    }),
  },
});
