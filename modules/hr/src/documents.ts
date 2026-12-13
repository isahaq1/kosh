/**
 * Employee documents (RFC 0021, Workforce step 2): a person's passport, visa, work permit, national ID, driving
 * licence and the like, with their number, dates and the scan attached in the chatter. HR managers keep them; each
 * person reads their own. A document's status follows the calendar — valid, expiring from its reminder days before
 * its last day, expired after it; one that never expires stays valid. The server looks every day; the day a
 * document starts to expire `hr.employee.document.expiring` is emitted and the person and their line manager are
 * told in their language, once per document and expiry: a renewed document is told of again.
 */
import { orm } from '@kosh/server/orm';
import { compute, defineModel, type Env, f } from './.kosh/bindings.js';

const READ = ['read'] as const;
const ALL = ['read', 'write', 'create', 'unlink'] as const;
const SYSTEM = ['base.admin'] as const;
const me = { $env: 'uid' } as const;

export const EMPLOYEE_DOCUMENT_KINDS = {
  passport: 'Passport',
  visa: 'Visa',
  work_permit: 'Work permit',
  residence_permit: 'Residence permit',
  national_id: 'National ID',
  driving_licence: 'Driving licence',
  certificate: 'Certificate or licence',
  medical: 'Medical fitness',
  other: 'Other',
} as const;

