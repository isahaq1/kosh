/**
 * @packageDocumentation
 * `@kosh/account_cheque` (RFC 0041 item 8, part 2): cheques, installed with Accounting. Cheque books give their
 * numbers once; an issued or a received cheque has a life — written, handed over or deposited, cleared, bounced,
 * cancelled — the books follow at each step; a post-dated cheque is held and paid on its own date; a deposit slip
 * takes several to the bank; the bank statement clears the cheque it names.
 *
 * - `POST /api/v1/accounting/cheques/run` `{ date? }`               managers: the held cheques due by that day paid
 * - `GET  /api/v1/accounting/cheques/proposals?line=`               the cheques a statement line may clear, and why
 * - `POST /api/v1/accounting/cheques/clear-line` `{ line, cheque }` the line matched with the cheque's payment
 * - `POST /api/v1/accounting/cheques/clear-statement` `{ statement }` every line that names one cheque clears it
 */
import { accounting } from '@kosh/accounting';
import { type DemoContext, defineModule } from '@kosh/modules-sdk';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { action, calendar, form, list, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import { chequeProposals, clearByLine, clearStatement, isoDate, settle } from './books.js';
import {
  AccountCheque,
  AccountChequeBook,
  AccountChequeDeposit,
  accountChequeShutro,
} from './module.js';

export {
  type ChequeProposal,
  chequeProposals,
  clearByLine,
  clearStatement,
  leafOf,
  settle,
  takeNumbers,
  undo,
} from './books.js';
export {
  AccountCheque,
  AccountChequeBook,
  AccountChequeDeposit,
  accountChequeShutro,
} from './module.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const idOf = (value: unknown, name: string): number => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new HttpProblem(400, 'invalid-body', 'Invalid request', `${name} is a record id.`);
  return id;
};

function registerChequeRoutes(context: ModuleContext): void {
  const { app } = context;
  app.post('/api/v1/accounting/cheques/run', async (request) => {
    const asked = (request.body as { date?: unknown } | null)?.date;
    if (asked !== undefined && (typeof asked !== 'string' || !DAY.test(asked)))
      throw new HttpProblem(400, 'invalid-date', 'Invalid request', 'date is a day: YYYY-MM-DD.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('account.manager'))
          throw new HttpProblem(
            403,
            'access',
            'Forbidden',
            'Held cheques are paid by Accounting managers.',
          );
        const date = typeof asked === 'string' ? asked : isoDate(env.today());
        const paid = await env.asSuperuser({ reason: 'held cheques paid' }, (su) =>
          settle(su as unknown as Env, date),
        );
        return { date, paid };
      },
      { write: true },
    );
  });
  app.get('/api/v1/accounting/cheques/proposals', async (request) => {
    const line = idOf((request.query as { line?: unknown } | null)?.line, 'line');
    return request.env(async (raw) => ({
      line,
      proposals: await chequeProposals(raw as unknown as Env, line),
    }));
  });
  app.post('/api/v1/accounting/cheques/clear-line', async (request) => {
    const body = (request.body ?? {}) as { line?: unknown; cheque?: unknown };
    const line = idOf(body.line, 'line');
    const cheque = idOf(body.cheque, 'cheque');
    return request.env((raw) => clearByLine(raw as unknown as Env, line, cheque), { write: true });
  });
  app.post('/api/v1/accounting/cheques/clear-statement', async (request) => {
    const statement = idOf(
      (request.body as { statement?: unknown } | null)?.statement,
      'statement',
    );
    return request.env(
      async (raw) => ({ cleared: await clearStatement(raw as unknown as Env, statement) }),
      { write: true },
    );
  });
  if (process.env['KOSH_SCHEDULES'] === 'off') return;
  // Every day: the post-dated cheques whose day has come, in each company.
  const run = async (): Promise<void> => {
    try {
      const companies = await context.shutro.bootstrap(
        { reason: 'cheques' },
        async (env) => (await (env as unknown as Env).model('res.company').search({})).ids,
      );
      for (const company of companies)
        await context.shutro.bootstrap({ reason: 'cheques', company }, (env) =>
          (env as unknown as Env).asSuperuser({ reason: 'held cheques paid' }, (su) =>
            settle(su as unknown as Env, isoDate((su as unknown as Env).today())).then(
              () => undefined,
            ),
          ),
        );
    } catch (error) {
      app.log.error({ err: error }, 'cheques');
    }
  };
  const first = setTimeout(() => void run(), 60_000);
  first.unref();
  const timer = setInterval(() => void run(), 86_400_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearTimeout(first);
    clearInterval(timer);
  });
}

