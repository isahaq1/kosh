/**
 * Approvals' demo data (RFC 0008 §5.8): Rahim's business trip to the Sylhet farm, submitted and waiting for his
 * category's approvers, and a draft purchase request — so the inbox, My requests and the overview have something
 * to show.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { decide, requestsOf } from '@kosh/permissions';
import type { Env } from './.kosh/bindings.js';

const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['base.user'] } as const;
/** The Approvals manager who sets the rules, and the backup who decides when the approver is away. */
const NADIA = { login: 'nadia', name: 'Nadia Islam', groups: ['approvals.manager'] } as const;
const OMAR = { login: 'omar', name: 'Omar Faruk', groups: ['approvals.manager'] } as const;

type DecideEnv = Parameters<typeof decide>[0];

/**
 * The approval matrix in use: a Training category decided by named people with a backup and an extra
 * approver, its policy kept to the companies of a segment, Nadia away next week with Omar deciding for her, and
 * a training request Omar approved as her backup.
 */
async function matrix(ctx: DemoContext): Promise<void> {
  const omar = await ctx.as(OMAR, async (raw) => (raw as Env).userId as unknown as number);
  const rahim = await ctx.as(RAHIM, async (raw) => (raw as Env).userId as unknown as number);
  const category = await ctx.as(NADIA, async (raw) => {
    const env = raw as Env;
    const nadia = env.userId as unknown as number;
    const company = env.companyRef as unknown as number;
    const [segment] = (
      await env
        .model('res.segment')
        .create([{ name: 'Dhaka group', code: 'DHK', companies: { set: [company] } } as never])
    ).ids;
    const [made] = (
      await env.model('approval.category').create([
        {
          name: 'Training',
          code: 'TRAIN',
          sequence: 40,
          description: 'The course, its dates and its fee.',
          askAmount: 'required',
          askPeriod: 'required',
        } as never,
      ])
    ).ids;
    const [policy] = (
      await env.model('approval.policy').create([
        {
          name: 'Requests: Training',
          targetModel: 'approval.ask',
          condition: { category: made },
          segment,
          companies: { set: [company] },
          onApproved: 'approve',
          onRejected: 'refuse',
          onSentBack: 'redraft',
          onWithdrawn: 'redraft',
        } as never,
      ])
    ).ids;
    await env.model('approval.level').create([
      {
        policy,
        sequence: 10,
        name: 'Training coordinator',
        approverKind: 'users',
        approverUsers: { set: [nadia] },
        backupUsers: { set: [omar] },
        extraUsers: { set: [] },
      } as never,
      {
        policy,
        sequence: 20,
        name: 'Fee above 50 000',
        approverKind: 'role',
        approverRole: 'approvals.manager',
        condition: { amount: { gt: '50000' } },
        extraUsers: { set: [nadia] },
      } as never,
    ]);
    await env
      .model('approval.category')
      .browse([made as never])
      .write({ policy } as never);
    // Away next week: Omar decides what reaches her.
    await env.model('approval.delegation').create([
      {
        user: nadia,
        delegate: omar,
        dateFrom: ctx.date(7),
        dateTo: ctx.date(11),
        note: 'Annual leave — Cox’s Bazar.',
      } as never,
    ]);
    return made as number;
  });
  // Rahim asks; Omar, the level's backup, approves it.
  const ask = await ctx.as(RAHIM, async (raw) => {
    const env = raw as Env;
    const made = await env.model('approval.ask').create([
      {
        category,
        title: 'Excel for accountants, BIM Dhaka',
        description: 'A three-day course on reconciliations and pivot tables.',
        amount: '12500',
        dateFrom: ctx.date(14),
        dateTo: ctx.date(16),
      } as never,
    ]);
    await env.model('approval.ask').browse(made.ids).submit();
    return made.ids[0] as number;
  });
  void rahim;
  await ctx.as(OMAR, async (raw) => {
    const env = raw as unknown as DecideEnv;
    for (const r of (await requestsOf(env, 'approval.ask', ask)).filter(
      (x) => x.state === 'pending',
    ))
      await decide(env, r.id, 'approve', 'Approved as Nadia’s backup: within the training budget.');
  });
}

export async function approvalsDemo(ctx: DemoContext): Promise<string> {
  await ctx.as(RAHIM, async (raw) => {
    const env = raw as Env;
    const categories = await env
      .model('approval.category')
      .search({ where: { code: { in: ['TRIP', 'PR'] } } as never })
      .then((r) => r.load(['code']));
    const byCode = new Map([...categories].map((c) => [c.code, c.id]));
    const trip = byCode.get('TRIP');
    const purchase = byCode.get('PR');
    if (trip !== undefined) {
      const made = await env.model('approval.ask').create([
        {
          category: trip,
          title: 'Visit the Sylhet farm',
          description: 'Check the new sheds before the first flock arrives.',
          amount: '15000',
          dateFrom: ctx.date(7),
          dateTo: ctx.date(9),
          location: 'Sylhet',
        },
      ]);
      await env.model('approval.ask').browse(made.ids).submit();
    }
    if (purchase !== undefined)
      await env.model('approval.ask').create([
        {
          category: purchase,
          title: 'Feeders for shed 3',
          lines: {
            create: [
              { name: 'Feeder, 12 kg', quantity: '40', priceUnit: '650' },
              { name: 'Drinker, 8 l', quantity: '40', priceUnit: '420' },
            ],
          },
        },
      ]);
  });
  await matrix(ctx);
  return 'Approvals: a business trip waiting for approval, a draft purchase request, a Training category with named approvers, a backup and a segment, a delegation, a training request approved by the backup.';
}
