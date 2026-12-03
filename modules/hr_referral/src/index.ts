/**
 * @packageDocumentation
 * `@kosh/hr_referral` (RFC 0041 item 6, part 2): employee referrals, installed by itself with Hiring and Payroll. An
 * opening's referral bonus is paid through payroll to the employee who referred the person hired, once they pass
 * probation; a referral of someone who left before lapses by itself.
 *
 * - `POST /api/v1/referrals/settle` `{ date? }`  HR managers: the referrals due by that day paid or lapsed now
 */
import { hr } from '@kosh/hr';
import { type DemoContext, defineModule } from '@kosh/modules-sdk';
import { payroll } from '@kosh/payroll';
import { recruitment } from '@kosh/recruitment';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import type { Worker } from '@kosh/server/orm';
import { action, field, form, list, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import { HrReferral, hrReferralShutro, referralFor, settleReferrals } from './module.js';

export {
  ApplicantReferral,
  addMonths,
  CompanyReferral,
  HrReferral,
  hrReferralShutro,
  OpeningReferral,
  referralFor,
  settleReferrals,
} from './module.js';

/** The subscriber that makes referrals as referred applicants are hired (tests drain it, the server starts it). */
export function hrReferralWorker(context: Pick<ModuleContext, 'shutro'>): Worker {
  return context.shutro.subscribe(
    'hr_referral.hired',
    'record.changed',
    async (event, env) => {
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      if (payload['model'] !== 'hiring.applicant' || payload['action'] === 'unlink') return;
      const ids = (Array.isArray(payload['ids']) ? payload['ids'] : []).map(Number);
      await (env as unknown as Env).asSuperuser({ reason: 'a referral of a hire' }, async (su) => {
        for (const id of ids)
          if (Number.isSafeInteger(id) && id > 0) await referralFor(su as unknown as Env, id);
      });
    },
    { pollMs: 5000 },
  );
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function registerReferralRoutes(context: ModuleContext): void {
  const { app } = context;
  app.post('/api/v1/referrals/settle', async (request) => {
    const asked = (request.body as { date?: unknown } | null)?.date;
    if (asked !== undefined && (typeof asked !== 'string' || !DAY.test(asked)))
      throw new HttpProblem(400, 'invalid-date', 'Invalid request', 'date is a day: YYYY-MM-DD.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('hr.manager'))
          throw new HttpProblem(
            403,
            'access',
            'Forbidden',
            'Referrals are settled by HR managers.',
          );
        const day = typeof asked === 'string' ? asked : String(env.today()).slice(0, 10);
        return env.asSuperuser({ reason: 'referrals settled' }, (su) =>
          settleReferrals(su as unknown as Env, day),
        );
      },
      { write: true },
    );
  });
  if (process.env['KOSH_SCHEDULES'] === 'off') return;
  const worker = hrReferralWorker(context);
  worker.start();
  // Every six hours: what fell due is paid or lapses, in each company.
  const run = async (): Promise<void> => {
    try {
      const companies = await context.shutro.bootstrap(
        { reason: 'referrals' },
        async (env) => (await (env as unknown as Env).model('res.company').search({})).ids,
      );
      for (const company of companies)
        await context.shutro.bootstrap({ reason: 'referrals', company }, (env) =>
          (env as unknown as Env).asSuperuser({ reason: 'referrals settled' }, (su) =>
            settleReferrals(su as unknown as Env, String(su.today()).slice(0, 10)).then(
              () => undefined,
            ),
          ),
        );
    } catch (error) {
      app.log.error({ err: error }, 'referrals');
    }
  };
  const timer = setInterval(() => void run(), 6 * 3_600_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await worker.stop();
  });
}

/** The demo: a bonus on the first open opening; its first applicant referred by the first employee with a user. */
async function hrReferralDemo(ctx: DemoContext): Promise<string> {
  return ctx.system('referrals demo: a referred applicant hired', async (raw) => {
    const su = raw as unknown as Env;
    const [opening] = await su
      .model('hiring.opening')
      .search({ where: { state: 'open' } as never, order: ['id asc'], limit: 1 });
    const [referrer] = await su
      .model('hr.employee')
      .search({ where: { user: { isNull: false } } as never, order: ['id asc'], limit: 1 });
    if (opening === undefined || referrer === undefined) return 'Referrals: no opening or employee';
    await su
      .model('hiring.opening')
      .browse([opening.id])
      .write({ referralBonus: '10000' } as never);
    const hired = await su
      .model('hr.employee')
      .create([{ name: 'Sabrina Haque', company: ctx.company, hireDate: ctx.date(-30) } as never]);
    const applicant = await su.model('hiring.applicant').create([
      {
        name: 'Sabrina Haque',
        email: 'sabrina@example.com',
        opening: opening.id,
        company: ctx.company,
        referredBy: referrer.id,
        employee: hired.ids[0],
      } as never,
    ]);
    await su.flush();
    await referralFor(su, applicant.ids[0] as number);
    return 'Referrals: a bonus on an opening, a referred applicant hired, the referral waiting for the probation';
  });
}