/** The demo: a cheque book with a cheque being written, and a customer's post-dated cheque held on a slip. */
async function chequeDemo(ctx: DemoContext): Promise<string> {
  const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['account.manager'] } as const;
  const made = await ctx.as(DINA, async (raw) => {
    const env = raw as unknown as Env;
    const [bank] = (
      await env.model('account.journal').search({ where: { type: 'bank' } as never, limit: 1 })
    ).ids;
    const [company] = await env
      .model('res.company')
      .browse([ctx.company as never])
      .load({ currency: true });
    if (bank === undefined || company === undefined) return false;
    const [vendor] = (
      await env.model('res.partner').search({ where: { isCompany: true } as never, limit: 1 })
    ).ids;
    if (vendor === undefined) return false;
    const book = await env
      .model('account.cheque.book')
      .create([
        { name: 'Current account 2026', journal: bank, numberFrom: 100001, numberTo: 100050 },
      ] as never);
    await env.model('account.cheque').create([
      {
        direction: 'issued',
        book: book.ids[0],
        journal: bank,
        partner: vendor,
        currency: company.currency.id,
        amount: '18500',
        date: ctx.date(0),
        memo: 'Office rent',
      },
    ] as never);
    // A customer's cheque dated three weeks from now, for an invoice still owed: held, on a slip to come.
    const [invoice] = await (
      await env.model('account.move').search({
        where: { kind: 'out_invoice', state: 'posted' } as never,
        order: ['id asc'],
        limit: 1,
      })
    ).load({ partner: true });
    const slip = await env
      .model('account.cheque.deposit')
      .create([{ journal: bank, date: ctx.date(21) }] as never);
    const received = await env.model('account.cheque').create([
      {
        direction: 'received',
        number: '0048213',
        bank: 'Sonali Bank, Motijheel',
        journal: bank,
        partner: invoice?.partner?.id ?? vendor,
        currency: company.currency.id,
        amount: '25000',
        date: ctx.date(21),
        documents: { set: invoice === undefined ? [] : [invoice.id] },
        slip: slip.ids[0],
      },
    ] as never);
    await env.flush();
    await received.receive();
    await env.flush();
    return true;
  });
  return made
    ? 'Cheques: a cheque book with a cheque being written, and a customer’s post-dated cheque held for its slip'
    : 'Cheques: no bank journal, nothing made.';
}

const CHEQUE_COLUMNS = [
  'name',
  'direction',
  'number',
  'partner',
  'journal',
  'date',
  { field: 'amount', sum: true },
  'payment',
  { field: 'state', widget: 'badge' },
] as const;

