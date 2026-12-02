/**
 * The data layer of Commissions (RFC 0041 item 3): **plans** that say what is paid for and at what rate by tier,
 * **assignments** of a plan to a salesperson with their target, and **statements** — a salesperson's period, made
 * by the server from the posted invoices of their orders, one line per invoice or credit note.
 *
 * Nobody types a figure: the lines, the base, the rate and the commission are the system's, and a statement is
 * approved by a Sales manager who is not its salesperson. A salesperson reads their own statements, with every
 * line behind them.
 */
import { accountingShutro } from '@kosh/accounting';
import { messagingShutro } from '@kosh/messaging';
import { saleAccountShutro } from '@kosh/sale_account';
import { salesShutro } from '@kosh/sales';
import { emitting } from '@kosh/server';
import { orm } from '@kosh/server/orm';
import { compute, defineModel, defineModule, type Env, f, records } from './.kosh/bindings.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;
const READ = ['read'] as const;
const me = { $env: 'uid' } as const;
const USER = 'sale_commission.user';
const MANAGER = 'sale_commission.manager';
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;

export const CommissionPlan = defineModel('commission.plan', {
  label: 'Commission plan',
  recName: 'name',
  order: ['name asc'],
  archivable: true,
  companyScoped: { required: true },
  tracking: ['basis', 'counted', 'period', 'tiersOn'],
  access: { [USER]: [...READ], [MANAGER]: [...ALL, 'export', 'import'] },
  fields: {
    name: f.char({ required: true }),
    basis: f.selection(
      { untaxed: 'The untaxed amount', margin: 'The margin' },
      {
        required: true,
        default: 'untaxed',
        label: 'Paid on',
        help: 'What of an invoice counts: its untaxed amount, or that amount at the margin of its order.',
      },
    ),
    counted: f.selection(
      { paid: 'When the invoice is paid', invoiced: 'When it is invoiced' },
      {
        required: true,
        default: 'paid',
        label: 'Counted',
        help: 'Paid: an invoice counts in the period its last payment came in — commission follows money received. Invoiced: in the period of the invoice.',
      },
    ),
    period: f.selection(
      { month: 'Month', quarter: 'Quarter' },
      { required: true, default: 'month', label: 'Every', help: 'How long a statement covers.' },
    ),
    tiersOn: f.selection(
      { amount: 'An amount', target: 'A share of the person’s target (%)' },
      {
        required: true,
        default: 'amount',
        label: 'Tiers start at',
        help: 'What a tier’s start is compared with: the period’s total, or that total as a percentage of the salesperson’s target.',
      },
    ),
    tiers: f.one2many('commission.plan.tier', 'plan', { label: 'Tiers' }),
    assignments: f.one2many('commission.assignment', 'plan', { label: 'Given to' }),
  },
});

export const CommissionTier = defineModel('commission.plan.tier', {
  label: 'Commission tier',
  order: ['plan asc', 'from asc'],
  access: { [USER]: [...READ], [MANAGER]: [...ALL] },
  fields: {
    plan: f.many2one('commission.plan', { required: true, ondelete: 'cascade', index: true }),
    from: f.decimal({
      scale: 2,
      required: true,
      default: '0',
      label: 'From',
      help: 'The period’s total (or its share of the target, in %) from which this rate applies.',
    }),
    rate: f.decimal({
      scale: 2,
      required: true,
      label: 'Rate %',
      help: 'The commission on the whole period once this tier is reached.',
    }),
  },
  sqlConstraints: {
    rate: { check: orm.sql`rate >= 0 AND rate <= 100`, message: 'A rate is from 0 to 100 %.' },
    from: { check: orm.sql`"from" >= 0`, message: 'A tier starts at zero or more.' },
    once: { unique: ['plan', 'from'], message: 'The plan has a tier starting there already.' },
  },
});

