/**
 * Online payments' demo data: the test provider, in test mode, paying into the bank journal — so a portal invoice
 * shows Pay now and a payment can be tried without real money.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['account.manager'] } as const;

export async function paymentDemo(ctx: DemoContext): Promise<string> {
  return ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const [bank] = (
      await env.model('account.journal').search({ where: { type: 'bank' } as never, limit: 1 })
    ).ids;
    if (bank === undefined) return 'Online payments: no bank journal to pay into';
    await env.model('payment.provider').create([
      {
        name: 'Card and mobile wallet (test)',
        code: 'fake',
        state: 'test',
        journal: bank,
      } as never,
    ]);
    return 'Online payments: a sandbox provider (no money moves), paying into the bank journal';
  });
}
