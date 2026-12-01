/**
 * @packageDocumentation
 * `@kosh/payroll` (RFC 0024 §2.3): the **Payroll** app — a country-neutral engine. Salary structures of rules in a
 * safe formula language, versioned parameters and slab tables, monthly runs whose payslips explain every line,
 * Attendance's approved days, one-off inputs, loans, year-to-date sums, corrections that never edit an approved
 * run, and payment files for banks and mobile wallets. Country rules come as data (`l10n_bd_payroll`); booking in
 * Accounting with `payroll_account`.
 */
import { attendance } from '@kosh/attendance';
import { hr } from '@kosh/hr';
import { defineModule } from '@kosh/modules-sdk';
import { reporting } from '@kosh/reporting';
import type { ModuleContext } from '@kosh/server';
import { action, field, form, list, pivot, search, stat } from '@kosh/views';
import { payrollDemo } from './demo.js';
import {
  PayrollEmployeeValue,
  PayrollGroup,
  PayrollInput,
  PayrollLoan,
  PayrollParameter,
  PayrollRule,
  PayrollRun,
  PayrollSettlement,
  PayrollSlab,
  PayrollSlip,
  PayrollSlipLine,
  PayrollStructure,
  payrollShutro,
} from './module.js';
import { registerPayrollRoutes } from './routes.js';
import { VARIABLES_HELP } from './variables.js';

export {
  BATCH,
  COMPUTE_JOB,
  checkRun,
  computeBatch,
  computeRuns,
  computeStep,
  fiscalStartOf,
  fiscalYearStart,
  INLINE_LIMIT,
  isoDate,
  PAYMENT_FORMATS,
  type PaymentFormat,
  type PaymentRow,
  paymentRows,
  type RunCheck,
  recordRepayments,
  refreshTotals,
  startRun,
} from './compute.js';
export { STANDARD_RULES } from './demo.js';
export {
  evaluate,
  explain,
  FormulaError,
  parse,
  type Scope,
  type Slab,
  slabTax,
  variablesOf,
} from './formula.js';
export {
  CATEGORIES,
  ContractStructure,
  EmployeePay,
  PayrollEmployeeValue,
  PayrollGroup,
  PayrollInput,
  PayrollLoan,
  PayrollLoanRepayment,
  PayrollParameter,
  PayrollRule,
  PayrollRun,
  PayrollSettlement,
  PayrollSettlementLine,
  PayrollSlab,
  PayrollSlabBand,
  PayrollSlip,
  PayrollSlipLine,
  PayrollStructure,
  payrollShutro,
} from './module.js';
export { draftDueRuns, draftRuns, type PlannedRun, payrollWorker, planRuns } from './routes.js';
export {
  computeSettlement,
  fullMonths,
  SETTLEMENT_VARIABLES,
  type SettlementLineInput,
  settle,
} from './settlement.js';
export {
  FORMULA_FUNCTIONS,
  PAYROLL_VARIABLES,
  type PayrollVariable,
  VARIABLE_FAMILIES,
  VARIABLES_HELP,
  type VariableGroup,
  variablesNow,
} from './variables.js';

const MONTHS = {
  '1': 'January',
  '2': 'February',
  '3': 'March',
  '4': 'April',
  '5': 'May',
  '6': 'June',
  '7': 'July',
  '8': 'August',
  '9': 'September',
  '10': 'October',
  '11': 'November',
  '12': 'December',
};

