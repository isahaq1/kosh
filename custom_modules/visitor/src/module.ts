/**
 * The data layer of Visitor management — a **custom module**, written the way your own modules are written.
 *
 * A **visitor** is a person who comes to the premises (with the identity document shown at the gate). A **visit**
 * is their gate pass for one day: registered at reception, **approved by the host** they come to see, **checked
 * in** at the gate with a badge and **checked out** when they leave. Who is inside now is the visits in the state
 * *Inside*.
 *
 * Where each rule lives (see docs/custom-modules.md):
 * - who may see what: access per group and record rules (a host sees only their own visitors);
 * - what must always hold: constraints (a blocked visitor has a reason; one visit inside at a time);
 * - a document's steps and their conditions: the state's transitions with guards (only the host decides, the gate
 *   lets in on the day of the visit with a badge);
 * - what other modules may react to: named events (`visitor.visit.approved`, …), and hook methods to override.
 */
import { messagingShutro } from '@kosh/messaging';
import { reportingShutro } from '@kosh/reporting';
import { emitting } from '@kosh/server';
import { orm } from '@kosh/server/orm';
import {
  check,
  compute,
  defineModel,
  defineModule,
  type Env,
  f,
  method,
  records,
} from './.kosh/bindings.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;
/** Fields the server maintains: written by its own code and by Administrators only. */
const SYSTEM = ['base.admin'] as const;
const me = { $env: 'uid' } as const;

/** The states in which a visit is still to happen or happening. */
export const OPEN_STATES = ['draft', 'requested', 'approved', 'inside'] as const;

export const Visitor = defineModel('visitor.visitor', {
  label: 'Visitor',
  recName: 'name',
  order: ['name asc'],
  archivable: true,
  companyScoped: { required: true },
  tracking: ['blocked', 'blockedReason', 'phone'],
  access: {
    'visitor.host': ['read'],
    'visitor.guard': ['read', 'write', 'create'],
    'visitor.manager': [...ALL, 'export', 'import'],
  },
  // A host sees only the visitors who come to see them; the gate and managers see everyone.
  rules: {
    mine: {
      groups: ['visitor.host'],
      perms: ['read'],
      domain: { visits: { any: { host: me } } },
    },
    desk: { groups: ['visitor.guard'], perms: ['read', 'write', 'create'], domain: {} },
  },
  fields: {
    name: f.char({ required: true, label: 'Name' }),
    phone: f.char({ label: 'Mobile', help: 'Where the visitor can be reached.' }),
    email: f.char({ label: 'Email' }),
    organization: f.char({ label: 'Company', help: 'Who the visitor works for, if anyone.' }),
    idType: f.selection(
      { nid: 'National ID', passport: 'Passport', driving: 'Driving licence', other: 'Other' },
      {
        default: 'nid',
        label: 'Identity document',
        help: 'The document shown at the gate: National ID, passport, driving licence or another.',
      },
    ),
    idNumber: f.char({ label: 'Document number' }),
    blocked: f.boolean({
      default: false,
      label: 'Blocked',
      help: 'A blocked visitor is not let in: no visit of theirs can be sent to a host.',
      groups: { write: ['visitor.manager'] },
    }),
    blockedReason: f.char({
      label: 'Blocked because',
      groups: { write: ['visitor.manager'] },
    }),
    note: f.text({ label: 'Note' }),
    visits: f.one2many('visitor.visit', 'visitor', { label: 'Visits' }),
  },
  constraints: {
    reasonGiven: {
      ...check('visitor.visitor', ['blocked', 'blockedReason'], (visitors) =>
        [...visitors]
          .filter((v) => v.blocked === true && (v.blockedReason ?? '').trim() === '')
          .map((v) => v.id),
      ),
      message: 'Say why the visitor is blocked (Blocked because).',
    },
  },
});

