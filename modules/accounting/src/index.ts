/**
 * @packageDocumentation
 * `@kosh/accounting` (RFC 0009): the Accounting app. The ledger core (step 1): chart of accounts (generic and
 * Bangladesh templates), journals, fiscal years and lock dates, currency rates, and journal entries posted in exact
 * money, numbered gaplessly per journal type, immutable once posted and corrected by reversal. The documents
 * (step 2): customer invoices, vendor bills and credit notes with product lines, taxes posting to their accounts,
 * payment terms and due dates, a PDF, and amount-based approvals of bills. Payments and reconciliation (step 3):
 * payments through cash and bank journals that settle documents, partial matches with residuals, exchange
 * differences, manual reconciliation and unreconciliation. The reports, year closing and the screens (step 4):
 * trial balance, ledgers, P&L, balance sheet and VAT as pivots over the journal items, aged balances, closing
 * and reopening a fiscal year, and the settings, reconciliation, aging and register-payment screens
 * (`@kosh/accounting/web`).
 */
import { contacts } from '@kosh/contacts';
import { mailerFromEnv } from '@kosh/mail';
import { messaging } from '@kosh/messaging';
import { defineModule } from '@kosh/modules-sdk';
import { messengerFromEnv } from '@kosh/notify';
import { permissions } from '@kosh/permissions';
import { product } from '@kosh/product';
import { reporting } from '@kosh/reporting';
import { HttpProblem, isSuperuser, type ModuleContext, problemOf } from '@kosh/server';
import { action, field, form, hierarchy, list, pivot, search, stat } from '@kosh/views';
import { worktime } from '@kosh/worktime';
import type { Env } from './.kosh/bindings.js';
import {
  ChartInstalledError,
  type ChartTemplate,
  chartsOf,
  installChart,
  installedChart,
  installImmutability,
  installLocalization,
  localizationsOf,
} from './chart.js';
import {
  agingReport,
  closeFiscalYear,
  readSettings,
  reopenFiscalYear,
  updateSettings,
} from './closing.js';

export {
  loadOpening,
  OPENING_SHEETS,
  type OpeningCheck,
  type OpeningData,
  type OpeningError,
  type OpeningOptions,
  type OpeningReport,
  OpeningUndoError,
  type OpeningUndone,
  type OpeningVerification,
  openingReportText,
  openingTemplate,
  readOpeningWorkbook,
  type UndoTools,
  undoOpening,
  verifyOpening,
} from './opening.js';

import { accountingDataChecks } from './data-checks.js';
import { accountingDemo } from './demo.js';
import { AccountFiscalPosition, previewMove } from './fiscal.js';
import {
  AccountFollowupLevel,
  AccountFollowupSent,
  configureFollowups,
  followUp,
  followupRows,
  installFollowupLevels,
  pauseFollowup,
  runFollowups,
} from './followups.js';
import {
  AccountAccount,
  AccountAnalytic,
  AccountFiscalYear,
  AccountJournal,
  AccountMove,
  AccountMoveLine,
  AccountOpening,
  AccountPayment,
  AccountPaymentTerm,
  AccountWithholding,
  accountingShutro,
  REVERSED_KIND,
  ResBankAccount,
  ResCurrencyRate,
} from './module.js';
import {
  loadOpening,
  OpeningUndoError,
  openingTemplate,
  postedAfterOpening,
  readOpeningWorkbook,
  type UndoTools,
  undoOpening,
  verifyOpening,
} from './opening.js';
import {
  openLines,
  proposeWithholdings,
  reconcile,
  registerPayment,
  unreconcile,
} from './payments.js';
import {
  AccountBankStatement,
  AccountReconcileRule,
  applyRules,
  type CsvMapping,
  dryRunRule,
  importStatement,
  matchLine,
  parseCamt,
  parseCsv,
  parseOfx,
  proposalsFor,
  pullFeed,
  undoLine,
  writeOffLine,
} from './statements.js';

export {
  type AccountSpec,
  CHARTS,
  type Chart,
  type ChartInstalled,
  ChartInstalledError,
  type ChartTemplate,
  COMMON_ACCOUNTS,
  chartsOf,
  DEFAULT_ACCOUNTS,
  type Defaults,
  installChart,
  installedChart,
  installImmutability,
  installLocalization,
  type LocalizationInstalled,
  localizationsOf,
} from './chart.js';
export {
  type AgingRow,
  agingReport,
  type Closed,
  closeFiscalYear,
  readSettings,
  reopenFiscalYear,
  type Settings,
  updateSettings,
} from './closing.js';
export {
  configureFollowups,
  followUp,
  followupRows,
  type Overdue,
  overdueCustomers,
  pauseFollowup,
  runFollowups,
  salesStopped,
} from './followups.js';
export {
  ACCOUNT_TYPES,
  AccountAccount,
  AccountAnalytic,
  AccountFiscalYear,
  AccountFullReconcile,
  AccountJournal,
  AccountMove,
  AccountMoveLine,
  AccountOpening,
  AccountPartialReconcile,
  AccountPayment,
  AccountPaymentTerm,
  AccountPaymentTermLine,
  AccountPaymentWithholding,
  AccountTaxComponent,
  type AccountType,
  AccountWithholding,
  accountingShutro,
  addDays,
  CompanyAccounting,
  fiscalYearOf,
  isRefund,
  JOURNAL_TYPES,
  type JournalType,
  MOVE_KINDS,
  type MoveKind,
  NUMBER_FIELD,
  owedToUs,
  PartnerWithholdings,
  REVERSED_KIND,
  ResBankAccount,
  ResCurrencyRate,
  type SupplyScope,
  supplyScope,
  TaxAccounts,
} from './module.js';
export {
  openLines,
  proposeWithholdings,
  type ReconcileResult,
  type RegisterInput,
  reconcile,
  registerPayment,
  unreconcile,
  type WithholdingProposal,
} from './payments.js';
export {
  AccountReconcileRule,
  applyRules,
  type BankFeed,
  bankFeed,
  type CsvMapping,
  dryRunRule,
  importStatement,
  matchLine,
  type Proposal,
  parseCamt,
  parseCsv,
  parseOfx,
  proposalsFor,
  pullFeed,
  registerBankFeed,
  type StatementRow,
  testBankFeed,
  undoLine,
  writeOffLine,
} from './statements.js';

export interface Reversed {
  readonly id: number;
  readonly name: string;
  readonly state: string;
}

/**
 * Reverses a posted entry: a new entry in the same journal with every line negated, linked both ways, posted when
 * asked. The original is never touched beyond its `reversedBy` link.
 */
export async function reverseMove(
  env: Env,
  id: number,
  options: { readonly date?: string | undefined; readonly post?: boolean | undefined } = {},
): Promise<Reversed> {
  const moves = env.model('account.move');
  const [m] = await moves.browse([id]).load({
    lines: { account: true, partner: true, product: true, taxes: true },
    journal: true,
    partner: true,
    currency: true,
    reversedBy: true,
  });
  if (m === undefined)
    throw new HttpProblem(404, 'missing-record', 'Not found', `There is no entry ${id}.`);
  if (m.state !== 'posted')
    throw new HttpProblem(409, 'not-posted', 'Not posted', 'Only a posted entry is reversed.');
  if (m.reversedBy !== null)
    throw new HttpProblem(
      409,
      'already-reversed',
      'Already reversed',
      `Entry ${m.name} is reversed by ${m.reversedBy.name}.`,
    );
  const created = await moves.create([
    {
      journal: m.journal.id,
      date: options.date ?? env.today(),
      kind: REVERSED_KIND[m.kind],
      partner: m.partner?.id ?? null,
      currency: m.currency.id,
      rate: m.rate,
      ref: `Reversal of ${m.name}`,
      reversalOf: m.id,
      company: m.company.id,
      ...(m.kind === 'entry'
        ? {}
        : { invoiceOrigin: m.name, paymentTerm: m.paymentTerm?.id ?? null }),
      lines: {
        // An entry: every line negated. A document: its product lines as they were (the reversed kind flips the
        // sides, and posting generates the tax and counterpart lines again).
        create:
          m.kind === 'entry'
            ? m.lines.map((l) => ({
                account: l.account?.id ?? null,
                partner: l.partner?.id ?? null,
                // The cost centre goes with the line: what is reversed leaves its cost centre too.
                analytic: l.analytic?.id ?? null,
                name: l.name,
                debit: l.credit.amount,
                credit: l.debit.amount,
                amountCurrency:
                  l.amountCurrency === null ? null : l.amountCurrency.amount.negated(),
                dateMaturity: l.dateMaturity,
              }))
            : m.lines
                .filter((l) => l.lineKind === 'product')
                .map((l) => ({
                  lineKind: 'product' as const,
                  account: l.account?.id ?? null,
                  partner: l.partner?.id ?? null,
                  analytic: l.analytic?.id ?? null,
                  name: l.name,
                  product: l.product?.id ?? null,
                  quantity: l.quantity,
                  priceUnit: l.priceUnit,
                  discount: l.discount,
                  taxes: { set: [...l.taxes].map((t) => t.id) },
                  debit: '0',
                  credit: '0',
                })),
      },
    },
  ]);
  const reversalId = created.ids[0] as (typeof created.ids)[number];
  await moves.browse([m.id]).write({ reversedBy: reversalId });
  if (options.post === true) await created.post();
  const [reversal] = await created.load({});
  return {
    id: reversalId,
    name: reversal?.name ?? '/',
    state: reversal?.state ?? 'draft',
  };
}

