/**
 * Live chat with Pipeline's demo data: a routing rule on the website's chat channel — a chat asking for prices from the pricing page becomes a deal.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from '@kosh/server/orm';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['livechat.manager'] } as const;

type Model = {
  search(q: unknown): Promise<{ readonly ids: readonly number[] }>;
  create(rows: readonly unknown[]): Promise<{ readonly ids: readonly number[] }>;
};

export async function livechatCrmDemo(ctx: DemoContext): Promise<string> {
  return ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const channels = env.model('livechat.channel' as never) as unknown as Model;
    const [channel] = (await channels.search({ limit: 1, order: ['id'] })).ids;
    if (channel === undefined) return 'Live chat with Pipeline: no chat channel to route';
    await (env.model('livechat.rule' as never) as unknown as Model).create([
      {
        name: 'Price enquiries',
        channel,
        sequence: 20,
        on: 'closed',
        keywords: 'price, quote, quotation, দাম',
        page: '/pricing',
        target: 'crm.deal',
      },
    ]);
    return 'Live chat with Pipeline: a rule making price enquiries Pipeline deals';
  });
}
