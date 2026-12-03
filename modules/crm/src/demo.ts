/**
 * Pipeline's demo data (RFC 0008 §5.8): Dina's deals across the stages — a new lead, a proposal with its revenue
 * and close date, a won deal and a lost one with its reason — so the board and the forecast have something to show.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { idByName } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';
import { scoreDeals } from './scoring.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['crm.manager'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['crm.user'] } as const;

export async function crmDemo(ctx: DemoContext): Promise<string> {
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const stage = (name: string) => idByName(env as never, 'crm.stage', name);
    const reason = await idByName(env as never, 'crm.lost.reason', 'Too expensive');
    await env.model('crm.deal').create([
      {
        name: 'Office furniture for Meghna Bank',
        companyName: 'Meghna Bank',
        contactName: 'Farhana Ali',
        email: 'farhana@meghnabank.example',
        stage: (await stage('New')) as never,
        source: 'website',
      },
      {
        name: 'Annual supply contract, Bengal Steel',
        companyName: 'Bengal Steel',
        stage: (await stage('Proposal')) as never,
        probability: 60,
        expectedRevenue: '1250000',
        closeDate: ctx.date(20),
        priority: 'very_good',
        source: 'referral',
      },
      {
        name: 'Laptops for Padma Textiles',
        companyName: 'Padma Textiles',
        stage: (await stage('Won')) as never,
        probability: 100,
        expectedRevenue: '480000',
        closeDate: ctx.date(-5),
      },
      {
        name: 'Printers for Rupsha Ltd',
        companyName: 'Rupsha Ltd',
        stage: (await stage('Qualified')) as never,
        lost: true,
        lostReason: reason as never,
      },
    ]);
  });
  // A sales team that takes the website's enquiries and gives them out in turn; the open deals are its own.
  const rahim = await ctx.as(RAHIM, async (raw) => (raw as Env).uid as unknown as number);
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const teams = await env.model('crm.team').create([
      {
        name: 'Field sales',
        leader: env.uid,
        assignment: 'turn',
        intake: true,
        monthlyTarget: '2000000',
        members: { set: [env.uid, rahim] },
      },
    ] as never);
    await env.flush();
    const open = await env.model('crm.deal').search({ where: { lost: false } as never });
    await open.write({ team: teams.ids[0] } as never);
    await env.flush();
  });
  // Scoring rules (RFC 0041 item 7), and the open deals scored by them — as the subscriber would.
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    await env.model('crm.score.rule').create([
      {
        name: 'Came from the website',
        field: 'source',
        operator: 'is',
        value: 'website',
        points: 20,
      },
      {
        name: 'Referred by somebody',
        field: 'source',
        operator: 'is',
        value: 'referral',
        points: 30,
      },
      {
        name: 'Worth 500 000 or more',
        field: 'revenue',
        operator: 'gte',
        value: '500000',
        points: 25,
      },
      { name: 'An existing customer', field: 'partner', operator: 'set', points: 15 },
      { name: 'No phone number', field: 'phone', operator: 'unset', points: -10 },
    ] as never);
    await env.flush();
  });
  await ctx.system('pipeline demo: deals scored', async (raw) => {
    await scoreDeals(raw as Env, null);
  });
  return 'Pipeline: 4 deals across the stages, a sales team that takes enquiries in turn, and 5 scoring rules.';
}
