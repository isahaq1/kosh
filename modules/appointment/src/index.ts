/**
 * @packageDocumentation
 * `@kosh/appointment`: Appointments (RFC 0041 item 7, part 2) — types booked from a public page into the hosts'
 * real free time (Working time and Agenda, rooms included), once; the visitor cancels or moves their own booking
 * with a secret link.
 *
 * Public, without a sign-in:
 * - `GET  /api/v1/public/appointments/:key/page`             the booking page
 * - `GET  /api/v1/public/appointments/:key/slots?from&days`   the free starts, as instants
 * - `POST /api/v1/public/appointments/:key/book`              `{ start, name, email, phone?, note? }`
 * - `GET  /api/v1/public/appointment-bookings/:token/page`    the visitor's appointment
 * - `GET  /api/v1/public/appointment-bookings/:token/slots`   the starts it can move to
 * - `POST /api/v1/public/appointment-bookings/:token/cancel | move`
 */
import { randomBytes } from 'node:crypto';
import { calendarApp } from '@kosh/calendar';
import { contacts } from '@kosh/contacts';
import { type Mailer, mailerFromEnv } from '@kosh/mail';
import { messaging } from '@kosh/messaging';
import { type DemoContext, defineModule } from '@kosh/modules-sdk';
import { reporting } from '@kosh/reporting';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { action, calendar, form, list, search } from '@kosh/views';
import { worktime } from '@kosh/worktime';
import type { Env } from './.kosh/bindings.js';
import { confirmationMail, mailLanguage, remindersDue } from './mails.js';
import {
  AppointmentBooking,
  AppointmentType,
  appointmentShutro,
  book,
  bookingOf,
  changeBooking,
  hashOf,
  offerOf,
  slotsOf,
} from './module.js';
import { pageLanguage, pageSecurity, renderBooking, renderManage, renderNothing } from './page.js';

export {
  confirmationMail,
  type MailFacts,
  mailLanguage,
  reminderMail,
  remindersDue,
  whenFor,
} from './mails.js';
export {
  AppointmentBooking,
  AppointmentType,
  appointmentShutro,
  type BookingInput,
  type BookingRefusal,
  book,
  bookingOf,
  changeBooking,
  hashOf,
  offerOf,
  slotsOf,
} from './module.js';
export { type Busy, chooseHost, freeStarts, isFree, type SlotRules, weekOf } from './slots.js';

export interface AppointmentOptions {
  /** Sends confirmations and reminders (default: from the environment; none: nothing is emailed). */
  readonly mailer?: Mailer | undefined;
  /** The server's public address, for the links in emails (default: `KOSH_BASE_URL`). */
  readonly baseUrl?: string | undefined;
}
let configured: AppointmentOptions = {};
/**
 * Says how Appointments writes to its visitors, before the server starts (tests and the E2E server: a memory
 * mailer). There is one Appointments module — its bridge depends on it —, so this is not a factory.
 */
export function configureAppointments(options: AppointmentOptions): void {
  configured = options;
}
const transport = (): { mailer: Mailer | undefined; baseUrl: string } => ({
  mailer: 'mailer' in configured ? configured.mailer : (mailerFromEnv() ?? undefined),
  baseUrl: (configured.baseUrl ?? process.env['KOSH_BASE_URL'] ?? '').replace(/\/$/, ''),
});

/**
 * The reminders due now, in every company: marked in their own transaction, then sent. Returns how many were
 * handed to the mailer. The server runs it every ten minutes; tests call it.
 */
