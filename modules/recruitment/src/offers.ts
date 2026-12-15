/**
 * Offers (RFC 0021, Hiring step 2): what a candidate is offered — the salary, the joining date, how long the offer
 * stands and its terms —, printed as an offer letter and emailed to them. Made, offered, accepted or declined by
 * hiring managers only (the salary is theirs). Accepted, Hire takes its joining date and drafts the Workforce
 * contract with its salary.
 */
import { emitting } from '@kosh/server';
import { orm } from '@kosh/server/orm';
import { check, compute, defineModel, type Env, f, records } from './.kosh/bindings.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;

/** A date as `YYYY-MM-DD` (date-only values read back are local midnights). */
const iso = (v: unknown): string => {
  if (!(v instanceof Date)) return String(v ?? '');
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
};

/** The states an applicant has an offer in: one at a time. */
export const OPEN_OFFER = ['draft', 'offered', 'accepted'] as const;

export const HiringOffer = defineModel('hiring.offer', {
  label: 'Offer',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'salary', 'joiningDate', 'validUntil'],
  access: { 'hiring.manager': [...ALL, 'export', 'import'] },
  fields: {
    name: f.char({ required: true, sequence: 'hiring.offer', label: 'Reference' }),
    applicant: f.many2one('hiring.applicant', { required: true, ondelete: 'cascade', index: true }),
    /** The candidate's name and address, kept from the applicant: the letter and the email are addressed by them. */
    candidate: f.char({
      store: true,
      label: 'Candidate',
      ...compute('hiring.offer', 'candidate', ['applicant.name'], (offers) => {
        for (const o of offers) o.candidate = o.applicant.name ?? '';
      }),
    }),
    email: f.char({
      store: true,
      label: 'Email',
      ...compute('hiring.offer', 'email', ['applicant.email'], (offers) => {
        for (const o of offers) o.email = o.applicant.email ?? '';
      }),
    }),
    salary: f.decimal({
      scale: 2,
      required: true,
      label: 'Monthly gross salary',
      help: 'What the candidate is offered a month before deductions; Hire puts it on the contract it drafts.',
    }),
    joiningDate: f.date({ required: true, label: 'Joining date' }),
    validUntil: f.date({
      required: true,
      label: 'Valid until',
      help: 'The last day the candidate may accept; after it the offer lapses.',
    }),
    terms: f.text({
      label: 'Terms',
      help: 'Anything else the letter says: probation, benefits, place.',
    }),
    declineReason: f.char({ label: 'Declined because' }),
    state: f.state({
      help: 'Drafted, then offered to the candidate (printed and emailed), and accepted or declined by them; withdrawn by the company.',
      states: {
        draft: 'Draft',
        offered: 'Offered',
        accepted: 'Accepted',
        declined: 'Declined',
        withdrawn: 'Withdrawn',
      },
      initial: 'draft',
      transitions: {
        offer: emitting('hiring.offer.offered', {
          from: ['draft'],
          to: 'offered',
          guard: records('hiring.offer', (offers) => notOfferable(offers)),
          message:
            'An offer goes to an applicant still in the running, valid until today or later, joining on or after today.',
        }),
        accept: emitting('hiring.offer.accepted', {
          from: ['offered'],
          to: 'accepted',
          guard: records('hiring.offer', (offers) => lapsed(offers)),
          message: 'The offer lapsed: it was valid until a day that has passed. Make a new one.',
        }),
        decline: emitting('hiring.offer.declined', { from: ['offered'], to: 'declined' }),
        withdraw: emitting('hiring.offer.withdrawn', {
          from: ['draft', 'offered'],
          to: 'withdrawn',
        }),
      },
    }),
  },
  sqlConstraints: {
    salaryPositive: { check: orm.sql`salary > 0`, message: 'An offer pays a salary.' },
    validBeforeJoining: {
      check: orm.sql`valid_until <= joining_date`,
      message: 'The offer is accepted on or before the joining date.',
    },
  },
  constraints: {
    // One offer at a time: a new one once the last was declined or withdrawn.
    oneAtATime: {
      ...check('hiring.offer', ['applicant', 'state'], async (offers) =>
        offers.env.asSuperuser({ reason: 'one offer at a time' }, async (su) => {
          const failing: number[] = [];
          for (const o of offers) {
            if (!(OPEN_OFFER as readonly string[]).includes(String(o.state))) continue;
            const other = await su.model('hiring.offer').search({
              where: {
                applicant: o.applicant.id,
                id: { ne: o.id },
                state: { in: [...OPEN_OFFER] },
              },
              limit: 1,
            });
            if (other.length > 0) failing.push(o.id);
          }
          return failing;
        }),
      ),
      message: 'This applicant already has an offer: decline or withdraw it first.',
    },
    declinedWithReason: {
      ...check('hiring.offer', ['state', 'declineReason'], async (offers) =>
        [...offers]
          .filter((o) => o.state === 'declined' && (o.declineReason ?? '').trim() === '')
          .map((o) => o.id),
      ),
      message: 'A declined offer says why: write it, then press Declined.',
    },
    // What was offered stays as it was offered.
    frozenOnceOffered: {
      ...check(
        'hiring.offer',
        ['salary', 'joiningDate', 'validUntil', 'terms', 'applicant'],
        async (offers) => {
          await offers.load(['state']);
          return [...offers].filter((o) => o.state !== 'draft').map((o) => o.id);
        },
      ),
      message: 'An offer made is not changed: withdraw it and make a new one.',
    },
  },
});

/** Offers that cannot be made: the applicant refused or hired, or dates already past. */
async function notOfferable(offers: unknown): Promise<number[]> {
  const { env, ids } = offers as { env: Env; ids: readonly number[] };
  const today = iso(env.today());
  return env.asSuperuser({ reason: 'whether an offer can be made' }, async (su) => {
    const set = su.model('hiring.offer').browse([...ids] as never);
    await set.load(['validUntil', 'joiningDate']);
    const loaded = await set.load({ applicant: ['refused', 'employee'] });
    return [...loaded]
      .filter(
        (o) =>
          o.applicant.refused === true ||
          o.applicant.employee !== null ||
          iso(o.validUntil) < today ||
          iso(o.joiningDate) < today,
      )
      .map((o) => o.id as number);
  });
}

/** Offers past their last valid day. */
async function lapsed(offers: unknown): Promise<number[]> {
  const { env, ids } = offers as { env: Env; ids: readonly number[] };
  const today = iso(env.today());
  const loaded = await env
    .model('hiring.offer')
    .browse([...ids] as never)
    .load(['validUntil']);
  return [...loaded].filter((o) => iso(o.validUntil) < today).map((o) => o.id as number);
}