export const Visit = defineModel('visitor.visit', {
  label: 'Visit',
  recName: 'name',
  order: ['visitDate desc', 'id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'host', 'visitDate', 'badge'],
  access: {
    'visitor.host': ['read', 'write'],
    'visitor.guard': ['read', 'write', 'create'],
    'visitor.manager': [...ALL, 'export', 'import'],
  },
  // A host reads and decides their own visits; the gate and managers all of them.
  rules: {
    mine: { groups: ['visitor.host'], perms: ['read', 'write'], domain: { host: me } },
    desk: { groups: ['visitor.guard'], perms: ['read', 'write', 'create'], domain: {} },
  },
  fields: {
    name: f.char({ required: true, sequence: 'visitor.visit', label: 'Gate pass' }),
    visitor: f.many2one('visitor.visitor', {
      required: true,
      ondelete: 'restrict',
      index: true,
      label: 'Visitor',
    }),
    host: f.many2one('res.users', {
      required: true,
      ondelete: 'restrict',
      index: true,
      label: 'Host',
      help: 'Who the visitor comes to see. The host approves or refuses the visit.',
    }),
    purpose: f.selection(
      {
        meeting: 'Meeting',
        interview: 'Interview',
        delivery: 'Delivery',
        maintenance: 'Maintenance',
        other: 'Other',
      },
      {
        required: true,
        default: 'meeting',
        label: 'Purpose',
        help: 'Why the visitor comes: a meeting, an interview, a delivery, maintenance work or another reason.',
      },
    ),
    purposeNote: f.char({ label: 'About', help: 'A word more on the purpose.' }),
    visitDate: f.date({
      required: true,
      default: (env: Env) => env.today(),
      label: 'Day of the visit',
      help: 'A gate pass is good on its day only.',
    }),
    badge: f.char({
      label: 'Badge number',
      help: 'The visitor badge handed over at the gate; given back when the visitor leaves.',
    }),
    vehicle: f.char({ label: 'Vehicle number' }),
    carrying: f.char({
      label: 'Carrying',
      help: 'A laptop, tools, samples: what is checked at the gate.',
    }),
    refuseReason: f.char({ label: 'Refused because' }),
    checkedInAt: f.datetime({ label: 'Checked in', groups: { write: [...SYSTEM] } }),
    checkedOutAt: f.datetime({ label: 'Checked out', groups: { write: [...SYSTEM] } }),
    minutesInside: f.integer({
      store: true,
      label: 'Minutes inside',
      help: 'From check-in to check-out.',
      ...compute('visitor.visit', 'minutesInside', ['checkedInAt', 'checkedOutAt'], (visits) => {
        for (const v of visits)
          v.minutesInside =
            v.checkedInAt instanceof Date && v.checkedOutAt instanceof Date
              ? Math.max(
                  0,
                  Math.round((v.checkedOutAt.getTime() - v.checkedInAt.getTime()) / 60_000),
                )
              : 0;
      }),
    }),
    state: f.state({
      states: {
        draft: 'Registered',
        requested: 'Waiting for the host',
        approved: 'Approved',
        inside: 'Inside',
        left: 'Left',
        refused: 'Refused',
        cancel: 'Cancelled',
      },
      initial: 'draft',
      help: 'Registered at reception, sent to the host, approved (or refused), checked in at the gate, checked out.',
      transitions: {
        // Reception sends the visit to the host: not for a blocked visitor.
        request: emitting('visitor.visit.requested', {
          from: ['draft'],
          to: 'requested',
          guard: records('visitor.visit', async (visits) =>
            [...(await visits.load({ visitor: true }))]
              .filter((v) => v.visitor.blocked === true)
              .map((v) => v.id),
          ),
          message: 'This visitor is blocked and is not let in.',
        }),
        // Only the host decides — or a Visitor manager (the `visitor.decide` permission).
        approve: emitting('visitor.visit.approved', {
          from: ['requested'],
          to: 'approved',
          guard: records('visitor.visit', async (visits) => notTheHost(visits)),
          message: 'The host approves the visit (or a Visitor manager).',
        }),
        refuse: emitting('visitor.visit.refused', {
          from: ['requested'],
          to: 'refused',
          guard: records('visitor.visit', async (visits) => {
            const refused = await notTheHost(visits);
            for (const v of await visits.load(['refuseReason']))
              if ((v.refuseReason ?? '').trim() === '') refused.push(v.id);
            return refused;
          }),
          message: 'The host refuses the visit, saying why (Refused because).',
        }),
        // The gate lets in on the day of the visit, with a badge handed over.
        arrive: emitting('visitor.visit.arrived', {
          from: ['approved'],
          to: 'inside',
          guard: records('visitor.visit', async (visits) => {
            const today = (visits.env as unknown as Env).today();
            return [...(await visits.load(['visitDate', 'badge']))]
              .filter((v) => String(v.visitDate) !== String(today) || (v.badge ?? '').trim() === '')
              .map((v) => v.id);
          }),
          message: 'Checked in on the day of the visit, with the badge number handed over.',
          after: records('visitor.visit', async (visits): Promise<void> => {
            const env = visits.env as unknown as Env;
            await env.asSuperuser({ reason: 'visitor checked in' }, (su) =>
              su
                .model('visitor.visit')
                .browse(visits.ids)
                .write({ checkedInAt: new Date() } as never),
            );
            await env.model('visitor.visit').browse(visits.ids).arrived();
          }),
        }),
        depart: emitting('visitor.visit.departed', {
          from: ['inside'],
          to: 'left',
          after: records('visitor.visit', async (visits): Promise<void> => {
            const env = visits.env as unknown as Env;
            await env.asSuperuser({ reason: 'visitor checked out' }, (su) =>
              su
                .model('visitor.visit')
                .browse(visits.ids)
                .write({ checkedOutAt: new Date() } as never),
            );
          }),
        }),
        cancel: { from: ['draft', 'requested', 'approved'], to: 'cancel' },
      },
    }),
  },
  methods: {
    /**
     * Runs once these visitors are checked in. Nothing here: a module of yours overrides it (`extendModel` with
     * `overrides`) to tell the host, open a turnstile, print a badge.
     */
    arrived: method('visitor.visit', async (): Promise<void> => undefined),
  },
  constraints: {
    // A visitor is inside once at a time: a second check-in means the first was never checked out.
    onceInside: {
      ...check('visitor.visit', ['state', 'visitor'], async (visits) =>
        visits.env.asSuperuser({ reason: 'a visitor inside once' }, async (su) => {
          const failing: number[] = [];
          for (const v of await su
            .model('visitor.visit')
            .browse(visits.ids as never)
            .load({ visitor: true })) {
            if (v.state !== 'inside') continue;
            const twin = await su.model('visitor.visit').search({
              where: { visitor: v.visitor.id, state: 'inside', id: { ne: v.id } } as never,
              limit: 1,
            });
            if (twin.length > 0) failing.push(v.id as number);
          }
          return failing;
        }),
      ),
      message: 'This visitor is inside already: check out their other visit first.',
    },
  },
});

/** The visits among `visits` whose host is not the current user, unless they may decide any visit. */
async function notTheHost(visits: {
  readonly env: unknown;
  load(spec: { host: true }): Promise<Iterable<{ id: number; host: { id: number } }>>;
}): Promise<number[]> {
  const env = visits.env as Env & { access: { has(code: string): boolean }; su?: boolean };
  if (env.su === true || env.access.has('visitor.decide')) return [];
  return [...(await visits.load({ host: true }))]
    .filter((v) => v.host.id !== env.uid)
    .map((v) => v.id);
}

export const visitorShutro = defineModule({
  name: 'visitor',
  version: '0.1.0',
  depends: [messagingShutro, reportingShutro],
  groups: [
    orm.defineGroup({
      code: 'visitor.host',
      label: 'Visitors: host (decides their own visitors)',
      // The chatter on a visit: the host and the gate talk about it there.
      implies: ['base.user', 'messaging.user'],
    }),
    orm.defineGroup({
      code: 'visitor.guard',
      label: 'Visitors: reception and gate',
      // Printing the gate pass.
      implies: ['visitor.host', 'reporting.user'],
    }),
    orm.defineGroup({
      code: 'visitor.manager',
      label: 'Visitors manager',
      implies: ['visitor.guard'],
    }),
  ],
  permissions: [
    orm.definePermission({
      code: 'visitor.decide',
      label: 'Approve or refuse any visit, not only one’s own',
      groups: ['visitor.manager'],
    }),
  ],
  sequences: [
    orm.defineSequence({
      code: 'visitor.visit',
      prefix: 'GP/{year}/',
      padding: 5,
      reset: 'yearly',
    }),
  ],
  models: [Visitor, Visit],
});
