/**
 * Leave allocations (RFC 0021, Workforce step 2): days of a leave type given to one person for one year, on top of
 * the type's days per year — or taken from them, when the number is negative (a part-time contract, a late joiner).
 * A type whose days per year are 0 is then given only by allocation. Archived allocations no longer count.
 */
import { orm } from '@kosh/server/orm';
import { defineModel, type Env, f } from './.kosh/bindings.js';

const READ = ['read'] as const;
const ALL = ['read', 'write', 'create', 'unlink'] as const;
const me = { $env: 'uid' } as const;

/** A date as `YYYY-MM-DD` (date-only values read back are local midnights). */
const iso = (v: unknown): string => {
  if (!(v instanceof Date)) return String(v ?? '');
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
};

export const HrLeaveAllocation = defineModel('hr.leave.allocation', {
  label: 'Leave allocation',
  order: ['year desc', 'id desc'],
  archivable: true,
  companyScoped: { required: true },
  access: { 'hr.user': READ, 'hr.manager': [...ALL, 'export', 'import'] },
  rules: {
    own: { groups: ['hr.user'], perms: ['read'], domain: { 'employee.user': me } },
    team: { groups: ['hr.user'], perms: ['read'], domain: { 'employee.manager.user': me } },
    // Whoever decides the person's leave reads the days they were given.
    approver: { groups: ['hr.user'], perms: ['read'], domain: { 'employee.leaveApprover': me } },
    all: { groups: ['hr.manager'], perms: [...ALL], domain: {} },
  },
  fields: {
    employee: f.many2one('hr.employee', { required: true, ondelete: 'cascade', index: true }),
    type: f.many2one('hr.leave.type', {
      required: true,
      ondelete: 'restrict',
      label: 'Leave type',
    }),
    year: f.integer({
      required: true,
      default: (env: Env) => Number(iso(env.today()).slice(0, 4)),
      label: 'Year',
      help: 'The calendar year the days are for.',
    }),
    days: f.decimal({
      scale: 1,
      required: true,
      label: 'Days',
      help: 'Days given on top of the type’s days per year; a negative number takes days away.',
    }),
    note: f.char({ label: 'Why', help: 'Why these days were given or taken away.' }),
  },
  sqlConstraints: {
    sensibleYear: {
      check: orm.sql`year BETWEEN 2000 AND 2100`,
      message: 'The year of an allocation is a calendar year, such as 2026.',
    },
    notNothing: {
      check: orm.sql`days <> 0`,
      message: 'An allocation gives or takes away some days.',
    },
  },
});

/**
 * The days allocated to each `employee:type:year` key given, by the person's active allocations, as `env` reads
 * them: the person, their manager, their leave approver and HR read them all.
 */
export async function allocatedDays(
  env: Env,
  keys: readonly { employee: number; type: number; year: number }[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (keys.length === 0) return out;
  const people = [...new Set(keys.map((k) => k.employee))];
  const found = await env.model('hr.leave.allocation').search({
    where: { employee: { in: people as never } },
  });
  for (const a of (await found.load(['employee', 'type', 'year', 'days'])).read([
    'employee',
    'type',
    'year',
    'days',
  ])) {
    const key = `${a['employee']}:${a['type']}:${a['year']}`;
    out.set(key, (out.get(key) ?? 0) + Number(a['days'] ?? 0));
  }
  return out;
}