export async function sendReminders(
  context: Pick<ModuleContext, 'shutro'>,
  now = Date.now(),
): Promise<number> {
  const { mailer } = transport();
  if (mailer === undefined) return 0;
  const companies = await context.shutro.bootstrap(
    { reason: 'appointment reminders' },
    async (raw) =>
      (
        await (raw as unknown as Env).sql<{ id: number }>`SELECT id FROM res_company ORDER BY id`
      ).map((r) => Number(r.id)),
  );
  let sent = 0;
  for (const company of companies) {
    const due = await context.shutro.bootstrap(
      { reason: 'appointment reminders', company },
      (raw) => remindersDue(raw as unknown as Env, now),
    );
    for (const r of due) {
      await mailer.send({
        to: r.to,
        subject: r.mail.subject,
        text: r.mail.text,
        html: r.mail.html,
      });
      sent += 1;
    }
  }
  return sent;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STATUS = { closed: 410, taken: 409, invalid: 422, unknown: 404, late: 409 } as const;

function registerAppointmentRoutes(context: ModuleContext): void {
  const { app, shutro } = context;
  const pub = { config: { auth: false } };
  const TYPES = '/api/v1/public/appointments';
  const BOOKINGS = '/api/v1/public/appointment-bookings';
  // A visitor has no rights of their own: everything is read and booked as the system, by a key or a secret. The
  // company is found first — a system scope without one finds no company's records.
  const companyOf = (by: { key: string } | { token: string }): Promise<number | null> =>
    shutro.bootstrap({ reason: 'an appointment page' }, async (raw) => {
      const env = raw as unknown as Env;
      const rows =
        'key' in by
          ? await env.sql<{ company: number }>`
              SELECT company_id AS company FROM appointment_type WHERE key = ${by.key} AND active`
          : await env.sql<{ company: number }>`
              SELECT company_id AS company FROM appointment_booking WHERE token_hash = ${hashOf(by.token)}`;
      return rows[0] === undefined ? null : Number(rows[0].company);
    });
  const inCompany = <T>(company: number, reason: string, fn: (su: Env) => Promise<T>): Promise<T> =>
    shutro.bootstrap({ reason, company }, (env) => fn(env as unknown as Env));
  const text = (params: unknown, name: string): string =>
    String((params as Record<string, unknown>)[name] ?? '');
  const window = (query: unknown): { from: string; days: number } => {
    const q = (query ?? {}) as { from?: unknown; days?: unknown };
    const from =
      typeof q.from === 'string' && DAY.test(q.from)
        ? q.from
        : new Date().toISOString().slice(0, 10);
    const days = Math.min(31, Math.max(1, Number(q.days) || 7));
    return { from, days };
  };
  const refuse = (r: { refusal: keyof typeof STATUS; reason: string }): never => {
    throw new HttpProblem(STATUS[r.refusal], `appointment-${r.refusal}`, 'Not booked', r.reason);
  };
  const language = (request: { query: unknown; headers: Record<string, unknown> }) =>
    pageLanguage(
      (request.query as { lang?: unknown } | null)?.lang,
      request.headers['accept-language'],
    );

  app.get(`${TYPES}/:key/page`, pub, async (request, reply) => {
    const key = text(request.params, 'key');
    const lang = language(request);
    const nonce = randomBytes(16).toString('base64');
    void reply.type('text/html; charset=utf-8').headers(pageSecurity(nonce));
    const company = await companyOf({ key });
    const offer =
      company === null
        ? null
        : await inCompany(company, 'an appointment page', (su) => offerOf(su, { key }));
    if (offer === null) return reply.code(404).send(renderNothing('unknown', lang));
    if (!offer.published) return reply.code(410).send(renderNothing('closed', lang));
    return reply.send(
      renderBooking(
        {
          name: offer.name,
          description: offer.description,
          location: offer.location,
          duration: offer.rules.duration,
          askPhone: offer.askPhone,
        },
        { base: `${TYPES}/${encodeURIComponent(key)}`, language: lang, nonce },
      ),
    );
  });

  app.get(`${TYPES}/:key/slots`, pub, async (request, reply) => {
    const key = text(request.params, 'key');
    const company = await companyOf({ key });
    if (company === null)
      throw new HttpProblem(
        404,
        'appointment-unknown',
        'Not found',
        'This link does not open a booking page.',
      );
    void reply.header('cache-control', 'no-store');
    return inCompany(company, 'appointment slots', async (su) => {
      const offer = await offerOf(su, { key });
      if (offer === null || !offer.published)
        throw new HttpProblem(
          410,
          'appointment-closed',
          'Closed',
          'This page is not taking bookings.',
        );
      const slots = await slotsOf(su, offer, window(request.query));
      return {
        duration: offer.rules.duration,
        slots: [...slots.keys()].map((s) => new Date(s).toISOString()),
      };
    });
  });

  app.post(`${TYPES}/:key/book`, { ...pub, bodyLimit: 16 * 1024 }, async (request) => {
    const key = text(request.params, 'key');
    const body = (request.body ?? {}) as Record<string, unknown>;
    for (const name of ['start', 'name', 'email'])
      if (typeof body[name] !== 'string')
        throw new HttpProblem(
          422,
          'appointment-invalid',
          'Not booked',
          'Give your name, an email address and the time you chose.',
        );
    const company = await companyOf({ key });
    if (company === null)
      throw new HttpProblem(
        404,
        'appointment-unknown',
        'Not found',
        'This link does not open a booking page.',
      );
    return inCompany(company, 'an appointment booked', async (su) => {
      const offer = await offerOf(su, { key });
      if (offer === null)
        throw new HttpProblem(
          404,
          'appointment-unknown',
          'Not found',
          'This link does not open a booking page.',
        );
      const made = await book(su, offer, {
        start: body['start'] as string,
        name: body['name'] as string,
        email: body['email'] as string,
        phone: typeof body['phone'] === 'string' ? body['phone'].slice(0, 40) : null,
        note: typeof body['note'] === 'string' ? body['note'].slice(0, 1000) : null,
        language: typeof body['language'] === 'string' ? body['language'] : null,
        timezone: typeof body['timezone'] === 'string' ? body['timezone'] : null,
      });
      if ('refusal' in made) return refuse(made);
      return { made, offer };
    }).then(async ({ made, offer }) => {
      const manage = `${BOOKINGS}/${made.token}/page`;
      // Booked and committed: the confirmation, with the visitor's own link — the one place it is written down.
      const { mailer, baseUrl } = transport();
      if (mailer !== undefined) {
        const language = mailLanguage(body['language']);
        const mail = confirmationMail(
          {
            type: offer.name,
            visitor: made.visitor,
            host: made.host,
            start: made.start,
            location: offer.location,
            language,
            timezone: typeof body['timezone'] === 'string' ? body['timezone'] : null,
          },
          `${baseUrl}${manage}${language === 'bn' ? '?lang=bn' : ''}`,
        );
        await mailer
          .send({ to: made.email, subject: mail.subject, text: mail.text, html: mail.html })
          .catch((error: unknown) => app.log.error({ err: error }, 'appointment confirmation'));
      }
      return {
        reference: made.name,
        start: made.start.toISOString(),
        stop: made.stop.toISOString(),
        with: made.host,
        manage,
      };
    });
  });

  app.get(`${BOOKINGS}/:token/page`, pub, async (request, reply) => {
    const token = text(request.params, 'token');
    const lang = language(request);
    const nonce = randomBytes(16).toString('base64');
    void reply.type('text/html; charset=utf-8').headers(pageSecurity(nonce));
    const company = await companyOf({ token });
    const found =
      company === null
        ? null
        : await inCompany(company, 'an appointment shown', async (su) => {
            const b = await bookingOf(su, token);
            const offer = b === null ? null : await offerOf(su, { id: b.type.id as number });
            return b === null || offer === null
              ? null
              : { offer, start: b.start.toISOString(), state: b.state };
          });
    if (found === null) return reply.code(404).send(renderNothing('noBooking', lang));
    return reply.send(
      renderManage(
        {
          name: found.offer.name,
          description: null,
          location: found.offer.location,
          duration: found.offer.rules.duration,
          askPhone: false,
        },
        { start: found.start, state: found.state },
        {
          typeBase: TYPES,
          base: `${BOOKINGS}/${encodeURIComponent(token)}`,
          language: lang,
          nonce,
        },
      ),
    );
  });

  app.get(`${BOOKINGS}/:token/slots`, pub, async (request, reply) => {
    const token = text(request.params, 'token');
    const company = await companyOf({ token });
    if (company === null)
      throw new HttpProblem(
        404,
        'appointment-unknown',
        'Not found',
        'This link does not open an appointment.',
      );
    void reply.header('cache-control', 'no-store');
    return inCompany(company, 'appointment slots', async (su) => {
      const b = await bookingOf(su, token);
      const offer = b === null ? null : await offerOf(su, { id: b.type.id as number });
      if (b === null || offer === null)
        throw new HttpProblem(
          404,
          'appointment-unknown',
          'Not found',
          'This link does not open an appointment.',
        );
      // Its own event does not stand in the way of moving it.
      const slots = await slotsOf(su, offer, {
        ...window(request.query),
        except: (b.event?.id as number | undefined) ?? null,
      });
      return {
        duration: offer.rules.duration,
        slots: [...slots.keys()].map((s) => new Date(s).toISOString()),
      };
    });
  });

  for (const what of ['cancel', 'move'] as const)
    app.post(`${BOOKINGS}/:token/${what}`, { ...pub, bodyLimit: 4 * 1024 }, async (request) => {
      const token = text(request.params, 'token');
      const start = (request.body as { start?: unknown } | null)?.start;
      if (what === 'move' && typeof start !== 'string')
        throw new HttpProblem(422, 'appointment-invalid', 'Not moved', 'Choose the new time.');
      const company = await companyOf({ token });
      if (company === null)
        throw new HttpProblem(
          404,
          'appointment-unknown',
          'Not found',
          'This link does not open an appointment.',
        );
      return inCompany(
        company,
        `an appointment ${what === 'cancel' ? 'cancelled' : 'moved'} by its visitor`,
        async (su) => {
          const done = await changeBooking(
            su,
            token,
            what === 'cancel' ? { cancel: true } : { start: start as string },
          );
          if ('refusal' in done) return refuse(done);
          return {
            state: done.state,
            start: done.start.toISOString(),
            stop: done.stop.toISOString(),
          };
        },
      );
    });
}

/** The demo: a published half-hour type hosted by the first two people of Agenda, with one booking next week. */
async function appointmentDemo(ctx: DemoContext): Promise<string> {
  return ctx.system('appointments demo: a type and a booking', async (raw) => {
    const su = raw as unknown as Env;
    const hosts = (
      await su
        .model('res.users')
        .search({ where: { login: { in: ['dina', 'rahim'] } } as never, limit: 2 })
    ).ids;
    if (hosts.length === 0) return 'Appointments: nobody to host';
    const types = await su.model('appointment.type').create([
      {
        name: 'Product demonstration',
        company: ctx.company,
        published: true,
        duration: 30,
        step: 30,
        buffer: 10,
        hosts: { set: hosts },
        location: 'By video call',
        description: 'Half an hour with one of us: what you want to see, on your own figures.',
        askPhone: true,
      },
    ] as never);
    await su.flush();
    const offer = await offerOf(su, { id: types.ids[0] as number });
    if (offer === null) return 'Appointments: a type';
    const [first] = (await slotsOf(su, offer, { from: ctx.date(3), days: 10 })).keys();
    if (first !== undefined)
      await book(su, offer, {
        start: new Date(first).toISOString(),
        name: 'Farhana Akter',
        email: 'farhana@example.com',
        phone: '01711000000',
        note: 'Interested in Stockroom and the Scanner.',
      });
    return `Appointments: a published type hosted by ${hosts.length}, ${first === undefined ? 'no free time to book' : 'one booking'}`;
  });
}

export const appointment: ReturnType<typeof defineModule> = defineModule({
  shutro: appointmentShutro,
  kosh: '^0.1.0',
  hooks: { demo: appointmentDemo },
  depends: [calendarApp, worktime, contacts, messaging, reporting],
  app: {
    code: 'appointments',
    label: 'Appointments',
    icon: 'agenda',
    sequence: 64,
    category: 'Marketing',
    summary: 'Booked from a public page into real free time — working hours, Agenda, rooms —, once',
  },
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Host (own appointments)', groups: ['appointment.user'] },
    manager: {
      label: 'Manager (types, every appointment)',
      groups: ['appointment.manager'],
      implies: ['user'],
    },
  },
  routes: (context: ModuleContext) => {
    registerAppointmentRoutes(context);
    if (process.env['KOSH_SCHEDULES'] === 'off') return;
    // Every ten minutes: the reminders that fell due.
    const timer = setInterval(() => {
      void sendReminders(context).catch((error: unknown) =>
        context.app.log.error({ err: error }, 'appointment reminders'),
      );
    }, 600_000);
    timer.unref();
    context.app.addHook('onClose', async () => clearInterval(timer));
  },
  events: [
    {
      topic: 'appointment.booking.made',
      model: 'appointment.booking',
      label: 'Appointment booked',
    },
    {
      topic: 'appointment.booking.moved',
      model: 'appointment.booking',
      label: 'Appointment moved',
    },
    {
      topic: 'appointment.booking.cancelled',
      model: 'appointment.booking',
      label: 'Appointment cancelled',
    },
  ],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'appointment.booking',
        reason: 'A booking is made by the server, with its Agenda event and its secret link.',
      },
    ],
  },
  importTemplates: [
    {
      key: 'appointment_types',
      model: 'appointment.type',
      label: 'Appointment types',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'Lasts (minutes)', field: 'duration' },
        { header: 'A start every (minutes)', field: 'step' },
        { header: 'Buffer (minutes)', field: 'buffer' },
        { header: 'Notice (hours)', field: 'noticeHours' },
        { header: 'Bookable (days ahead)', field: 'aheadDays' },
        { header: 'Where', field: 'location' },
      ],
    },
  ],
  documents: [
    {
      key: 'appointment_booking',
      name: 'Appointment',
      model: 'appointment.booking',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Appointment', level: 1 },
          {
            kind: 'fields',
            id: 'facts',
            items: [
              { label: 'Reference', bind: 'name' },
              { label: 'Appointment type', bind: 'type.name' },
              { label: 'With', bind: 'host.name' },
              { label: 'Starts', bind: 'start' },
              { label: 'Ends', bind: 'stop' },
              { label: 'Booked by', bind: 'visitorName' },
              { label: 'Email', bind: 'email' },
              { label: 'Phone', bind: 'phone' },
              { label: 'Status', bind: 'state' },
            ],
          },
        ],
      },
    },
  ],
  overview: {
    cards: [
      {
        id: 'upcoming',
        title: 'Booked',
        kind: 'kpi',
        model: 'appointment.booking',
        measure: 'count',
        filter: { state: 'booked' },
        w: 3,
      },
      {
        id: 'cancelled',
        title: 'Cancelled',
        kind: 'kpi',
        model: 'appointment.booking',
        measure: 'count',
        filter: { state: 'cancelled' },
        w: 3,
      },
      {
        id: 'published',
        title: 'Types published',
        kind: 'kpi',
        model: 'appointment.type',
        measure: 'count',
        filter: { published: true },
        w: 3,
      },
      {
        id: 'by_host',
        title: 'Appointments by host',
        kind: 'pivot',
        model: 'appointment.booking',
        measure: 'count',
        groupBy: 'host',
        w: 6,
      },
      {
        id: 'by_week',
        title: 'Appointments by week',
        kind: 'chart',
        model: 'appointment.booking',
        measure: 'count',
        groupBy: 'start:week',
        chart: 'bar',
        w: 6,
      },
    ],
  },
  actions: {
    'appointments.action_bookings': action(AppointmentBooking, {
      label: 'Appointments',
      views: ['list', 'calendar', 'form'],
      defaultFilters: ['booked'],
    }),
    'appointments.action_types': action(AppointmentType, {
      label: 'Appointment types',
      views: ['list', 'form'],
    }),
  },
  menus: [
    { id: 'appointments.root', label: 'Appointments', app: 'appointments' },
    {
      id: 'appointments.bookings',
      parent: 'appointments.root',
      label: 'Appointments',
      action: 'appointments.action_bookings',
      sequence: 1,
    },
    {
      id: 'appointments.types',
      parent: 'appointments.root',
      label: 'Appointment types',
      action: 'appointments.action_types',
      sequence: 2,
    },
  ],
  views: {
    'appointment.booking.list': list(AppointmentBooking, {
      columns: ['name', 'type', 'host', 'start', 'visitorName', 'email', 'phone', 'state'],
      decorations: { neutral: { state: 'cancelled' } },
    }),
    'appointment.booking.calendar': calendar(AppointmentBooking, {
      dateStart: 'start',
      dateStop: 'stop',
      title: 'visitorName',
      color: 'host',
      mode: 'week',
    }),
    'appointment.booking.form': form(AppointmentBooking, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [k.button('cancel', { label: 'Cancel', confirm: 'Cancel this appointment?' })],
      },
      sheet: [
        k.group('main', ['type', 'host', 'start', 'stop', 'event'], {
          description:
            'Booked from the type’s public page: the time is its host’s, with the Agenda event that holds it. The visitor may cancel or move it with their own link.',
        }),
        k.group('who', ['visitorName', 'email', 'phone', 'partner', 'note']),
      ],
      chatter: true,
    })),
    'appointment.type.list': list(AppointmentType, {
      columns: ['name', 'duration', 'step', 'room', 'location', 'published'],
      inlineEdit: ['published'],
    }),
    'appointment.type.form': form(AppointmentType, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'published', 'key', 'hosts', 'room', 'location'], {
          description:
            'Its public page is /api/v1/public/appointments/ followed by the key and /page. It offers its hosts’ working hours, less what they have in Agenda.',
        }),
        k.group(
          'time',
          [
            'duration',
            'step',
            'buffer',
            'noticeHours',
            'aheadDays',
            'changeHours',
            'reminderHours',
          ],
          {
            label: 'Time',
          },
        ),
        k.group('asks', ['askPhone', 'description'], { label: 'On the page' }),
      ],
      chatter: true,
    })),
  },
  search: {
    'appointment.booking': search(AppointmentBooking, {
      fields: ['name', 'visitorName', 'email'],
      filters: {
        booked: { label: 'Booked', domain: { state: 'booked' }, group: 'state' },
        mine: { label: 'Mine', domain: { host: { $env: 'uid' } }, group: 'who' },
      },
      groupBy: ['type', 'host', 'state', 'start:week'],
    }),
    'appointment.type': search(AppointmentType, {
      fields: ['name'],
      filters: { published: { label: 'Published', domain: { published: true } } },
      groupBy: ['room'],
    }),
  },
});
