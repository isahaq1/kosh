/**
 * @packageDocumentation
 * `@kosh/account_deferral` (RFC 0041 item 8, part 1): deferred revenue and expenses, installed with Accounting. A
 * line of an invoice or a bill names the period it is for; posted, the server schedules its amount by month — to
 * the day and to the cent —, defers what is to come, and recognises each month by a posted entry, once. A credit
 * note of the document stops the schedule.
 *
 * - `POST /api/v1/accounting/deferrals/run` `{ date? }`  Accounting managers: the months due by that day recognised
 */
import { accounting } from '@kosh/accounting';
import { type DemoContext, defineModule } from '@kosh/modules-sdk';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import type { Worker } from '@kosh/server/orm';
import { action, field, form, list, pivot, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import { isoDate, recogniseDue, schedulesFor, stopFor } from './books.js';
import { AccountDeferral, AccountDeferralLine, accountDeferralShutro } from './module.js';

export { deferralAccountsOf, recogniseDue, schedulesFor, stopFor } from './books.js';
export {
  AccountDeferral,
  AccountDeferralLine,
  accountDeferralShutro,
  CompanyDeferral,
  LineDeferral,
} from './module.js';
export { monthEnd, monthlyShares, type Share } from './schedule.js';

/** The subscriber that follows posted documents (tests drain it, the server starts it). */
export function deferralWorker(context: Pick<ModuleContext, 'shutro'>): Worker {
  return context.shutro.subscribe(
    'account_deferral.posted',
    'account.move.posted',
    async (event, env) => {
      const payload = (event.payload ?? {}) as { id?: unknown; kind?: unknown };
      const id = Number(payload.id);
      if (!Number.isSafeInteger(id) || id <= 0) return;
      await (env as unknown as Env).asSuperuser(
        { reason: 'deferrals of a posted document' },
        async (su) => {
          if (payload.kind === 'out_invoice' || payload.kind === 'in_invoice') {
            const made = await schedulesFor(su as unknown as Env, id);
            // The months already due on the day it is posted are recognised with it.
            if (made.length > 0)
              await recogniseDue(
                su as unknown as Env,
                isoDate((su as unknown as Env).today()),
                made,
              );
          } else if (payload.kind === 'out_refund' || payload.kind === 'in_refund')
            await stopFor(su as unknown as Env, id);
        },
      );
    },
    { pollMs: 5000 },
  );
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function registerDeferralRoutes(context: ModuleContext): void {
  const { app } = context;
  app.post('/api/v1/accounting/deferrals/run', async (request) => {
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
            'Deferrals are run by Accounting managers.',
          );
        const date = typeof asked === 'string' ? asked : isoDate(env.today());
        const recognised = await env.asSuperuser({ reason: 'deferrals recognised' }, (su) =>
          recogniseDue(su as unknown as Env, date),
        );
        return { date, recognised };
      },
      { write: true },
    );
  });
  if (process.env['KOSH_SCHEDULES'] === 'off') return;
  const worker = deferralWorker(context);
  worker.start();
  // Every day: the months that fell due, in each company.
  const run = async (): Promise<void> => {
    try {
      const companies = await context.shutro.bootstrap(
        { reason: 'deferrals' },
        async (env) => (await (env as unknown as Env).model('res.company').search({})).ids,
      );
      for (const company of companies)
        await context.shutro.bootstrap({ reason: 'deferrals', company }, (env) =>
          (env as unknown as Env).asSuperuser({ reason: 'deferrals recognised' }, (su) =>
            recogniseDue(su as unknown as Env, isoDate((su as unknown as Env).today())).then(
              () => undefined,
            ),
          ),
        );
    } catch (error) {
      app.log.error({ err: error }, 'deferrals');
    }
  };
  const timer = setInterval(() => void run(), 86_400_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await worker.stop();
  });
}

/** The demo: a year's insurance billed six weeks ago — posted, scheduled, its first months recognised. */
async function deferralDemo(ctx: DemoContext): Promise<string> {
  const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['account.manager'] } as const;
  const bill = await ctx.as(DINA, async (raw) => {
    const env = raw as unknown as Env;
    const [journal] = (
      await env.model('account.journal').search({ where: { type: 'purchase' } as never, limit: 1 })
    ).ids;
    const [vendor] = (
      await env.model('res.partner').search({ where: { isCompany: true } as never, limit: 1 })
    ).ids;
    const [company] = await env
      .model('res.company')
      .browse([ctx.company as never])
      .load({ currency: true });
    if (journal === undefined || vendor === undefined || company === undefined) return null;
    const made = await env.model('account.move').create([
      {
        kind: 'in_invoice',
        journal,
        partner: vendor,
        currency: company.currency.id,
        date: ctx.date(-45),
        lines: {
          create: [
            {
              lineKind: 'product',
              name: 'Fire insurance, twelve months',
              quantity: '1',
              priceUnit: '24000',
              deferFrom: ctx.date(-45),
              deferTo: ctx.date(319),
            },
          ],
        },
      } as never,
    ]);
    await env.flush();
    await made.submit();
    await env.flush();
    const [state] = await made.load({});
    if (state?.state !== 'to_approve') return null;
    await made.post();
    await env.flush();
    return made.ids[0] as number;
  });
  if (bill === null) return 'Deferrals: no chart of accounts, nothing made.';
  const months = await ctx.system('deferrals demo: the schedule of a bill', async (raw) => {
    const su = raw as unknown as Env;
    const made = await schedulesFor(su, bill);
    return recogniseDue(su, isoDate(su.today()), made);
  });
  return `Deferrals: a year’s insurance billed six weeks ago, scheduled by month, ${months} recognised so far`;
}

