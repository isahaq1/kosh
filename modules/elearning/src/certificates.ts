/**
 * Learning's certificates (RFC 0038 step 10, part 3): a completed course gives the person a certificate — numbered,
 * valid for the course's months or for good —, **sealed** (what it says, fixed as text, with its hash) and
 * **signed** with the installation's `KOSH_SIGNING_KEY`, like an opening's certificate (RFC 0036). Anyone holding
 * it checks it at its own address, without a sign-in; when its validity has run out it **lapses**, and the course
 * can be taken again.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Env } from './.kosh/bindings.js';

/** The path a certificate is checked at (public: the key is all it takes). */
export const certificatePath = (key: string): string =>
  `/api/v1/public/learning/certificates/${key}/page`;

const sealOf = (sealed: string): string => createHash('sha256').update(sealed).digest('hex');
const signatureOf = (sealed: string, key: string | undefined): string | null =>
  key === undefined || key === '' ? null : createHmac('sha256', key).update(sealed).digest('hex');
const same = (a: string, b: string): boolean =>
  a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** `date` (YYYY-MM-DD) plus `months`, on the same day of the month or its last day. */
export function addMonths(date: string, months: number): string {
  const [y = 1970, m = 1, d = 1] = date.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, last));
  return first.toISOString().slice(0, 10);
}

export interface CertificateOptions {
  /** The installation's signing key (`KOSH_SIGNING_KEY`): certificates are signed with it. */
  readonly signingKey?: string | undefined;
  /** The API's public address (`KOSH_API_URL`), so that a printed certificate's code can be scanned. */
  readonly apiUrl?: string | undefined;
}
export const certificateOptions = (): CertificateOptions => ({
  signingKey: process.env['KOSH_SIGNING_KEY'],
  apiUrl: process.env['KOSH_API_URL'],
});

/**
 * Issues the certificate of a completed enrolment, **as the system**, once: its number, its key, until when it is
 * valid, and its seal and signature.
 */
export async function issueCertificate(
  su: Env,
  enrolment: number,
  options: CertificateOptions = certificateOptions(),
): Promise<string | null> {
  const records = su.model('elearning.enrolment').browse([enrolment] as never);
  const [e] = await records.load({ user: true, course: { company: true } });
  if (e === undefined || e.state !== 'completed' || (e.certificate ?? '') !== '') return null;
  const completedOn = (e.completedAt ?? su.now()).toISOString().slice(0, 10);
  await records.assignNumber('certificate', { date: completedOn });
  await su.flush();
  const [numbered] = await records.load(['certificate']);
  const number = numbered?.certificate ?? '';
  const key = randomBytes(24).toString('hex');
  const months = e.course.validMonths ?? null;
  const validUntil = months === null ? null : addMonths(completedOn, months);
  const sealed = JSON.stringify({
    certificate: number,
    person: e.user.name,
    course: e.course.name,
    company: (e.course.company as { name?: string } | null)?.name ?? '',
    completedOn,
    validUntil,
  });
  const base = (options.apiUrl ?? '').replace(/\/+$/, '');
  await records.write({
    certificateKey: key,
    verifyUrl: `${base}${certificatePath(key)}`,
    validUntil,
    sealed,
    seal: sealOf(sealed),
    signature: signatureOf(sealed, options.signingKey),
  } as never);
  await su.flush();
  return number;
}

export interface CertificateCheck {
  readonly certificate: string;
  readonly person: string;
  readonly course: string;
  readonly company: string;
  readonly completedOn: string;
  readonly validUntil: string | null;
  /** `valid`, or `lapsed` once its validity has run out. */
  readonly status: 'valid' | 'lapsed';
  /** The content is what was sealed when it was issued. */
  readonly intact: boolean;
  /** Signed by this installation: true, false (another key, or changed), or null when no key is set. */
  readonly signed: boolean | null;
}

/**
 * Checks a certificate by its key, **as the system** (a visitor has no rights): what it says comes from its sealed
 * content, never from the records as they are now — renaming a course does not rewrite a certificate.
 */
export async function checkCertificate(
  su: Env,
  key: string,
  options: CertificateOptions = certificateOptions(),
): Promise<CertificateCheck | null> {
  if (!/^[0-9a-f]{48}$/.test(key)) return null;
  const [e] = await su
    .model('elearning.enrolment')
    .search({ where: { certificateKey: key } as never, limit: 1 })
    .then((r) => r.load(['sealed', 'seal', 'signature', 'state', 'validUntil']));
  if (e === undefined || (e.sealed ?? '') === '') return null;
  const sealed = e.sealed ?? '';
  let said: Record<string, unknown>;
  try {
    said = JSON.parse(sealed) as Record<string, unknown>;
  } catch {
    return null;
  }
  const expected = signatureOf(sealed, options.signingKey);
  const validUntil = typeof said['validUntil'] === 'string' ? said['validUntil'] : null;
  return {
    certificate: String(said['certificate'] ?? ''),
    person: String(said['person'] ?? ''),
    course: String(said['course'] ?? ''),
    company: String(said['company'] ?? ''),
    completedOn: String(said['completedOn'] ?? ''),
    validUntil,
    // By the date, whether or not the nightly job has moved the enrolment yet.
    status:
      e.state === 'lapsed' || (validUntil !== null && validUntil < su.today()) ? 'lapsed' : 'valid',
    intact: same(sealOf(sealed), e.seal ?? ''),
    signed: expected === null ? null : same(expected, e.signature ?? ''),
  };
}

