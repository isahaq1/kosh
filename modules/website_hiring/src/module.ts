/**
 * The data layer of the careers page (RFC 0034 §2.6), the bridge of Sites and Hiring: an **opening** may be shown
 * on the careers page of the company's site, with what a candidate should read and until when they may apply; an
 * **application** from the page is an applicant like any other — from the website, in the first stage, with the
 * letter and the CV attached —; and a **stage** may carry an email that goes to the candidate once, when they
 * reach it. Each applicant has a **page of their own**, opened by a secret link (application.ts, page.ts).
 */
import { randomBytes } from 'node:crypto';
import { hrShutro } from '@kosh/hr';
import { recruitmentShutro } from '@kosh/recruitment';
import { orm } from '@kosh/server/orm';
import { websiteShutro } from '@kosh/website';
import { compute, defineModule, type Env, extendModel, f } from './.kosh/bindings.js';

/**
 * Fields the server maintains: written by its own code (as the system) and by Administrators only. An empty list
 * would mean *everyone* — Shutro reads no groups as no restriction.
 */
const SYSTEM = ['base.admin'] as const;

/** The server's public address, for the links in emails and on records. */
const baseUrl = (): string =>
  (process.env['KOSH_BASE_URL'] ?? 'http://localhost:5173').replace(/\/$/, '');
export const newFollowToken = (): string => randomBytes(24).toString('base64url');
/** The address of a candidate's page, in their language. */
export const followPath = (token: string, language: string | null): string =>
  `/api/v1/public/applications/${token}/page${language === 'bn' ? '?lang=bn' : ''}`;
export const followUrl = (token: string, language: string | null): string =>
  `${baseUrl()}${followPath(token, language)}`;

const iso = (value: unknown): string =>
  value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);

export const OpeningCareers = extendModel('hiring.opening', {
  fields: {
    published: f.boolean({
      default: false,
      label: 'On the careers page',
      help: 'Shown on the company’s site while the opening is open, and until the closing date when it has one.',
    }),
    location: f.char({ label: 'Place of work' }),
    employment: f.char({
      label: 'Employment',
      help: 'As candidates should read it: full time, a one-year contract, an internship.',
    }),
    closingDate: f.date({
      label: 'Applications until',
      help: 'The last day the careers page takes applications; empty: until the opening is closed.',
    }),
  },
});

export const ApplicantCareers = extendModel('hiring.applicant', {
  fields: {
    cover: f.text({ label: 'Letter', help: 'What the candidate wrote with their application.' }),
    /** The last stage whose email went to the candidate. */
    mailedStage: f.many2one('hiring.stage', {
      ondelete: 'set null',
      label: 'Last stage emailed',
      groups: { write: [...SYSTEM] },
    }),
    /** The language the candidate applied in: their page and emails use it. Set by the careers page only. */
    language: f.selection(
      { en: 'English', bn: 'Bangla' },
      {
        label: 'Language',
        help: 'The language the candidate applied in on the careers page: their own page opens in it.',
        groups: { write: [...SYSTEM] },
      },
    ),
    /** The secret of the candidate's page. Whoever has it answers the offer: hiring managers only. */
    followToken: f.char({
      size: 64,
      index: 'unique',
      copy: false,
      default: newFollowToken,
      groups: { read: ['hiring.manager'], write: [...SYSTEM] },
    }),
    candidateLink: f.char({
      store: false,
      label: 'The candidate’s page',
      help: 'Where the candidate follows the application, reads their offer and answers it, without an account. Send it to the candidate only: whoever has it can answer for them.',
      groups: ['hiring.manager'],
      ...compute('hiring.applicant', 'candidateLink', ['followToken', 'language'], (applicants) => {
        for (const a of applicants)
          (a as { candidateLink: string | null }).candidateLink =
            a.followToken === null ? null : followUrl(a.followToken, a.language);
      }),
    }),
  },
});

export const StageMail = extendModel('hiring.stage', {
  fields: {
    mailSubject: f.char({
      label: 'Email subject',
      help: 'With a subject and a text, a candidate who reaches this stage is emailed once.',
    }),
    mailBody: f.text({
      label: 'Email text',
      help: 'It may use {{name}} (the candidate), {{opening}} and {{company}}. Empty lines separate paragraphs.',
    }),
    candidateText: f.char({
      translate: true,
      label: 'What candidates read',
      help: 'What the candidate’s page says while they are in this stage. Empty: that the application is being looked at.',
    }),
  },
});

/** An opening as the careers page shows it. */
export interface PublicOpening {
  readonly id: number;
  readonly name: string;
  readonly department: string | null;
  readonly location: string | null;
  readonly employment: string | null;
  readonly closingDate: string | null;
  readonly description: string | null;
}

/** The openings of a company that are on its careers page today, by name. */
export async function publishedOpenings(su: Env, company: number): Promise<PublicOpening[]> {
  const today = iso(su.today());
  const found = await su
    .model('hiring.opening')
    .search({
      where: { company: company as never, published: true, state: 'open' } as never,
      order: ['name asc'],
    })
    .then((rows) => rows.load({ department: true }));
  return [...found]
    .filter((o) => o.closingDate === null || iso(o.closingDate) >= today)
    .map((o) => ({
      id: o.id as number,
      name: o.name,
      department: o.department?.name ?? null,
      location: o.location,
      employment: o.employment,
      closingDate: o.closingDate === null ? null : iso(o.closingDate),
      description: o.description,
    }));
}

