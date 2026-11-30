/**
 * Notifications' demo data: the bell is not empty — Rahim was mentioned in a note on a customer and has not read
 * it; Dina has a direct message and an older notification she read.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from '@kosh/server/orm';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['base.user'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['base.user'] } as const;

type Model = {
  search(q: unknown): Promise<{ readonly ids: readonly number[] }>;
  create(rows: readonly unknown[]): Promise<{ readonly ids: readonly number[] }>;
};
const model = (env: Env, name: string) => env.model(name as never) as unknown as Model;

export async function notifyDemo(ctx: DemoContext): Promise<string> {
  const rahim = await ctx.as(RAHIM, async (raw) => (raw as Env).userId as unknown as number);
  return ctx.as(DINA, async (raw) => {
    const dina = (raw as Env).userId as unknown as number;
    // What the notification workers write from the outbox, written here as they would.
    return (raw as Env).asSuperuser({ reason: 'demo: notifications' }, async (env) => {
      // About a customer when Contacts is installed; else about a person.
      const [acme] = ctx.modules.some((m) => m.name === 'contacts')
        ? (await model(env, 'res.partner').search({ where: { name: 'Acme Trading' }, limit: 1 }))
            .ids
        : [];
      const target = acme ?? dina;
      const record = acme === undefined ? 'Dina Rahman' : 'Acme Trading';
      const resModel = acme === undefined ? 'res.users' : 'res.partner';
      await model(env, 'notify.notification').create([
        {
          user: rahim,
          kind: 'mention',
          params: {
            actor: 'Dina Rahman',
            record,
            preview: 'Acme asked for 60-day terms… can you check their payment history first?',
          },
          resModel,
          resId: target,
          actor: dina,
          company: ctx.company,
        },
        {
          user: dina,
          kind: 'chat.direct',
          params: { actor: 'Rahim Uddin', preview: 'Yes, Tuesday at 11 works for me.' },
          resModel: 'res.users',
          resId: rahim,
          actor: rahim,
          company: ctx.company,
        },
        {
          user: dina,
          kind: 'mention',
          params: { actor: 'Rahim Uddin', record, preview: 'Paid within 40 days this year.' },
          resModel,
          resId: target,
          actor: rahim,
          company: ctx.company,
          readAt: new Date(),
        },
      ]);
      await env.flush();
      return 'Notifications: an unread mention for Rahim, a direct message and a read mention for Dina';
    });
  });
}