export const CommissionAssignment = defineModel('commission.assignment', {
  label: 'Commission assignment',
  recName: 'name',
  order: ['dateFrom desc', 'id desc'],
  companyScoped: { required: true },
  access: { [USER]: [...READ], [MANAGER]: [...ALL, 'export', 'import'] },
  rules: {
    own: { groups: [USER], perms: ['read'], domain: { user: me } },
    all: { groups: [MANAGER], perms: [...ALL], domain: {} },
  },
  fields: {
    name: f.char({
      store: true,
      label: 'Assignment',
      help: 'The salesperson and the plan.',
      ...compute('commission.assignment', 'name', ['user.name', 'plan.name'], (rows) => {
        for (const r of rows) r.name = `${r.user?.name ?? ''} · ${r.plan?.name ?? ''}`;
      }),
    }),
    plan: f.many2one('commission.plan', {
      required: true,
      checkCompany: true,
      ondelete: 'restrict',
      index: true,
    }),
    user: f.many2one('res.users', {
      required: true,
      ondelete: 'cascade',
      index: true,
      label: 'Salesperson',
    }),
    target: f.decimal({
      scale: 2,
      label: 'Target',
      help: 'What the salesperson means to bring in a period; needed when the plan’s tiers are shares of it.',
    }),
    dateFrom: f.date({ required: true, label: 'From', default: (env: Env) => env.today() }),
    dateTo: f.date({ label: 'Until', help: 'Empty: still running.' }),
  },
  sqlConstraints: {
    dates: {
      check: orm.sql`date_to IS NULL OR date_to >= date_from`,
      message: 'An assignment ends on or after the day it starts.',
    },
  },
});

/** A statement's step is its approver's: a Sales manager, never the salesperson it pays. */
const notOwn = records('commission.statement', async (statements) => {
  const env = statements.env as unknown as Env;
  if (env.su) return [];
  return [...(await statements.load({ user: true }))]
    .filter((s) => s.user.id === env.uid)
    .map((s) => s.id);
});