export const accountDeferral: ReturnType<typeof defineModule> = defineModule({
  shutro: accountDeferralShutro,
  kosh: '^0.1.0',
  hooks: { demo: deferralDemo },
  depends: [accounting],
  // Installed with Accounting: a period on a line is part of invoicing.
  bridge: [accounting],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Deferrals (read the schedules)', groups: ['account.user'] },
  },
  routes: (context: ModuleContext) => registerDeferralRoutes(context),
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'account.deferral',
        reason: 'A schedule is made by the server from a posted document’s line.',
      },
      {
        rule: 'I1',
        model: 'account.deferral.line',
        reason: 'A schedule’s months are computed from its period.',
      },
    ],
  },
  // The deferred accounts and the journal are relations on the company (made at first use: 2400, 1400, DEF);
  // App settings hold values, not relations, so they are not a settings section.
  actions: {
    'accounting.action_deferrals': action(AccountDeferral, {
      label: 'Deferrals',
      views: ['list', 'form'],
      defaultFilters: ['running'],
    }),
    'accounting.action_deferral_lines': action(AccountDeferralLine, {
      label: 'Deferred by month',
      views: ['pivot', 'list', 'form'],
    }),
  },
  menus: [
    {
      id: 'accounting.deferrals',
      parent: 'accounting.root',
      label: 'Deferrals',
      action: 'accounting.action_deferrals',
      sequence: 6.5,
    },
    {
      id: 'accounting.deferral_lines',
      parent: 'accounting.reporting',
      label: 'Deferred by month',
      action: 'accounting.action_deferral_lines',
      sequence: 8,
    },
  ],
  views: {
    'account.deferral.list': list(AccountDeferral, {
      columns: [
        'name',
        'kind',
        'move',
        'partner',
        'dateFrom',
        'dateTo',
        { field: 'amount', sum: true },
        { field: 'recognised', sum: true },
        { field: 'remaining', sum: true },
        { field: 'state', widget: 'badge' },
      ],
      decorations: { success: { state: 'done' }, neutral: { state: 'stopped' } },
    }),
    'account.deferral.form': form(AccountDeferral, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['kind', 'move', 'partner', 'account', 'deferredAccount', 'analytic'], {
          description:
            'Made when its document was posted: the line’s amount shared between the months of its period by days. Each month is recognised by an entry on its last day; a credit note of the document stops it.',
        }),
        k.group('figures', ['dateFrom', 'dateTo', 'amount', 'recognised', 'remaining', 'state']),
        k.group('entries', ['startEntry', 'stopEntry']),
        k.lines('lines', [
          { field: 'date', id: 'month_date' },
          { field: 'days', id: 'month_days' },
          { field: 'amount', id: 'month_amount' },
          { field: 'posted', id: 'month_posted' },
          { field: 'entry', id: 'month_entry' },
          { field: 'waiting', id: 'month_waiting' },
        ]),
      ],
      chatter: true,
    })),
    'account.deferral.line.list': list(AccountDeferralLine, {
      columns: [
        'deferral',
        'date',
        'days',
        { field: 'amount', sum: true },
        'posted',
        'entry',
        'waiting',
      ],
    }),
    'account.deferral.line.form': form(AccountDeferralLine, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['deferral', 'date', 'days', 'amount', 'posted', 'entry', 'waiting']),
      ],
    })),
    'account.deferral.line.pivot': pivot(AccountDeferralLine, {
      rows: ['deferral'],
      cols: ['date:month'],
      measures: [{ sum: 'amount' }],
    }),
  },
  search: {
    'account.deferral': search(AccountDeferral, {
      fields: ['name', 'move.name', 'partner.name'],
      filters: {
        running: { label: 'Running', domain: { state: 'running' }, group: 'state' },
        revenue: { label: 'Revenue', domain: { kind: 'revenue' }, group: 'kind' },
        expense: { label: 'Expenses', domain: { kind: 'expense' }, group: 'kind' },
      },
      groupBy: ['kind', 'state', 'account', 'partner'],
    }),
    'account.deferral.line': search(AccountDeferralLine, {
      fields: ['deferral.name'],
      filters: {
        toCome: { label: 'To come', domain: { posted: false }, group: 'posted' },
        waiting: { label: 'Waiting', domain: { waiting: { isNull: false } }, group: 'posted' },
      },
      groupBy: ['deferral', 'date:month', 'posted'],
    }),
  },
  viewExtensions: [
    {
      view: 'account.move.invoice.form',
      operations: [
        {
          insertAfter: 'line_analytic',
          nodes: [
            field({ field: 'deferFrom', id: 'line_defer_from' }),
            field({ field: 'deferTo', id: 'line_defer_to' }),
          ],
        },
      ],
    },
  ],
});
