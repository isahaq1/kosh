/**
 * What Appointments writes to its visitors (RFC 0041 item 7, part 3): the **confirmation**, with the link to cancel
 * or move the booking — the only place the visitor's secret is written down for them —, and the **reminder** so many
 * hours before. In the visitor's language and time zone, as their page was.
 */
import { layout } from '@kosh/mail';
import type { Env } from './.kosh/bindings.js';

const TEXTS = {
  en: {
    confirmed: (type: string) => `Booked: ${type}`,
    reminder: (type: string) => `Reminder: ${type}`,
    hello: (name: string) => `Hello ${name},`,
    booked: (type: string, host: string) => `Your appointment “${type}” with ${host} is booked.`,
    soon: (type: string, host: string) => `Your appointment “${type}” with ${host} is coming up.`,
    when: (when: string) => `When: ${when}`,
    where: (where: string) => `Where: ${where}`,
    file: 'An invitation with a calendar file follows in a separate email.',
    change: 'Cancel or move it',
    keep: 'To cancel or move it, use the link in your confirmation email.',
  },
  bn: {
    confirmed: (type: string) => `বুক হয়েছে: ${type}`,
    reminder: (type: string) => `স্মরণ করিয়ে দিচ্ছি: ${type}`,
    hello: (name: string) => `প্রিয় ${name},`,
    booked: (type: string, host: string) => `${host}-এর সঙ্গে আপনার অ্যাপয়েন্টমেন্ট “${type}” বুক হয়েছে।`,
    soon: (type: string, host: string) => `${host}-এর সঙ্গে আপনার অ্যাপয়েন্টমেন্ট “${type}” সামনে।`,
    when: (when: string) => `কখন: ${when}`,
    where: (where: string) => `কোথায়: ${where}`,
    file: 'ক্যালেন্ডার ফাইলসহ একটি আমন্ত্রণ আলাদা ইমেইলে আসছে।',
    change: 'বাতিল করুন বা সময় বদলান',
    keep: 'বাতিল করতে বা সময় বদলাতে আপনার নিশ্চিতকরণ ইমেইলের লিংকটি ব্যবহার করুন।',
  },
} as const;

/** The languages the visitor's pages and emails are written in. */
export type MailLanguage = keyof typeof TEXTS;
export const mailLanguage = (value: unknown): MailLanguage => (value === 'bn' ? 'bn' : 'en');

/** A moment as its visitor reads it: in their time zone, which is named. */
export function whenFor(at: Date, language: MailLanguage, timezone: string | null): string {
  const zone = timezone ?? 'UTC';
  try {
    return `${new Intl.DateTimeFormat(language === 'bn' ? 'bn-BD' : 'en-GB', {
      dateStyle: 'full',
      timeStyle: 'short',
      timeZone: zone,
    }).format(at)} (${zone})`;
  } catch {
    // A time zone the server does not know: UTC, said so.
    return `${at.toISOString().slice(0, 16).replace('T', ' ')} (UTC)`;
  }
}

/** What a mail says about an appointment. */
export interface MailFacts {
  readonly type: string;
  readonly visitor: string;
  readonly host: string;
  readonly start: Date;
  readonly location: string | null;
  readonly language: MailLanguage;
  readonly timezone: string | null;
}

/** The confirmation: what was booked, and the visitor's own link. */
export function confirmationMail(
  facts: MailFacts,
  manageUrl: string,
): { subject: string; html: string; text: string } {
  const t = TEXTS[facts.language];
  const subject = t.confirmed(facts.type);
  return {
    subject,
    ...layout({
      title: subject,
      lang: facts.language,
      paragraphs: [
        t.hello(facts.visitor),
        t.booked(facts.type, facts.host),
        t.when(whenFor(facts.start, facts.language, facts.timezone)),
        ...(facts.location === null ? [] : [t.where(facts.location)]),
        t.file,
      ],
      action: { label: t.change, url: manageUrl },
    }),
  };
}

/** The reminder: the same facts, a while before. */
export function reminderMail(facts: MailFacts): { subject: string; html: string; text: string } {
  const t = TEXTS[facts.language];
  const subject = t.reminder(facts.type);
  return {
    subject,
    ...layout({
      title: subject,
      lang: facts.language,
      paragraphs: [
        t.hello(facts.visitor),
        t.soon(facts.type, facts.host),
        t.when(whenFor(facts.start, facts.language, facts.timezone)),
        ...(facts.location === null ? [] : [t.where(facts.location)]),
        t.keep,
      ],
    }),
  };
}

/**
 * The reminders due at `now`, **as the system**: bookings still booked, not reminded yet, that start within their
 * type's reminder hours — each marked reminded here, in this transaction, so that it is written to once whatever
 * happens to the sending. Returns the mails to send once this has committed.
 */
export async function remindersDue(
  su: Env,
  now = Date.now(),
): Promise<{ booking: number; to: string; mail: ReturnType<typeof reminderMail> }[]> {
  const candidates = await (
    await su.model('appointment.booking').search({
      where: {
        state: 'booked',
        remindedAt: { isNull: true },
        start: { gt: new Date(now), lte: new Date(now + 7 * 24 * 3_600_000) },
      } as never,
      order: ['start asc'],
      limit: 500,
    })
  ).load({ type: true, host: true });
  const out: { booking: number; to: string; mail: ReturnType<typeof reminderMail> }[] = [];
  for (const b of candidates) {
    const hours = b.type.reminderHours ?? 0;
    if (hours <= 0 || b.start.getTime() - now > hours * 3_600_000) continue;
    await su
      .model('appointment.booking')
      .browse([b.id])
      .write({ remindedAt: new Date(now) } as never);
    out.push({
      booking: b.id as number,
      to: b.email,
      mail: reminderMail({
        type: b.type.name,
        visitor: b.visitorName,
        host: b.host.name,
        start: b.start,
        location: b.type.location ?? null,
        language: mailLanguage(b.language),
        timezone: b.timezone ?? null,
      }),
    });
  }
  await su.flush();
  return out;
}