export const CommissionStatement = defineModel('commission.statement', {
  label: 'Commission statement',
  recName: 'name',
  order: ['dateFrom desc', 'id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'base', 'rate', 'amount'],
  // Managers take its steps (approve, pay); its figures are the system's, field by field.
  access: { [USER]: [...READ], [MANAGER]: [...READ, 'write', 'unlink', 'export'] },
  rules: {
    own: { groups: [USER], perms: ['read'], domain: { user: me } },
    all: { groups: [MANAGER], perms: ['read', 'write', 'unlink'], domain: {} },
  },
  fields: {
    name: f.char({
      store: true,
      label: 'Statement',
      help: 'The salesperson and the period.',
      ...compute('commission.statement', 'name', ['user.name', 'dateFrom'], (rows) => {
        for (const r of rows) r.name = `${r.user?.name ?? ''} · ${String(r.dateFrom).slice(0, 7)}`;
      }),
    }),
    user: f.many2one('res.users', {
      required: true,
      ondelete: 'restrict',
      index: true,
      label: 'Salesperson',
      groups: { write: [...SYSTEM] },
    }),
    assignment: f.many2one('commission.assignment', {
      required: true,
      ondelete: 'restrict',
      groups: { write: [...SYSTEM] },
    }),
    dateFrom: f.date({ required: true, label: 'From', groups: { write: [...SYSTEM] } }),
    dateTo: f.date({ required: true, label: 'To', groups: { write: [...SYSTEM] } }),
    base: f.decimal({
      scale: 2,
      required: true,
      default: '0',
      label: 'Counts',
      help: 'The period’s total that commission is paid on: the sum of its lines.',
      groups: { write: [...SYSTEM] },
    }),
    rate: f.decimal({
      scale: 2,
      required: true,
      default: '0',
      label: 'Rate %',
      help: 'The rate of the tier the period reached.',
      groups: { write: [...SYSTEM] },
    }),
    reached: f.char({
      label: 'Tier reached',
      help: 'Which tier of the plan the period’s total reached, in words.',
      groups: { write: [...SYSTEM] },
    }),
    takenBack: f.decimal({
      scale: 2,
      required: true,
      default: '0',
      label: 'Taken back',
      help: 'Commission taken back for credit notes of invoices an earlier statement paid, at the rate it paid.',
      groups: { write: [...SYSTEM] },
    }),
    amount: f.decimal({
      scale: 2,
      required: true,
      default: '0',
      label: 'Commission',
      help: 'What counts, at the rate, less what is taken back.',
      groups: { write: [...SYSTEM] },
    }),
    approvedBy: f.many2one('res.users', {
      ondelete: 'set null',
      label: 'Approved by',
      groups: { write: [...SYSTEM] },
    }),
    lines: f.one2many('commission.line', 'statement', { label: 'Invoices' }),
    state: f.state({
      states: { draft: 'To approve', approved: 'Approved', paid: 'Paid' },
      initial: 'draft',
      help: 'Made by the server as a draft, refreshed until it is approved by a Sales manager other than its salesperson, then paid.',
      transitions: {
        approve: emitting('commission.statement.approved', {
          from: ['draft'],
          to: 'approved',
          guard: notOwn,
          message:
            'A commission statement is approved by a Sales manager other than its salesperson.',
          after: records('commission.statement', async (statements): Promise<void> => {
            const env = statements.env as unknown as Env;
            await env.asSuperuser({ reason: 'commission approved' }, async (su) => {
              await su
                .model('commission.statement')
                .browse(statements.ids as never)
                .write({ approvedBy: env.uid } as never);
            });
          }),
        }),
        pay: {
          from: ['approved'],
          to: 'paid',
          guard: notOwn,
          message:
            'A commission statement is marked paid by a Sales manager other than its salesperson.',
        },
        reopen: emitting('commission.statement.reopened', {
          from: ['approved'],
          to: 'draft',
          guard: notOwn,
          message:
            'A commission statement is reopened by a Sales manager other than its salesperson.',
        }),
      },
    }),
  },
  sqlConstraints: {
    once: {
      unique: ['assignment', 'dateFrom'],
      message: 'This salesperson has a statement for this period already.',
    },
  },
});

/** An invoice or a credit note counted on a statement: once, ever. */
export const CommissionLine = defineModel('commission.line', {
  label: 'Commission line',
  order: ['statement desc', 'date asc', 'id asc'],
  access: { [USER]: [...READ], [MANAGER]: [...READ, 'export'] },
  rules: {
    own: { groups: [USER], perms: ['read'], domain: { 'statement.user': me } },
    all: { groups: [MANAGER], perms: ['read'], domain: {} },
  },
  fields: {
    statement: f.many2one('commission.statement', {
      required: true,
      ondelete: 'cascade',
      index: true,
    }),
    move: f.many2one('account.move', {
      required: true,
      ondelete: 'restrict',
      index: true,
      label: 'Invoice',
    }),
    document: f.char({ label: 'Document', help: 'The invoice’s or the credit note’s number.' }),
    customer: f.char({ label: 'Customer' }),
    date: f.date({
      required: true,
      label: 'Counted on',
      help: 'The day it counts: the last payment’s, or the invoice’s — by the plan.',
    }),
    kind: f.selection(
      { invoice: 'Invoice', credit: 'Credit note' },
      { required: true, default: 'invoice', help: 'A credit note takes commission back.' },
    ),
    base: f.decimal({ scale: 2, required: true, label: 'Counts' }),
    rateThen: f.decimal({
      scale: 2,
      label: 'Rate then %',
      help: 'For a credit note of an invoice an earlier statement paid: the rate that statement paid, at which it is taken back.',
    }),
    amount: f.decimal({ scale: 2, required: true, default: '0', label: 'Commission' }),
  },
  sqlConstraints: {
    // An invoice earns commission once: on one statement of a salesperson, whatever period it lands in.
    once: { unique: ['move'], message: 'This invoice is on a commission statement already.' },
  },
});

export const saleCommissionShutro = defineModule({
  name: 'sale_commission',
  version: '0.1.0',
  depends: [salesShutro, accountingShutro, saleAccountShutro, messagingShutro],
  groups: [
    orm.defineGroup({
      code: USER,
      label: 'Commissions: one’s own statements',
      implies: ['sales.user'],
    }),
    orm.defineGroup({
      code: MANAGER,
      label: 'Commissions manager',
      implies: [USER, 'sales.manager'],
    }),
  ],
  models: [
    CommissionPlan,
    CommissionTier,
    CommissionAssignment,
    CommissionStatement,
    CommissionLine,
  ],
});