export const accounting: ReturnType<typeof defineModule> = defineModule({
  shutro: accountingShutro,
  kosh: '^0.1.0',
  // What must always hold in the books (RFC 0036 §2.3; shutro-erp check data).
  dataChecks: accountingDataChecks,
  // Exceptions to the module standard (RFC 0023), each with its reason.
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'account.opening',
        reason:
          'Made by loading an opening workbook (Start from your figures), by the system only; never imported.',
      },
      {
        rule: 'M3',
        model: 'account.opening',
        reason:
          'A record of what was loaded and proved: kept as loaded or undone, never archived out of sight.',
      },
      {
        rule: 'I1',
        model: 'account.bank.statement',
        reason:
          'Imported by its own CSV / OFX / CAMT import (Accounting › Reconcile bank), or pulled from a feed.',
      },
      {
        rule: 'I1',
        model: 'account.fiscal.position',
        reason: 'A few per company, set up on screen with their mappings.',
      },
      {
        rule: 'I1',
        model: 'account.fiscal.position.tax',
        reason: 'Lines of a fiscal position, edited on its form.',
      },
      {
        rule: 'I1',
        model: 'account.fiscal.position.account',
        reason: 'Lines of a fiscal position, edited on its form.',
      },
      {
        rule: 'I1',
        model: 'account.followup.level',
        reason: 'Three per company to start with, set up on screen.',
      },
      {
        rule: 'I1',
        model: 'account.followup',
        reason: 'Kept by the follow-up run and the Follow-ups screen, never imported.',
      },
      {
        rule: 'I1',
        model: 'account.followup.sent',
        reason: 'A log written when a reminder is sent.',
      },
      {
        rule: 'I1',
        model: 'account.reconcile.rule',
        reason: 'A handful per company, set up on screen with its dry run.',
      },
      {
        rule: 'I1',
        model: 'account.full.reconcile',
        reason: 'Made by reconciling, never imported.',
      },
      {
        rule: 'M3',
        model: 'account.full.reconcile',
        reason: 'Made by reconciling; undone by unreconciling, never archived.',
      },
      {
        rule: 'V1',
        model: 'account.partial.reconcile',
        reason: 'Reconciliation records, seen from the lines they match.',
      },
      {
        rule: 'V1',
        model: 'account.full.reconcile',
        reason: 'Reconciliation records, seen from the lines they match.',
      },
    ],
  },
  depends: [contacts, product, messaging, permissions, reporting, worktime],
  app: {
    code: 'accounting',
    label: 'Accounting',
    icon: 'accounting',
    sequence: 30,
    category: 'Finance',
    summary: 'Invoices, bills, journals and entries posted in exact money',
  },
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    invoicing: { label: 'Invoicing (invoices and their payments)', groups: ['account.invoicing'] },
    user: {
      label: 'Accountant (entries, reports)',
      groups: ['account.user'],
      implies: ['invoicing'],
    },
    manager: {
      label: 'Manager (chart, lock dates, closing)',
      groups: ['account.manager'],
      implies: ['user'],
    },
  },
  // Settings › App settings › Accounting (RFC 0020): per company, changed by accounting managers.
  settings: {
    sections: [
      {
        key: 'periods',
        label: 'Fiscal year and lock dates',
        description: 'When the fiscal year starts, and the dates before which nothing may change.',
        keywords: 'fiscal year lock date period closing tax return',
        scope: 'company',
        editors: ['account.manager'],
        fields: [
          {
            key: 'fiscalYearStart',
            min: 1,
            max: 12,
            help: 'The month it starts: 7 for July–June.',
          },
          { key: 'lockDate', help: 'Nothing is posted, reversed or reconciled on or before it.' },
          {
            key: 'taxLockDate',
            help: 'Tax returns are filed up to it: tax lines cannot change on or before it.',
          },
        ],
      },
    ],
  },
  // The Overview (RFC 0022 step 2): what is owed to us and by us, the month's invoicing, who owes most.
  overview: {
    cards: [
      {
        id: 'receivable',
        title: 'Receivable',
        kind: 'kpi',
        model: 'account.move',
        measure: 'sum:amountResidual',
        filter: {
          kind: { in: ['out_invoice', 'out_debit'] },
          state: 'posted',
          paymentState: { in: ['not_paid', 'partial'] },
        },
        w: 3,
      },
      {
        id: 'payable',
        title: 'Payable',
        kind: 'kpi',
        model: 'account.move',
        measure: 'sum:amountResidual',
        filter: {
          kind: { in: ['in_invoice', 'in_debit'] },
          state: 'posted',
          paymentState: { in: ['not_paid', 'partial'] },
        },
        w: 3,
      },
      {
        id: 'invoiced_month',
        title: 'Invoiced this month',
        kind: 'kpi',
        model: 'account.move',
        measure: 'sum:amountTotal',
        filter: { kind: 'out_invoice', state: 'posted' },
        comparison: { field: 'date', mode: 'previous' },
        w: 3,
      },
      {
        id: 'billed_month',
        title: 'Bills this month',
        kind: 'kpi',
        model: 'account.move',
        measure: 'sum:amountTotal',
        filter: { kind: 'in_invoice', state: 'posted' },
        comparison: { field: 'date', mode: 'previous' },
        w: 3,
      },
      {
        id: 'revenue_by_month',
        title: 'Invoiced by month',
        kind: 'chart',
        model: 'account.move',
        measure: 'sum:amountTotal',
        groupBy: 'date:month',
        filter: { kind: 'out_invoice', state: 'posted' },
        chart: 'bar',
        w: 6,
      },
      {
        id: 'top_debtors',
        title: 'Who owes most',
        kind: 'pivot',
        model: 'account.move',
        measure: 'sum:amountResidual',
        groupBy: 'partner',
        filter: {
          kind: { in: ['out_invoice', 'out_debit'] },
          state: 'posted',
          paymentState: { in: ['not_paid', 'partial'] },
        },
        w: 6,
      },
      {
        id: 'payments_month',
        title: 'Payments this month',
        kind: 'kpi',
        model: 'account.payment',
        measure: 'sum:amount',
        comparison: { field: 'date', mode: 'previous' },
        w: 3,
      },
      {
        id: 'drafts',
        title: 'Draft invoices and bills',
        kind: 'kpi',
        model: 'account.move',
        measure: 'count',
        filter: { kind: { ne: 'entry' }, state: 'draft' },
        w: 3,
      },
      {
        id: 'to_approve',
        title: 'Waiting approval',
        kind: 'kpi',
        model: 'account.move',
        measure: 'count',
        filter: { state: 'to_approve' },
        w: 3,
      },
      {
        id: 'biggest_open',
        title: 'Biggest open invoices',
        kind: 'list',
        model: 'account.move',
        measure: 'sum:amountResidual',
        filter: {
          kind: { in: ['out_invoice', 'out_debit'] },
          state: 'posted',
          paymentState: { in: ['not_paid', 'partial'] },
        },
        w: 3,
      },
    ],
  },
  actions: {
    'accounting.action_customer_invoices': action(AccountMove, {
      label: 'Customer invoices',
      views: ['list', 'form'],
      viewIds: { list: 'account.move.invoice.list', form: 'account.move.invoice.form' },
      domain: { kind: { in: ['out_invoice', 'out_refund', 'out_debit'] } },
      defaults: { kind: 'out_invoice' },
    }),
    'accounting.action_vendor_bills': action(AccountMove, {
      label: 'Vendor bills',
      views: ['list', 'form'],
      viewIds: { list: 'account.move.invoice.list', form: 'account.move.invoice.form' },
      domain: { kind: { in: ['in_invoice', 'in_refund', 'in_debit'] } },
      defaults: { kind: 'in_invoice' },
    }),
    'accounting.action_moves': action(AccountMove, {
      label: 'Journal entries',
      views: ['list', 'form'],
      viewIds: { list: 'account.move.list', form: 'account.move.form' },
    }),
    'accounting.action_payments': action(AccountPayment, {
      label: 'Payments',
      views: ['list', 'form'],
    }),
    'accounting.action_trial_balance': action(AccountMoveLine, {
      label: 'Trial balance',
      views: ['pivot', 'list'],
      viewIds: { pivot: 'account.move.line.trial_balance' },
      domain: { posted: true },
    }),
    'accounting.action_general_ledger': action(AccountMoveLine, {
      label: 'General ledger',
      views: ['list', 'pivot'],
      viewIds: { pivot: 'account.move.line.trial_balance' },
      domain: { posted: true },
    }),
    'accounting.action_partner_ledger': action(AccountMoveLine, {
      label: 'Partner ledger',
      views: ['pivot', 'list'],
      viewIds: { pivot: 'account.move.line.partner_ledger' },
      domain: { posted: true, accountType: { in: ['asset_receivable', 'liability_payable'] } },
    }),
    'accounting.action_profit_loss': action(AccountMoveLine, {
      label: 'Profit and loss',
      views: ['pivot', 'graph', 'list'],
      viewIds: {
        pivot: 'account.move.line.profit_loss',
        graph: 'account.move.line.profit_loss_graph',
      },
      domain: {
        posted: true,
        accountType: {
          in: ['income', 'income_other', 'expense', 'expense_direct_cost', 'expense_depreciation'],
        },
      },
    }),
    'accounting.action_balance_sheet': action(AccountMoveLine, {
      label: 'Balance sheet',
      views: ['pivot', 'list'],
      viewIds: { pivot: 'account.move.line.balance_sheet' },
      domain: {
        posted: true,
        accountType: {
          in: [
            'asset_receivable',
            'asset_cash',
            'asset_current',
            'asset_prepayments',
            'asset_fixed',
            'asset_non_current',
            'liability_payable',
            'liability_current',
            'liability_non_current',
            'equity',
            'equity_unaffected',
          ],
        },
      },
    }),
    'accounting.action_vat': action(AccountMoveLine, {
      label: 'VAT',
      views: ['pivot', 'list'],
      viewIds: { pivot: 'account.move.line.vat' },
      domain: { posted: true, lineKind: { in: ['product', 'tax'] } },
    }),
    'accounting.action_aging': { type: 'client', page: 'accounting.Aging', label: 'Aged balances' },
    'accounting.action_reconcile': {
      type: 'client',
      page: 'accounting.Reconcile',
      label: 'Reconciliation',
    },
    'accounting.action_bank_reconcile': {
      type: 'client',
      page: 'accounting.BankReconcile',
      label: 'Reconcile bank',
      visibleTo: ['account.reconcile'],
    },
    'accounting.action_followups': {
      type: 'client',
      page: 'accounting.Followups',
      label: 'Follow-ups',
      visibleTo: ['account.user'],
    },
    'accounting.action_fiscal_positions': action(AccountFiscalPosition, {
      label: 'Fiscal positions',
      views: ['list', 'form'],
    }),
    'accounting.action_followup_levels': action(AccountFollowupLevel, {
      label: 'Follow-up levels',
      views: ['list', 'form'],
    }),
    'accounting.action_followup_sent': action(AccountFollowupSent, {
      label: 'Reminders sent',
      views: ['list'],
    }),
    'accounting.action_statements': {
      model: 'account.bank.statement',
      label: 'Bank statements',
      views: ['list', 'form'],
    },
    'accounting.action_settings': {
      type: 'client',
      page: 'accounting.Settings',
      label: 'Settings',
      visibleTo: ['account.manager'],
    },
    'accounting.action_reconcile_rules': action(AccountReconcileRule, {
      label: 'Reconciliation rules',
      views: ['list', 'form'],
    }),
    'accounting.action_payment_terms': action(AccountPaymentTerm, {
      label: 'Payment terms',
      views: ['list', 'form'],
    }),
    'accounting.action_accounts': action(AccountAccount, {
      label: 'Chart of accounts',
      views: ['list', 'form'],
    }),
    'accounting.action_analytics': action(AccountAnalytic, {
      label: 'Cost centres',
      views: ['list', 'form', 'hierarchy'],
    }),
    'accounting.action_by_analytic': action(AccountMoveLine, {
      label: 'By cost centre',
      views: ['pivot', 'list'],
      viewIds: { pivot: 'account.move.line.by_analytic' },
      domain: { posted: true },
    }),
    'accounting.action_journals': action(AccountJournal, {
      label: 'Journals',
      views: ['list', 'form'],
    }),
    'accounting.action_fiscal_years': action(AccountFiscalYear, {
      label: 'Fiscal years',
      views: ['list', 'form'],
    }),
    'accounting.action_opening': {
      type: 'client',
      page: 'accounting.Opening',
      label: 'Start from your figures',
      visibleTo: ['base.admin'],
    },
    'accounting.action_openings': action(AccountOpening, {
      label: 'Opening balances',
      views: ['list', 'form'],
    }),
    'accounting.action_withholdings': action(AccountWithholding, {
      label: 'Withholdings',
      views: ['list', 'form'],
    }),
    'accounting.action_banks': action(ResBankAccount, {
      label: 'Bank accounts',
      views: ['list', 'form'],
    }),
    'accounting.action_rates': action(ResCurrencyRate, {
      label: 'Currency rates',
      views: ['list', 'form'],
    }),
  },
  menus: [
    { id: 'accounting.root', label: 'Accounting', app: 'accounting' },
    {
      id: 'accounting.customer_invoices',
      parent: 'accounting.root',
      label: 'Customer invoices',
      action: 'accounting.action_customer_invoices',
      sequence: 1,
    },
    {
      id: 'accounting.vendor_bills',
      parent: 'accounting.root',
      label: 'Vendor bills',
      action: 'accounting.action_vendor_bills',
      sequence: 2,
    },
    {
      id: 'accounting.payments',
      parent: 'accounting.root',
      label: 'Payments',
      action: 'accounting.action_payments',
      sequence: 3,
    },
    {
      id: 'accounting.moves',
      parent: 'accounting.root',
      label: 'Journal entries',
      action: 'accounting.action_moves',
      sequence: 4,
    },
    {
      id: 'accounting.reconcile',
      parent: 'accounting.root',
      label: 'Reconciliation',
      action: 'accounting.action_reconcile',
      sequence: 5,
    },
    {
      id: 'accounting.bank_reconcile',
      parent: 'accounting.root',
      label: 'Reconcile bank',
      action: 'accounting.action_bank_reconcile',
      sequence: 4.5,
      visibleTo: ['account.reconcile'],
    },
    {
      id: 'accounting.followups',
      parent: 'accounting.root',
      label: 'Follow-ups',
      action: 'accounting.action_followups',
      sequence: 4.7,
      visibleTo: ['account.user'],
    },
    {
      id: 'accounting.fiscal_positions',
      parent: 'accounting.configuration',
      label: 'Fiscal positions',
      action: 'accounting.action_fiscal_positions',
      sequence: 8,
    },
    {
      id: 'accounting.followup_levels',
      parent: 'accounting.configuration',
      label: 'Follow-up levels',
      action: 'accounting.action_followup_levels',
      sequence: 7,
    },
    {
      id: 'accounting.followup_sent',
      parent: 'accounting.reporting',
      label: 'Reminders sent',
      action: 'accounting.action_followup_sent',
      sequence: 9,
    },
    {
      id: 'accounting.statements',
      parent: 'accounting.root',
      label: 'Bank statements',
      action: 'accounting.action_statements',
      sequence: 4.6,
    },
    { id: 'accounting.reporting', parent: 'accounting.root', label: 'Reporting', sequence: 8 },
    {
      id: 'accounting.trial_balance',
      parent: 'accounting.reporting',
      label: 'Trial balance',
      action: 'accounting.action_trial_balance',
      sequence: 1,
    },
    {
      id: 'accounting.general_ledger',
      parent: 'accounting.reporting',
      label: 'General ledger',
      action: 'accounting.action_general_ledger',
      sequence: 2,
    },
    {
      id: 'accounting.by_analytic',
      parent: 'accounting.reporting',
      label: 'By cost centre',
      action: 'accounting.action_by_analytic',
      sequence: 2.5,
    },
    {
      id: 'accounting.partner_ledger',
      parent: 'accounting.reporting',
      label: 'Partner ledger',
      action: 'accounting.action_partner_ledger',
      sequence: 3,
    },
    {
      id: 'accounting.aging',
      parent: 'accounting.reporting',
      label: 'Aged balances',
      action: 'accounting.action_aging',
      sequence: 4,
    },
    {
      id: 'accounting.profit_loss',
      parent: 'accounting.reporting',
      label: 'Profit and loss',
      action: 'accounting.action_profit_loss',
      sequence: 5,
    },
    {
      id: 'accounting.balance_sheet',
      parent: 'accounting.reporting',
      label: 'Balance sheet',
      action: 'accounting.action_balance_sheet',
      sequence: 6,
    },
    {
      id: 'accounting.vat',
      parent: 'accounting.reporting',
      label: 'VAT',
      action: 'accounting.action_vat',
      sequence: 7,
    },
    {
      id: 'accounting.settings',
      parent: 'accounting.configuration',
      label: 'Settings',
      action: 'accounting.action_settings',
      sequence: 0,
    },
    {
      id: 'accounting.configuration',
      parent: 'accounting.root',
      label: 'Configuration',
      sequence: 9,
    },
    {
      id: 'accounting.accounts',
      parent: 'accounting.configuration',
      label: 'Chart of accounts',
      action: 'accounting.action_accounts',
      sequence: 1,
    },
    {
      id: 'accounting.analytics',
      parent: 'accounting.configuration',
      label: 'Cost centres',
      action: 'accounting.action_analytics',
      sequence: 2,
    },
    {
      id: 'accounting.journals',
      parent: 'accounting.configuration',
      label: 'Journals',
      action: 'accounting.action_journals',
      sequence: 2,
    },
    {
      id: 'accounting.fiscal_years',
      parent: 'accounting.configuration',
      label: 'Fiscal years',
      action: 'accounting.action_fiscal_years',
      sequence: 3,
    },
    {
      id: 'accounting.opening',
      parent: 'accounting.configuration',
      label: 'Start from your figures',
      action: 'accounting.action_opening',
      sequence: 0.5,
      // Administrators: the load and the undo are theirs (the server refuses anyone else).
      visibleTo: ['base.admin'],
    },
    {
      id: 'accounting.withholdings',
      parent: 'accounting.configuration',
      label: 'Withholdings',
      action: 'accounting.action_withholdings',
      sequence: 2.5,
    },
    {
      id: 'accounting.banks',
      parent: 'accounting.configuration',
      label: 'Bank accounts',
      action: 'accounting.action_banks',
      sequence: 3.5,
    },
    {
      id: 'accounting.rates',
      parent: 'accounting.configuration',
      label: 'Currency rates',
      action: 'accounting.action_rates',
      sequence: 4,
    },
    {
      id: 'accounting.payment_terms',
      parent: 'accounting.configuration',
      label: 'Payment terms',
      action: 'accounting.action_payment_terms',
      sequence: 5,
    },
    {
      id: 'accounting.reconcile_rules',
      parent: 'accounting.configuration',
      label: 'Reconciliation rules',
      action: 'accounting.action_reconcile_rules',
      sequence: 6,
    },
  ],
  // What webhooks may subscribe to besides record changes (RFC 0017 §5.3).
  events: [
    {
      topic: 'account.bank.statement.closed',
      model: 'account.bank.statement',
      label: 'Bank statement closed',
    },
    {
      topic: 'account.fiscal.year.closed',
      model: 'account.fiscal.year',
      label: 'Fiscal year closed',
    },
    { topic: 'account.payment.posted', model: 'account.payment', label: 'Payment posted' },
    { topic: 'account.move.posted', model: 'account.move', label: 'Entry, invoice or bill posted' },
  ],
  importTemplates: [
    {
      key: 'account_withholding',
      model: 'account.withholding',
      label: 'Withholding',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'Direction', field: 'direction' },
        { header: 'Computed on', field: 'base' },
        { header: 'Rate', field: 'rate' },
        { header: 'Applies from (document total)', field: 'threshold' },
        { header: 'Account', field: 'account' },
      ],
    },
    {
      key: 'account_account',
      model: 'account.account',
      label: 'Account',
      columns: [
        { header: 'Code', field: 'code' },
        { header: 'Name', field: 'name' },
        { header: 'Type', field: 'type' },
        { header: 'Allow reconciliation', field: 'reconcile' },
        { header: 'Account currency', field: 'currency' },
        { header: 'Note', field: 'note' },
      ],
    },
    {
      key: 'account_journal',
      model: 'account.journal',
      label: 'Journal',
      columns: [
        { header: 'Code', field: 'code' },
        { header: 'Name', field: 'name' },
        { header: 'Type', field: 'type' },
        { header: 'Default account', field: 'defaultAccount' },
      ],
    },
    {
      key: 'account_fiscal_year',
      model: 'account.fiscal.year',
      label: 'Fiscal year',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'From', field: 'dateFrom' },
        { header: 'To', field: 'dateTo' },
      ],
    },
    {
      key: 'account_payment_term',
      model: 'account.payment.term',
      label: 'Payment term',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'Shown on documents', field: 'note' },
        { header: 'Lines › Days', field: 'lines.days' },
        { header: 'Lines › Percent', field: 'lines.percent' },
      ],
    },
    {
      key: 'account_move',
      model: 'account.move',
      label: 'Journal entry',
      columns: [
        { header: 'Journal', field: 'journal' },
        { header: 'Date', field: 'date' },
        { header: 'Type', field: 'kind' },
        { header: 'Partner', field: 'partner' },
        { header: 'Reference', field: 'ref' },
        { header: 'Currency', field: 'currency' },
        { header: 'Rate', field: 'rate' },
        { header: 'Notes', field: 'narration' },
        { header: 'Due date', field: 'dateDue' },
        { header: 'Payment terms', field: 'paymentTerm' },
        { header: 'Source document', field: 'invoiceOrigin' },
        { header: 'Place of supply', field: 'placeOfSupply' },
        { header: 'Lines › Account', field: 'lines.account' },
        { header: 'Lines › Partner', field: 'lines.partner' },
        { header: 'Lines › Label', field: 'lines.name' },
        { header: 'Lines › Due date', field: 'lines.dateMaturity' },
        { header: 'Lines › Debit', field: 'lines.debit' },
      ],
    },
    {
      key: 'account_payment',
      model: 'account.payment',
      label: 'Payment',
      columns: [
        { header: 'Direction', field: 'kind' },
        { header: 'Partner', field: 'partner' },
        { header: 'Journal', field: 'journal' },
        { header: 'Date', field: 'date' },
        { header: 'Currency', field: 'currency' },
        { header: 'Amount', field: 'amount' },
        { header: 'Memo', field: 'memo' },
        { header: 'Withholdings › Withholding', field: 'withholdings.withholding' },
        { header: 'Withholdings › Base', field: 'withholdings.base' },
        { header: 'Withholdings › Amount', field: 'withholdings.amount' },
      ],
    },
    {
      key: 'cost_centres',
      model: 'account.analytic',
      label: 'Cost centres',
      columns: [
        { header: 'Code', field: 'code' },
        { header: 'Name', field: 'name' },
        { header: 'Part of', field: 'parent' },
      ],
    },
  ],
  approvals: [
    {
      name: 'Vendor bill approvals',
      model: 'account.move',
      onApproved: 'post',
      onRejected: 'reject',
      levels: [
        {
          name: 'Accounting manager',
          condition: { kind: 'in_invoice', amountTotal: { gt: '100000' } },
          approverRole: 'account.manager',
        },
      ],
    },
  ],
  // Which withholdings apply to a contact (VDS, TDS), next to their roles (RFC 0016).
  viewExtensions: [
    // The contact's invoices, what they still owe, and their bills (RFC 0022 §3.1).
    {
      view: 'res.partner.form',
      operations: [
        {
          append: 'related',
          nodes: [
            stat({
              id: 'customer_invoices',
              label: 'Invoices',
              model: AccountMove,
              where: {
                partner: { $record: 'id' },
                kind: { in: ['out_invoice', 'out_refund', 'out_debit'] },
                state: 'posted',
              },
              action: 'accounting.action_customer_invoices',
            }),
            stat({
              id: 'customer_due',
              label: 'Due from them',
              model: AccountMove,
              where: {
                partner: { $record: 'id' },
                kind: { in: ['out_invoice', 'out_debit'] },
                state: 'posted',
                paymentState: { ne: 'paid' },
              },
              measure: { sum: 'amountResidual' },
              action: 'accounting.action_customer_invoices',
              tone: 'warning',
            }),
            stat({
              id: 'vendor_bills',
              label: 'Bills',
              model: AccountMove,
              where: {
                partner: { $record: 'id' },
                kind: { in: ['in_invoice', 'in_refund', 'in_debit'] },
                state: 'posted',
              },
              action: 'accounting.action_vendor_bills',
            }),
          ],
        },
      ],
    },
    // A tax's accounts, reverse charge's payable account, and its components (CGST / SGST / IGST).
    {
      view: 'account.tax.form',
      operations: [
        {
          insertAfter: 'amount',
          nodes: [
            {
              kind: 'group',
              id: 'tax_accounts',
              children: [
                field({ field: 'account', id: 'tax_account' }),
                field({ field: 'refundAccount', id: 'tax_refund_account' }),
                field({ field: 'reverseChargeAccount', id: 'tax_reverse_charge_account' }),
              ],
            },
            {
              kind: 'lines',
              id: 'components',
              field: 'components',
              columns: [
                field({ field: 'name', id: 'component_name' }),
                field({ field: 'code', id: 'component_code' }),
                field({ field: 'share', id: 'component_share' }),
                field({ field: 'scope', id: 'component_scope' }),
                field({ field: 'account', id: 'component_account' }),
                field({ field: 'refundAccount', id: 'component_refund_account' }),
                field({ field: 'reverseChargeAccount', id: 'component_reverse_charge_account' }),
              ],
            },
          ],
        },
      ],
    },
    {
      view: 'res.partner.form',
      operations: [
        {
          append: 'roles',
          nodes: [
            field({ field: 'withholdings', id: 'withholdings' }),
            field({ field: 'sendInvoicesByEmail', id: 'send_invoices_by_email' }),
            field({ field: 'fiscalPosition', id: 'partner_fiscal_position' }),
            field({ field: 'receivableAccount', id: 'partner_receivable_account' }),
            field({ field: 'payableAccount', id: 'partner_payable_account' }),
          ],
        },
      ],
    },
    {
      view: 'product.product.form',
      operations: [
        {
          append: 'sell',
          nodes: [field({ field: 'incomeAccount', id: 'product_income_account' })],
        },
        {
          append: 'buy',
          nodes: [field({ field: 'expenseAccount', id: 'product_expense_account' })],
        },
      ],
    },
    {
      view: 'product.category.form',
      operations: [
        {
          append: 'main',
          nodes: [
            field({ field: 'incomeAccount', id: 'category_income_account' }),
            field({ field: 'expenseAccount', id: 'category_expense_account' }),
          ],
        },
      ],
    },
  ],
  // Invoices and credit notes sent by email with their PDF (RFC 0029 §3.3).
  mailTemplates: [
    {
      key: 'invoice',
      name: 'Invoice',
      model: 'account.move',
      document: 'accounting.invoice',
      subject: '{{company.name}}: {{kind}} {{name}}',
      body: 'Dear {{partner.name}},\n\nPlease find attached {{kind}} {{name}} of {{amountTotal}}, due on {{dateDue}}.\n\nThank you for your business.\n\n{{company.name}}',
      translations: {
        bn_BD: {
          subject: '{{company.name}}: {{kind}} {{name}}',
          body: 'প্রিয় {{partner.name}},\n\n{{amountTotal}}-এর {{kind}} {{name}} সংযুক্ত করা হলো, পরিশোধের তারিখ {{dateDue}}।\n\nআপনার সঙ্গে ব্যবসার জন্য ধন্যবাদ।\n\n{{company.name}}',
        },
      },
    },
  ],
  sendable: [
    {
      model: 'account.move',
      template: 'accounting.invoice',
      partner: 'partner',
      when: { state: 'posted', kind: { in: ['out_invoice', 'out_refund'] } },
      autoSend: { topic: 'account.move.posted', flag: 'sendInvoicesByEmail' },
    },
  ],
  documents: [
    {
      key: 'bank_statement',
      name: 'Bank statement',
      model: 'account.bank.statement',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Bank statement {{name}}', level: 1 },
          {
            kind: 'fields',
            id: 'statement',
            items: [
              { label: 'Journal', bind: 'journal.name' },
              { label: 'Date', bind: 'date' },
              { label: 'Opening balance', bind: 'balanceStart' },
              { label: 'Closing balance', bind: 'balanceEnd' },
              { label: 'Status', bind: 'state' },
            ],
          },
          {
            kind: 'table',
            id: 'lines',
            bind: 'lines',
            columns: [
              { label: 'Date', bind: 'date' },
              { label: 'Label', bind: 'label' },
              { label: 'Reference', bind: 'reference' },
              { label: 'Partner', bind: 'partner.name' },
              { label: 'Amount', bind: 'amount', align: 'end', sum: true },
              { label: 'Status', bind: 'state' },
            ],
          },
        ],
      },
    },
    {
      key: 'opening_certificate',
      name: 'Opening certificate',
      model: 'account.opening',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Opening certificate', level: 1 },
          {
            kind: 'text',
            id: 'what',
            text: 'The figures this company started from in Shutro ERP at {{cutoff}}, loaded from one workbook and proved against the books before they were kept.',
          },
          {
            kind: 'fields',
            id: 'opening',
            items: [
              { label: 'Cut-off date', bind: 'cutoff' },
              { label: 'Status', bind: 'status' },
              { label: 'Loaded by', bind: 'user.name' },
              { label: 'Loaded at', bind: 'loadedAt' },
              { label: 'Opening entry', bind: 'entry.name' },
              { label: 'Lines of the entry', bind: 'entryLines' },
              { label: 'Open documents', bind: 'documents' },
              { label: 'Stock adjustments', bind: 'adjustments' },
            ],
          },
          { kind: 'heading', id: 'proof', text: 'Proof', level: 2 },
          {
            kind: 'table',
            id: 'checks',
            bind: 'lines',
            columns: [
              { label: 'Check', bind: 'name' },
              { label: 'Result', bind: 'result' },
              { label: 'What was found', bind: 'summary' },
            ],
          },
          { kind: 'heading', id: 'seal_title', text: 'Seal', level: 2 },
          {
            kind: 'fields',
            id: 'seal',
            items: [
              { label: 'Workbook (SHA-256)', bind: 'workbookHash' },
              { label: 'Seal (SHA-256)', bind: 'seal' },
              { label: 'Signature', bind: 'signature' },
            ],
          },
          {
            kind: 'text',
            id: 'verify',
            text: 'Verify it with: shutro-erp opening verify [the workbook]. The seal covers the cut-off, the workbook, what was made and every check; the signature is this installation’s.',
          },
        ],
      },
    },
    {
      key: 'fiscal_year',
      name: 'Fiscal year',
      model: 'account.fiscal.year',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Fiscal year {{name}}', level: 1 },
          {
            kind: 'fields',
            id: 'year',
            items: [
              { label: 'From', bind: 'dateFrom' },
              { label: 'To', bind: 'dateTo' },
              { label: 'Status', bind: 'state' },
              { label: 'Locked until', bind: 'lockDate' },
              { label: 'Closing entry', bind: 'closingMove.name' },
              { label: 'Reopened because', bind: 'reopenReason' },
            ],
          },
          { kind: 'signature', id: 'sign', labels: ['Prepared by', 'Approved by'] },
        ],
      },
    },
    {
      key: 'withholding_certificate',
      name: 'Withholding certificate',
      model: 'account.payment',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Certificate of withholding at source', level: 1 },
          {
            kind: 'fields',
            id: 'payment',
            items: [
              { label: 'Payment', bind: 'name' },
              { label: 'Date', bind: 'date' },
              { label: 'Paid to', bind: 'partner.name' },
              { label: 'Amount paid', bind: 'amount' },
              { label: 'Withheld', bind: 'amountWithheld' },
            ],
          },
          {
            kind: 'table',
            id: 'withheld',
            bind: 'withholdings',
            columns: [
              { label: 'Withholding', bind: 'withholding.name' },
              { label: 'Base', bind: 'base', align: 'end' },
              { label: 'Amount', bind: 'amount', align: 'end', sum: true },
            ],
          },
          { kind: 'text', id: 'in_words', text: 'Withheld: {{amountWithheld|words}}' },
        ],
      },
    },
    {
      key: 'invoice',
      name: 'Invoice',
      model: 'account.move',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: '{{kind}} {{name}}', level: 1 },
          {
            kind: 'columns',
            id: 'parties',
            left: [
              {
                kind: 'fields',
                id: 'partner',
                items: [
                  { label: 'Partner', bind: 'partner.name' },
                  { label: 'Reference', bind: 'ref' },
                  { label: 'Source', bind: 'invoiceOrigin' },
                ],
              },
            ],
            right: [
              {
                kind: 'fields',
                id: 'dates',
                items: [
                  { label: 'Date', bind: 'date' },
                  { label: 'Due date', bind: 'dateDue' },
                  { label: 'Payment terms', bind: 'paymentTerm.name' },
                ],
              },
            ],
          },
          {
            kind: 'table',
            id: 'lines',
            bind: 'invoiceLines',
            columns: [
              { label: 'Description', bind: 'name' },
              { label: 'Quantity', bind: 'quantity', align: 'end' },
              { label: 'Unit price', bind: 'priceUnit', align: 'end' },
              { label: 'Discount %', bind: 'discount', align: 'end' },
              { label: 'Tax', bind: 'taxAmount', align: 'end' },
              { label: 'Subtotal', bind: 'subtotal', align: 'end', sum: true },
            ],
          },
          {
            kind: 'fields',
            id: 'totals',
            columns: 3,
            items: [
              { label: 'Untaxed', bind: 'amountUntaxed' },
              { label: 'Taxes', bind: 'amountTax' },
              { label: 'Total', bind: 'amountTotal' },
            ],
          },
          { kind: 'text', id: 'in_words', text: '{{amountTotal|words}}' },
          { kind: 'text', id: 'terms', text: '{{paymentTerm.note}}' },
          { kind: 'text', id: 'payment', text: '{{paymentDetails}}' },
          { kind: 'text', id: 'notes', text: '{{narration}}' },
        ],
      },
    },
  ],
  views: {
    'account.bank.statement.list': list(AccountBankStatement, {
      columns: ['date', 'name', 'journal', 'balanceStart', 'balanceEnd', 'state'],
    }),
    'account.bank.statement.form': form(AccountBankStatement, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('close', { primary: true, label: 'Close' }),
          k.button('reopen', { label: 'Reopen' }),
        ],
      },
      sheet: [
        k.group('main', ['name', 'journal', 'date', 'balanceStart', 'balanceEnd'], {
          description:
            'Match its lines in Accounting › Reconcile bank; it closes once every line is matched and the balances agree.',
        }),
        k.lines(
          'lines' as never,
          [
            { field: 'date', id: 'statement_line_date' },
            { field: 'label', id: 'statement_line_label' },
            { field: 'reference', id: 'statement_line_reference' },
            { field: 'partner', id: 'statement_line_partner' },
            { field: 'amount', id: 'statement_line_amount' },
            { field: 'state', id: 'statement_line_state' },
          ] as never,
        ),
      ],
      chatter: true,
    })),
    'account.fiscal.position.list': list(AccountFiscalPosition, {
      columns: ['sequence', 'name', 'autoApply', 'countries', 'states', 'vatRequired'],
    }),
    'account.fiscal.position.form': form(AccountFiscalPosition, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'sequence', 'company', 'note']),
        k.group('when', ['autoApply', 'countries', 'states', 'vatRequired'], {
          label: 'Applies to',
          description:
            'A document uses the position chosen on it, else its partner’s, else the first that applies by itself.',
        }),
        k.lines(
          'taxes' as never,
          [
            { field: 'taxSrc', id: 'map_tax_src' },
            { field: 'taxDest', id: 'map_tax_dest' },
          ] as never,
        ),
        k.lines(
          'accounts' as never,
          [
            { field: 'accountSrc', id: 'map_account_src' },
            { field: 'accountDest', id: 'map_account_dest' },
          ] as never,
        ),
      ],
    })),
    'account.followup.level.list': list(AccountFollowupLevel, {
      columns: ['days', 'name', 'sendEmail', 'sendSms', 'sendWhatsapp', 'blockSales'],
    }),
    'account.followup.level.form': form(AccountFollowupLevel, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'days', 'company', 'blockSales'], {
          description:
            'Each day, a late customer gets one reminder for the highest level their oldest overdue invoice reached.',
        }),
        k.group('how', ['sendEmail', 'sendSms', 'sendWhatsapp'], { label: 'Sent by' }),
        k.group('text', ['subject', 'body', 'shortText'], { label: 'What it says', columns: 1 }),
      ],
    })),
    'account.followup.sent.list': list(AccountFollowupSent, {
      columns: ['createdAt', 'partner', 'level', 'amount', 'channels', 'automatic'],
    }),
    'account.reconcile.rule.list': list(AccountReconcileRule, {
      columns: ['sequence', 'name', 'direction', 'labelContains', 'outcome', 'hits'],
    }),
    'account.reconcile.rule.form': form(AccountReconcileRule, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'sequence', 'company'], {
          description:
            'Rules run in order on every imported line; the first that applies wins. Try one with its dry run from Reconcile bank.',
        }),
        k.group(
          'when',
          ['journals', 'direction', 'labelContains', 'amountMin', 'amountMax', 'partner'],
          {
            label: 'When',
          },
        ),
        k.group('then', ['outcome', 'writeOffAccount', 'writeOffLabel', 'hits'], { label: 'Then' }),
      ],
    })),
    'account.move.invoice.list': list(AccountMove, {
      columns: [
        'name',
        'partner',
        'date',
        { field: 'dateDue', widget: 'daysLeft' },
        'invoiceOrigin',
        { field: 'amountTotal', sum: true },
        { field: 'amountResidual', sum: true },
        { field: 'state', widget: 'badge' },
        { field: 'paymentState', widget: 'badge' },
      ],
      defaultOrder: ['date desc', 'name desc'],
      decorations: {
        success: { paymentState: 'paid' },
        warning: { paymentState: 'partial' },
        neutral: { state: 'cancel' },
      },
    }),
    'account.move.invoice.form': form(AccountMove, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('submit', { label: 'Submit for approval' }),
          k.button('post', { primary: true, label: 'Confirm' }),
          k.button('reject', { label: 'Send back' }),
          k.button('cancel', { label: 'Cancel', confirm: 'Cancel this document?' }),
          k.button('redraft', { label: 'Set to draft' }),
        ],
      },
      sheet: [
        k.stats('related', [
          {
            id: 'invoice_payments',
            label: 'Payments',
            model: AccountPayment,
            where: { documents: { any: { id: { $record: 'id' } } }, state: 'posted' },
            action: 'accounting.action_payments',
          },
          {
            id: 'invoice_paid',
            label: 'Paid',
            model: AccountPayment,
            where: { documents: { any: { id: { $record: 'id' } } }, state: 'posted' },
            measure: { sum: 'amount' },
            action: 'accounting.action_payments',
            tone: 'success',
          },
        ]),
        k.group('party', [
          'partner',
          'kind',
          'invoiceOrigin',
          'ref',
          'debitOf',
          'placeOfSupply',
          'fiscalPosition',
        ]),
        k.group('dates', ['date', 'dateDue', 'paymentTerm', 'journal']),
        k.lines(
          'lines',
          [
            'product',
            { field: 'name', id: 'line_name' },
            { field: 'account', id: 'line_account' },
            { field: 'analytic', id: 'line_analytic' },
            'quantity',
            'priceUnit',
            'discount',
            'taxes',
            'subtotal',
          ],
          { readonlyWhen: { state: { ne: 'draft' } } },
        ),
        // What posting will do: each line's taxes and account after the fiscal position, and why (RFC 0029 §3.5).
        k.component('posting_preview', 'accounting.PostingPreview'),
        k.group(
          'totals',
          [
            'amountUntaxed',
            'amountTax',
            'amountTotal',
            'amountResidual',
            { field: 'paymentState', widget: 'badge' },
            'payments',
          ],
          { label: 'Totals' },
        ),
        // The journal items of a document (taxes, the counterpart) are read in Journal entries.
        k.notebook('more', [
          k.page('money', 'Currency', ['currency', 'rate', 'reversalOf', 'reversedBy']),
          k.page('notes', 'Notes', ['narration']),
        ]),
        k.component('register_payment', 'accounting.RegisterPayment'),
        k.component('approvals', 'approvals.Panel'),
      ],
      readonlyWhen: { state: { ne: 'draft' } },
      chatter: true,
    })),
    'account.move.line.list': list(AccountMoveLine, {
      columns: [
        'date',
        'move',
        'account',
        'partner',
        'name',
        'analytic',
        { field: 'debit', sum: true },
        { field: 'credit', sum: true },
        { field: 'balance', sum: true },
        'dateMaturity',
        'reconciled',
      ],
      defaultOrder: ['date asc', 'move asc', 'id asc'],
      // A journal item has no page of its own: a row opens its entry.
      opens: 'move',
    }),
    'account.move.line.trial_balance': pivot(AccountMoveLine, {
      rows: ['account'],
      measures: [{ sum: 'debit' }, { sum: 'credit' }, { sum: 'balance' }],
      comparison: { field: 'date', mode: 'previous' },
    }),
    'account.move.line.partner_ledger': pivot(AccountMoveLine, {
      rows: ['partner', 'account'],
      measures: [
        { sum: 'debit' },
        { sum: 'credit' },
        { sum: 'balance' },
        { sum: 'amountResidual', label: 'Open' },
      ],
    }),
    'account.move.line.profit_loss': pivot(AccountMoveLine, {
      rows: ['accountType', 'account'],
      cols: ['date:month'],
      measures: [{ sum: 'balance' }],
      comparison: { field: 'date', mode: 'previous' },
    }),
    'account.move.line.profit_loss_graph': {
      type: 'graph',
      id: '',
      model: 'account.move.line',
      chart: 'bar',
      groupBy: ['date:month', 'accountType'],
      measure: { id: 'balance', measure: { sum: 'balance' } },
    },
    'account.move.line.balance_sheet': pivot(AccountMoveLine, {
      rows: ['accountType', 'account'],
      measures: [{ sum: 'balance' }],
      comparison: { field: 'date', mode: 'yoy' },
    }),
    // The tax lines of posted documents: each with the base its tax was computed on (SD in the VAT's base).
    'account.move.line.vat': pivot(AccountMoveLine, {
      rows: ['taxReport'],
      measures: [
        { sum: 'taxBase', label: 'Base' },
        { sum: 'balance', label: 'Amount' },
      ],
    }),
    'account.payment.list': list(AccountPayment, {
      columns: [
        'name',
        'date',
        'partner',
        'journal',
        { field: 'kind', widget: 'badge' },
        { field: 'amount', sum: true },
        { field: 'state', widget: 'badge' },
      ],
      defaultOrder: ['date desc', 'name desc'],
    }),
    'account.payment.form': form(AccountPayment, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('post', { primary: true, label: 'Confirm' }),
          k.button('cancel', { label: 'Cancel', confirm: 'Cancel this payment?' }),
          k.button('redraft', { label: 'Set to draft' }),
        ],
      },
      sheet: [
        k.group('who', ['partner', 'kind', 'journal', 'date']),
        k.group('how_much', ['currency', 'amount', 'amountWithheld', 'memo', 'move']),
        k.group('what', ['documents'], { label: 'Pays', columns: 1 }),
        k.lines(
          'withholdings',
          [
            { field: 'withholding', id: 'withheld_by' },
            { field: 'base', id: 'withheld_base' },
            { field: 'amount', id: 'withheld_amount' },
          ],
          {
            readonlyWhen: { state: { ne: 'draft' } },
          },
        ),
      ],
      readonlyWhen: { state: { ne: 'draft' } },
      chatter: true,
    })),
    'account.payment.term.list': list(AccountPaymentTerm, { columns: ['name'] }),
    'account.payment.term.form': form(AccountPaymentTerm, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'counting']),
        k.lines('lines', ['days', 'percent']),
        k.group('notes', ['note'], { columns: 1 }),
      ],
    })),
    'account.move.list': list(AccountMove, {
      columns: [
        'name',
        'date',
        'journal',
        'partner',
        'ref',
        { field: 'amountDebit', sum: true },
        { field: 'state', widget: 'badge' },
      ],
      defaultOrder: ['date desc', 'name desc'],
    }),
    'account.move.form': form(AccountMove, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('post', { primary: true, label: 'Post' }),
          k.button('cancel', { label: 'Cancel', confirm: 'Cancel this entry?' }),
          k.button('redraft', { label: 'Set to draft' }),
        ],
      },
      sheet: [
        k.group('main', ['journal', 'date', 'partner', 'ref']),
        k.group('money', ['currency', 'rate', 'kind', 'reversalOf', 'reversedBy']),
        k.lines(
          'lines',
          [
            'account',
            { field: 'partner', id: 'line_partner' },
            { field: 'name', id: 'line_name' },
            'debit',
            'credit',
            'amountCurrency',
            'dateMaturity',
          ],
          { readonlyWhen: { state: { ne: 'draft' } } },
        ),
        k.group('totals', ['amountDebit', 'amountCredit'], { label: 'Totals' }),
        k.group('notes', ['narration'], { columns: 1 }),
      ],
      readonlyWhen: { state: { ne: 'draft' } },
      chatter: true,
    })),
    'account.analytic.list': list(AccountAnalytic, {
      columns: ['code', 'name', 'parent'],
      defaultOrder: ['code asc'],
      inlineEdit: ['name'],
    }),
    'account.analytic.form': form(AccountAnalytic, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.stats('related', [
          stat({
            id: 'analytic_lines',
            label: 'Journal lines',
            model: AccountMoveLine,
            where: { analytic: { $record: 'id' } },
            action: 'accounting.action_general_ledger',
          }),
        ]),
        k.group('main', ['code', 'name', 'parent', 'note']),
      ],
    })),
    'account.analytic.hierarchy': hierarchy(AccountAnalytic, {
      parent: 'parent',
      title: 'name',
      subtitle: 'code',
    }),
    'account.move.line.by_analytic': pivot(AccountMoveLine, {
      rows: ['analytic'],
      cols: ['accountType'],
      measures: [{ sum: 'balance' }],
      comparison: { field: 'date', mode: 'previous' },
    }),
    'account.account.list': list(AccountAccount, {
      columns: ['code', 'name', 'type', 'reconcile', 'currency'],
      defaultOrder: ['code asc'],
      inlineEdit: ['name', 'reconcile'],
    }),
    'account.account.form': form(AccountAccount, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['code', 'name', 'type', 'reconcile', 'currency']),
        k.group('notes', ['note'], { columns: 1 }),
      ],
    })),
    'account.journal.list': list(AccountJournal, {
      columns: ['code', 'name', 'type', 'defaultAccount'],
    }),
    'account.journal.form': form(AccountJournal, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['code', 'name', 'type', 'defaultAccount'])],
    })),
    'account.opening.list': list(AccountOpening, {
      columns: [
        'name',
        'cutoff',
        { field: 'status', widget: 'badge' },
        'user',
        'loadedAt',
        'documents',
        'adjustments',
      ],
    }),
    'account.opening.form': form(AccountOpening, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'cutoff', 'status', 'user', 'loadedAt'], {
          description:
            'Loaded from a workbook in Accounting › Configuration › Start from your figures, where it can be undone until the first posting after it.',
        }),
        k.group('made', ['entry', 'entryLines', 'documents', 'adjustments'], {
          label: 'What it made',
        }),
        k.group('sealing', ['workbookHash', 'seal', 'signature'], {
          label: 'Seal',
          description:
            'Print the opening certificate from the Print menu; verify it with shutro-erp opening verify.',
          columns: 1,
        }),
        k.group('undone', ['undoneBy', 'undoneAt', 'undoReason'], { label: 'Undo' }),
      ],
    })),
    'account.fiscal.year.list': list(AccountFiscalYear, {
      columns: ['name', 'dateFrom', 'dateTo', { field: 'state', widget: 'badge' }, 'lockDate'],
    }),
    'account.fiscal.year.form': form(AccountFiscalYear, (k) => ({
      chatter: true,
      header: { buttons: [] },
      sheet: [k.group('main', ['name', 'dateFrom', 'dateTo', 'state', 'lockDate'])],
    })),
    'account.withholding.list': list(AccountWithholding, {
      columns: ['name', 'direction', 'base', 'rate', 'threshold', 'account'],
    }),
    'account.withholding.form': form(AccountWithholding, (k) => ({
      sheet: [
        k.group('withholding', ['name', 'direction', 'sequence']),
        k.group('amount', ['base', 'rate', 'threshold', 'account']),
      ],
    })),
    'res.bank.account.list': list(ResBankAccount, {
      columns: ['bank', 'branch', 'number', 'routing', 'currency'],
    }),
    'res.bank.account.form': form(ResBankAccount, (k) => ({
      sheet: [
        k.group('bank_details', ['bank', 'branch', 'routing', 'swift']),
        k.group('account_details', ['number', 'holder', 'currency', 'sequence']),
      ],
    })),
    'res.currency.rate.list': list(ResCurrencyRate, {
      columns: ['date', 'currency', 'rate', 'company'],
      defaultOrder: ['date desc'],
      inlineEdit: ['rate'],
    }),
    'res.currency.rate.form': form(ResCurrencyRate, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['currency', 'date', 'rate', 'company'])],
    })),
  },
  search: {
    'account.bank.statement': search(AccountBankStatement, {
      fields: ['name', 'journal.name'],
      groupBy: ['journal', 'state'],
    }),
    'account.payment.term': search(AccountPaymentTerm, { fields: ['name'] }),
    'account.followup.level': search(AccountFollowupLevel, { fields: ['name'] }),
    'account.fiscal.position': search(AccountFiscalPosition, {
      fields: ['name', 'countries'],
      groupBy: ['autoApply'],
    }),
    'account.followup.sent': search(AccountFollowupSent, {
      fields: ['partner.name', 'amount'],
      groupBy: ['partner', 'level'],
    }),
    'account.reconcile.rule': search(AccountReconcileRule, {
      fields: ['name', 'labelContains'],
      groupBy: ['outcome', 'direction'],
    }),
    'account.journal': search(AccountJournal, { fields: ['name', 'code'], groupBy: ['type'] }),
    'account.opening': search(AccountOpening, {
      fields: ['name'],
      filters: {
        loaded: { label: 'Loaded', domain: { status: 'loaded' }, group: 'status' },
        undone: { label: 'Undone', domain: { status: 'undone' }, group: 'status' },
      },
    }),
    'account.fiscal.year': search(AccountFiscalYear, {
      fields: ['name'],
      filters: {
        open: { label: 'Open', domain: { state: 'open' }, group: 'state' },
        closed: { label: 'Closed', domain: { state: 'closed' }, group: 'state' },
      },
      groupBy: ['state'],
    }),
    'account.withholding': search(AccountWithholding, {
      fields: ['name'],
      filters: {
        vendor: {
          label: 'When paying vendors',
          domain: { direction: 'vendor' },
          group: 'direction',
        },
        customer: {
          label: 'Withheld by customers',
          domain: { direction: 'customer' },
          group: 'direction',
        },
      },
      groupBy: ['direction', 'base'],
    }),
    'res.bank.account': search(ResBankAccount, {
      fields: ['bank', 'branch', 'number', 'holder'],
      groupBy: ['currency'],
    }),
    'res.currency.rate': search(ResCurrencyRate, {
      fields: ['currency.name'],
      groupBy: ['currency', 'date:month'],
    }),
    'account.move': search(AccountMove, {
      fields: ['name', 'ref', 'partner.name'],
      filters: {
        draft: { label: 'Draft', domain: { state: 'draft' }, group: 'state' },
        posted: { label: 'Posted', domain: { state: 'posted' }, group: 'state' },
        entries: { label: 'Journal entries', domain: { kind: 'entry' }, group: 'kind' },
        invoices: {
          label: 'Invoices and bills',
          domain: {
            kind: {
              in: ['out_invoice', 'out_refund', 'out_debit', 'in_invoice', 'in_refund', 'in_debit'],
            },
          },
          group: 'kind',
        },
      },
      groupBy: ['journal', 'state', 'partner', 'date:month', 'kind'],
    }),
    'account.move.line': search(AccountMoveLine, {
      fields: ['name', 'partner.name', 'account.code', 'account.name'],
      filters: {
        receivable: {
          label: 'Receivable',
          domain: { accountType: 'asset_receivable' },
          group: 'type',
        },
        payable: { label: 'Payable', domain: { accountType: 'liability_payable' }, group: 'type' },
        open: {
          label: 'Open items',
          domain: {
            reconciled: false,
            accountType: { in: ['asset_receivable', 'liability_payable'] },
          },
        },
      },
      groupBy: [
        'account',
        'partner',
        'accountType',
        'date:month',
        'date:year',
        'taxReport',
        'move',
      ],
    }),
    'account.payment': search(AccountPayment, {
      fields: ['name', 'memo', 'partner.name'],
      filters: {
        inbound: { label: 'Received', domain: { kind: 'inbound' }, group: 'kind' },
        outbound: { label: 'Sent', domain: { kind: 'outbound' }, group: 'kind' },
        posted: { label: 'Posted', domain: { state: 'posted' }, group: 'state' },
      },
      groupBy: ['journal', 'partner', 'state', 'date:month'],
    }),
    'account.analytic': search(AccountAnalytic, {
      fields: ['code', 'name'],
      groupBy: ['parent'],
    }),
    'account.account': search(AccountAccount, {
      fields: ['code', 'name'],
      filters: {
        receivable: { label: 'Receivable', domain: { type: 'asset_receivable' } },
        payable: { label: 'Payable', domain: { type: 'liability_payable' } },
      },
      groupBy: ['type'],
    }),
  },
  hooks: {
    // The immutability triggers, idempotent (with every seed and app install).
    defaults: async (env) => {
      await installImmutability(env as Env);
      // The follow-up levels a company starts with (RFC 0029 §3.4).
      const company = Number((env as Env).companyId);
      if (
        Number.isSafeInteger(company) &&
        company > 0 &&
        (
          await (env as Env)
            .model('res.company' as never)
            .search({ where: { id: company } } as never)
        ).ids.length > 0
      )
        await installFollowupLevels(env as Env);
      return undefined;
    },
    demo: accountingDemo,
    // The books are kept (RFC 0008 §5.4): with posted entries, Accounting is disabled, never removed with its data.
    preUninstall: async (env) => {
      const posted = await (env as Env)
        .model('account.move')
        .search({ where: { state: 'posted' }, limit: 1 });
      if (posted.ids.length > 0)
        throw new Error(
          'posted journal entries exist, and the books are kept for the legal retention period',
        );
    },
  },
  routes: (context: ModuleContext) => {
    // Payment follow-ups (RFC 0029 §3.4): reminders by email and texts, links to the portal when it is installed.
    const portal = context.registry.loaded.modules.some((m) => m.name === 'account_portal');
    configureFollowups({
      mailer: mailerFromEnv(),
      messenger: messengerFromEnv(),
      portalUrl: portal
        ? (process.env['KOSH_PORTAL_URL'] ?? 'http://localhost:5174').replace(/\/$/, '')
        : null,
    });
    const partnerId = (params: unknown) => {
      const id = Number((params as { partner?: unknown }).partner);
      if (!Number.isSafeInteger(id) || id <= 0)
        throw new HttpProblem(400, 'invalid-path', 'Invalid customer', 'A customer id.');
      return id;
    };
    // What posting a draft would do (RFC 0029 §3.5).
    context.app.get('/api/v1/accounting/moves/:id/preview', async (request) => {
      const id = Number((request.params as { id?: unknown }).id);
      if (!Number.isSafeInteger(id) || id <= 0)
        throw new HttpProblem(400, 'invalid-path', 'Invalid entry', 'An entry id.');
      return request.env((env) => previewMove(env as Env, id));
    });
    context.app.get('/api/v1/accounting/followups', async (request) =>
      request.env(async (env) => ({ rows: await followupRows(env as Env) })),
    );
    context.app.post('/api/v1/accounting/followups/:partner/send', async (request) => {
      const partner = partnerId(request.params);
      return request.env((env) => followUp(env as Env, partner, { force: true }), {
        write: true,
      });
    });
    context.app.post('/api/v1/accounting/followups/:partner/pause', async (request) => {
      const partner = partnerId(request.params);
      const body = (request.body ?? {}) as { until?: unknown; note?: unknown };
      const until = body.until === null || body.until === undefined ? null : String(body.until);
      const note =
        typeof body.note === 'string' && body.note.trim() !== '' ? body.note.trim() : null;
      return request.env(
        async (env) => {
          await pauseFollowup(env as Env, partner, until, note);
          return { partner, pausedUntil: until };
        },
        { write: true },
      );
    });
    if (process.env['KOSH_SCHEDULES'] !== 'off') {
      const run = async () => {
        try {
          const companies = await context.shutro.bootstrap(
            { reason: 'payment follow-ups' },
            async (env) =>
              (await (env as Env).model('res.company' as never).search({} as never))
                .ids as unknown as number[],
          );
          for (const company of companies)
            await context.shutro.bootstrap({ reason: 'payment follow-ups', company }, (env) =>
              runFollowups(env as Env),
            );
        } catch (error) {
          context.app.log.error({ err: error }, 'payment follow-ups');
        }
      };
      // Once a day (a run sends each level once, so a restart sending again finds nothing new).
      const timer = setInterval(() => void run(), 86_400_000);
      timer.unref();
      const first = setTimeout(() => void run(), 60_000);
      first.unref();
      context.app.addHook('onClose', async () => {
        clearInterval(timer);
        clearTimeout(first);
      });
    }
    // The charts: the generic one and the installed localizations' (RFC 0016).
    const charts = chartsOf(context.registry.loaded.modules);
    const localizations = localizationsOf(context.registry.loaded.modules);
    context.app.post('/api/v1/accounting/charts/install', async (request) => {
      const template = (request.body as { template?: unknown } | null)?.template;
      if (typeof template !== 'string' || !charts.has(template))
        throw new HttpProblem(
          400,
          'invalid-template',
          'Unknown chart template',
          `template must be one of ${[...charts.keys()].join(', ')}.`,
        );
      return request.env(
        async (env) => {
          try {
            const localization = localizations.get(template);
            if (localization === undefined)
              return await installChart(env as Env, template, charts.get(template));
            // A country's chart comes with the rest of its localization (taxes, withholdings, fiscal year).
            if ((await installedChart(env as Env)) !== null)
              throw new ChartInstalledError((await installedChart(env as Env)) as ChartTemplate);
            const done = await installLocalization(env as Env, localization);
            return { ...(done.chart as object), localization: done };
          } catch (error) {
            if (error instanceof ChartInstalledError)
              throw new HttpProblem(
                409,
                'chart-installed',
                'Chart already installed',
                error.message,
              );
            throw error;
          }
        },
        { write: true },
      );
    });
    context.app.get('/api/v1/accounting/charts', async (request) =>
      request.env(async (env) => ({
        installed: await installedChart(env as Env),
        templates: [...charts].map(([code, chart]) => ({ code, label: chart.label })),
      })),
    );
    // What a payment of these documents should withhold (RFC 0016): the register-payment dialog shows it first.
    const withholdingsOf = (input: unknown) => {
      if (input === undefined) return undefined;
      if (!Array.isArray(input))
        throw new HttpProblem(400, 'invalid-body', 'Invalid request', 'withholdings is a list.');
      return input.map((w) => {
        const row = (w ?? {}) as { withholding?: unknown; amount?: unknown };
        const withholding = Number(row.withholding);
        const amount = String(row.amount ?? '');
        if (!Number.isInteger(withholding) || withholding <= 0 || !/^\d+(\.\d+)?$/.test(amount))
          throw new HttpProblem(
            400,
            'invalid-body',
            'Invalid request',
            'Each withholding is { withholding: id, amount: "decimal" }.',
          );
        return { withholding, amount };
      });
    };
    context.app.post('/api/v1/accounting/payments/propose', async (request) => {
      const moves = (request.body as { moves?: unknown } | null)?.moves;
      const ids = Array.isArray(moves) ? moves.map(Number) : [];
      if (ids.length === 0 || ids.some((id) => !Number.isInteger(id) || id <= 0))
        throw new HttpProblem(
          400,
          'invalid-body',
          'Invalid request',
          'moves is a list of document ids.',
        );
      return request.env((env) => proposeWithholdings(env as Env, ids));
    });
    context.app.post('/api/v1/accounting/payments/register', async (request) => {
      const body = (request.body ?? {}) as {
        moves?: unknown;
        journal?: unknown;
        date?: unknown;
        amount?: unknown;
        memo?: unknown;
        withholdings?: unknown;
      };
      const moves = Array.isArray(body.moves) ? body.moves.map(Number) : [];
      if (moves.length === 0 || moves.some((m) => !Number.isInteger(m) || m <= 0))
        throw new HttpProblem(
          400,
          'invalid-body',
          'Invalid request',
          'moves is a list of document ids.',
        );
      const journal = Number(body.journal);
      if (!Number.isInteger(journal) || journal <= 0)
        throw new HttpProblem(
          400,
          'invalid-body',
          'Invalid request',
          'journal is a cash or bank journal id.',
        );
      if (body.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.date)))
        throw new HttpProblem(400, 'invalid-date', 'Invalid date', 'date is YYYY-MM-DD.');
      if (body.amount !== undefined && !/^\d+(\.\d+)?$/.test(String(body.amount)))
        throw new HttpProblem(
          400,
          'invalid-body',
          'Invalid request',
          'amount is a positive decimal string.',
        );
      return request.env(
        (env) =>
          registerPayment(env as Env, {
            moves,
            journal,
            date: body.date === undefined ? undefined : String(body.date),
            amount: body.amount === undefined ? undefined : String(body.amount),
            memo: body.memo === undefined ? undefined : String(body.memo),
            withholdings: withholdingsOf(body.withholdings),
          }),
        { write: true },
      );
    });
    const lineIds = (body: unknown): number[] => {
      const lines = (body as { lines?: unknown } | null)?.lines;
      const ids = Array.isArray(lines) ? lines.map(Number) : [];
      if (ids.length === 0 || ids.some((id) => !Number.isInteger(id) || id <= 0))
        throw new HttpProblem(
          400,
          'invalid-body',
          'Invalid request',
          'lines is a list of journal item ids.',
        );
      return ids;
    };
    // Bank statements (RFC 0029 §3.1): import, the proposals of a line, matching, writing off, pulling a feed.
    const reconciler = (env: Env) => {
      if (!env.su && !env.administrator && !env.access.has('account.reconcile'))
        throw new HttpProblem(
          403,
          'access',
          'Reconciliation',
          'Bank statements need the reconcile permission.',
        );
    };
    const positiveId = (value: unknown, what: string): number => {
      const id = Number(value);
      if (!Number.isSafeInteger(id) || id <= 0)
        throw new HttpProblem(400, 'invalid-body', 'Invalid request', `${what} is an id.`);
      return id;
    };
    context.app.post('/api/v1/accounting/statements/import', async (request) => {
      const body = (request.body ?? {}) as {
        journal?: unknown;
        format?: unknown;
        content?: unknown;
        mapping?: unknown;
        balanceStart?: unknown;
        balanceEnd?: unknown;
        name?: unknown;
      };
      const journal = positiveId(body.journal, 'journal');
      const content = typeof body.content === 'string' ? body.content : '';
      if (content === '' || content.length > 5_000_000)
        throw new HttpProblem(
          400,
          'invalid-body',
          'Invalid request',
          'content is the file’s text.',
        );
      const format = String(body.format ?? 'csv');
      const rows =
        format === 'ofx'
          ? parseOfx(content)
          : format === 'camt'
            ? parseCamt(content)
            : format === 'csv'
              ? parseCsv(content, (body.mapping ?? {}) as CsvMapping)
              : null;
      if (rows === null)
        throw new HttpProblem(
          400,
          'invalid-body',
          'Invalid request',
          "format is 'csv', 'ofx' or 'camt'.",
        );
      const money = (v: unknown) =>
        v === undefined || v === null || v === '' ? undefined : String(v);
      return request.env(
        async (raw) => {
          const env = raw as Env;
          reconciler(env);
          const start = money(body.balanceStart);
          const end = money(body.balanceEnd);
          return importStatement(env, {
            journal,
            rows,
            ...(typeof body.name === 'string' && body.name !== '' ? { name: body.name } : {}),
            ...(start === undefined ? {} : { balanceStart: start }),
            ...(end === undefined ? {} : { balanceEnd: end }),
          });
        },
        { write: true },
      );
    });
    context.app.get('/api/v1/accounting/statement-lines/:id/proposals', async (request) => {
      const id = positiveId((request.params as { id?: unknown }).id, 'id');
      return request.env(async (raw) => {
        const env = raw as Env;
        reconciler(env);
        return { proposals: await proposalsFor(env, id) };
      });
    });
    context.app.post('/api/v1/accounting/statement-lines/:id/match', async (request) => {
      const id = positiveId((request.params as { id?: unknown }).id, 'id');
      const moves = (request.body as { moves?: unknown } | null)?.moves;
      if (!Array.isArray(moves) || moves.length === 0)
        throw new HttpProblem(
          400,
          'invalid-body',
          'Invalid request',
          'moves is a list of document ids.',
        );
      const ids = moves.map((m) => positiveId(m, 'moves'));
      return request.env((raw) => matchLine(raw as Env, id, ids), { write: true });
    });
    context.app.post('/api/v1/accounting/statement-lines/:id/write-off', async (request) => {
      const id = positiveId((request.params as { id?: unknown }).id, 'id');
      const body = (request.body ?? {}) as { account?: unknown; label?: unknown };
      const account = positiveId(body.account, 'account');
      return request.env(
        (raw) =>
          writeOffLine(raw as Env, id, {
            account,
            ...(typeof body.label === 'string' && body.label !== '' ? { label: body.label } : {}),
          }),
        { write: true },
      );
    });
    context.app.post('/api/v1/accounting/statement-lines/:id/undo', async (request) => {
      const id = positiveId((request.params as { id?: unknown }).id, 'id');
      return request.env((raw) => undoLine(raw as Env, id), { write: true });
    });
    // Reconciliation rules (RFC 0029 §3.2): run on the open lines now, or a rule's dry run over the last days.
    context.app.post('/api/v1/accounting/reconcile-rules/run', async (request) =>
      request.env(
        async (raw) => {
          const env = raw as Env;
          reconciler(env);
          const open = await env
            .model('account.bank.statement.line')
            .search({ where: { state: 'open' } as never, limit: 2000 });
          return { results: await applyRules(env, open.ids as unknown as number[]) };
        },
        { write: true },
      ),
    );
    context.app.get('/api/v1/accounting/reconcile-rules/:id/dry-run', async (request) => {
      const id = positiveId((request.params as { id?: unknown }).id, 'id');
      const raw = Number((request.query as { days?: unknown }).days ?? 90);
      const days = Number.isInteger(raw) && raw > 0 && raw <= 366 ? raw : 90;
      return request.env((env) => dryRunRule(env as Env, id, days));
    });
    context.app.post('/api/v1/accounting/journals/:id/pull', async (request) => {
      const id = positiveId((request.params as { id?: unknown }).id, 'id');
      return request.env(
        async (raw) => {
          const env = raw as Env;
          reconciler(env);
          return pullFeed(env, id);
        },
        { write: true },
      );
    });
    context.app.post('/api/v1/accounting/reconcile', async (request) => {
      const ids = lineIds(request.body);
      const writeOff = (request.body as { writeOff?: { account?: unknown; label?: unknown } })
        .writeOff;
      const options =
        writeOff === undefined
          ? {}
          : {
              writeOff: {
                account: Number(writeOff.account),
                ...(writeOff.label === undefined ? {} : { label: String(writeOff.label) }),
              },
            };
      if (options.writeOff !== undefined && !Number.isInteger(options.writeOff.account))
        throw new HttpProblem(
          400,
          'invalid-body',
          'Invalid request',
          'writeOff.account is an account id.',
        );
      return request.env((env) => reconcile(env as Env, ids, options), { write: true });
    });
    context.app.post('/api/v1/accounting/unreconcile', async (request) =>
      request.env((env) => unreconcile(env as Env, lineIds(request.body)), { write: true }),
    );
    context.app.get('/api/v1/accounting/open-items', async (request) => {
      const query = request.query as { account?: unknown; partner?: unknown };
      const account = Number(query.account);
      if (!Number.isInteger(account) || account <= 0)
        throw new HttpProblem(400, 'invalid-query', 'Invalid request', 'account is an account id.');
      const partner = query.partner === undefined ? undefined : Number(query.partner);
      return request.env(async (env) => {
        const found = await (env as Env).model('account.move.line').search({
          where: {
            account: account as never,
            reconciled: false,
            ...(partner === undefined ? {} : { partner: partner as never }),
          },
          order: ['dateMaturity asc', 'id asc'],
        });
        const posted = (await found.load({ move: true })).filter((l) => l.move.state === 'posted');
        const { lines } =
          posted.length === 0 ? { lines: [] } : await openLines(env as Env, posted.ids);
        return {
          items: lines.map((l) => ({
            id: l.id,
            partner: l.partner,
            dateMaturity: l.dateMaturity,
            residual: l.residual.toString(),
            residualCurrency: l.residualCurrency.toString(),
            currency: l.currency,
          })),
        };
      });
    });
    context.app.get('/api/v1/accounting/settings', async (request) =>
      request.env((env) => readSettings(env as Env)),
    );
    context.app.put('/api/v1/accounting/settings', async (request) => {
      const body = (request.body ?? {}) as {
        lockDate?: unknown;
        taxLockDate?: unknown;
        country?: unknown;
        state?: unknown;
      };
      const code = (v: unknown, name: string, pattern: RegExp, example: string) => {
        if (v === undefined) return undefined;
        if (v === null || v === '') return null;
        const value = String(v).toUpperCase();
        if (!pattern.test(value))
          throw new HttpProblem(
            400,
            'invalid-body',
            'Invalid request',
            `${name} is like ${example}.`,
          );
        return value;
      };
      const country = code(body.country, 'country', /^[A-Z]{2}$/, 'IN');
      const state = code(body.state, 'state', /^[A-Z]{2}-[A-Z0-9]{1,3}$/, 'IN-MH');
      const date = (v: unknown, name: string): string | null | undefined => {
        if (v === undefined) return undefined;
        if (v === null || v === '') return null;
        if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)))
          throw new HttpProblem(400, 'invalid-date', 'Invalid date', `${name} is YYYY-MM-DD.`);
        return String(v);
      };
      const lockDate = date(body.lockDate, 'lockDate');
      const taxLockDate = date(body.taxLockDate, 'taxLockDate');
      return request.env(
        (env) =>
          updateSettings(env as Env, {
            ...(lockDate === undefined ? {} : { lockDate }),
            ...(taxLockDate === undefined ? {} : { taxLockDate }),
            ...(country === undefined ? {} : { country }),
            ...(state === undefined ? {} : { state }),
          }),
        { write: true },
      );
    });
    context.app.post('/api/v1/accounting/fiscal-years/:id/close', async (request) => {
      const id = Number((request.params as { id: string }).id);
      if (!Number.isInteger(id))
        throw new HttpProblem(400, 'invalid-id', 'Invalid id', 'The fiscal year id is an integer.');
      return request.env((env) => closeFiscalYear(env as Env, id), { write: true });
    });
    context.app.post('/api/v1/accounting/fiscal-years/:id/reopen', async (request) => {
      const id = Number((request.params as { id: string }).id);
      const reason = String((request.body as { reason?: unknown } | null)?.reason ?? '');
      if (!Number.isInteger(id))
        throw new HttpProblem(400, 'invalid-id', 'Invalid id', 'The fiscal year id is an integer.');
      return request.env((env) => reopenFiscalYear(env as Env, id, reason), { write: true });
    });
    context.app.get('/api/v1/accounting/reports/aging', async (request) => {
      const query = request.query as { type?: unknown; date?: unknown };
      const type = query.type === 'payable' ? 'payable' : 'receivable';
      if (query.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(query.date)))
        throw new HttpProblem(400, 'invalid-date', 'Invalid date', 'date is YYYY-MM-DD.');
      return request.env((env) =>
        agingReport(env as Env, {
          type,
          date: query.date === undefined ? undefined : String(query.date),
        }),
      );
    });
    // The opening-balance kit (RFC 0036 §2.1): Administrators only; the load and the undo run as the system, audited.
    const administrator = (env: Env): { company: number; user: number } => {
      if (!isSuperuser(env))
        throw new HttpProblem(
          403,
          'access',
          'Forbidden',
          'Opening balances are loaded by an Administrator.',
          'Ask an Administrator to load them.',
        );
      return { company: env.companyId as number, user: env.userId as number };
    };
    const workbookOf = (body: unknown) => {
      const content = (body as { content?: unknown } | null)?.content;
      if (typeof content !== 'string' || content === '' || content.length > 30_000_000)
        throw new HttpProblem(
          400,
          'invalid-body',
          'Invalid request',
          'content is the workbook, base64-encoded (20 MB at most).',
        );
      try {
        return readOpeningWorkbook(Buffer.from(content, 'base64'));
      } catch (error) {
        throw new HttpProblem(
          400,
          'invalid-workbook',
          'Not a workbook',
          error instanceof Error ? error.message : 'The file is not an XLSX workbook.',
          'Start from the template.',
        );
      }
    };
    const answer = (error: unknown): string => {
      const p = problemOf(error);
      if (p.status >= 500) return error instanceof Error ? error.message : String(error);
      return p.hint === undefined ? p.detail : `${p.detail} ${p.hint}`;
    };
    // The installation's signing key, read when it is needed (never at start: tests and the demo have none).
    const signing = (): { signingKey?: string } => {
      const key = process.env['KOSH_SIGNING_KEY'];
      return key === undefined || key === '' ? {} : { signingKey: key };
    };
    const undoTools: UndoTools = {
      reverse: async (env, move, date) =>
        (await reverseMove(env as unknown as Env, move, { date, post: true })).id,
      reconcile: (env, lines) => reconcile(env as unknown as Env, lines),
    };
    context.app.get('/api/v1/accounting/opening', async (request) =>
      request.env(async (raw) => {
        const env = raw as Env;
        administrator(env);
        const openings = await (
          await env.model('account.opening').search({ order: ['id desc'], limit: 20 })
        ).load({ user: true, undoneBy: true });
        const loaded = [...openings].find((o) => o.status === 'loaded');
        const after =
          loaded === undefined ? 0 : await postedAfterOpening(env as never, loaded.lastMove ?? 0);
        return {
          openings: openings.map((o) => ({
            id: o.id,
            cutoff: o.cutoff,
            status: o.status,
            loadedBy: o.user?.name ?? null,
            loadedAt: o.loadedAt,
            entryLines: o.entryLines ?? 0,
            documents: o.documents ?? 0,
            adjustments: o.adjustments ?? 0,
            workbookHash: o.workbookHash,
            seal: o.seal,
            signed: o.signature !== null && o.signature !== '',
            checks: o.checks ?? [],
            undoneBy: o.undoneBy?.name ?? null,
            undoneAt: o.undoneAt,
            undoReason: o.undoReason,
          })),
          // Until the first posting after the loaded opening.
          canUndo: loaded !== undefined && after === 0,
          postedAfter: after,
        };
      }),
    );
    context.app.get('/api/v1/accounting/opening/template', async (request, reply) => {
      const file = await request.env(async (raw) => {
        administrator(raw as Env);
        return openingTemplate(raw as never);
      });
      return reply
        .header('content-type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('content-disposition', 'attachment; filename="opening-balances.xlsx"')
        .send(file);
    });
    for (const commit of [false, true])
      context.app.post(
        `/api/v1/accounting/opening/${commit ? 'load' : 'check'}`,
        async (request) => {
          const data = workbookOf(request.body);
          const who = await request.env(async (raw) => administrator(raw as Env));
          return loadOpening(context.shutro, data, { ...who, commit, ...signing() }, answer);
        },
      );
    context.app.get('/api/v1/accounting/opening/verify', async (request) => {
      const id = (request.query as { id?: unknown }).id;
      return request.env(async (raw) => {
        administrator(raw as Env);
        const result = await verifyOpening(raw as never, {
          ...(id === undefined ? {} : { id: positiveId(id, 'id') }),
          ...signing(),
        });
        if (result === null)
          throw new HttpProblem(404, 'no-opening', 'No opening', 'No opening was loaded.');
        return result;
      });
    });
    context.app.post('/api/v1/accounting/opening/undo', async (request) => {
      const reason = String((request.body as { reason?: unknown } | null)?.reason ?? '').trim();
      if (reason === '')
        throw new HttpProblem(
          400,
          'invalid-body',
          'Reason required',
          'Say why the opening is undone.',
        );
      const who = await request.env(async (raw) => administrator(raw as Env));
      try {
        return await undoOpening(context.shutro, { ...who, reason }, undoTools);
      } catch (error) {
        if (error instanceof OpeningUndoError)
          throw new HttpProblem(409, error.code, 'Cannot be undone', error.message);
        throw error;
      }
    });
    context.app.post('/api/v1/accounting/moves/:id/reverse', async (request) => {
      const id = Number((request.params as { id: string }).id);
      const body = (request.body ?? {}) as { date?: unknown; post?: unknown };
      if (!Number.isInteger(id))
        throw new HttpProblem(400, 'invalid-id', 'Invalid id', 'The entry id is an integer.');
      if (body.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(body.date)))
        throw new HttpProblem(400, 'invalid-date', 'Invalid date', 'date is YYYY-MM-DD.');
      return request.env(
        (env) =>
          reverseMove(env as Env, id, {
            date: body.date === undefined ? undefined : String(body.date),
            post: body.post === true,
          }),
        { write: true },
      );
    });
  },
});
