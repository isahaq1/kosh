/**
 * The data layer of cheques (RFC 0041 item 8, part 2). A **cheque book** belongs to a bank journal and gives its
 * numbers once. A **cheque** is issued to a vendor or received from a customer, and has a life the books follow:
 * its payment is made on the cheque's own date — a post-dated cheque is held until then —, a bounce or a
 * cancellation undoes exactly what the cheque did, and the bank statement clears it. A **deposit slip** takes
 * several received cheques to the bank at once.
 */
import { accountingShutro } from '@kosh/accounting';
import { emitting } from '@kosh/server';
import { type Module, type ModuleBase, orm } from '@kosh/server/orm';
import {
  check,
  compute,
  defineModel,
  defineModule,
  type Env,
  f,
  onchange,
  records,
} from './.kosh/bindings.js';
import { isoDate, noteBounce, settle, takeNumbers, undo } from './books.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;
const READ = ['read'] as const;
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;
const zero = orm.toDecimal(0);

export const AccountChequeBook = defineModel('account.cheque.book', {
  label: 'Cheque book',
  recName: 'name',
  order: ['name asc', 'id asc'],
  companyScoped: { required: true },
  access: { 'account.user': READ, 'account.manager': ALL },
  fields: {
    name: f.char({ required: true, label: 'Cheque book' }),
    journal: f.many2one('account.journal', {
      required: true,
      checkCompany: true,
      ondelete: 'restrict',
      label: 'Bank journal',
      help: 'The bank account the cheques of this book are drawn on.',
    }),
    numberFrom: f.integer({ required: true, label: 'First number' }),
    numberTo: f.integer({ required: true, label: 'Last number' }),
    digits: f.integer({
      default: 6,
      label: 'Digits',
      help: 'How many digits the number is printed with: 6 makes 000123.',
    }),
    nextNumber: f.integer({
      label: 'Next number',
      help: 'The lowest leaf still free (one past the last when the book is finished); a number is used once, also by a cancelled cheque.',
      groups: { write: [...SYSTEM] },
    }),
    active: f.boolean({ default: true }),
  },
  constraints: {
    range: {
      ...check('account.cheque.book', ['numberFrom', 'numberTo', 'digits'], async (books) =>
        [...books]
          .filter(
            (b) =>
              (b.numberFrom ?? 0) < 1 ||
              (b.numberTo ?? 0) < (b.numberFrom ?? 0) ||
              (b.digits ?? 6) < 1 ||
              (b.digits ?? 6) > 12,
          )
          .map((b) => b.id),
      ),
      message: 'A book runs from its first number to a last one not before it; 1 to 12 digits.',
    },
    bank: {
      ...check('account.cheque.book', ['journal'], async (books) =>
        [...(await books.load({ journal: true }))]
          .filter((b) => b.journal.type !== 'bank')
          .map((b) => b.id),
      ),
      message: 'A cheque book belongs to a bank journal.',
    },
  },
});

