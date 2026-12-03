/**
 * The data layer of referrals (RFC 0041 item 6, part 2). An opening may carry a **referral bonus**, an applicant may
 * be **referred by** an employee. Hired, a referred applicant makes a **referral**, due at the end of the probation
 * the company sets; on its due day the bonus becomes a **payroll input** of the referrer, once — or, when the person
 * hired left before, the referral lapses and says why.
 */
import { hrShutro } from '@kosh/hr';
import { payrollShutro } from '@kosh/payroll';
import { recruitmentShutro } from '@kosh/recruitment';
import { type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { defineModel, defineModule, type Env, extendModel, f } from './.kosh/bindings.js';

type Decimal = ReturnType<typeof orm.toDecimal>;
const zero: Decimal = orm.toDecimal('0');
const READ = ['read'] as const;
const me = { $env: 'uid' } as const;
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;

export const OpeningReferral = extendModel('hiring.opening', {
  fields: {
    referralBonus: f.decimal({
      scale: 2,
      default: '0',
      label: 'Referral bonus',
      help: 'Paid through payroll to the employee who referred the person hired, once they pass probation; none when 0.',
    }),
  },
});

export const ApplicantReferral = extendModel('hiring.applicant', {
  fields: {
    referredBy: f.many2one('hr.employee', {
      ondelete: 'set null',
      label: 'Referred by',
      help: 'The employee who referred this applicant: hired, they earn the opening’s referral bonus after probation.',
    }),
  },
});

export const CompanyReferral = extendModel('res.company', {
  fields: {
    referralMonths: f.integer({
      default: 3,
      label: 'Referral bonus after (months)',
      help: 'How long a person hired stays before the referral bonus is paid: the probation.',
    }),
  },
});

export const HrReferral = defineModel('hr.referral', {
  label: 'Referral',
  recName: 'name',
  order: ['dueDate desc', 'id desc'],
  companyScoped: { required: true },
  access: {
    'hr.user': READ,
    'hiring.manager': READ,
    'hr.manager': [...READ, 'export'],
  },
  rules: {
    // A referrer reads their own; Hiring and HR managers read all.
    own: { groups: ['hr.user'], perms: ['read'], domain: { 'referrer.user': me } },
    hiring: { groups: ['hiring.manager'], perms: ['read'], domain: {} },
    all: { groups: ['hr.manager'], perms: ['read'], domain: {} },
  },
  fields: {
    name: f.char({
      required: true,
      readonly: true,
      sequence: { code: 'hr.referral' },
      label: 'Reference',
    }),
    applicant: f.many2one('hiring.applicant', {
      required: true,
      ondelete: 'cascade',
      index: 'unique',
    }),
    referrer: f.many2one('hr.employee', {
      required: true,
      ondelete: 'restrict',
      label: 'Referred by',
    }),
    hired: f.many2one('hr.employee', {
      required: true,
      ondelete: 'restrict',
      label: 'Hired',
    }),
    opening: f.many2one('hiring.opening', { ondelete: 'set null' }),
    bonus: f.decimal({ scale: 2, required: true, label: 'Bonus' }),
    hireDate: f.date({ required: true, label: 'Hired on' }),
    dueDate: f.date({
      required: true,
      label: 'Due on',
      help: 'The end of the probation: the bonus is paid then, if the person hired is still with the company.',
    }),
    state: f.selection(
      { waiting: 'Waiting', paid: 'Paid', lapsed: 'Lapsed' },
      {
        required: true,
        default: 'waiting',
        label: 'Status',
        help: 'Waiting for the end of the probation; paid through payroll; or lapsed, the person hired having left before.',
        groups: { write: [...SYSTEM] },
      },
    ),
    payrollInput: f.many2one('payroll.input', {
      ondelete: 'set null',
      label: 'Payroll input',
      help: 'The input the bonus is paid through, in the month it fell due.',
      groups: { write: [...SYSTEM] },
    }),
    reason: f.char({ label: 'Why lapsed', groups: { write: [...SYSTEM] } }),
  },
});

/** A date-only value as `YYYY-MM-DD`. */
function isoDay(v: unknown): string {
  if (!(v instanceof Date)) return String(v ?? '').slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
}

/** `day` plus `months`, on the same day of the month or the month's last. */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

/**
 * A hired applicant referred by an employee makes its referral, once, when the opening carries a bonus — due at the
 * end of the company's probation. **As the system.** Returns the referral, or null.
 */
export async function referralFor(su: Env, applicantId: number): Promise<number | null> {
  const [applicant] = await su
    .model('hiring.applicant')
    .browse([applicantId as never])
    .load({ employee: true, referredBy: true, opening: true, company: true });
  if (applicant === undefined || applicant.employee === null || applicant.referredBy === null)
    return null;
  if (applicant.referredBy.id === applicant.employee.id) return null;
  const bonus = applicant.opening?.referralBonus ?? zero;
  if (bonus.lte(zero)) return null;
  const [already] = await su
    .model('hr.referral')
    .search({ where: { applicant: applicant.id } as never, limit: 1 });
  if (already !== undefined) return null;
  const [company] = await su.model('res.company').browse([applicant.company.id]).load({});
  const hireDate = isoDay(applicant.employee.hireDate ?? su.today());
  const made = await su.model('hr.referral').create([
    {
      applicant: applicant.id,
      referrer: applicant.referredBy.id,
      hired: applicant.employee.id,
      opening: applicant.opening?.id ?? null,
      bonus: bonus.toString(),
      hireDate,
      dueDate: addMonths(hireDate, company?.referralMonths ?? 3),
      company: applicant.company.id,
    } as never,
  ]);
  await su.flush();
  return made.ids[0] as number;
}

/**
 * Referrals due by `today`, **as the system**: the person hired still with the company — not archived, and either no
 * contract yet or one running — makes the bonus a payroll input of the referrer (`REFERRAL`), once; otherwise the
 * referral lapses with the reason. Returns what was paid and what lapsed.
 */
export async function settleReferrals(
  su: Env,
  today: string,
): Promise<{ paid: number[]; lapsed: number[] }> {
  const due = await (
    await su.model('hr.referral').search({
      where: { state: 'waiting', dueDate: { lte: today } } as never,
    })
  ).load({ hired: true, referrer: true });
  const paid: number[] = [];
  const lapsed: number[] = [];
  for (const r of due) {
    // Read by id: a search would hide an archived employee, which is the point.
    const [hired] = await su.model('hr.employee').browse([r.hired.id]).load({});
    const archived = hired === undefined || hired.active === false;
    const contracts = await su
      .model('hr.contract')
      .search({ where: { employee: r.hired.id } as never });
    const loaded = await contracts.load({});
    const running = [...loaded].some((c) => c.state === 'running');
    const gone = archived || (loaded.length > 0 && !running);
    const one = su.model('hr.referral').browse([r.id]);
    if (gone) {
      await one.write({
        state: 'lapsed',
        reason: `${r.hired.name} left before the end of the probation.`,
      } as never);
      lapsed.push(r.id as number);
      continue;
    }
    const input = await su.model('payroll.input').create([
      {
        employee: r.referrer.id,
        company: r.company.id,
        date: today,
        code: 'REFERRAL',
        amount: r.bonus.toFixed(2),
        note: `Referral of ${r.hired.name} (${r.name})`,
      } as never,
    ]);
    await one.write({ state: 'paid', payrollInput: input.ids[0] } as never);
    paid.push(r.id as number);
  }
  await su.flush();
  for (const id of paid) await su.emit('hr.referral.paid', { id });
  return { paid, lapsed };
}

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [hrShutro, recruitmentShutro, payrollShutro];
const MODELS = [HrReferral] as const;
const EXTENSIONS = [OpeningReferral, ApplicantReferral, CompanyReferral] as const;

export const hrReferralShutro: Module<typeof MODELS, readonly ModuleBase[], typeof EXTENSIONS> =
  defineModule({
    name: 'hr_referral',
    version: '0.1.0',
    depends: DEPENDS,
    sequences: [
      orm.defineSequence({
        code: 'hr.referral',
        prefix: 'REF/{year}/',
        padding: 5,
        reset: 'yearly',
      }),
    ],
    models: MODELS,
    extensions: EXTENSIONS,
  });
