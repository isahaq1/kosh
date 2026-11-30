/**
 * Campaigns' demo data (RFC 0008 §5.8): a newsletter list with a few subscribers — one who unsubscribed —, an
 * address nobody writes to, and a campaign drafted with two subjects to try.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';
import { addressCampaign, refreshStats } from './module.js';

const MITA = { login: 'mita', name: 'Mita Rahman', groups: ['marketing.manager'] } as const;

export async function marketingDemo(ctx: DemoContext): Promise<string> {
  await ctx.as(MITA, async (raw) => {
    const env = raw as Env;
    const [newsletter] = (
      await env.model('marketing.list').create([
        {
          name: 'Newsletter',
          description: 'People who asked for our monthly news and offers.',
        },
      ])
    ).ids;
    if (newsletter === undefined) return;
    await env.model('marketing.subscriber').create([
      { list: newsletter, email: 'nadia@example.com', name: 'Nadia Karim' },
      { list: newsletter, email: 'tanvir@example.com', name: 'Tanvir Ahmed', language: 'bn' },
      { list: newsletter, email: 'sadia@example.com', name: 'Sadia Islam' },
      {
        list: newsletter,
        email: 'imran@example.com',
        name: 'Imran Hossain',
        state: 'unsubscribed',
        note: 'Asked by phone',
      },
    ]);
    await env
      .model('marketing.suppression')
      .create([{ email: 'legal@example.org', reason: 'complaint', note: 'Do not contact' }]);
    await env.model('marketing.campaign').create([
      {
        name: 'Winter offer',
        subject: '{{first_name|Hello}}, winter prices are here',
        subjectB: '15% off until Friday',
        preheader: 'Three days only, on everything in stock.',
        body: '<p>Dear {{name|customer}},</p><p>Until Friday, everything in stock is <strong>15% off</strong>.</p><p><a href="https://example.com/offers">See the offers</a></p>',
        lists: { set: [newsletter] },
      } as never,
    ]);
    // Last month's campaign, to the newsletter and the contacts tagged as customers: sent, opened, clicked.
    const tags = (await env.model('res.partner.tag').search({ limit: 1, order: ['id'] } as never))
      .ids;
    const [eid] = (
      await env.model('marketing.campaign').create([
        {
          name: 'Eid greetings',
          subject: 'Eid Mubarak from Padma Traders',
          preheader: 'Our offices close for three days.',
          body: '<p>Eid Mubarak, {{first_name|friend}}!</p><p>We are closed from Tuesday to Thursday. <a href="https://example.com/hours">Opening hours</a> · <a href="https://example.com/offers">Eid offers</a></p>',
          lists: { set: [newsletter] },
          tags: { set: [...tags] },
        } as never,
      ])
    ).ids;
    if (eid === undefined) return;
    // Sending needs a mail server, which a demo has not: the sending job's records are written as it would.
    await env.asSuperuser({ reason: 'demo: a campaign sent last month' }, async (su) => {
      await su.flush();
      await su.sql`UPDATE marketing_campaign SET state = 'sending' WHERE id = ${eid}`;
      await addressCampaign(su, eid);
      const sent = new Date(`${ctx.date(-30)}T04:00:00Z`);
      await su.sql`UPDATE marketing_delivery SET state = 'sent', sent_at = ${sent}
                    WHERE campaign_id = ${eid} AND state = 'queued'`;
      // Two read it, one of them clicked the offers.
      await su.sql`UPDATE marketing_delivery SET opens = 1, opened_at = ${sent}
                    WHERE id IN (SELECT id FROM marketing_delivery WHERE campaign_id = ${eid} AND state = 'sent'
                                 ORDER BY id LIMIT 2)`;
      await su.sql`UPDATE marketing_delivery SET clicked_at = ${sent}
                    WHERE id IN (SELECT id FROM marketing_delivery WHERE campaign_id = ${eid} AND state = 'sent'
                                 ORDER BY id LIMIT 1)`;
      await su.sql`UPDATE marketing_link SET clicks = 1 WHERE campaign_id = ${eid} AND position = 1`;
      await su.sql`UPDATE marketing_campaign SET state = 'sent', sent_at = ${sent} WHERE id = ${eid}`;
      await refreshStats(su, eid);
    });
  });
  return 'Campaigns: a newsletter list with subscribers, a never-email address, a drafted campaign with two subjects, and a campaign sent last month, opened and clicked';
}