export const AccountCheque = defineModel('account.cheque', {
  label: 'Cheque',
  recName: 'name',
  order: ['date desc', 'id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'amount', 'partner', 'date'],
  access: { 'account.invoicing': READ, 'account.user': ALL, 'account.manager': ALL },
  fields: {
    name: f.char({
      required: true,
      readonly: true,
      sequence: { code: 'account.cheque' },
      label: 'Reference',
    }),
    direction: f.selection(
      { issued: 'Issued', received: 'Received' },
      {
        required: true,
        default: 'issued',
        label: 'Kind',
        help: 'Issued: our cheque to a vendor, from a cheque book. Received: a customer’s cheque, to deposit.',
      },
    ),
    number: f.char({
      size: 24,
      label: 'Cheque number',
      help: 'Of an issued cheque: left empty, the next free leaf of the book is taken when it is issued. Of a received one: the number printed on it.',
    }),
    book: f.many2one('account.cheque.book', {
      checkCompany: true,
      ondelete: 'restrict',
      label: 'Cheque book',
    }),
    journal: f.many2one('account.journal', {
      required: true,
      checkCompany: true,
      ondelete: 'restrict',
      label: 'Bank journal',
      help: 'The bank the cheque is drawn on (issued) or deposited at (received).',
    }),
    partner: f.many2one('res.partner', { required: true, checkCompany: true, label: 'Partner' }),
    payee: f.char({
      label: 'Pay to',
      help: 'The name written on the cheque; the partner’s when left empty.',
    }),
    bank: f.char({ label: 'Drawn on', help: 'The bank and branch of a received cheque.' }),
    date: f.date({
      required: true,
      default: (env: Env) => env.today(),
      label: 'Cheque date',
      help: 'The date written on the cheque. A later date makes it post-dated: it is held, and its payment is made on that day.',
    }),
    currency: f.many2one('res.currency', { required: true }),
    amount: f.monetary({ currency: 'currency', required: true, label: 'Amount' }),
    documents: f.many2many('account.move', {
      label: 'Pays',
      help: 'The posted bills (issued) or invoices (received) the cheque pays; none for a payment on account.',
    }),
    payment: f.many2one('account.payment', {
      ondelete: 'set null',
      label: 'Payment',
      help: 'Made on the cheque’s date, by the server.',
      groups: { write: [...SYSTEM] },
    }),
    reversal: f.many2one('account.move', {
      ondelete: 'set null',
      label: 'Reversing entry',
      help: 'What undid the payment when the cheque bounced or was cancelled.',
      groups: { write: [...SYSTEM] },
    }),
    slip: f.many2one('account.cheque.deposit', {
      ondelete: 'set null',
      checkCompany: true,
      label: 'Deposit slip',
    }),
    clearedOn: f.date({ label: 'Cleared on', groups: { write: [...SYSTEM] } }),
    reason: f.char({
      label: 'Reason',
      help: 'Why the cheque bounced or was cancelled.',
    }),
    memo: f.char({ label: 'Memo' }),
    state: f.state({
      states: {
        draft: 'Draft',
        issued: 'Issued',
        handed: 'Handed over',
        received: 'In hand',
        deposited: 'Deposited',
        cleared: 'Cleared',
        bounced: 'Bounced',
        cancelled: 'Cancelled',
      },
      initial: 'draft',
      help: 'An issued cheque is written, handed over and cleared by the bank; a received one is in hand, deposited and cleared. A bounced or cancelled cheque undoes its payment.',
      transitions: {
        issue: emitting('account.cheque.issued', {
          from: ['draft'],
          to: 'issued',
          guard: records('account.cheque', async (cheques) =>
            [...(await cheques.load(['direction', 'book']))]
              .filter((c) => c.direction !== 'issued' || c.book === null)
              .map((c) => c.id),
          ),
          message: 'An issued cheque comes from a cheque book; a customer’s cheque is received.',
          before: records('account.cheque', async (cheques): Promise<void> => {
            const env = cheques.env as unknown as Env;
            await env.asSuperuser({ reason: 'cheque numbers' }, (su) =>
              takeNumbers(su as unknown as Env, cheques.ids.map(Number)),
            );
          }),
          after: records('account.cheque', async (cheques): Promise<void> => {
            const env = cheques.env as unknown as Env;
            await env.asSuperuser({ reason: 'cheque payments' }, (su) =>
              settle(su as unknown as Env, isoDate(env.today()), cheques.ids.map(Number)),
            );
          }),
        }),
        receive: emitting('account.cheque.received', {
          from: ['draft'],
          to: 'received',
          guard: records('account.cheque', async (cheques) =>
            [...(await cheques.load(['direction', 'number']))]
              .filter((c) => c.direction !== 'received' || (c.number ?? '').trim() === '')
              .map((c) => c.id),
          ),
          message: 'A received cheque has the number printed on it; our own cheque is issued.',
          after: records('account.cheque', async (cheques): Promise<void> => {
            const env = cheques.env as unknown as Env;
            await env.asSuperuser({ reason: 'cheque payments' }, (su) =>
              settle(su as unknown as Env, isoDate(env.today()), cheques.ids.map(Number)),
            );
          }),
        }),
        hand: emitting('account.cheque.handed', { from: ['issued'], to: 'handed' }),
        deposit: emitting('account.cheque.deposited', {
          from: ['received'],
          to: 'deposited',
          // Held until its date: a bank takes no cheque before the day written on it.
          guard: records('account.cheque', async (cheques) => {
            const today = isoDate((cheques.env as unknown as Env).today());
            return [...(await cheques.load(['date']))]
              .filter((c) => isoDate(c.date) > today)
              .map((c) => c.id);
          }),
          message: 'A post-dated cheque is held until its date.',
          before: records('account.cheque', async (cheques): Promise<void> => {
            const env = cheques.env as unknown as Env;
            await env.asSuperuser({ reason: 'cheque payments' }, (su) =>
              settle(su as unknown as Env, isoDate(env.today()), cheques.ids.map(Number)),
            );
          }),
        }),
        clear: emitting('account.cheque.cleared', {
          from: ['issued', 'handed', 'deposited'],
          to: 'cleared',
          guard: records('account.cheque', async (cheques) =>
            [...(await cheques.load(['payment']))]
              .filter((c) => c.payment === null)
              .map((c) => c.id),
          ),
          message: 'A cheque clears on or after its date, once its payment is made.',
          after: records('account.cheque', async (cheques): Promise<void> => {
            const env = cheques.env as unknown as Env;
            await env.asSuperuser({ reason: 'cheque cleared' }, async (su) => {
              const open = await (su as unknown as Env).model('account.cheque').search({
                where: { id: { in: cheques.ids }, clearedOn: { isNull: true } } as never,
              });
              if (open.length > 0) await open.write({ clearedOn: env.today() } as never);
              await su.flush();
            });
          }),
        }),
        bounce: emitting('account.cheque.bounced', {
          from: ['handed', 'deposited'],
          to: 'bounced',
          guard: records('account.cheque', async (cheques) =>
            [...(await cheques.load(['reason']))]
              .filter((c) => (c.reason ?? '').trim() === '')
              .map((c) => c.id),
          ),
          message: 'Say why the cheque bounced (Reason).',
          after: records('account.cheque', async (cheques): Promise<void> => {
            const env = cheques.env as unknown as Env;
            await env.asSuperuser({ reason: 'cheque bounced' }, async (su) => {
              await undo(su as unknown as Env, cheques.ids.map(Number));
              await noteBounce(su as unknown as Env, cheques.ids.map(Number));
            });
          }),
        }),
        cancel: emitting('account.cheque.cancelled', {
          from: ['draft', 'issued', 'received', 'handed'],
          to: 'cancelled',
          // A written cheque is not torn up without a word; a draft is.
          guard: records('account.cheque', async (cheques) =>
            [...(await cheques.load(['reason', 'state']))]
              .filter((c) => c.state !== 'draft' && (c.reason ?? '').trim() === '')
              .map((c) => c.id),
          ),
          message: 'Say why the cheque is cancelled (Reason).',
          after: records('account.cheque', async (cheques): Promise<void> => {
            const env = cheques.env as unknown as Env;
            await env.asSuperuser({ reason: 'cheque cancelled' }, (su) =>
              undo(su as unknown as Env, cheques.ids.map(Number)),
            );
          }),
        }),
      },
      tracking: true,
    }),
  },
  onchange: {
    // The book names the bank; the bank's company names the currency.
    book: onchange('account.cheque', async (d) => {
      const book = await d.record('book');
      if (book !== null && book.journal !== null && book.journal !== undefined)
        d.set('journal', ((book.journal as { id?: unknown }).id ?? book.journal) as never);
    }),
    journal: onchange('account.cheque', async (d, env) => {
      if ((d.get('currency') ?? null) !== null) return;
      const journal = await d.record('journal');
      if (journal === null) return;
      const company = (journal.company as { id?: unknown } | null)?.id ?? journal.company;
      if (company === null || company === undefined) return;
      const [c] = await (env as unknown as Env)
        .model('res.company')
        .browse([company as never])
        .load({});
      if (c !== undefined) d.set('currency', c.currency.id);
    }),
  },
  sqlConstraints: {
    amountPositive: { check: orm.sql`amount > 0`, message: 'A cheque amount is positive.' },
    leafOnce: {
      unique: ['book', 'number'],
      message: 'A leaf of a cheque book is used once.',
    },
  },
});

export const AccountChequeDeposit = defineModel('account.cheque.deposit', {
  label: 'Deposit slip',
  recName: 'name',
  order: ['date desc', 'id desc'],
  companyScoped: { required: true },
  tracking: ['state'],
  access: { 'account.invoicing': READ, 'account.user': ALL, 'account.manager': ALL },
  fields: {
    name: f.char({
      required: true,
      readonly: true,
      sequence: { code: 'account.cheque.deposit' },
      label: 'Reference',
    }),
    journal: f.many2one('account.journal', {
      required: true,
      checkCompany: true,
      ondelete: 'restrict',
      label: 'Bank journal',
      help: 'The bank account the cheques are deposited at.',
    }),
    date: f.date({ required: true, default: (env: Env) => env.today(), label: 'Deposited on' }),
    cheques: f.one2many('account.cheque', 'slip', { label: 'Cheques' }),
    count: f.integer({
      store: true,
      label: 'Cheques',
      help: 'How many cheques the slip takes to the bank.',
      ...compute('account.cheque.deposit', 'count', ['cheques'], (slips) => {
        for (const s of slips) s.count = [...s.cheques].length;
      }),
    }),
    total: f.decimal({
      scale: 2,
      store: true,
      label: 'Total',
      help: 'The sum of the slip’s cheques.',
      ...compute('account.cheque.deposit', 'total', ['cheques.amount'], (slips) => {
        for (const s of slips)
          s.total = [...s.cheques].reduce((sum, c) => sum.plus(c.amount?.amount ?? zero), zero);
      }),
    }),
    state: f.state({
      states: { draft: 'Draft', lodged: 'Deposited' },
      initial: 'draft',
      help: 'A draft slip collects cheques in hand; deposited, each of its cheques is deposited with it.',
      transitions: {
        lodge: emitting('account.cheque.deposit.lodged', {
          from: ['draft'],
          to: 'lodged',
          guard: records('account.cheque.deposit', async (slips) =>
            [...(await slips.load({ cheques: { journal: true }, journal: true }))]
              .filter(
                (s) =>
                  [...s.cheques].length === 0 ||
                  [...s.cheques].some(
                    (c) =>
                      c.state !== 'received' ||
                      c.direction !== 'received' ||
                      c.journal.id !== s.journal.id,
                  ),
              )
              .map((s) => s.id),
          ),
          message:
            'A slip takes cheques in hand, of its own bank journal — at least one, none deposited already.',
          before: records('account.cheque.deposit', async (slips): Promise<void> => {
            const env = slips.env as unknown as Env;
            const cheques = await env
              .model('account.cheque')
              .search({ where: { slip: { in: slips.ids } } as never });
            await cheques.deposit();
          }),
        }),
      },
      tracking: true,
    }),
  },
});

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [accountingShutro];
const MODELS = [AccountChequeBook, AccountCheque, AccountChequeDeposit] as const;

export const accountChequeShutro: Module<typeof MODELS, readonly ModuleBase[]> = defineModule({
  name: 'account_cheque',
  version: '0.1.0',
  depends: DEPENDS,
  sequences: [
    orm.defineSequence({
      code: 'account.cheque',
      prefix: 'CHQ/{year}/',
      padding: 5,
      reset: 'yearly',
    }),
    orm.defineSequence({
      code: 'account.cheque.deposit',
      prefix: 'DEP/{year}/',
      padding: 5,
      reset: 'yearly',
    }),
  ],
  models: MODELS,
});
