/**
 * Phone's demo data (RFC 0008 §5.8): the front desk on the test line with two people on it, a call made from a
 * contact that lasted four minutes, one received and answered, and one nobody answered — waiting as a Call back.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env as AnyEnv } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import { handleEvents } from './calls.js';

const NAFISA = { login: 'nafisa', name: 'Nafisa Karim', groups: ['voip.manager'] } as const;
const RAKIB = { login: 'rakib', name: 'Rakib Hasan', groups: ['voip.user'] } as const;

export async function voipDemo(ctx: DemoContext): Promise<string> {
  const rakib = await ctx.as(RAKIB, async (raw) => (raw as Env).uid);
  await ctx.as(NAFISA, async (raw) => {
    const env = raw as Env;
    const [line] = (
      await env.model('voip.line').create([
        {
          name: 'Front desk',
          provider: 'test',
          number: '+8809610000001',
          countryCode: '+880',
          responsible: env.uid,
        },
      ] as never)
    ).ids;
    if (line === undefined) return;
    await env.model('voip.agent').create([
      { user: env.uid, line, phone: '+8801711000101' },
      { user: rakib, line, phone: '+8801711000102' },
    ] as never);
    const [customer] = (
      await env
        .model('res.partner')
        .create([{ name: 'Selina Akter', phone: '01819000222', isCustomer: true }] as never)
    ).ids;
    // Calls are the server's: written and moved as the provider would report them.
    await env.asSuperuser({ reason: 'Phone demo calls' }, async (su) => {
      const made = await su.model('voip.call').create([
        {
          direction: 'outbound',
          state: 'dialing',
          line,
          user: env.uid,
          number: '+8801819000222',
          partner: customer,
          resModel: null,
          reason: 'The delivery date of her order',
          externalId: 'demo-out-1',
        },
      ] as never);
      await su.flush();
      await handleEvents(su as unknown as AnyEnv, 'test', [
        { kind: 'ringing', externalId: 'demo-out-1' },
        { kind: 'answered', externalId: 'demo-out-1' },
        { kind: 'ended', externalId: 'demo-out-1', duration: 240 },
        { kind: 'incoming', externalId: 'demo-in-1', from: '+8801819000222', to: '+8809610000001' },
        { kind: 'answered', externalId: 'demo-in-1', answeredBy: '+8801711000102' },
        { kind: 'ended', externalId: 'demo-in-1', duration: 95 },
        { kind: 'incoming', externalId: 'demo-in-2', from: '+8801552000777', to: '+8809610000001' },
        { kind: 'ended', externalId: 'demo-in-2' },
      ]);
      return made.ids;
    });
  });
  return 'Phone: a front desk line with two people, three calls and a call back to make';
}
