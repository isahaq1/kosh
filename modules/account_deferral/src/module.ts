/**
 * The data layer of deferrals (RFC 0041 item 8, part 1). An invoice or bill **line** may say the period it is for.
 * Posted, the server makes the line's **schedule** — its amount per month of the period, by days — and moves what
 * is not yet earned (or used) to the company's deferred revenue or deferred expense account; each month's share
 * comes back by a posted entry, once, on the month's last day. A credit note of the document stops the schedule.
 *
 * Nobody types a schedule: it and its entries are the system's.
 */
import { accountingShutro } from '@kosh/accounting';
import { type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { check, compute, defineModel, defineModule, extendModel, f } from './.kosh/bindings.js';

const READ = ['read'] as const;
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;
const zero = orm.toDecimal(0);

export const LineDeferral = extendModel('account.move.line', {
  fields: {
    deferFrom: f.date({
      label: 'Period from',
      help: 'The first day of the period the line is for (a year of support, a quarter of rent): with its last day, the amount is recognised month by month.',
    }),
    deferTo: f.date({ label: 'Period to', help: 'The last day of the period the line is for.' }),
  },
  constraints: {
    deferPeriod: {
      ...check('account.move.line', ['deferFrom', 'deferTo'], async (lines) =>
        [...lines]
          .filter(
            (l) =>
              (l.deferFrom === null) !== (l.deferTo === null) ||
              (l.deferFrom !== null && l.deferTo !== null && l.deferTo < l.deferFrom),
          )
          .map((l) => l.id),
      ),
      message: 'A period has its first and its last day, the last not before the first.',
    },
  },
});

export const CompanyDeferral = extendModel('res.company', {
  fields: {
    deferredRevenueAccount: f.many2one('account.account', {
      label: 'Deferred revenue account',
      help: 'Holds what was invoiced for a period not yet earned (a liability).',
    }),
    deferredExpenseAccount: f.many2one('account.account', {
      label: 'Deferred expense account',
      help: 'Holds what was billed for a period not yet used (an asset: prepaid expenses).',
    }),
    deferralJournal: f.many2one('account.journal', {
      label: 'Deferrals journal',
      help: 'Where the entries of deferrals are posted.',
    }),
  },
});

export const AccountDeferral = defineModel('account.deferral', {
  label: 'Deferral',
  recName: 'name',
  order: ['dateFrom desc', 'id desc'],
  companyScoped: { required: true },
  access: { 'account.user': READ, 'account.manager': [...READ, 'export'] },
  fields: {
    name: f.char({
      required: true,
      readonly: true,
      sequence: { code: 'account.deferral' },
      label: 'Reference',
    }),
    kind: f.selection(
      { revenue: 'Deferred revenue', expense: 'Deferred expense' },
      {
        required: true,
        label: 'Kind',
        help: 'Revenue invoiced before it is earned, or an expense billed before it is used.',
      },
    ),
    move: f.many2one('account.move', { required: true, ondelete: 'cascade', label: 'Document' }),
    line: f.many2one('account.move.line', {
      required: true,
      ondelete: 'cascade',
      index: 'unique',
      label: 'Document line',
    }),
    partner: f.many2one('res.partner', { ondelete: 'set null' }),
    account: f.many2one('account.account', {
      required: true,
      ondelete: 'restrict',
      label: 'Account',
      help: 'The revenue or expense account of the line: each month’s share is recognised on it.',
    }),
    deferredAccount: f.many2one('account.account', {
      required: true,
      ondelete: 'restrict',
      label: 'Deferred on',
    }),
    analytic: f.many2one('account.analytic', { ondelete: 'set null', label: 'Cost centre' }),
    dateFrom: f.date({ required: true, label: 'Period from' }),
    dateTo: f.date({ required: true, label: 'Period to' }),
    amount: f.decimal({
      scale: 2,
      required: true,
      label: 'Amount',
      help: 'The line’s amount in the company’s currency: what the months add up to.',
    }),
    lines: f.one2many('account.deferral.line', 'deferral', { label: 'Months' }),
    recognised: f.decimal({
      scale: 2,
      store: true,
      label: 'Recognised',
      help: 'The months already counted: posted, or past when the document was posted.',
      ...compute('account.deferral', 'recognised', ['lines.amount', 'lines.posted'], (all) => {
        for (const d of all)
          d.recognised = [...d.lines]
            .filter((l) => l.posted === true)
            .reduce((s, l) => s.plus(l.amount), zero);
      }),
    }),
    remaining: f.decimal({
      scale: 2,
      store: true,
      label: 'Still deferred',
      help: 'The months still to come.',
      ...compute('account.deferral', 'remaining', ['lines.amount', 'lines.posted'], (all) => {
        for (const d of all)
          d.remaining = [...d.lines]
            .filter((l) => l.posted !== true)
            .reduce((s, l) => s.plus(l.amount), zero);
      }),
    }),
    startEntry: f.many2one('account.move', { ondelete: 'set null', label: 'Deferring entry' }),
    stopEntry: f.many2one('account.move', { ondelete: 'set null', label: 'Stopping entry' }),
    state: f.selection(
      { running: 'Running', done: 'Recognised in full', stopped: 'Stopped' },
      {
        required: true,
        default: 'running',
        label: 'Status',
        help: 'Running while months are to come; recognised in full after the last; stopped by a credit note of its document.',
        groups: { write: [...SYSTEM] },
      },
    ),
  },
});

export const AccountDeferralLine = defineModel('account.deferral.line', {
  label: 'Deferral month',
  order: ['deferral asc', 'date asc', 'id asc'],
  access: { 'account.user': READ, 'account.manager': [...READ, 'export'] },
  fields: {
    deferral: f.many2one('account.deferral', { required: true, ondelete: 'cascade' }),
    date: f.date({
      required: true,
      label: 'Recognised on',
      help: 'The month’s last day (the period’s last day for its last month).',
    }),
    days: f.integer({ label: 'Days', help: 'The days of the period in this month.' }),
    amount: f.decimal({ scale: 2, required: true, label: 'Amount' }),
    posted: f.boolean({
      default: false,
      label: 'Recognised',
      help: 'Counted: by its entry, or because the month was past when the document was posted.',
    }),
    entry: f.many2one('account.move', { ondelete: 'set null', label: 'Entry' }),
    waiting: f.char({
      label: 'Waiting for',
      help: 'Why a month that is due is not recognised yet (its period is locked).',
    }),
  },
});

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [accountingShutro];
const MODELS = [AccountDeferral, AccountDeferralLine] as const;
const EXTENSIONS = [LineDeferral, CompanyDeferral] as const;

export const accountDeferralShutro: Module<
  typeof MODELS,
  readonly ModuleBase[],
  typeof EXTENSIONS
> = defineModule({
  name: 'account_deferral',
  version: '0.1.0',
  depends: DEPENDS,
  sequences: [
    orm.defineSequence({
      code: 'account.deferral',
      prefix: 'DEF/{year}/',
      padding: 5,
      reset: 'yearly',
    }),
  ],
  models: MODELS,
  extensions: EXTENSIONS,
});
