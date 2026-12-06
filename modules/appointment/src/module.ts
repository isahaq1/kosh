/**
 * The data layer of Appointments (RFC 0041 item 7, part 2). An **appointment type** says what is booked — how
 * long, with whom, in which room, how far ahead and with how much notice. The slots offered are the hosts' real
 * free time: Working time's hours (holidays and personal days off out) less their Agenda events, with a buffer.
 * A **booking** is made by the server alone: the slot checked again under a lock on its hosts, the host with the
 * fewest bookings that week chosen, the Agenda event made with the visitor as an attendee. The visitor holds a
 * secret — kept here only as its hash — to cancel or move it until so many hours before.
 */
import { createHash, randomBytes } from 'node:crypto';
import { calendarShutro } from '@kosh/calendar';
import { emitting } from '@kosh/server';
import { type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { scheduleOf, worktimeShutro } from '@kosh/worktime';
import { defineModel, defineModule, type Env, f, records } from './.kosh/bindings.js';
import { type Busy, chooseHost, freeStarts, isFree, weekOf } from './slots.js';

const READ = ['read'] as const;
const ALL = ['read', 'write', 'create', 'unlink'] as const;
const me = { $env: 'uid' } as const;
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const AppointmentType = defineModel('appointment.type', {
  label: 'Appointment type',
  recName: 'name',
  order: ['name asc'],
  archivable: true,
  companyScoped: { required: true },
  tracking: ['published', 'duration', 'room'],
  access: { 'appointment.user': READ, 'appointment.manager': [...ALL, 'export', 'import'] },
  fields: {
    name: f.char({ required: true, translate: true }),
    key: f.char({
      size: 40,
      required: true,
      index: 'unique',
      default: () => randomBytes(9).toString('base64url'),
      label: 'Public key',
      help: 'What the public page’s address ends with: whoever has it can book while the type is published.',
    }),
    published: f.boolean({
      default: false,
      label: 'Published',
      help: 'Open for booking on its public page; off, the page says it is not taking bookings.',
    }),
    duration: f.integer({ required: true, default: 30, label: 'Lasts (minutes)' }),
    step: f.integer({
      required: true,
      default: 30,
      label: 'A start every (minutes)',
      help: 'How far apart the offered starts are: every 30 minutes offers 09:00, 09:30, 10:00 …',
    }),
    buffer: f.integer({
      required: true,
      default: 0,
      label: 'Buffer (minutes)',
      help: 'Time kept free before and after each appointment, against whatever else the host has.',
    }),
    noticeHours: f.integer({
      required: true,
      default: 2,
      label: 'Notice (hours)',
      help: 'The soonest an appointment can start from the moment it is booked.',
    }),
    aheadDays: f.integer({
      required: true,
      default: 30,
      label: 'Bookable (days ahead)',
      help: 'How far into the future slots are offered.',
    }),
    changeHours: f.integer({
      required: true,
      default: 2,
      label: 'Cancel or move until (hours before)',
      help: 'Until when the visitor may cancel or move their booking with their link.',
    }),
    reminderHours: f.integer({
      required: true,
      default: 24,
      label: 'Remind (hours before)',
      help: 'The visitor is emailed a reminder this long before the appointment; 0: no reminder.',
    }),
    hosts: f.many2many('res.users', {
      relation: 'appointment_type_host',
      label: 'Hosts',
      help: 'Who takes these appointments: among those free, whoever has the fewest bookings that week.',
    }),
    room: f.many2one('calendar.room', {
      ondelete: 'restrict',
      label: 'Room',
      help: 'A room every appointment needs: a slot is not offered while the room is taken.',
    }),
    location: f.char({
      label: 'Where',
      help: 'Said on the page and the invitation: an address, or “By phone”.',
    }),
    description: f.text({ label: 'What to expect', translate: true }),
    askPhone: f.boolean({ default: false, label: 'Ask for a phone number' }),
    bookings: f.one2many('appointment.booking', 'type', { label: 'Bookings' }),
  },
  sqlConstraints: {
    sizes: {
      check: orm.sql`duration > 0 AND step > 0 AND buffer >= 0 AND notice_hours >= 0 AND ahead_days > 0 AND change_hours >= 0 AND reminder_hours >= 0`,
      message:
        'An appointment lasts some minutes and starts every few; notice, buffer and the hours to change it are not negative.',
    },
  },
});

export const AppointmentBooking = defineModel('appointment.booking', {
  label: 'Appointment',
  recName: 'name',
  order: ['start desc', 'id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'start', 'host'],
  access: { 'appointment.user': READ, 'appointment.manager': [...READ, 'write', 'export'] },
  rules: {
    // A host reads their own appointments; managers all.
    own: { groups: ['appointment.user'], perms: ['read'], domain: { host: me } },
    all: { groups: ['appointment.manager'], perms: ['read', 'write'], domain: {} },
  },
  fields: {
    name: f.char({
      required: true,
      readonly: true,
      sequence: { code: 'appointment.booking' },
      label: 'Reference',
    }),
    type: f.many2one('appointment.type', { required: true, ondelete: 'restrict' }),
    host: f.many2one('res.users', {
      required: true,
      ondelete: 'restrict',
      label: 'With',
      groups: { write: [...SYSTEM] },
    }),
    start: f.datetime({ required: true, label: 'Starts', groups: { write: [...SYSTEM] } }),
    stop: f.datetime({ required: true, label: 'Ends', groups: { write: [...SYSTEM] } }),
    event: f.many2one('calendar.event', {
      ondelete: 'set null',
      label: 'Agenda event',
      groups: { write: [...SYSTEM] },
    }),
    partner: f.many2one('res.partner', {
      ondelete: 'set null',
      label: 'Contact',
      groups: { write: [...SYSTEM] },
    }),
    visitorName: f.char({ required: true, label: 'Booked by' }),
    email: f.char({ required: true }),
    phone: f.char(),
    note: f.text({ label: 'Their note' }),
    newContact: f.boolean({
      default: false,
      label: 'New contact',
      help: 'The booking made its contact: nobody with this email was known before.',
      groups: { write: [...SYSTEM] },
    }),
    language: f.char({
      size: 5,
      label: 'Language',
      help: 'The language of the page they booked on: their emails are written in it.',
      groups: { write: [...SYSTEM] },
    }),
    timezone: f.char({
      size: 64,
      label: 'Time zone',
      help: 'Their browser’s time zone: the times in their emails are in it.',
      groups: { write: [...SYSTEM] },
    }),
    remindedAt: f.datetime({ label: 'Reminded', groups: { write: [...SYSTEM] } }),
    /** SHA-256 of the visitor's secret: the secret itself is given to them once. */
    tokenHash: f.char({
      size: 64,
      required: true,
      index: 'unique',
      label: 'Link (hash)',
      groups: { read: [...SYSTEM], write: [...SYSTEM] },
    }),
    state: f.state({
      states: { booked: 'Booked', cancelled: 'Cancelled' },
      initial: 'booked',
      help: 'Booked: it takes place and holds its host’s time. Cancelled: the time is free again.',
      transitions: {
        cancel: emitting('appointment.booking.cancelled', {
          from: ['booked'],
          to: 'cancelled',
          // The Agenda event goes with it: the host's time and the room are free again.
          after: records('appointment.booking', async (bookings): Promise<void> => {
            await bookings.env.asSuperuser(
              { reason: 'a cancelled appointment frees its time' },
              async (raw) => {
                const su = raw as unknown as Env;
                for (const b of await su
                  .model('appointment.booking')
                  .browse(bookings.ids)
                  .load({ event: true }))
                  if (b.event !== null && b.event.state === 'confirmed')
                    await su.model('calendar.event').browse([b.event.id]).cancel();
                await su.flush();
              },
            );
          }),
        }),
      },
    }),
  },
});

/** The hash a visitor's secret is kept as. */
export const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

/** A day as `YYYY-MM-DD`, in UTC. */
const isoDay = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** What a type needs to offer slots, read once. */
interface Offer {
  readonly id: number;
  readonly company: number;
  readonly name: string;
  readonly rules: { duration: number; step: number; buffer: number };
  readonly noticeHours: number;
  readonly aheadDays: number;
  readonly changeHours: number;
  readonly hosts: readonly number[];
  readonly room: number | null;
  readonly location: string | null;
  readonly published: boolean;
  readonly askPhone: boolean;
  readonly description: string | null;
}

/** The type a public key opens, **as the system**; null when there is none (or it is archived). */
export async function offerOf(
  su: Env,
  where: { key: string } | { id: number },
): Promise<Offer | null> {
  const [t] = await (
    await su.model('appointment.type').search({ where: where as never, limit: 1 })
  ).load({ hosts: true, room: true, company: true });
  if (t === undefined) return null;
  return {
    id: t.id as number,
    company: t.company.id as number,
    name: t.name,
    rules: { duration: t.duration, step: t.step, buffer: t.buffer },
    noticeHours: t.noticeHours,
    aheadDays: t.aheadDays,
    changeHours: t.changeHours,
    hosts: [...t.hosts].map((h) => h.id as number).sort((a, b) => a - b),
    room: (t.room?.id as number | undefined) ?? null,
    location: t.location ?? null,
    published: t.published === true,
    askPhone: t.askPhone === true,
    description: t.description ?? null,
  };
}

/** What already takes time between two instants: each host's Agenda events, and the room's. **As the system.** */
async function busyOf(
  su: Env,
  offer: Offer,
  from: number,
  to: number,
  except: number | null,
): Promise<{ hosts: Map<number, Busy[]>; room: Busy[] }> {
  const window = {
    state: 'confirmed',
    start: { lt: new Date(to + offer.rules.buffer * MINUTE) },
    stop: { gt: new Date(from - offer.rules.buffer * MINUTE) },
    ...(except === null ? {} : { id: { ne: except } }),
  };
  const hosts = new Map<number, Busy[]>(offer.hosts.map((h) => [h, []]));
  if (offer.hosts.length > 0) {
    const events = await (
      await su.model('calendar.event').search({
        where: {
          and: [
            window,
            {
              or: [
                { organizer: { in: offer.hosts } },
                { attendees: { any: { user: { in: offer.hosts } } } },
              ],
            },
          ],
        } as never,
        limit: 5000,
      })
    ).load({ attendees: true });
    for (const e of events) {
      const span: Busy = [e.start.getTime(), e.stop.getTime()];
      const people = new Set<number>([
        e.organizer.id as number,
        ...[...e.attendees].flatMap((a) => (a.user === null ? [] : [a.user.id as number])),
      ]);
      for (const p of people) hosts.get(p)?.push(span);
    }
  }
  const room: Busy[] = [];
  if (offer.room !== null)
    for (const e of await (
      await su.model('calendar.event').search({
        where: { and: [window, { room: offer.room }] } as never,
        limit: 5000,
      })
    ).load({}))
      room.push([e.start.getTime(), e.stop.getTime()]);
  return { hosts, room };
}

/** The starts a type offers from a day on, for so many days: each with the hosts free for it. */
export async function slotsOf(
  su: Env,
  offer: Offer,
  options: { from: string; days: number; now?: number; except?: number | null },
): Promise<Map<number, number[]>> {
  const now = options.now ?? Date.now();
  const earliest = Math.max(
    now + offer.noticeHours * HOUR,
    Date.parse(`${options.from}T00:00:00Z`) - DAY,
  );
  const latest = Math.min(
    now + offer.aheadDays * DAY,
    Date.parse(`${options.from}T00:00:00Z`) + (options.days + 1) * DAY,
  );
  const starts = new Map<number, number[]>();
  if (latest <= earliest || offer.hosts.length === 0) return starts;
  const busy = await busyOf(
    su,
    offer,
    earliest,
    latest + offer.rules.duration * MINUTE,
    options.except ?? null,
  );
  for (const host of offer.hosts) {
    const schedule = await scheduleOf(su as never, {
      from: isoDay(earliest - DAY),
      to: isoDay(latest + DAY),
      user: host,
      company: offer.company,
    });
    for (const start of freeStarts(
      schedule,
      busy.hosts.get(host) ?? [],
      offer.rules,
      earliest,
      latest,
    )) {
      if (!isFree(start, start + offer.rules.duration * MINUTE, busy.room, 0)) continue;
      starts.set(start, [...(starts.get(start) ?? []), host]);
    }
  }
  return new Map([...starts].sort((a, b) => a[0] - b[0]));
}

/** Why a booking was not made. */
export type BookingRefusal = 'closed' | 'taken' | 'invalid';

export interface BookingInput {
  readonly start: string;
  readonly name: string;
  readonly email: string;
  readonly phone?: string | null;
  readonly note?: string | null;
  /** The page's language and the browser's time zone: what their emails are written in. */
  readonly language?: string | null;
  readonly timezone?: string | null;
}

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/** The host's bookings in the week of an instant. */
async function bookedThatWeek(
  su: Env,
  hosts: readonly number[],
  at: number,
): Promise<Map<number, number>> {
  const [from, to] = weekOf(at);
  const rows = await su.sql<{ host: number; n: string }>`
    SELECT host_id AS host, count(*)::text AS n
      FROM appointment_booking
     WHERE state = 'booked' AND host_id = ANY(${hosts as number[]})
       AND start >= ${new Date(from)} AND start < ${new Date(to)}
     GROUP BY host_id`;
  return new Map(rows.map((r) => [Number(r.host), Number(r.n)]));
}

/**
 * Books a slot of a type, **as the system**: the hosts locked so that two visitors asking for the same time are
 * served one after the other, the slot checked again, the host with the fewest bookings that week chosen, the
 * contact found by its email or made, the Agenda event made and its invitation asked for. Returns the booking and
 * the visitor's secret — given once —, or why not.
 */
export async function book(
  su: Env,
  offer: Offer,
  input: BookingInput,
  now = Date.now(),
): Promise<
  | {
      booking: number;
      name: string;
      token: string;
      start: Date;
      stop: Date;
      host: string;
      visitor: string;
      email: string;
    }
  | { refusal: BookingRefusal; reason: string }
> {
  if (!offer.published) return { refusal: 'closed', reason: 'This page is not taking bookings.' };
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  const start = Date.parse(input.start);
  if (
    name === '' ||
    name.length > 120 ||
    !EMAIL.test(email) ||
    email.length > 200 ||
    Number.isNaN(start)
  )
    return {
      refusal: 'invalid',
      reason: 'Give your name, an email address and the time you chose.',
    };
  if (offer.hosts.length === 0)
    return { refusal: 'taken', reason: 'Nobody takes these appointments at the moment.' };
  await su.sql`SELECT id FROM res_users WHERE id = ANY(${offer.hosts as number[]}) ORDER BY id FOR UPDATE`;
  const free = (await slotsOf(su, offer, { from: isoDay(start), days: 1, now })).get(start) ?? [];
  const host = chooseHost(free, await bookedThatWeek(su, offer.hosts, start));
  if (host === null)
    return { refusal: 'taken', reason: 'That time has just been taken: choose another.' };
  const stop = start + offer.rules.duration * MINUTE;
  // Somebody known in the company (or a shared contact), whatever the case of their address.
  const [known] = await su.sql<{ id: number }>`
    SELECT id FROM res_partner
     WHERE active AND (company_id IS NULL OR company_id = ${offer.company})
       AND lower(trim(email)) = ${email}
     ORDER BY id LIMIT 1`;
  const partner =
    (known === undefined ? undefined : Number(known.id)) ??
    (
      await su
        .model('res.partner')
        .create([{ name, email, ...(input.phone ? { phone: input.phone.trim() } : {}) } as never])
    ).ids[0];
  const event = await su.model('calendar.event').create([
    {
      name: `${offer.name} — ${name}`,
      start: new Date(start),
      stop: new Date(stop),
      organizer: host,
      privacy: 'private',
      room: offer.room,
      location: offer.location,
      attendees: { create: [{ user: host }, { partner }] },
    } as never,
  ]);
  await su.flush();
  const token = randomBytes(24).toString('base64url');
  const made = await su.model('appointment.booking').create([
    {
      type: offer.id,
      company: offer.company,
      host,
      start: new Date(start),
      stop: new Date(stop),
      event: event.ids[0],
      partner,
      visitorName: name,
      email,
      phone: input.phone?.trim() || null,
      note: input.note?.trim() || null,
      newContact: known === undefined,
      language: input.language === 'bn' ? 'bn' : 'en',
      timezone: /^[A-Za-z0-9_+\-/]{1,64}$/.test(input.timezone ?? '') ? input.timezone : null,
      tokenHash: hashOf(token),
    } as never,
  ]);
  await su.flush();
  // The invitation, with its calendar file, goes through Agenda's own mailer.
  await event.invite();
  await su.flush();
  const [b] = await made.load({ host: true });
  await su.emit('appointment.booking.made', { id: made.ids[0], type: offer.id });
  return {
    booking: made.ids[0] as number,
    name: b?.name ?? '',
    token,
    start: new Date(start),
    stop: new Date(stop),
    host: b?.host.name ?? '',
    visitor: name,
    email,
  };
}

/** The booking a visitor's secret opens, **as the system**; null when there is none. */
export async function bookingOf(su: Env, token: string) {
  if (token.length < 16 || token.length > 80) return null;
  const [b] = await (
    await su
      .model('appointment.booking')
      .search({ where: { tokenHash: hashOf(token) } as never, limit: 1 })
  ).load({ type: true, host: true, event: true, company: true });
  return b ?? null;
}

/**
 * A visitor cancels, or moves to another start, the booking their secret opens — until the type's hours before it.
 * **As the system.** Returns the booking's new time, or why not.
 */
export async function changeBooking(
  su: Env,
  token: string,
  to: { cancel: true } | { start: string },
  now = Date.now(),
): Promise<
  | { state: string; start: Date; stop: Date }
  | { refusal: 'unknown' | 'late' | 'taken' | 'invalid'; reason: string }
> {
  const b = await bookingOf(su, token);
  if (b === null) return { refusal: 'unknown', reason: 'This link does not open an appointment.' };
  const offer = await offerOf(su, { id: b.type.id as number });
  if (b.state !== 'booked' || offer === null)
    return { refusal: 'late', reason: 'This appointment was cancelled already.' };
  if (b.start.getTime() - now < offer.changeHours * HOUR)
    return {
      refusal: 'late',
      reason: `It is too close to the appointment to change it here: it can be changed until ${offer.changeHours} hours before.`,
    };
  const one = su.model('appointment.booking').browse([b.id]);
  if ('cancel' in to) {
    await one.cancel();
    await su.flush();
    return { state: 'cancelled', start: b.start, stop: b.stop };
  }
  const start = Date.parse(to.start);
  if (Number.isNaN(start)) return { refusal: 'invalid', reason: 'Choose the new time.' };
  await su.sql`SELECT id FROM res_users WHERE id = ANY(${offer.hosts as number[]}) ORDER BY id FOR UPDATE`;
  // Its own event does not stand in its way; it stays with its host when they are free, else goes to another.
  const free =
    (
      await slotsOf(su, offer, {
        from: isoDay(start),
        days: 1,
        now,
        except: (b.event?.id as number | undefined) ?? null,
      })
    ).get(start) ?? [];
  const host = free.includes(b.host.id as number)
    ? (b.host.id as number)
    : chooseHost(free, await bookedThatWeek(su, offer.hosts, start));
  if (host === null) return { refusal: 'taken', reason: 'That time is not free: choose another.' };
  const stop = start + offer.rules.duration * MINUTE;
  if (b.event !== null) {
    const event = su.model('calendar.event').browse([b.event.id]);
    await event.write({ start: new Date(start), stop: new Date(stop), organizer: host } as never);
    await su.flush();
    await event.invite();
  }
  await one.write({ start: new Date(start), stop: new Date(stop), host } as never);
  await su.flush();
  await su.emit('appointment.booking.moved', { id: b.id });
  return { state: 'booked', start: new Date(start), stop: new Date(stop) };
}

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [calendarShutro, worktimeShutro];
const MODELS = [AppointmentType, AppointmentBooking] as const;

export const appointmentShutro: Module<typeof MODELS, readonly ModuleBase[], readonly []> =
  defineModule({
    name: 'appointment',
    version: '0.1.0',
    depends: DEPENDS,
    groups: [
      orm.defineGroup({
        code: 'appointment.user',
        label: 'Appointments host',
        implies: ['calendar.user'],
      }),
      orm.defineGroup({
        code: 'appointment.manager',
        label: 'Appointments manager',
        implies: ['appointment.user'],
      }),
    ],
    sequences: [
      orm.defineSequence({
        code: 'appointment.booking',
        prefix: 'APT/{year}/',
        padding: 5,
        reset: 'yearly',
      }),
    ],
    models: MODELS,
  });