export const hrReferral: ReturnType<typeof defineModule> = defineModule({
  shutro: hrReferralShutro,
  kosh: '^0.1.0',
  hooks: { demo: hrReferralDemo },
  depends: [hr, recruitment, payroll],
  bridge: [recruitment, payroll],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  // Applicants followed as they are hired.
  changeEvents: ['hiring.applicant'],
  accessLevels: {
    user: { label: 'Referrals (one’s own)', groups: ['hr.user'] },
  },
  events: [{ topic: 'hr.referral.paid', model: 'hr.referral', label: 'Referral bonus paid' }],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'hr.referral',
        reason: 'A referral is made by the server when a referred applicant is hired.',
      },
    ],
  },
  // Settings › App settings › Hiring (RFC 0020): per company.
  settings: {
    sections: [
      {
        key: 'referrals',
        label: 'Referrals',
        description: 'When a referral bonus is paid.',
        keywords: 'referral bonus probation hiring',
        scope: 'company',
        editors: ['hr.manager'],
        fields: [
          {
            key: 'referralMonths',
            help: 'The bonus is paid through payroll when the person hired has stayed this many months.',
          },
        ],
      },
    ],
  },
  documents: [
    {
      key: 'hr_referral',
      name: 'Referral',
      model: 'hr.referral',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Referral', level: 1 },
          {
            kind: 'fields',
            id: 'facts',
            items: [
              { label: 'Reference', bind: 'name' },
              { label: 'Referred by', bind: 'referrer.name' },
              { label: 'Hired', bind: 'hired.name' },
              { label: 'Opening', bind: 'opening.name' },
              { label: 'Bonus', bind: 'bonus' },
              { label: 'Hired on', bind: 'hireDate' },
              { label: 'Due on', bind: 'dueDate' },
              { label: 'Status', bind: 'state' },
            ],
          },
        ],
      },
    },
  ],
  routes: (context: ModuleContext) => registerReferralRoutes(context),
  actions: {
    'workforce.action_referrals': action(HrReferral, {
      label: 'Referrals',
      views: ['list', 'form'],
    }),
  },
  menus: [
    {
      id: 'workforce.referrals',
      parent: 'workforce.root',
      label: 'Referrals',
      action: 'workforce.action_referrals',
      sequence: 3.6,
    },
  ],
  views: {
    'hr.referral.list': list(HrReferral, {
      columns: ['name', 'referrer', 'hired', 'opening', 'bonus', 'dueDate', 'state'],
      decorations: { success: { state: 'paid' }, neutral: { state: 'lapsed' } },
    }),
    'hr.referral.form': form(HrReferral, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['referrer', 'hired', 'applicant', 'opening', 'bonus'], {
          description:
            'Made when a referred applicant is hired; paid through payroll to the referrer at the end of the probation, once, unless the person hired left before.',
        }),
        k.group('when', ['hireDate', 'dueDate', 'state', 'payrollInput', 'reason']),
      ],
      chatter: true,
    })),
  },
  search: {
    'hr.referral': search(HrReferral, {
      fields: ['name', 'referrer.name', 'hired.name'],
      filters: {
        mine: { label: 'Mine', domain: { 'referrer.user': { $env: 'uid' } }, group: 'who' },
        waiting: { label: 'Waiting', domain: { state: 'waiting' }, group: 'state' },
      },
      groupBy: ['referrer', 'state', 'dueDate:month'],
    }),
  },
  viewExtensions: [
    {
      view: 'hiring.opening.form',
      operations: [
        {
          append: 'count',
          nodes: [field({ field: 'referralBonus', id: 'opening_referral_bonus' })],
        },
      ],
    },
    {
      view: 'hiring.applicant.form',
      operations: [
        {
          append: 'candidate',
          nodes: [field({ field: 'referredBy', id: 'applicant_referred_by' })],
        },
      ],
    },
  ],
});
