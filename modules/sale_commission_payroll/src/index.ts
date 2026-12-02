/**
 * @packageDocumentation
 * `@kosh/sale_commission_payroll` (RFC 0041 item 3, part 3): the bridge between Commissions and Payroll, proposed
 * whenever both apps are installed. An approved commission statement becomes a payroll input of the salesperson,
 * once; the statement is paid when the payroll run that carries it is approved.
 */
import { hr } from '@kosh/hr';
import { defineModule } from '@kosh/modules-sdk';
import { payroll } from '@kosh/payroll';
import { saleCommission } from '@kosh/sale_commission';
import type { ModuleContext } from '@kosh/server';
import type { Env, Worker } from '@kosh/server/orm';
import { field } from '@kosh/views';
import { inputFor, payFromRun, saleCommissionPayrollShutro, withdrawInput } from './module.js';

export {
  inputFor,
  PlanPayroll,
  payFromRun,
  StatementPayroll,
  saleCommissionPayrollShutro,
  withdrawInput,
} from './module.js';

/** The subscribers that follow statements and payroll runs (tests drain them, the server starts them). */
export function saleCommissionPayrollWorkers(context: Pick<ModuleContext, 'shutro'>): Worker[] {
  const follow = (
    name: string,
    topic: string,
    reason: string,
    act: (su: Env, id: number) => Promise<unknown>,
  ): Worker =>
    context.shutro.subscribe(
      name,
      topic,
      async (event, env) => {
        const id = Number((event.payload as { id?: unknown } | null)?.id);
        if (Number.isSafeInteger(id) && id > 0)
          await (env as unknown as Env).asSuperuser({ reason }, (su) =>
            act(su as unknown as Env, id).then(() => undefined),
          );
      },
      { pollMs: 5000 },
    );
  return [
    follow(
      'sale_commission_payroll.inputs',
      'commission.statement.approved',
      'a commission statement to payroll',
      (su, id) => inputFor(su as never, id),
    ),
    follow(
      'sale_commission_payroll.withdrawn',
      'commission.statement.reopened',
      'a commission statement taken back from payroll',
      (su, id) => withdrawInput(su as never, id),
    ),
    follow(
      'sale_commission_payroll.paid',
      'payroll.run.approved',
      'commission statements paid by a payroll run',
      (su, id) => payFromRun(su as never, id),
    ),
  ];
}

export const saleCommissionPayroll: ReturnType<typeof defineModule> = defineModule({
  shutro: saleCommissionPayrollShutro,
  kosh: '^0.1.0',
  depends: [saleCommission, payroll, hr],
  bridge: [saleCommission, payroll],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: {
      label: 'Commissions paid through payroll',
      groups: ['sale_commission_payroll.user'],
    },
  },
  viewExtensions: [
    {
      view: 'commission.plan.form',
      operations: [
        { append: 'main', nodes: [field({ field: 'payrollCode', id: 'plan_payroll_code' })] },
      ],
    },
    {
      view: 'commission.statement.form',
      operations: [
        {
          append: 'figures',
          nodes: [field({ field: 'payrollInput', id: 'statement_payroll_input' })],
        },
      ],
    },
  ],
  routes: (context: ModuleContext) => {
    if (process.env['KOSH_SCHEDULES'] === 'off') return;
    const workers = saleCommissionPayrollWorkers(context);
    for (const w of workers) w.start();
    context.app.addHook('onClose', async () => {
      for (const w of workers) await w.stop();
    });
  },
});