/** A date as `YYYY-MM-DD` (date-only values read back are local midnights). */
const iso = (v: unknown): string => {
  if (!(v instanceof Date)) return String(v ?? '');
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${v.getFullYear()}-${pad(v.getMonth() + 1)}-${pad(v.getDate())}`;
};

const addDays = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** What a document is on a day: valid, about to expire (within its reminder days), or expired. */
export function documentStatus(
  expiresOn: string | null,
  remindDays: number,
  today: string,
): 'valid' | 'expiring' | 'expired' {
  if (expiresOn === null || expiresOn === '') return 'valid';
  if (expiresOn < today) return 'expired';
  return addDays(today, Math.max(0, remindDays)) >= expiresOn ? 'expiring' : 'valid';
}

export const HrEmployeeDocument = defineModel('hr.employee.document', {
  label: 'Employee document',
  recName: 'name',
  order: ['expiresOn asc', 'id asc'],
  archivable: true,
  companyScoped: { required: true },
  tracking: ['name', 'kind', 'issuedOn', 'expiresOn', 'status'],
  access: { 'hr.user': READ, 'hr.manager': [...ALL, 'export', 'import'] },
  rules: {
    own: { groups: ['hr.user'], perms: ['read'], domain: { 'employee.user': me } },
    all: { groups: ['hr.manager'], perms: [...ALL], domain: {} },
  },
  fields: {
    name: f.char({ required: true, label: 'Number', help: 'The document’s own number.' }),
    employee: f.many2one('hr.employee', { required: true, ondelete: 'cascade', index: true }),
    kind: f.selection(EMPLOYEE_DOCUMENT_KINDS, {
      required: true,
      default: 'passport',
      label: 'Document',
      help: 'Which document it is.',
    }),
    issuedBy: f.char({
      label: 'Issued by',
      help: 'The country or authority that issued it.',
    }),
    issuedOn: f.date({ label: 'Issued on' }),
    expiresOn: f.date({
      label: 'Expires on',
      help: 'Its last valid day; empty: it does not expire.',
    }),
    remindDays: f.integer({
      required: true,
      default: 60,
      label: 'Remind (days before)',
      help: 'The document is *expiring* from this many days before its last day: the person and their manager are told then.',
    }),
    /** The day the server last looked at the document: its status follows the calendar. */
    checkedOn: f.date({ groups: { write: [...SYSTEM] } }),
    /** The expiry the people were told of: a renewed document is told of again. */
    remindedFor: f.date({ groups: { write: [...SYSTEM] } }),
    status: f.selection(
      { valid: 'Valid', expiring: 'Expiring', expired: 'Expired' },
      {
        store: true,
        label: 'Status',
        help: 'By the calendar: expiring from its reminder days before the last day, expired after it; one without an end stays valid.',
        ...compute(
          'hr.employee.document',
          'status',
          ['expiresOn', 'remindDays', 'checkedOn'],
          (documents) => {
            const today = iso(documents.env.today());
            for (const d of documents)
              d.status = documentStatus(
                d.expiresOn === null ? null : iso(d.expiresOn),
                d.remindDays ?? 0,
                today,
              );
          },
        ),
      },
    ),
    note: f.char(),
  },
  sqlConstraints: {
    ordered: {
      check: orm.sql`issued_on IS NULL OR expires_on IS NULL OR expires_on >= issued_on`,
      message: 'A document expires on or after the day it was issued.',
    },
    sane: {
      check: orm.sql`remind_days >= 0`,
      message: 'The reminder days are not negative.',
    },
  },
});

const NOTICES = {
  en: (kind: string, name: string, person: string, date: string, own: boolean, past: boolean) => {
    const when = past ? `expired on ${date}` : `expires on ${date}`;
    return own
      ? `Your ${kind} (${name}) ${when}. ${past ? 'Renew it' : 'Renew it in time'} and give HR the new one.`
      : `${person}’s ${kind} (${name}) ${when}.`;
  },
  bn: (kind: string, name: string, person: string, date: string, own: boolean, past: boolean) => {
    const when = past ? `${date} তারিখে শেষ হয়েছে` : `${date} তারিখে শেষ হবে`;
    return own
      ? `আপনার ${kind} (${name})-এর মেয়াদ ${when}। ${past ? 'নবায়ন করে' : 'সময়মতো নবায়ন করে'} নতুনটি এইচআর-কে দিন।`
      : `${person}-এর ${kind} (${name})-এর মেয়াদ ${when}।`;
  },
} as const;

const KINDS_BN: Readonly<Record<string, string>> = {
  passport: 'পাসপোর্ট',
  visa: 'ভিসা',
  work_permit: 'ওয়ার্ক পারমিট',
  residence_permit: 'রেসিডেন্স পারমিট',
  national_id: 'জাতীয় পরিচয়পত্র',
  driving_licence: 'ড্রাইভিং লাইসেন্স',
  certificate: 'সনদ বা লাইসেন্স',
  medical: 'মেডিকেল ফিটনেস',
  other: 'নথি',
};

/** The notice in the reader's language (Bangla for `bn…`, English otherwise); `past`: it has expired already. */
export function documentNotice(
  lang: string | null | undefined,
  kind: string,
  name: string,
  person: string,
  date: string,
  own: boolean,
  past = false,
): string {
  if (lang?.startsWith('bn') === true)
    return NOTICES.bn(KINDS_BN[kind] ?? 'নথি', name, person, date, own, past);
  const label = (EMPLOYEE_DOCUMENT_KINDS as Record<string, string>)[kind] ?? 'document';
  return NOTICES.en(label.toLowerCase(), name, person, date, own, past);
}

/**
 * The company's employee documents brought up to today, **as the system**: each one the server has not looked at
 * today is looked at — its status follows —, and each that starts to expire is announced once per expiry: the
 * named event, and a notice to the person and their line manager. Returns how many were announced.
 */
export async function refreshEmployeeDocuments(
  env: Env,
  today: string = iso(env.today()),
): Promise<number> {
  return env.asSuperuser({ reason: 'employee documents by the calendar' }, async (su) => {
    const stale = await su.model('hr.employee.document').search({
      where: { or: [{ checkedOn: { isNull: true } }, { checkedOn: { lt: today } }] } as never,
    });
    if (stale.length > 0) {
      await stale.write({ checkedOn: today } as never);
      await su.flush();
    }
    const due = await su
      .model('hr.employee.document')
      .search({ where: { status: { in: ['expiring', 'expired'] } } as never })
      .then((r) => r.load({ employee: { user: true, manager: { user: true } } }));
    let announced = 0;
    for (const d of due) {
      if (d.expiresOn === null) continue;
      const expiry = iso(d.expiresOn);
      if (d.remindedFor !== null && iso(d.remindedFor) === expiry) continue;
      await su
        .model('hr.employee.document')
        .browse([d.id])
        .write({ remindedFor: expiry } as never);
      await su.emit('hr.employee.document.expiring', { id: d.id });
      const person = d.employee;
      for (const [user, own] of [
        [person.user, true],
        [person.manager?.user ?? null, false],
      ] as const) {
        if (user === null || user === undefined) continue;
        await su.emit('automation.notify', {
          model: 'hr.employee.document',
          id: d.id,
          users: [user.id],
          text: documentNotice(user.lang, d.kind, d.name, person.name, expiry, own, expiry < today),
        });
      }
      announced += 1;
    }
    await su.flush();
    return announced;
  });
}
