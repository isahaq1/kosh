/**
 * Appraisals' demo data (RFC 0008 §5.8): two kinds of skill with their levels and the skills of Dina, Rahim and Sumi,
 * and this year's annual cycle opened — an appraisal for everyone who has a manager. Dina reviews her team: Rahim's
 * appraisal is completed — goals agreed, his self review, her scores, review and rating —, Sumi's waits for her
 * self review.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';

const HASINA = { login: 'hasina', name: 'Hasina Akter', groups: ['hr_appraisal.manager'] } as const;
const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['hr_appraisal.user'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['hr_appraisal.user'] } as const;
const SUMI = { login: 'sumi', name: 'Sumi Begum', groups: ['hr_appraisal.user'] } as const;

const GOALS = [
  { name: 'Stock counts within 1% of the books', weight: '3' },
  { name: 'Receipts entered the day they arrive', weight: '2' },
  { name: 'Train a new store assistant', weight: '1' },
] as const;

export async function hrAppraisalDemo(ctx: DemoContext): Promise<string> {
  const uid = async (user: typeof RAHIM | typeof SUMI | typeof DINA) =>
    ctx.as(user, async (raw) => (raw as Env).userId);
  const users = { dina: await uid(DINA), rahim: await uid(RAHIM), sumi: await uid(SUMI) };
  const cycle = await ctx.as(HASINA, async (raw) => {
    const env = raw as Env;
    await env.model('hr.skill.type').create([
      {
        name: 'Languages',
        levels: {
          create: [
            { name: 'Basic', progress: 25 },
            { name: 'Working', progress: 60 },
            { name: 'Fluent', progress: 100 },
          ],
        },
        skills: { create: [{ name: 'English' }, { name: 'Bangla' }] },
      },
      {
        name: 'Office tools',
        levels: {
          create: [
            { name: 'Learning', progress: 30 },
            { name: 'Independent', progress: 70 },
            { name: 'Teaches others', progress: 100 },
          ],
        },
        skills: { create: [{ name: 'Spreadsheets' }, { name: 'Presentations' }] },
      },
    ] as never);
    await env.flush();
    const idOf = async (model: 'hr.skill' | 'hr.skill.level', name: string) =>
      (await env.model(model).search({ where: { name } as never, limit: 1 })).ids[0];
    const employeeOf = async (user: unknown) =>
      (await env.model('hr.employee').search({ where: { user } as never, limit: 1 })).ids[0];
    // Each person's skills, kept by HR.
    const skills: [unknown, string, string][] = [
      [users.dina, 'Spreadsheets', 'Teaches others'],
      [users.dina, 'English', 'Fluent'],
      [users.rahim, 'Spreadsheets', 'Independent'],
      [users.rahim, 'English', 'Working'],
      [users.rahim, 'Bangla', 'Fluent'],
      [users.sumi, 'Presentations', 'Learning'],
      [users.sumi, 'Bangla', 'Fluent'],
    ];
    for (const [user, skill, level] of skills) {
      const employee = await employeeOf(user);
      if (employee === undefined) continue;
      await env.model('hr.employee.skill').create([
        {
          employee,
          skill: await idOf('hr.skill', skill),
          level: await idOf('hr.skill.level', level),
        } as never,
      ]);
    }
    const year = Number(String(ctx.date(0)).slice(0, 4));
    const made = await env.model('hr.appraisal.cycle').create([
      {
        name: `Annual review ${year}`,
        dateFrom: `${year}-01-01`,
        dateTo: `${year}-12-31`,
        dateDue: ctx.date(30),
      },
    ] as never);
    await env.flush();
    // Opening it makes the appraisals: one per person with a manager, reviewed by that manager.
    await env.model('hr.appraisal.cycle').browse(made.ids).launch();
    return made.ids[0];
  });
  if (cycle === undefined) return 'Appraisals: skills only (no cycle was made).';
  /** The appraisal of the cycle for this person, as the acting user sees it. */
  const appraisalOf = async (env: Env, user: unknown) =>
    (
      await env.model('hr.appraisal').search({
        where: { cycle, 'employee.user': user } as never,
        limit: 1,
      })
    ).ids[0];
  // Dina agrees the goals with her team and asks for their self reviews.
  const mine = await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const out: Record<string, number> = {};
    for (const key of ['rahim', 'sumi'] as const) {
      const id = await appraisalOf(env, users[key]);
      if (id === undefined) continue;
      out[key] = id as number;
      await env
        .model('hr.appraisal.goal')
        .create(GOALS.map((g) => ({ appraisal: id, name: g.name, weight: g.weight })) as never);
      await env.flush();
      await env
        .model('hr.appraisal')
        .browse([id] as never)
        .begin();
    }
    return out;
  });
  const rahimAppraisal = mine['rahim'];
  if (rahimAppraisal === undefined) return 'Appraisals: skills, and the annual cycle opened.';
  // Rahim writes his own words and scores, and submits.
  await ctx.as(RAHIM, async (raw) => {
    const env = raw as Env;
    const goals = await env
      .model('hr.appraisal.goal')
      .search({ where: { appraisal: rahimAppraisal } as never, order: ['id asc'] });
    for (const [i, g] of goals.ids.entries())
      await env
        .model('hr.appraisal.goal')
        .browse([g])
        .write({ selfScore: ['90', '75', '100'][i] ?? '80' } as never);
    await env
      .model('hr.appraisal')
      .browse([rahimAppraisal] as never)
      .write({
        selfReview:
          'The monthly counts at the Tejgaon store matched the books every month but March. Receipts slipped during Eid week; I want to learn the replenishment screen next year.',
      } as never);
    await env.flush();
    await env
      .model('hr.appraisal')
      .browse([rahimAppraisal] as never)
      .submit();
  });
  // Dina scores, reviews, rates and completes it.
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const goals = await env
      .model('hr.appraisal.goal')
      .search({ where: { appraisal: rahimAppraisal } as never, order: ['id asc'] });
    for (const [i, g] of goals.ids.entries())
      await env
        .model('hr.appraisal.goal')
        .browse([g])
        .write({
          score: ['85', '70', '100'][i] ?? '80',
          comment: ['Reliable counts.', 'Eid week aside, on time.', 'Mitu now works alone.'][i],
        } as never);
    await env
      .model('hr.appraisal')
      .browse([rahimAppraisal] as never)
      .write({
        managerReview:
          'Rahim keeps the store in order and the counts honest. Next year: receipts on the day, every week of the year, and the replenishment screen.',
        rating: 'exceeds',
      } as never);
    await env.flush();
    await env
      .model('hr.appraisal')
      .browse([rahimAppraisal] as never)
      .complete();
  });
  return 'Appraisals: two kinds of skill with their levels and 7 skills of people, the annual cycle opened — Rahim’s appraisal completed with goals, scores and a rating, Sumi’s waiting for her self review.';
}
