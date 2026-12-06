/**
 * Appointments (RFC 0041 item 7, part 2) on real PostgreSQL through the HTTP API: the slot arithmetic; a published
 * type's free starts served without a sign-in; a booking made once per host and time — the Agenda event with the
 * visitor as an attendee, the contact found or made —, the time gone from the slots when nobody is left for it; a
 * host's own Agenda event taken into account; the fewest bookings that week going first; the visitor's secret link
 * moving and cancelling the booking, until the hours before; closed and unknown pages; who reads what.
 */

import { createMemoryMailer } from '@kosh/mail';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { scheduleOfWeek, weekOf as weekHours } from '@kosh/worktime';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  appointment,
  chooseHost,
  configureAppointments,
  freeStarts,
  isFree,
  sendReminders,
} from '../src/index.js';
import { renderBooking, renderManage } from '../src/page.js';

let erp: TestInstallation;
const mailer = createMemoryMailer();
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
/** A request nobody is signed in for. */
const visit = async (method: 'GET' | 'POST', url: string, payload?: unknown) => {
  const res = await erp.host.server.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  const html = String(res.headers['content-type'] ?? '').startsWith('text/html');
  return {
    status: res.statusCode,
    json: (html || res.body === '' ? null : res.json()) as Json,
    body: res.body,
  };
};
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const make = async (model: string, as: string, values: Record<string, unknown>) => {
  const made = await call('POST', `/api/v1/models/${model}`, as, values);
  expect(made.status, `${model}: ${JSON.stringify(made.json)}`).toBe(201);
  return made.json.id as number;
};
const ids: Record<string, number> = {};
let base = '';
let slots: string[] = [];
const tokens: Record<string, string> = {};
const today = new Date().toISOString().slice(0, 10);
const freeNow = async () =>
  (await visit('GET', `${base}/slots?from=${today}&days=14`)).json.slots as string[];
const bookAs = (name: string, start: string | undefined) =>
  visit('POST', `${base}/book`, {
    start,
    name,
    email: `${name.split(' ')[0]?.toLowerCase()}@example.com`,
    phone: '01700000000',
  });