export const accountCheque: ReturnType<typeof defineModule> = defineModule({
  shutro: accountChequeShutro,
  kosh: '^0.1.0',
  hooks: { demo: chequeDemo },
  depends: [accounting],
  // Installed with Accounting: where cheques are used, they are how bills are paid.
  bridge: [accounting],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Cheques (write, hand over, deposit)', groups: ['account.user'] },
  },
  routes: (context: ModuleContext) => registerChequeRoutes(context),
  events: [
    { topic: 'account.cheque.issued', model: 'account.cheque', label: 'Cheque issued' },
    { topic: 'account.cheque.received', model: 'account.cheque', label: 'Cheque received' },
    { topic: 'account.cheque.handed', model: 'account.cheque', label: 'Cheque handed over' },
    { topic: 'account.cheque.deposited', model: 'account.cheque', label: 'Cheque deposited' },
    { topic: 'account.cheque.cleared', model: 'account.cheque', label: 'Cheque cleared' },
    { topic: 'account.cheque.bounced', model: 'account.cheque', label: 'Cheque bounced' },
    { topic: 'account.cheque.cancelled', model: 'account.cheque', label: 'Cheque cancelled' },
    {
      topic: 'account.cheque.deposit.lodged',
      model: 'account.cheque.deposit',
      label: 'Deposit slip taken to the bank',
    },
  ],
  documents: [
    {
      key: 'cheque',
      name: 'Cheque',
      model: 'account.cheque',
      // Placed for a bank's cheque leaf: the date at the top right, the payee, the amount in words and in figures.
      layout: {
        paper: 'A4',
        blocks: [
          {
            kind: 'fields',
            id: 'date',
            items: [
              { label: 'Date', bind: 'date' },
              { label: 'Cheque number', bind: 'number' },
            ],
          },
          { kind: 'heading', id: 'payee', text: 'Pay to: {{payee}}', level: 2 },
          { kind: 'text', id: 'words', text: 'The sum of {{amount|words}}' },
          { kind: 'fields', id: 'figures', items: [{ label: 'Amount', bind: 'amount' }] },
          {
            kind: 'text',
            id: 'sign',
            text: 'For {{company.name}}: ______________________',
          },
          {
            kind: 'fields',
            id: 'stub',
            items: [
              { label: 'Reference', bind: 'name' },
              { label: 'Partner', bind: 'partner.name' },
              { label: 'Bank journal', bind: 'journal.name' },
              { label: 'Memo', bind: 'memo' },
            ],
          },
        ],
      },
    },
    {
      key: 'cheque_deposit',
      name: 'Deposit slip',
      model: 'account.cheque.deposit',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Deposit slip {{name}}', level: 1 },
          {
            kind: 'fields',
            id: 'where',
            items: [
              { label: 'Bank journal', bind: 'journal.name' },
              { label: 'Deposited on', bind: 'date' },
            ],
          },
          {
            kind: 'table',
            id: 'cheques',
            bind: 'cheques',
            columns: [
              { label: 'Cheque number', bind: 'number' },
              { label: 'Drawn on', bind: 'bank' },
              { label: 'Partner', bind: 'partner.name' },
              { label: 'Cheque date', bind: 'date' },
              { label: 'Amount', bind: 'amount' },
            ],
          },
          {
            kind: 'fields',
            id: 'totals',
            items: [
              { label: 'Cheques', bind: 'count' },
              { label: 'Total', bind: 'total' },
            ],
          },
          {
            kind: 'text',
            id: 'sign',
            text: 'Deposited by: ______________   Received by the bank: ______________',
          },
        ],
      },
    },
  ],
  importTemplates: [
    {
      key: 'cheque_books',
      model: 'account.cheque.book',
      label: 'Cheque books',
      columns: [
        { header: 'Cheque book', field: 'name' },
        { header: 'Bank journal', field: 'journal' },
        { header: 'First number', field: 'numberFrom' },
        { header: 'Last number', field: 'numberTo' },
        { header: 'Digits', field: 'digits' },
      ],
    },
    {
      // Cheques in hand when the books start here: imported as drafts, then received or issued.
      key: 'cheques',
      model: 'account.cheque',
      label: 'Cheques',
      columns: [
        { header: 'Kind', field: 'direction' },
        { header: 'Cheque number', field: 'number' },
        { header: 'Partner', field: 'partner' },
        { header: 'Bank journal', field: 'journal' },
        { header: 'Drawn on', field: 'bank' },
        { header: 'Cheque date', field: 'date' },
        { header: 'Currency', field: 'currency' },
        { header: 'Amount', field: 'amount' },
        { header: 'Memo', field: 'memo' },
      ],
    },
  ],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'account.cheque.deposit',
        reason: 'A deposit slip is made at the desk from the cheques in hand.',
      },
    ],
  },
  actions: {
    'accounting.action_cheques': action(AccountCheque, {
      label: 'Cheque register',
      views: ['list', 'form', 'calendar'],
    }),
    'accounting.action_cheques_issued': action(AccountCheque, {
      label: 'Cheques issued',
      views: ['list', 'form', 'calendar'],
      domain: { direction: 'issued' },
      defaults: { direction: 'issued' },
    }),
    'accounting.action_cheques_received': action(AccountCheque, {
      label: 'Cheques received',
      views: ['list', 'form', 'calendar'],
      domain: { direction: 'received' },
      defaults: { direction: 'received' },
      defaultFilters: ['open'],
    }),
    'accounting.action_cheque_deposits': action(AccountChequeDeposit, {
      label: 'Deposit slips',
      views: ['list', 'form'],
    }),
    'accounting.action_cheque_books': action(AccountChequeBook, {
      label: 'Cheque books',
      views: ['list', 'form'],
    }),
  },
  menus: [
    { id: 'accounting.cheques', parent: 'accounting.root', label: 'Cheques', sequence: 6.6 },
    {
      id: 'accounting.cheque_register',
      parent: 'accounting.cheques',
      label: 'Cheque register',
      action: 'accounting.action_cheques',
      sequence: 1,
    },
    {
      id: 'accounting.cheques_issued',
      parent: 'accounting.cheques',
      label: 'Cheques issued',
      action: 'accounting.action_cheques_issued',
      sequence: 2,
    },
    {
      id: 'accounting.cheques_received',
      parent: 'accounting.cheques',
      label: 'Cheques received',
      action: 'accounting.action_cheques_received',
      sequence: 3,
    },
    {
      id: 'accounting.cheque_deposits',
      parent: 'accounting.cheques',
      label: 'Deposit slips',
      action: 'accounting.action_cheque_deposits',
      sequence: 4,
    },
    {
      id: 'accounting.cheque_books',
      parent: 'accounting.configuration',
      label: 'Cheque books',
      action: 'accounting.action_cheque_books',
      sequence: 30,
    },
  ],
  views: {
    'account.cheque.book.list': list(AccountChequeBook, {
      columns: ['name', 'journal', 'numberFrom', 'numberTo', 'nextNumber'],
    }),
    'account.cheque.book.form': form(AccountChequeBook, (k) => ({
      sheet: [
        k.group('main', ['name', 'journal'], {
          description:
            'The leaves of a book are used once each: an issued cheque takes the next free one, or the number typed if it is free.',
        }),
        k.group('numbers', ['numberFrom', 'numberTo', 'digits', 'nextNumber']),
      ],
    })),
    'account.cheque.list': list(AccountCheque, {
      columns: [...CHEQUE_COLUMNS],
      decorations: {
        success: { state: 'cleared' },
        danger: { state: 'bounced' },
        neutral: { state: 'cancelled' },
      },
    }),
    'account.cheque.form': form(AccountCheque, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('issue', { primary: true, label: 'Issue' }),
          k.button('receive', { primary: true, label: 'Receive' }),
          k.button('hand', { primary: true, label: 'Handed over' }),
          k.button('deposit', { primary: true, label: 'Deposit' }),
          k.button('clear', { primary: true, label: 'Cleared' }),
          k.button('bounce', { label: 'Bounced' }),
          k.button('cancel', { label: 'Cancel' }),
        ],
      },
      readonlyWhen: { state: { in: ['cleared', 'bounced', 'cancelled'] } },
      sheet: [
        k.group('main', ['direction', 'partner', 'payee', 'documents'], {
          description:
            'The payment is made by the server on the cheque’s own date — at once when that day has come, on that day when the cheque is post-dated — and matched with what the cheque pays.',
        }),
        k.group('cheque', ['book', 'number', 'journal', 'bank', 'date', 'currency', 'amount']),
        k.group('life', ['slip', 'payment', 'clearedOn', 'reason', 'reversal', 'memo'], {
          description:
            'A bounced or cancelled cheque needs its reason: its payment is reversed and what it paid is owed again.',
        }),
      ],
      chatter: true,
    })),
    'account.cheque.calendar': calendar(AccountCheque, {
      dateStart: 'date',
      title: 'partner',
      color: 'state',
    }),
    'account.cheque.deposit.list': list(AccountChequeDeposit, {
      columns: [
        'name',
        'journal',
        'date',
        'count',
        { field: 'total', sum: true },
        { field: 'state', widget: 'badge' },
      ],
    }),
    'account.cheque.deposit.form': form(AccountChequeDeposit, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [k.button('lodge', { primary: true, label: 'Deposit' })],
      },
      readonlyWhen: { state: 'lodged' },
      sheet: [
        k.group('main', ['journal', 'date', 'count', 'total'], {
          description:
            'Add the cheques in hand that go to this bank; Deposit deposits each of them. A post-dated cheque waits for its date.',
        }),
        k.lines('cheques', [
          { field: 'number', id: 'slip_number' },
          { field: 'partner', id: 'slip_partner' },
          { field: 'bank', id: 'slip_bank' },
          { field: 'date', id: 'slip_date' },
          { field: 'amount', id: 'slip_amount' },
          { field: 'state', id: 'slip_state' },
        ]),
      ],
      chatter: true,
    })),
  },
  search: {
    'account.cheque.book': search(AccountChequeBook, {
      fields: ['name', 'journal.name'],
      filters: {
        archived: { label: 'Archived', domain: { active: false }, group: 'active' },
      },
      groupBy: ['journal'],
    }),
    'account.cheque': search(AccountCheque, {
      fields: ['name', 'number', 'partner.name', 'payee', 'bank'],
      filters: {
        issued: { label: 'Issued', domain: { direction: 'issued' }, group: 'direction' },
        received: { label: 'Received', domain: { direction: 'received' }, group: 'direction' },
        open: {
          label: 'Not cleared yet',
          domain: { state: { in: ['draft', 'issued', 'handed', 'received', 'deposited'] } },
          group: 'state',
        },
        held: {
          label: 'Held (post-dated)',
          domain: { state: { in: ['issued', 'handed', 'received'] }, payment: { isNull: true } },
          group: 'state',
        },
        bounced: { label: 'Bounced', domain: { state: 'bounced' }, group: 'state' },
      },
      groupBy: ['state', 'direction', 'journal', 'partner', 'date:day', 'date:month'],
    }),
    'account.cheque.deposit': search(AccountChequeDeposit, {
      fields: ['name', 'journal.name'],
      filters: {
        draft: { label: 'Draft', domain: { state: 'draft' }, group: 'state' },
      },
      groupBy: ['journal', 'state', 'date:month'],
    }),
  },
});