export const payroll: ReturnType<typeof defineModule> = defineModule({
  shutro: payrollShutro,
  kosh: '^0.1.0',
  hooks: { demo: payrollDemo },
  depends: [hr, attendance, reporting],
  app: {
    code: 'payroll',
    label: 'Payroll',
    icon: 'payroll',
    sequence: 23,
    category: 'People',
    summary: 'Salary structures, monthly runs with explained payslips, loans and payment files',
  },
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Employee (own payslips once approved)', groups: ['payroll.user'] },
    officer: {
      label: 'Payroll officer (prepares runs)',
      groups: ['payroll.officer'],
      implies: ['user'],
    },
    manager: {
      label: 'Payroll manager (approves and pays runs)',
      groups: ['payroll.manager'],
      implies: ['officer'],
    },
  },
  routes: (context: ModuleContext) => registerPayrollRoutes(context),
  settings: {
    sections: [
      {
        key: 'year',
        label: 'Fiscal year',
        description:
          'Year-to-date sums and the months left in the year (for tax spread over the year) count from here.',
        keywords: 'fiscal year july income year tax',
        scope: 'installation',
        editors: ['payroll.manager'],
        fields: [
          {
            key: 'fiscalStart',
            type: 'selection',
            label: 'The fiscal year starts in',
            options: MONTHS,
            default: '7',
            help: 'Bangladesh: July; India: April.',
          },
        ],
      },
    ],
  },
  events: [
    { topic: 'payroll.run.approved', model: 'payroll.run', label: 'Payroll run approved' },
    { topic: 'payroll.loan.started', model: 'payroll.loan', label: 'Salary loan started' },
    {
      topic: 'payroll.settlement.approved',
      model: 'payroll.settlement',
      label: 'Final settlement approved',
    },
  ],
  documents: [
    {
      key: 'payslip',
      name: 'Payslip',
      model: 'payroll.slip',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Payslip', level: 1 },
          {
            kind: 'fields',
            id: 'who',
            items: [
              { label: 'Employee', bind: 'employee.name' },
              { label: 'Position', bind: 'employee.job.name' },
              { label: 'Period', bind: 'dateFrom' },
              { label: 'To', bind: 'dateTo' },
              { label: 'Run', bind: 'run.name' },
            ],
          },
          {
            kind: 'table',
            id: 'lines',
            bind: 'lines',
            columns: [
              { label: 'Item', bind: 'name' },
              { label: 'Kind', bind: 'category' },
              { label: 'Amount', bind: 'amount' },
            ],
          },
          {
            kind: 'fields',
            id: 'totals',
            items: [
              { label: 'Gross', bind: 'gross' },
              { label: 'Deductions', bind: 'deductions' },
              { label: 'Net pay', bind: 'net' },
            ],
          },
          { kind: 'qr', id: 'qr', bind: 'name', size: 22, label: 'Payslip reference' },
        ],
      },
    },
    {
      key: 'payroll_summary',
      name: 'Payroll summary',
      model: 'payroll.run',
      layout: {
        paper: 'A4',
        orientation: 'landscape',
        header: '{{company.name}} — {{name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Payroll {{name}} {{title}}', level: 1 },
          {
            kind: 'table',
            id: 'slips',
            bind: 'slips',
            columns: [
              { label: 'Employee', bind: 'employee.name' },
              { label: 'Gross', bind: 'gross' },
              { label: 'Deductions', bind: 'deductions' },
              { label: 'Contributions', bind: 'contributions' },
              { label: 'Net', bind: 'net' },
            ],
          },
          {
            kind: 'fields',
            id: 'totals',
            items: [
              { label: 'Gross', bind: 'gross' },
              { label: 'Net', bind: 'net' },
            ],
          },
          {
            kind: 'text',
            id: 'sign',
            text: 'Prepared by: ______________   Approved by: ______________',
          },
        ],
      },
    },
    {
      key: 'final_settlement',
      name: 'Final settlement',
      model: 'payroll.settlement',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Final settlement {{name}}', level: 1 },
          {
            kind: 'fields',
            id: 'who',
            items: [
              { label: 'Employee', bind: 'employee.name' },
              { label: 'Last day', bind: 'lastDay' },
              { label: 'Why', bind: 'reason' },
              { label: 'Unpaid from', bind: 'unpaidFrom' },
              { label: 'Notice owed (days)', bind: 'noticeDays' },
              { label: 'Notice given (days)', bind: 'noticeServed' },
            ],
          },
          {
            kind: 'table',
            id: 'lines',
            bind: 'lines',
            columns: [
              { label: 'What', bind: 'name' },
              { label: 'Kind', bind: 'category' },
              { label: 'Amount', bind: 'amount' },
              { label: 'How it came about', bind: 'explanation' },
            ],
          },
          {
            kind: 'fields',
            id: 'totals',
            items: [
              { label: 'Owed to the person', bind: 'gross' },
              { label: 'Owed by the person', bind: 'deductions' },
              { label: 'To pay', bind: 'net' },
            ],
          },
          {
            kind: 'text',
            id: 'sign',
            text: 'Received in full and final settlement: ______________   Approved by: ______________',
          },
        ],
      },
    },
    {
      key: 'loan_agreement',
      name: 'Salary loan agreement',
      model: 'payroll.loan',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Salary loan {{name}}', level: 1 },
          {
            kind: 'fields',
            id: 'loan',
            items: [
              { label: 'Employee', bind: 'employee.name' },
              { label: 'Amount', bind: 'amount' },
              { label: 'Deducted each month', bind: 'installment' },
              { label: 'First deduction in', bind: 'dateStart' },
              { label: 'Repaid', bind: 'repaid' },
              { label: 'Remaining', bind: 'remaining' },
            ],
          },
          {
            kind: 'text',
            id: 'terms',
            text: 'The employee agrees that the instalment is deducted from each month’s pay until the loan is repaid.',
          },
          {
            kind: 'text',
            id: 'sign',
            text: 'Employee: ______________   For the company: ______________',
          },
        ],
      },
    },
  ],
  importTemplates: [
    {
      key: 'inputs',
      model: 'payroll.input',
      label: 'Payroll inputs',
      columns: [
        { header: 'Employee', field: 'employee' },
        { header: 'Month', field: 'date' },
        { header: 'Code', field: 'code' },
        { header: 'Amount', field: 'amount' },
        { header: 'Note', field: 'note' },
      ],
    },
    {
      key: 'values',
      model: 'payroll.employee.value',
      label: 'Per-person values',
      columns: [
        { header: 'Employee', field: 'employee' },
        { header: 'Code', field: 'code' },
        { header: 'Value', field: 'value' },
        { header: 'Valid from', field: 'dateFrom' },
      ],
    },
    {
      key: 'loans',
      model: 'payroll.loan',
      label: 'Salary loans',
      columns: [
        { header: 'Employee', field: 'employee' },
        { header: 'Amount', field: 'amount' },
        { header: 'Per month', field: 'installment' },
        { header: 'First deduction in', field: 'dateStart' },
      ],
    },
    {
      key: 'structures',
      model: 'payroll.structure',
      label: 'Salary structures',
      columns: [{ header: 'Name', field: 'name' }],
    },
    {
      key: 'groups',
      model: 'payroll.group',
      label: 'Pay groups',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'Code', field: 'code' },
        { header: 'Note', field: 'note' },
        { header: 'Paid', field: 'frequency' },
        { header: 'Paid days after the period', field: 'payDelay' },
        { header: 'A pay day on a day off', field: 'payDayOff' },
        { header: 'Draft its run by itself', field: 'autoDraft' },
      ],
    },
    {
      key: 'rules',
      model: 'payroll.rule',
      label: 'Salary rules',
      columns: [
        { header: 'Structure', field: 'structure' },
        { header: 'Sequence', field: 'sequence' },
        { header: 'Code', field: 'code' },
        { header: 'Name', field: 'name' },
        { header: 'Category', field: 'category' },
        { header: 'Formula', field: 'formula' },
        { header: 'Applies when', field: 'condition' },
      ],
    },
    {
      key: 'slabs',
      model: 'payroll.slab',
      label: 'Slab tables (with their bands)',
      columns: [
        { header: 'Code', field: 'code' },
        { header: 'Name', field: 'name' },
        { header: 'Valid from', field: 'dateFrom' },
        { header: 'Valid to', field: 'dateTo' },
        { header: 'Band up to', field: 'bands.upTo' },
        { header: 'Band rate (%)', field: 'bands.rate' },
      ],
    },
    {
      key: 'parameters',
      model: 'payroll.parameter',
      label: 'Payroll parameters',
      columns: [
        { header: 'Code', field: 'code' },
        { header: 'Name', field: 'name' },
        { header: 'Value', field: 'value' },
        { header: 'Valid from', field: 'dateFrom' },
        { header: 'Valid to', field: 'dateTo' },
      ],
    },
  ],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'payroll.run',
        reason:
          'Runs are computed from contracts, attendance and inputs, which import; a run is never typed in.',
      },
      {
        rule: 'I1',
        model: 'payroll.settlement',
        reason:
          'A settlement is worked out by the server for one person who leaves, and approved; there is nothing to import.',
      },
    ],
  },
  overview: {
    cards: [
      {
        id: 'net_month',
        title: 'Net pay this month',
        kind: 'kpi',
        model: 'payroll.run',
        measure: 'sum:net',
        filter: { state: { in: ['approved', 'paid'] }, kind: 'regular' },
        comparison: { field: 'dateFrom', mode: 'previous' },
        w: 3,
      },
      {
        id: 'to_approve',
        title: 'Runs to approve',
        kind: 'kpi',
        model: 'payroll.run',
        measure: 'count',
        filter: { state: 'computed' },
        w: 3,
      },
      {
        id: 'loans_out',
        title: 'Loans outstanding',
        kind: 'kpi',
        model: 'payroll.loan',
        measure: 'sum:remaining',
        filter: { state: 'running' },
        w: 3,
      },
      {
        id: 'payslips',
        title: 'Payslips this month',
        kind: 'kpi',
        model: 'payroll.slip',
        measure: 'count',
        comparison: { field: 'dateFrom', mode: 'previous' },
        w: 3,
      },
      {
        id: 'net_by_month',
        title: 'Net pay by month',
        kind: 'chart',
        model: 'payroll.slip',
        measure: 'sum:net',
        groupBy: 'dateFrom:month',
        chart: 'bar',
        w: 6,
      },
      {
        id: 'by_person',
        title: 'Gross by person',
        kind: 'pivot',
        model: 'payroll.slip',
        measure: 'sum:gross',
        groupBy: 'employee',
        w: 6,
      },
    ],
  },
  actions: {
    'payroll.action_runs': action(PayrollRun, { label: 'Runs', views: ['list', 'form'] }),
    // One run per pay group by its calendar, at once (RFC 0039).
    'payroll.action_draft': {
      type: 'client',
      page: 'payroll.DraftRuns',
      label: 'Draft the period’s runs',
    },
    'payroll.action_slips': action(PayrollSlip, {
      label: 'Payslips',
      views: ['list', 'form', 'pivot'],
    }),
    'payroll.action_inputs': action(PayrollInput, { label: 'Inputs', views: ['list', 'form'] }),
    'payroll.action_values': action(PayrollEmployeeValue, {
      label: 'Per-person values',
      views: ['list', 'form'],
    }),
    'payroll.action_loans': action(PayrollLoan, { label: 'Loans', views: ['list', 'form'] }),
    'payroll.action_settlements': action(PayrollSettlement, {
      label: 'Final settlements',
      views: ['list', 'form'],
    }),
    'payroll.action_groups': action(PayrollGroup, {
      label: 'Pay groups',
      views: ['list', 'form'],
    }),
    'payroll.action_structures': action(PayrollStructure, {
      label: 'Salary structures',
      views: ['list', 'form'],
    }),
    'payroll.action_rules': action(PayrollRule, { label: 'Salary rules', views: ['list', 'form'] }),
    'payroll.action_parameters': action(PayrollParameter, {
      label: 'Parameters',
      views: ['list', 'form'],
    }),
    'payroll.action_slabs': action(PayrollSlab, { label: 'Slab tables', views: ['list', 'form'] }),
  },
  menus: [
    { id: 'payroll.root', label: 'Payroll', app: 'payroll' },
    {
      id: 'payroll.runs',
      parent: 'payroll.root',
      label: 'Runs',
      action: 'payroll.action_runs',
      sequence: 1,
    },
    {
      id: 'payroll.draft',
      parent: 'payroll.root',
      label: 'Draft the period’s runs',
      action: 'payroll.action_draft',
      sequence: 1,
      visibleTo: ['payroll.officer'],
    },
    {
      id: 'payroll.slips',
      parent: 'payroll.root',
      label: 'Payslips',
      action: 'payroll.action_slips',
      sequence: 2,
    },
    {
      id: 'payroll.inputs',
      parent: 'payroll.root',
      label: 'Inputs',
      action: 'payroll.action_inputs',
      sequence: 3,
      visibleTo: ['payroll.officer'],
    },
    {
      id: 'payroll.loans',
      parent: 'payroll.root',
      label: 'Loans',
      action: 'payroll.action_loans',
      sequence: 4,
    },
    {
      id: 'payroll.settlements',
      parent: 'payroll.root',
      label: 'Final settlements',
      action: 'payroll.action_settlements',
      sequence: 4.5,
    },
    {
      id: 'payroll.values',
      parent: 'payroll.root',
      label: 'Per-person values',
      action: 'payroll.action_values',
      sequence: 5,
      visibleTo: ['payroll.officer'],
    },
    {
      id: 'payroll.configuration',
      parent: 'payroll.root',
      label: 'Configuration',
      sequence: 9,
      visibleTo: ['payroll.officer'],
    },
    {
      id: 'payroll.groups',
      parent: 'payroll.configuration',
      label: 'Pay groups',
      action: 'payroll.action_groups',
      sequence: 0,
    },
    {
      id: 'payroll.structures',
      parent: 'payroll.configuration',
      label: 'Salary structures',
      action: 'payroll.action_structures',
      sequence: 1,
    },
    {
      id: 'payroll.rules',
      parent: 'payroll.configuration',
      label: 'Salary rules',
      action: 'payroll.action_rules',
      sequence: 2,
    },
    {
      id: 'payroll.parameters',
      parent: 'payroll.configuration',
      label: 'Parameters',
      action: 'payroll.action_parameters',
      sequence: 3,
    },
    {
      id: 'payroll.slabs',
      parent: 'payroll.configuration',
      label: 'Slab tables',
      action: 'payroll.action_slabs',
      sequence: 4,
    },
  ],
  views: {
    'payroll.run.list': list(PayrollRun, {
      columns: [
        'name',
        'title',
        'kind',
        'payGroup',
        'dateFrom',
        'dateTo',
        'slipCount',
        'gross',
        'net',
        'state',
      ],
      defaultOrder: ['dateFrom desc'],
    }),
    'payroll.run.form': form(PayrollRun, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('compute', { primary: true, label: 'Compute payslips' }),
          k.button('approve', {
            primary: true,
            label: 'Approve',
            confirm: 'Approve and lock this run?',
          }),
          k.button('pay', { label: 'Mark as paid' }),
          k.button('redraft', { label: 'Back to draft' }),
          k.button('cancel', { label: 'Cancel' }),
        ],
      },
      readonlyWhen: { state: { in: ['approved', 'paid', 'cancelled'] } },
      sheet: [
        k.group(
          'main',
          [
            'name',
            'title',
            'kind',
            'correctionOf',
            'payGroup',
            'dateFrom',
            'dateTo',
            'festival',
            'paymentDate',
          ],
          {
            description:
              'Compute the payslips, read their warnings, then approve: an approved run is locked.',
          },
        ),
        // The payslips are not listed in the form (RFC 0039 §2): a run may have thirty thousand. The tiles open
        // them as a list that pages, searches and filters — all of them, or those with a warning.
        k.stats('related', [
          stat({
            id: 'run_payslips',
            label: 'Payslips',
            model: 'payroll.slip',
            where: { run: { $record: 'id' } },
            action: 'payroll.action_slips',
          }),
          stat({
            id: 'run_warnings',
            label: 'With a warning',
            model: 'payroll.slip',
            where: { run: { $record: 'id' }, warnings: { ne: null } },
            action: 'payroll.action_slips',
          }),
        ]),
        k.group('totals', ['slipCount', 'gross', 'net'], { label: 'Totals' }),
        // A large run is computed in the background: how far it is, and what stopped it if a formula failed.
        k.group('progress', ['toCompute', 'computedCount', 'computeError'], {
          label: 'Computation',
          description:
            'A run of more than 200 people is computed in the background, 500 at a time: it can be approved once everybody is computed.',
        }),
      ],
      chatter: true,
    })),
    'payroll.slip.list': list(PayrollSlip, {
      columns: [
        'name',
        'employee',
        'dateFrom',
        { field: 'gross', sum: true },
        { field: 'deductions', sum: true },
        { field: 'net', sum: true },
        'difference',
        'warnings',
        'run',
      ],
      defaultOrder: ['dateFrom desc'],
      decorations: { warning: { warnings: { ne: null } } },
    }),
    'payroll.slip.pivot': pivot(PayrollSlip, {
      rows: ['employee'],
      cols: ['dateFrom:month'],
      measures: [{ sum: 'net' }],
    }),
    'payroll.slip.form': form(PayrollSlip, (k) => ({
      header: { buttons: [] },
      readonlyWhen: {},
      sheet: [
        k.group('main', ['employee', 'run', 'contract', 'structure', 'dateFrom', 'dateTo']),
        k.lines('lines', [
          { field: 'code', id: 'line_code' },
          { field: 'name', id: 'line_name' },
          'category',
          'amount',
          'explanation',
        ]),
        k.group(
          'totals',
          ['gross', 'deductions', 'contributions', 'net', 'previousNet', 'difference'],
          {
            label: 'Totals',
          },
        ),
        k.group('check', ['warnings'], { label: 'To check' }),
      ],
    })),
    'payroll.input.list': list(PayrollInput, {
      columns: ['date', 'employee', 'code', 'amount', 'note'],
      inlineEdit: ['code', 'amount', 'note'],
    }),
    'payroll.employee.value.list': list(PayrollEmployeeValue, {
      columns: ['employee', 'code', 'value', 'dateFrom', 'dateTo', 'note'],
      inlineEdit: ['value', 'dateTo', 'note'],
    }),
    'payroll.employee.value.form': form(PayrollEmployeeValue, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['employee', 'code', 'value', 'dateFrom', 'dateTo', 'note'])],
    })),
    'payroll.input.form': form(PayrollInput, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['employee', 'date', 'code', 'amount', 'note'])],
    })),
    'payroll.loan.list': list(PayrollLoan, {
      columns: ['name', 'employee', 'amount', 'installment', 'dateStart', 'remaining', 'state'],
    }),
    'payroll.loan.form': form(PayrollLoan, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('start', { primary: true, label: 'Start deductions' }),
          k.button('cancel', { label: 'Cancel' }),
        ],
      },
      sheet: [
        k.group('main', ['name', 'employee', 'amount', 'installment', 'dateStart']),
        k.group('progress', ['repaid', 'remaining'], { label: 'Repayment' }),
        k.lines('repayments', ['date', { field: 'amount', id: 'repayment_amount' }, 'slip'], {
          readonlyWhen: {},
        }),
      ],
      chatter: true,
    })),
    'payroll.settlement.list': list(PayrollSettlement, {
      columns: [
        'name',
        'employee',
        'lastDay',
        'reason',
        { field: 'gross', sum: true },
        { field: 'deductions', sum: true },
        { field: 'net', sum: true },
        { field: 'state', widget: 'badge' },
      ],
      defaultOrder: ['lastDay desc'],
      decorations: {
        success: { state: 'approved' },
        warning: { warnings: { ne: null }, state: { in: ['draft', 'computed'] } },
        neutral: { state: 'cancelled' },
      },
    }),
    'payroll.settlement.form': form(PayrollSettlement, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('compute', { primary: true, label: 'Compute' }),
          k.button('approve', {
            primary: true,
            label: 'Approve',
            confirm:
              'Approve the settlement? Its payroll run is made and booked, the loans are repaid and the contract ends on the last day.',
          }),
          k.button('redraft', { label: 'Back to draft' }),
          k.button('cancel', { label: 'Cancel' }),
        ],
      },
      readonlyWhen: { state: { in: ['approved', 'cancelled'] } },
      sheet: [
        k.group('main', ['name', 'employee', 'lastDay', 'reason'], {
          description:
            'Compute works out what the person is owed and owes up to the last day; add lines by hand for anything else, then compute again.',
        }),
        k.group('notice', ['noticeDays', 'noticeServed'], {
          label: 'Notice',
          description:
            'The days not given are paid to the person when the company ends the contract, and taken from them when they resign.',
        }),
        k.lines('lines', [
          { field: 'name', id: 'line_name' },
          'category',
          'amount',
          'quantity',
          'explanation',
          'manual',
        ]),
        k.group('totals', ['unpaidFrom', 'gross', 'deductions', 'net'], { label: 'Totals' }),
        k.group('check', ['warnings'], { label: 'To check' }),
        k.group('after', ['contract', 'run', 'note'], {
          label: 'Once approved',
          description: 'The settlement is paid from its payroll run, like any run.',
        }),
      ],
      chatter: true,
    })),
    'payroll.group.list': list(PayrollGroup, {
      columns: ['name', 'code', 'frequency', 'payDelay'],
    }),
    'payroll.group.form': form(PayrollGroup, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'code', 'note'], {
          description:
            'The people paid together. Name the group on their contracts; a run of the group pays them.',
        }),
        k.group('calendar', ['frequency', 'payDelay', 'payDayOff', 'autoDraft'], {
          label: 'Calendar',
          description:
            'How often the group is paid and how long after its period ends. Payroll › Draft the period’s runs makes each group’s run by it; a weekly or half-month group’s structure pays by the days or hours worked.',
        }),
      ],
    })),
    'payroll.structure.list': list(PayrollStructure, { columns: ['name'] }),
    'payroll.structure.form': form(PayrollStructure, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'note']),
        k.group('settlement', ['settleSalary', 'settleGratuity', 'settleNotice'], {
          label: 'Final settlement',
          columns: 1,
          description:
            'What a person who leaves is valued by, in the payroll language. The formulas may read WAGE, UNPAID_DAYS, WORKED_DAYS, WORKED_HOURS, SERVICE_MONTHS, SERVICE_YEARS, NOTICE_DAYS, NOTICE_SERVED, NOTICE_SHORT, PAID_BY_DAY and PAID_BY_HOUR.',
        }),
        k.lines('rules', [
          'sequence',
          'code',
          { field: 'name', id: 'rule_name' },
          'category',
          'formula',
          'condition',
          'appearsOnSlip',
        ]),
      ],
    })),
    'payroll.rule.list': list(PayrollRule, {
      columns: [
        'structure',
        'sequence',
        'code',
        'name',
        'category',
        'formula',
        'dateFrom',
        'dateTo',
      ],
    }),
    'payroll.rule.form': form(PayrollRule, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['structure', 'sequence', 'code', 'name', 'category', 'appearsOnSlip']),
        (() => {
          const calculation = k.group('calculation', ['formula', 'condition'], {
            label: 'Formula',
            // The one list (`variables.ts`), held to what the engine sets by a test.
            description: VARIABLES_HELP,
          });
          // Beside it, the names searched and copied, with this company's codes (RFC 0039).
          return {
            ...calculation,
            children: [
              ...calculation.children,
              { kind: 'component' as const, id: 'rule_variables', component: 'payroll.Variables' },
            ],
          };
        })(),
        k.group('validity', ['dateFrom', 'dateTo', 'note'], { label: 'In force' }),
      ],
    })),
    'payroll.parameter.list': list(PayrollParameter, {
      columns: ['code', 'name', 'value', 'dateFrom', 'dateTo'],
    }),
    'payroll.parameter.form': form(PayrollParameter, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['code', 'name', 'value', 'dateFrom', 'dateTo', 'note'])],
    })),
    'payroll.slab.list': list(PayrollSlab, { columns: ['code', 'name', 'dateFrom', 'dateTo'] }),
    'payroll.slab.form': form(PayrollSlab, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['code', 'name', 'dateFrom', 'dateTo', 'note']),
        k.lines('bands', ['sequence', 'upTo', 'rate']),
      ],
    })),
  },
  viewExtensions: [
    {
      view: 'hr.employee.form',
      operations: [
        {
          insertAfter: 'contact',
          nodes: [
            {
              kind: 'group',
              id: 'pay',
              label: 'Pay',
              children: [
                field({ field: 'payMethod', id: 'employee_pay_method' }),
                field({ field: 'bankName', id: 'employee_bank' }),
                field({ field: 'bankBranch', id: 'employee_branch' }),
                field({ field: 'bankAccount', id: 'employee_account' }),
                field({ field: 'routingNumber', id: 'employee_routing' }),
                field({ field: 'walletProvider', id: 'employee_wallet' }),
                field({ field: 'walletNumber', id: 'employee_wallet_number' }),
              ],
            },
          ],
        },
        {
          append: 'related',
          nodes: [
            stat({
              id: 'employee_payslips',
              label: 'Payslips',
              model: 'payroll.slip',
              where: { employee: { $record: 'id' } },
              action: 'payroll.action_slips',
            }),
          ],
        },
      ],
    },
    {
      view: 'hr.contract.form',
      operations: [
        {
          append: 'main',
          nodes: [
            field({ field: 'structure', id: 'contract_structure' }),
            field({ field: 'payGroup', id: 'contract_pay_group' }),
          ],
        },
      ],
    },
  ],
  search: {
    'payroll.run': search(PayrollRun, {
      fields: ['name', 'title'],
      filters: {
        to_approve: { label: 'To approve', domain: { state: 'computed' }, group: 'state' },
        corrections: { label: 'Corrections', domain: { kind: 'correction' }, group: 'kind' },
      },
      groupBy: ['state', 'payGroup', 'dateFrom:year'],
    }),
    'payroll.group': search(PayrollGroup, { fields: ['name', 'code'] }),
    'payroll.slip': search(PayrollSlip, {
      fields: ['employee.name', 'name'],
      filters: {
        mine: { label: 'Mine', domain: { 'employee.user': { $env: 'uid' } }, group: 'who' },
        warnings: { label: 'With warnings', domain: { warnings: { ne: null } }, group: 'check' },
      },
      groupBy: ['employee', 'run', 'dateFrom:month'],
    }),
    'payroll.employee.value': search(PayrollEmployeeValue, {
      fields: ['employee.name', 'code'],
      groupBy: ['code', 'employee'],
    }),
    'payroll.input': search(PayrollInput, {
      fields: ['employee.name', 'code', 'note'],
      groupBy: ['code', 'employee', 'date:month'],
    }),
    'payroll.settlement': search(PayrollSettlement, {
      fields: ['name', 'employee.name'],
      filters: {
        to_approve: { label: 'To approve', domain: { state: 'computed' }, group: 'state' },
        approved: { label: 'Approved', domain: { state: 'approved' }, group: 'state' },
      },
      groupBy: ['reason', 'state', 'lastDay:month'],
    }),
    'payroll.loan': search(PayrollLoan, {
      fields: ['name', 'employee.name'],
      filters: { running: { label: 'Being repaid', domain: { state: 'running' }, group: 'state' } },
      groupBy: ['employee', 'state'],
    }),
    'payroll.structure': search(PayrollStructure, { fields: ['name'] }),
    'payroll.rule': search(PayrollRule, {
      fields: ['code', 'name', 'formula'],
      groupBy: ['structure', 'category'],
    }),
    'payroll.parameter': search(PayrollParameter, { fields: ['code', 'name'] }),
    'payroll.slab': search(PayrollSlab, { fields: ['code', 'name'] }),
  },
});

/** The line model, for those who extend payslips. */
export const PAYSLIP_LINE = PayrollSlipLine;