const hostOf = async (reference: string) =>
  Number(
    (
      await sql<{ host: number }>(
        'SELECT host_id AS host FROM appointment_booking WHERE name = $1',
        [reference],
      )
    )[0]?.host,
  );

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  configureAppointments({ mailer, baseUrl: 'https://erp.example.test' });
  erp = await testInstallation({
    modules: [appointment],
    users: {
      mona: ['appointment.manager'],
      rafi: ['appointment.user'],
      ida: ['appointment.user'],
      outsider: ['messaging.user'],
    },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const user = async (login: string) =>
    Number(
      (await sql<{ id: number }>('SELECT id FROM res_users WHERE login = $1', [login]))[0]?.id,
    );
  ids['rafi'] = await user('rafi');
  ids['ida'] = await user('ida');
  ids['type'] = await make('appointment.type', 'mona', {
    name: 'Product demonstration',
    duration: 30,
    step: 30,
    noticeHours: 0,
    aheadDays: 14,
    changeHours: 0,
    hosts: { set: [ids['rafi'], ids['ida']] },
    location: 'By video call',
    askPhone: true,
  });
  const [t] = await sql<{ key: string }>('SELECT key FROM appointment_type WHERE id = $1', [
    ids['type'],
  ]);
  base = `/api/v1/public/appointments/${t?.key}`;
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('the arithmetic: starts inside working hours, clear of what is busy by the buffer; the fewest bookings first', () => {
  // 2031-03-03 is a Monday: 09:00–12:00 UTC, weekend Saturday and Sunday.
  const schedule = scheduleOfWeek(weekHours([0, 6], [[540, 720]]), 'UTC');
  const at = (hhmm: string) => Date.parse(`2031-03-03T${hhmm}:00Z`);
  const rules = { duration: 60, step: 30, buffer: 0 };
  const day = (busy: [number, number][], r = rules) =>
    freeStarts(schedule, busy, r, at('00:00'), at('23:59')).map((s) =>
      new Date(s).toISOString().slice(11, 16),
    );
  // An hour fits at 09:00, 09:30, 10:00, 10:30 and 11:00 — not at 11:30, which would run past noon.
  expect(day([])).toEqual(['09:00', '09:30', '10:00', '10:30', '11:00']);
  // A meeting 10:00–10:30 takes every start that touches it.
  expect(day([[at('10:00'), at('10:30')]])).toEqual(['09:00', '10:30', '11:00']);
  // With a quarter of an hour kept free around it, 10:30 goes too.
  expect(day([[at('10:00'), at('10:30')]], { ...rules, buffer: 15 })).toEqual(['11:00']);
  // Nothing on a Sunday; nothing before the earliest moment asked.
  expect(
    freeStarts(
      schedule,
      [],
      rules,
      Date.parse('2031-03-02T00:00:00Z'),
      Date.parse('2031-03-02T23:59:00Z'),
    ),
  ).toEqual([]);
  expect(
    freeStarts(schedule, [], rules, at('10:15'), at('23:59')).map((s) =>
      new Date(s).toISOString().slice(11, 16),
    ),
  ).toEqual(['10:30', '11:00']);
  expect(isFree(at('09:00'), at('10:00'), [[at('10:00'), at('11:00')]], 0)).toBe(true);
  expect(isFree(at('09:00'), at('10:00'), [[at('10:00'), at('11:00')]], 1)).toBe(false);
  expect(
    chooseHost(
      [7, 5, 9],
      new Map([
        [5, 2],
        [7, 1],
        [9, 1],
      ]),
    ),
  ).toBe(7);
  expect(chooseHost([], new Map())).toBeNull();
});

test('what a manager types cannot end the page’s script', () => {
  const page = renderBooking(
    {
      name: 'Demo</script><script>alert(1)</script>',
      description: null,
      location: null,
      duration: 30,
      askPhone: false,
    },
    { base: '/x', language: 'en', nonce: 'n' },
  );
  expect(page).not.toContain('</script><script>alert(1)');
  expect(page).not.toContain('<script>alert(1)');
  // The embedded data too: a state that tried to close the element stays inside it.
  const manage = renderManage(
    { name: 'Demo', description: null, location: null, duration: 30, askPhone: false },
    { start: '2031-03-03T10:00:00.000Z', state: '</script><script>alert(2)</script>' },
    { typeBase: '/t', base: '/b', language: 'en', nonce: 'n' },
  );
  expect(manage).not.toContain('<script>alert(2)');
});

test('a type that is not published takes no booking; published, its page and its free starts are served to anyone', async () => {
  expect((await visit('GET', `${base}/page`)).status).toBe(410);
  expect((await visit('GET', `${base}/slots`)).status).toBe(410);
  expect((await visit('GET', '/api/v1/public/appointments/no-such-key/page')).status).toBe(404);
  expect(
    (
      await call('PATCH', `/api/v1/models/appointment.type/${ids['type']}`, 'mona', {
        published: true,
      })
    ).status,
  ).toBe(200);
  const page = await visit('GET', `${base}/page`);
  expect(page.status).toBe(200);
  expect(page.body).toContain('Product demonstration');
  expect(page.body).toContain('By video call');
  expect((await visit('GET', `${base}/page?lang=bn`)).body).toContain('একটি সময় বেছে নিন');
  slots = await freeNow();
  expect(slots.length).toBeGreaterThan(20);
  // In order, each once, none in the past, none beyond the days it is bookable.
  expect([...slots].sort()).toEqual(slots);
  expect(new Set(slots).size).toBe(slots.length);
  expect(Date.parse(slots[0] ?? '')).toBeGreaterThan(Date.now() - 60_000);
  expect(Date.parse(slots[slots.length - 1] ?? '')).toBeLessThan(Date.now() + 15 * 86_400_000);
});

test('booked once per host and time: the Agenda event, the contact, and the time gone when nobody is left', async () => {
  const first = await bookAs('Farhana Akter', slots[0]);
  expect(first.status, JSON.stringify(first.json)).toBe(200);
  expect(first.json.reference).toMatch(/^APT\/\d{4}\/\d{5}$/);
  expect(first.json.start).toBe(slots[0]);
  tokens['farhana'] = String(first.json.manage).split('/').slice(-2)[0] ?? '';
  // The secret is not kept: only its hash.
  expect(
    (await sql('SELECT 1 FROM appointment_booking WHERE token_hash = $1', [tokens['farhana']]))
      .length,
  ).toBe(0);
  const [event] = await sql<{ organizer: number; privacy: string; n: string; partner: string }>(
    `SELECT e.organizer_id AS organizer, e.privacy,
            (SELECT count(*) FROM calendar_attendee a WHERE a.event_id = e.id)::text AS n,
            (SELECT p.email FROM res_partner p WHERE p.id = b.partner_id) AS partner
       FROM appointment_booking b JOIN calendar_event e ON e.id = b.event_id WHERE b.name = $1`,
    [first.json.reference],
  );
  expect([ids['rafi'], ids['ida']]).toContain(Number(event?.organizer));
  expect(event).toMatchObject({ privacy: 'private', n: '2', partner: 'farhana@example.com' });
  // The same time again: the other host takes it. A third visitor finds it taken, and it is offered no more.
  const second = await bookAs('Tanvir Hasan', slots[0]);
  expect(second.status, JSON.stringify(second.json)).toBe(200);
  expect(await hostOf(second.json.reference)).not.toBe(await hostOf(first.json.reference));
  const third = await bookAs('Joy Das', slots[0]);
  expect(third.status).toBe(409);
  expect(third.json.detail).toContain('just been taken');
  expect(await freeNow()).not.toContain(slots[0]);
  // The same visitor again is the same contact.
  const again = await bookAs('Farhana Akter', slots[1]);
  expect(again.status).toBe(200);
  expect((await sql("SELECT 1 FROM res_partner WHERE email = 'farhana@example.com'")).length).toBe(
    1,
  );
  // Written with capitals in the contact: still the same person, not a second contact.
  await sql(
    "UPDATE res_partner SET email = 'Farhana@Example.COM' WHERE email = 'farhana@example.com'",
  );
  const cased = await bookAs('Farhana Akter', slots[1]);
  expect(cased.status, JSON.stringify(cased.json)).toBe(200);
  expect(
    (await sql("SELECT 1 FROM res_partner WHERE lower(email) = 'farhana@example.com'")).length,
  ).toBe(1);
  await sql(
    "UPDATE res_partner SET email = 'farhana@example.com' WHERE email = 'Farhana@Example.COM'",
  );
  // What does not say who or when is refused.
  expect(
    (await visit('POST', `${base}/book`, { start: slots[2], name: '', email: 'nobody' })).status,
  ).toBe(422);
  expect(
    (await visit('POST', `${base}/book`, { name: 'No time', email: 'a@example.com' })).status,
  ).toBe(422);
});

test('a host’s own Agenda event counts; whoever has the fewest bookings that week goes first', async () => {
  // Rafi has something of his own over the third start: only Ida can take it.
  const start = slots[2] ?? '';
  await make('calendar.event', 'rafi', {
    name: 'Dentist',
    start,
    stop: new Date(Date.parse(start) + 30 * 60_000).toISOString(),
    privacy: 'private',
  });
  const taken = await bookAs('Rina Begum', start);
  expect(taken.status, JSON.stringify(taken.json)).toBe(200);
  expect(await hostOf(taken.json.reference)).toBe(ids['ida']);
  expect((await bookAs('Late Comer', start)).status).toBe(409);
  // On a free start in the same week, the host with fewer bookings so far.
  const counts = await sql<{ host: number; n: string }>(
    "SELECT host_id AS host, count(*)::text AS n FROM appointment_booking WHERE state = 'booked' GROUP BY host_id",
  );
  const fewest = [...counts].sort(
    (a, b) => Number(a.n) - Number(b.n) || Number(a.host) - Number(b.host),
  )[0];
  const sameWeek = slots.find(
    (s, i) =>
      i > 2 &&
      Date.parse(s) - Date.parse(slots[0] ?? '') < 86_400_000 &&
      new Date(s).getUTCDay() === new Date(slots[0] ?? '').getUTCDay(),
  );
  if (sameWeek !== undefined) {
    const next = await bookAs('Even Hand', sameWeek);
    expect(next.status).toBe(200);
    expect(await hostOf(next.json.reference)).toBe(Number(fewest?.host));
  }
});

test('the visitor’s link: their appointment, moved to another start, then cancelled — its time free again', async () => {
  const manage = `/api/v1/public/appointment-bookings/${tokens['farhana']}`;
  const page = await visit('GET', `${manage}/page`);
  expect(page.status).toBe(200);
  expect(page.body).toContain('Your appointment');
  expect(
    (await visit('GET', '/api/v1/public/appointment-bookings/not-a-real-secret-at-all/page'))
      .status,
  ).toBe(404);
  const open = (await visit('GET', `${manage}/slots?from=${today}&days=14`)).json.slots as string[];
  const target = open[open.length - 1] ?? '';
  const moved = await visit('POST', `${manage}/move`, { start: target });
  expect(moved.status, JSON.stringify(moved.json)).toBe(200);
  expect(moved.json.start).toBe(target);
  const [event] = await sql<{ start: Date }>(
    `SELECT e.start FROM appointment_booking b JOIN calendar_event e ON e.id = b.event_id WHERE b.token_hash = encode(sha256($1::bytea), 'hex')`,
    [tokens['farhana']],
  );
  expect(new Date(event?.start ?? 0).toISOString()).toBe(target);
  // A time nobody offers is refused.
  expect(
    (await visit('POST', `${manage}/move`, { start: '2020-01-01T00:00:00.000Z' })).status,
  ).toBe(409);
  const cancelled = await visit('POST', `${manage}/cancel`, {});
  expect(cancelled.status, JSON.stringify(cancelled.json)).toBe(200);
  const [after] = await sql<{ state: string; event: string }>(
    `SELECT b.state, e.state AS event FROM appointment_booking b JOIN calendar_event e ON e.id = b.event_id
      WHERE b.token_hash = encode(sha256($1::bytea), 'hex')`,
    [tokens['farhana']],
  );
  expect(after).toEqual({ state: 'cancelled', event: 'cancelled' });
  expect((await visit('POST', `${manage}/cancel`, {})).status).toBe(409);
});

test('too close to the appointment, the link changes nothing', async () => {
  const made = await bookAs('Last Minute', (await freeNow())[0]);
  expect(made.status).toBe(200);
  const token = String(made.json.manage).split('/').slice(-2)[0];
  expect(
    (
      await call('PATCH', `/api/v1/models/appointment.type/${ids['type']}`, 'mona', {
        changeHours: 10000,
      })
    ).status,
  ).toBe(200);
  const refused = await visit('POST', `/api/v1/public/appointment-bookings/${token}/cancel`, {});
  expect(refused.status).toBe(409);
  expect(refused.json.detail).toContain('too close');
  // A manager still cancels it from the back-office.
  const [b] = await sql<{ id: number }>('SELECT id FROM appointment_booking WHERE name = $1', [
    made.json.reference,
  ]);
  expect(
    (await call('POST', `/api/v1/models/appointment.booking/${b?.id}/transitions/cancel`, 'mona'))
      .status,
  ).toBe(200);
});

test('who may: a host reads their own appointments; nobody rewrites one; the secret’s hash is not served', async () => {
  const hosts = async (login: string) =>
    new Set(
      (
        (await call('GET', '/api/v1/models/appointment.booking?fields=host&limit=100', login)).json
          .items as Json[]
      ).map((b) => Number(b.host?.id ?? b.host)),
    );
  expect([...(await hosts('rafi'))]).toEqual([ids['rafi']]);
  expect([...(await hosts('ida'))]).toEqual([ids['ida']]);
  expect((await hosts('mona')).size).toBe(2);
  expect((await call('GET', '/api/v1/models/appointment.booking', 'outsider')).status).toBe(403);
  const [b] = await sql<{ id: number }>(
    "SELECT id FROM appointment_booking WHERE state = 'booked' LIMIT 1",
  );
  expect(
    (
      await call('PATCH', `/api/v1/models/appointment.booking/${b?.id}`, 'mona', {
        host: ids['rafi'],
      })
    ).status,
  ).toBe(403);
  expect(
    (
      await call('POST', '/api/v1/models/appointment.booking', 'mona', {
        type: ids['type'],
        visitorName: 'Typed',
        email: 'x@example.com',
      })
    ).status,
  ).toBe(403);
  const read = await call('GET', `/api/v1/models/appointment.booking/${b?.id}`, 'mona');
  expect(read.status).toBe(200);
  expect(read.json.tokenHash).toBeUndefined();
  expect(
    (await call('POST', '/api/v1/models/appointment.type', 'rafi', { name: 'Mine' })).status,
  ).toBe(403);
});

test('the visitor is written to: the confirmation with their own link, in their language and time zone', async () => {
  // The first booking of this file was confirmed in English, with the link its page showed.
  const first = mailer.sent.find((m) => m.to === 'farhana@example.com');
  expect(first?.subject).toBe('Booked: Product demonstration');
  expect(first?.text).toContain(
    `https://erp.example.test/api/v1/public/appointment-bookings/${tokens['farhana']}/page`,
  );
  // In Bangla, from Dhaka.
  const start = (await freeNow())[3];
  const made = await visit('POST', `${base}/book`, {
    start,
    name: 'Shirin Akter',
    email: 'shirin@example.com',
    language: 'bn',
    timezone: 'Asia/Dhaka',
  });
  expect(made.status, JSON.stringify(made.json)).toBe(200);
  const mail = mailer.sent.find((m) => m.to === 'shirin@example.com');
  expect(mail?.subject).toBe('বুক হয়েছে: Product demonstration');
  expect(mail?.text).toContain('(Asia/Dhaka)');
  expect(mail?.text).toContain('/page?lang=bn');
  // Somebody new is marked so; the same person again is not.
  const again = await visit('POST', `${base}/book`, {
    start: (await freeNow())[5],
    name: 'Shirin Akter',
    email: 'shirin@example.com',
  });
  expect(again.status).toBe(200);
  const flags = await sql<{ fresh: boolean; language: string; timezone: string | null }>(
    "SELECT new_contact AS fresh, language, timezone FROM appointment_booking WHERE email = 'shirin@example.com' ORDER BY id",
  );
  expect(flags).toEqual([
    { fresh: true, language: 'bn', timezone: 'Asia/Dhaka' },
    { fresh: false, language: 'en', timezone: null },
  ]);
  ids['shirinStart'] = Date.parse(start ?? '');
});

test('a reminder so many hours before, once; none for a cancelled appointment or a type that sends none', async () => {
  const context = { shutro: erp.host.server.shutro };
  const reminders = () =>
    mailer.sent.filter((m) => m.subject.startsWith('স্মরণ') || m.subject.startsWith('Reminder'));
  // Two days before: too early for the type's 24 hours.
  expect(await sendReminders(context, (ids['shirinStart'] ?? 0) - 48 * 3_600_000)).toBe(0);
  const now = (ids['shirinStart'] ?? 0) - 3_600_000;
  expect(await sendReminders(context, now)).toBeGreaterThan(0);
  const hers = reminders().filter((m) => m.to === 'shirin@example.com');
  expect(hers.map((m) => m.subject)).toContain('স্মরণ করিয়ে দিচ্ছি: Product demonstration');
  // Nobody whose appointment was cancelled is reminded.
  const cancelled = await sql<{ email: string }>(
    "SELECT email FROM appointment_booking WHERE state = 'cancelled' AND email NOT IN (SELECT email FROM appointment_booking WHERE state = 'booked')",
  );
  for (const c of cancelled) expect(reminders().some((m) => m.to === c.email)).toBe(false);
  // Asked again: nobody is reminded twice.
  const before = reminders().length;
  expect(await sendReminders(context, now)).toBe(0);
  expect(reminders().length).toBe(before);
  // A type that reminds nobody.
  expect(
    (
      await call('PATCH', `/api/v1/models/appointment.type/${ids['type']}`, 'mona', {
        reminderHours: 0,
      })
    ).status,
  ).toBe(200);
  const quiet = await visit('POST', `${base}/book`, {
    start: (await freeNow())[7],
    name: 'Quiet One',
    email: 'quiet@example.com',
  });
  expect(quiet.status).toBe(200);
  await sendReminders(context, Date.parse(quiet.json.start) - 3_600_000);
  expect(reminders().some((m) => m.to === 'quiet@example.com')).toBe(false);
});
