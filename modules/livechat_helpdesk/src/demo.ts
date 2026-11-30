/**
 * Live chat with Helpdesk's demo data: a routing rule on the website's chat channel — a missed or closed chat about a fault becomes a ticket.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from '@kosh/server/orm';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['livechat.manager'] } as const;

type Model = {
  search(q: unknown): Promise<{ readonly ids: readonly number[] }>;
  create(rows: readonly unknown[]): Promise<{ readonly ids: readonly number[] }>;
};

export async function livechatHelpdeskDemo(ctx: DemoContext): Promise<string> {
  return ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const channels = env.model('livechat.channel' as never) as unknown as Model;
    const [channel] = (await channels.search({ limit: 1, order: ['id'] })).ids;
    if (channel === undefined) return 'Live chat with Helpdesk: no chat channel to route';
    await (env.model('livechat.rule' as never) as unknown as Model).create([
      {
        name: 'Faults and refunds',
        channel,
        sequence: 10,
        on: 'any',
        keywords: 'broken, not working, refund, warranty, ভাঙা',
        target: 'helpdesk.ticket',
      },
    ]);
    return 'Live chat with Helpdesk: a rule making chats about faults Helpdesk tickets';
  });
}