export type Applied =
  | { readonly ok: true; readonly applicant: number; readonly follow: string }
  | { readonly ok: false; readonly why: 'closed' | 'duplicate' };

/**
 * Takes an application from the careers page (RFC 0034 §2.6): an applicant of the opening, from the website, in
 * the first stage. One application per email address and opening: a second one is not another applicant.
 */
export async function apply(
  su: Env,
  company: number,
  opening: number,
  from: {
    readonly name: string;
    readonly email: string;
    readonly phone: string | null;
    readonly cover: string | null;
    readonly language: 'en' | 'bn';
  },
): Promise<Applied> {
  const open = (await publishedOpenings(su, company)).some((o) => o.id === opening);
  if (!open) return { ok: false, why: 'closed' };
  const again = await su.model('hiring.applicant').search({
    where: {
      opening: opening as never,
      email: { ilike: from.email.replace(/[%_\\]/g, '\\$&') },
    } as never,
    limit: 1,
  });
  if (again.length > 0) return { ok: false, why: 'duplicate' };
  const [first] = await su
    .model('hiring.stage')
    .search({ order: ['sequence asc', 'id asc'], limit: 1 });
  const made = await su.model('hiring.applicant').create([
    {
      name: from.name,
      email: from.email,
      phone: from.phone,
      cover: from.cover,
      language: from.language,
      opening,
      company,
      source: 'website',
      stage: first?.id ?? null,
    } as never,
  ]);
  await su.flush();
  const [row] = await su
    .model('hiring.applicant')
    .browse([made.ids[0] as number])
    .load(['followToken']);
  return {
    ok: true,
    applicant: made.ids[0] as number,
    follow: followPath(row?.followToken ?? '', from.language),
  };
}

/** An email to a candidate, ready to send. */
export interface StageEmail {
  readonly to: string;
  readonly subject: string;
  readonly paragraphs: readonly string[];
  readonly language: 'en' | 'bn';
  /** The candidate's page. */
  readonly link: { readonly label: string; readonly url: string };
}

const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template.replace(/\{\{\s*(name|opening|company)\s*\}\}/g, (_, key: string) => values[key] ?? '');

/** What a candidate who applied on the careers page is told when the first stage has no email of its own. */
const RECEIVED = {
  en: {
    subject: 'We received your application: {{opening}}',
    body: 'Dear {{name}},\n\nThank you for applying for {{opening}} at {{company}}. Follow your application, and write to us, on your own page. Keep this email: the link is yours alone.',
    link: 'Follow my application',
  },
  bn: {
    subject: 'আপনার আবেদন পেয়েছি: {{opening}}',
    body: 'প্রিয় {{name}},\n\n{{company}}-এ {{opening}} পদে আবেদনের জন্য ধন্যবাদ। আপনার নিজের পাতায় আবেদনের খবর দেখুন এবং আমাদের লিখুন। ইমেইলটি রেখে দিন: লিংকটি শুধু আপনার।',
    link: 'আমার আবেদনের খবর',
  },
} as const;

/**
 * The email an applicant's stage owes them, if any: their stage has a subject and a text, and it is not the stage
 * they were last emailed for. Marks the stage as emailed — once per stage reached, also when they come back to it
 * after another. Every email carries the link to the candidate's page. Someone who applied on the careers page is told
 * their application arrived also when the first stage has no email.
 */
export async function takeStageEmail(su: Env, applicant: number): Promise<StageEmail | null> {
  const [a] = await su
    .model('hiring.applicant')
    .browse([applicant as never])
    .load({ stage: true, opening: true, company: true, mailedStage: true });
  if (a === undefined || a.stage === null || a.refused === true) return null;
  if (a.mailedStage !== null && a.mailedStage.id === a.stage.id) return null;
  const language = a.language ?? 'en';
  const templated =
    (a.stage.mailSubject ?? '').trim() !== '' && (a.stage.mailBody ?? '').trim() !== '';
  const received = !templated && a.mailedStage === null && a.language !== null;
  const subject = received ? RECEIVED[language].subject : (a.stage.mailSubject ?? '').trim();
  const body = received ? RECEIVED[language].body : (a.stage.mailBody ?? '').trim();
  // Applicants from before the candidate's page existed get their link now.
  const token = a.followToken ?? newFollowToken();
  // The stage is remembered also without a template: coming back to an earlier stage emails again.
  await su
    .model('hiring.applicant')
    .browse([a.id])
    .write({
      mailedStage: a.stage.id,
      ...(a.followToken === null ? { followToken: token } : {}),
    } as never);
  await su.flush();
  if (subject === '' || body === '' || a.email.trim() === '') return null;
  const values = { name: a.name, opening: a.opening.name, company: a.company.name };
  return {
    to: a.email.trim(),
    subject: fill(subject, values),
    paragraphs: fill(body, values)
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .filter((p) => p !== ''),
    language,
    link: { label: RECEIVED[language].link, url: followUrl(token, language) },
  };
}

export const websiteHiringShutro = defineModule({
  name: 'website_hiring',
  version: '0.1.0',
  depends: [websiteShutro, recruitmentShutro, hrShutro],
  groups: [
    orm.defineGroup({
      code: 'website_hiring.user',
      label: 'Careers page',
      implies: ['hiring.user'],
    }),
  ],
  models: [],
  extensions: [OpeningCareers, ApplicantCareers, StageMail],
});
