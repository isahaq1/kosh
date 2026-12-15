/**
 * Hiring's demo data (RFC 0008 §5.8): Dina's opening for the Accountant position of Finance with three applicants
 * across the stages, and a scorecard for the one in interview.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { idByName, maybeIdByName } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';

const DINA = {
  login: 'dina',
  name: 'Dina Rahman',
  groups: ['hiring.manager', 'hr.manager'],
} as const;

export async function recruitmentDemo(ctx: DemoContext): Promise<string> {
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const stage = (name: string) => idByName(env as never, 'hiring.stage', name) as Promise<never>;
    // The Accountant position of Finance (Workforce's demo makes it), else a new one.
    const department = await maybeIdByName(env as never, 'hr.department', 'Finance');
    const job =
      (await maybeIdByName(env as never, 'hr.job', 'Accountant')) ??
      (await env.model('hr.job').create([{ name: 'Accountant', department } as never])).ids[0] ??
      null;
    const opening = (
      await env.model('hiring.opening').create([
        {
          name: 'Accountant',
          headcount: 2,
          job,
          department,
          description:
            'Two accountants for the Dhaka office: VAT returns, bank reconciliations, month-end closing.',
        } as never,
      ])
    ).ids[0];
    if (opening === undefined) return;
    const applicants = await env.model('hiring.applicant').create([
      {
        name: 'Nusrat Jahan',
        email: 'nusrat@example.test',
        opening,
        stage: await stage('Interview'),
        source: 'linkedin',
      },
      {
        name: 'Arif Hossain',
        email: 'arif@example.test',
        opening,
        stage: await stage('Screening'),
        source: 'referral',
      },
      {
        name: 'Tania Akter',
        email: 'tania@example.test',
        opening,
        stage: await stage('New'),
        source: 'website',
      },
    ]);
    const first = applicants.ids[0];
    if (first !== undefined)
      await env.model('hiring.scorecard').create([
        {
          applicant: first,
          score: 4,
          recommendation: 'yes',
          notes: 'Strong on VAT and reconciliations.',
        },
      ]);
    // Nusrat is offered the position and has not answered yet.
    if (first !== undefined) {
      await env
        .model('hiring.applicant')
        .browse([first])
        .write({ stage: await stage('Offer') });
      const offer = await env.model('hiring.offer').create([
        {
          applicant: first,
          salary: '65000',
          joiningDate: ctx.date(30),
          validUntil: ctx.date(10),
          terms: 'Six months of probation; a festival bonus twice a year.',
        } as never,
      ]);
      // Saved as drafted first: what is offered is fixed from then on.
      await env.flush();
      await env.model('hiring.offer').browse(offer.ids).offer();
    }
  });
  return 'Hiring: an opening for the Accountant position with 3 applicants, a scorecard and an offer waiting for an answer.';
}