/**
 * Lapses the certificates whose validity has run out, **as the system**: the enrolment becomes history (`lapsed`,
 * no longer the person's current one), `elearning.certificate.lapsed` is emitted, and the course can be taken
 * again. Returns how many lapsed.
 */
export async function lapseCertificates(su: Env): Promise<number> {
  const due = await su.model('elearning.enrolment').search({
    where: { state: 'completed', validUntil: { lt: su.today() } } as never,
    limit: 1000,
  });
  if (due.length === 0) return 0;
  await due.write({ current: false } as never);
  await due.lapse();
  await su.flush();
  return due.length;
}

const TEXTS = {
  en: {
    title: 'Certificate check',
    unknown: 'No certificate has this address.',
    valid: 'This certificate is genuine and valid.',
    lapsed: 'This certificate is genuine, and has lapsed.',
    changed: 'This certificate’s content was changed after it was issued: do not rely on it.',
    unsigned: 'It carries no signature of this installation.',
    number: 'Certificate',
    person: 'Awarded to',
    course: 'Course',
    company: 'By',
    completedOn: 'Completed on',
    validUntil: 'Valid until',
    forGood: 'No end date',
  },
  bn: {
    title: 'সনদ যাচাই',
    unknown: 'এই ঠিকানায় কোনো সনদ নেই।',
    valid: 'এই সনদটি আসল এবং বৈধ।',
    lapsed: 'এই সনদটি আসল, তবে এর মেয়াদ শেষ হয়েছে।',
    changed: 'সনদটি দেওয়ার পর এর বিষয়বস্তু বদলানো হয়েছে: এর ওপর নির্ভর করবেন না।',
    unsigned: 'এতে এই ইনস্টলেশনের স্বাক্ষর নেই।',
    number: 'সনদ',
    person: 'যাঁকে দেওয়া হয়েছে',
    course: 'কোর্স',
    company: 'প্রদানকারী',
    completedOn: 'সম্পন্নের তারিখ',
    validUntil: 'মেয়াদ',
    forGood: 'মেয়াদহীন',
  },
} as const;
export type CertificateLanguage = keyof typeof TEXTS;

const escapeHtml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );

/** The page a certificate's address shows: no script, nothing loaded from elsewhere. */
export function renderCertificate(
  check: CertificateCheck | null,
  language: CertificateLanguage,
): string {
  const t = TEXTS[language];
  const verdict =
    check === null
      ? t.unknown
      : !check.intact || check.signed === false
        ? t.changed
        : check.status === 'lapsed'
          ? t.lapsed
          : t.valid;
  const tone =
    check === null || !check.intact || check.signed === false
      ? '#b42318'
      : check.status === 'lapsed'
        ? '#b54708'
        : '#067647';
  const rows =
    check === null
      ? ''
      : [
          [t.number, check.certificate],
          [t.person, check.person],
          [t.course, check.course],
          [t.company, check.company],
          [t.completedOn, check.completedOn],
          [t.validUntil, check.validUntil ?? t.forGood],
        ]
          .map(
            ([label, value]) =>
              `<dt>${escapeHtml(label ?? '')}</dt><dd>${escapeHtml(value ?? '')}</dd>`,
          )
          .join('');
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${escapeHtml(t.title)}</title><style>
body{font:16px/1.5 system-ui,sans-serif;margin:0;background:#f6f7f9;color:#101828}
main{max-width:32rem;margin:2rem auto;padding:1.5rem;background:#fff;border-radius:12px;border:1px solid #e4e7ec}
h1{font-size:1.1rem;margin:0 0 1rem}p[role=status]{font-weight:600;color:${tone};margin:0 0 1rem}
dl{display:grid;grid-template-columns:auto 1fr;gap:.35rem 1rem;margin:0}dt{color:#667085}dd{margin:0}
small{display:block;margin-top:1rem;color:#667085}
@media (prefers-color-scheme:dark){body{background:#0c111d;color:#f5f5f6}main{background:#161b26;border-color:#333741}dt,small{color:#94969c}}
</style></head><body><main><h1>${escapeHtml(t.title)}</h1>
<p role="status">${escapeHtml(verdict)}</p>${rows === '' ? '' : `<dl>${rows}</dl>`}${
    check !== null && check.signed === null ? `<small>${escapeHtml(t.unsigned)}</small>` : ''
  }</main></body></html>`;
}
