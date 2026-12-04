/**
 * The data layer of journeys (RFC 0041 item 9, part 1). A **journey** says who enters — everyone on a mailing list
 * and whoever joins it later, the list as it is when it starts, or each contact a named event is about — and its
 * **steps** in order: send an email or a text, wait, tag the contact, end. A **participant** per person and journey,
 * never twice; every move it makes is on record with its time. A send step owns a campaign of its own that Campaigns
 * sends and tracks.
 */
import { marketingShutro } from '@kosh/marketing';
import { emitting, HttpProblem } from '@kosh/server';
import type { Module, ModuleBase } from '@kosh/server/orm';
import {
  check,
  compute,
  defineModel,
  defineModule,
  type Env,
  f,
  records,
} from './.kosh/bindings.js';
import { startJourneys, stepCounts, stopJourneys } from './engine.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;
const READ = ['read'] as const;
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;
const system = { groups: { write: [...SYSTEM] } } as const;

export const MarketingJourney = defineModel('marketing.journey', {
  label: 'Journey',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'entry', 'list', 'topic'],
  access: {
    'marketing.user': READ,
    'marketing.manager': [...ALL, 'export'],
  },
  fields: {
    name: f.char({ required: true, label: 'Journey' }),
    entry: f.selection(
      {
        list: 'Everyone on a list, and whoever joins it',
        once: 'Everyone on a list when it starts',
        event: 'Each contact an event is about',
      },
      {
        required: true,
        default: 'list',
        label: 'Who enters',
        help: 'A list: its subscribers now and those who join later, or only those on it when the journey starts. An event: the contact of each record the event announces (an order confirmed, a ticket solved).',
      },
    ),
    list: f.many2one('marketing.list', {
      ondelete: 'restrict',
      checkCompany: true,
      label: 'Mailing list',
    }),
    topic: f.char({
      size: 128,
      label: 'Event',
      help: 'A named event of an installed app, such as sale.order.confirmed or helpdesk.ticket.solved.',
    }),
    contactField: f.char({
      size: 64,
      default: 'partner',
      label: 'Contact field',
      help: 'The field of the event’s record that names the contact: partner on most documents.',
    }),
    eventModel: f.char({ size: 128, label: 'Event’s record', ...system }),
    position: f.char({
      size: 32,
      label: 'Events read to',
      help: 'The last event looked at: events from before the journey started never count, and none counts twice.',
      ...system,
    }),
    startedAt: f.datetime({ label: 'Started at', ...system }),
    steps: f.one2many('marketing.journey.step', 'journey', { label: 'Steps' }),
    participants: f.one2many('marketing.journey.participant', 'journey', {
      label: 'Participants',
    }),
    state: f.state({
      states: { draft: 'Draft', running: 'Running', paused: 'Paused', stopped: 'Stopped' },
      initial: 'draft',
      help: 'Running: people enter and move on every minute. Paused: they wait where they are. Stopped: they leave, and nobody enters again.',
      transitions: {
        start: emitting('marketing.journey.started', {
          from: ['draft'],
          to: 'running',
          requires: 'marketing.send',
          guard: records('marketing.journey', async (all) =>
            [...(await all.load({ steps: true }))]
              .filter(
                (j) =>
                  [...j.steps].length === 0 ||
                  // A branch names its message once both exist: by the start, it must.
                  [...j.steps].some(
                    (s) => s.kind === 'branch' && (s.condition === null || s.about === null),
                  ) ||
                  (j.entry !== 'event' && j.list === null) ||
                  (j.entry === 'event' && (j.topic ?? '').trim() === ''),
              )
              .map((j) => j.id),
          ),
          message:
            'A journey needs its steps — each branch with what it looks for and in which message —, and its mailing list (who enters by a list) or its event (who enters by an event).',
          // The step campaigns started, the event checked against the catalogue — refused whole if one cannot be.
          after: records('marketing.journey', async (all): Promise<void> => {
            const env = all.env as unknown as Env;
            await startJourneys(env, all.ids.map(Number));
          }),
        }),
        pause: { from: ['running'], to: 'paused', requires: 'marketing.send' },
        resume: { from: ['paused'], to: 'running', requires: 'marketing.send' },
        stop: emitting('marketing.journey.stopped', {
          from: ['running', 'paused'],
          to: 'stopped',
          requires: 'marketing.send',
          after: records('marketing.journey', async (all): Promise<void> => {
            const env = all.env as unknown as Env;
            await env.asSuperuser({ reason: 'journey stopped' }, (su) =>
              stopJourneys(su as unknown as Env, all.ids.map(Number)),
            );
          }),
        }),
      },
      tracking: true,
    }),
  },
});

export const MarketingJourneyStep = defineModel('marketing.journey.step', {
  label: 'Journey step',
  order: ['journey asc', 'sequence asc', 'id asc'],
  access: {
    'marketing.user': READ,
    'marketing.manager': ALL,
  },
  fields: {
    journey: f.many2one('marketing.journey', { required: true, ondelete: 'cascade' }),
    sequence: f.integer({ default: 10, label: 'Order' }),
    name: f.char({ required: true, label: 'Step' }),
    kind: f.selection(
      { send: 'Send', wait: 'Wait', branch: 'Branch', tag: 'Tag the contact', end: 'End' },
      {
        required: true,
        default: 'send',
        label: 'Does',
        help: 'Send a message, wait so long, branch on what the person did with an earlier message, give the contact a tag, or end the journey for the person. The next step follows by its order, or the one named under Then go to.',
      },
    ),
    condition: f.selection(
      { opened: 'Opened it', clicked: 'Clicked a link in it', bought: 'Bought since' },
      {
        label: 'If the person',
        help: 'Of a branch: opened the message, clicked one of its links, or confirmed an order credited to its campaign (with Sales and Campaigns’ bridge).',
      },
    ),
    about: f.many2one('marketing.journey.step', {
      ondelete: 'restrict',
      label: 'Of the message',
      help: 'Of a branch: an earlier send step of this journey.',
    }),
    withinDays: f.integer({
      default: 3,
      label: 'Within days',
      help: 'Of a branch: how long after that message the person has; they wait at the branch until they do it or the days are over.',
    }),
    ifYes: f.many2one('marketing.journey.step', {
      ondelete: 'restrict',
      label: 'If so, go to',
      help: 'A later step; the next one when empty.',
    }),
    ifNo: f.many2one('marketing.journey.step', {
      ondelete: 'restrict',
      label: 'If not, go to',
      help: 'A later step; the next one when empty.',
    }),
    goTo: f.many2one('marketing.journey.step', {
      ondelete: 'restrict',
      label: 'Then go to',
      help: 'A later step to continue at instead of the next one: how a branch’s two ways meet again or one ends early.',
    }),
    channel: f.selection(
      { email: 'Email', sms: 'SMS', whatsapp: 'WhatsApp' },
      { default: 'email', label: 'Sent by', help: 'Of a send step: an email, or a text message.' },
    ),
    subject: f.char({ label: 'Subject' }),
    body: f.html({
      label: 'Message',
      help: 'Of an email: {{name}} and {{first_name}} are filled per person; links are counted when clicked.',
    }),
    text: f.text({ label: 'Text message', help: 'Of an SMS or WhatsApp step.' }),
    waitDays: f.integer({ default: 0, label: 'Days' }),
    waitHours: f.integer({ default: 0, label: 'Hours' }),
    tags: f.many2many('res.partner.tag', {
      relation: 'marketing_journey_step_tag',
      label: 'Tags',
      help: 'Of a tag step: the tags the contact is given.',
    }),
    campaign: f.many2one('marketing.campaign', {
      ondelete: 'restrict',
      label: 'Campaign',
      help: 'The campaign that sends this step’s message and counts its opens and clicks, made when the journey starts.',
      ...system,
    }),
    // What the step has seen so far, counted when read.
    waiting: f.integer({
      label: 'There now',
      help: 'People whose next step this is.',
      ...compute('marketing.journey.step', 'waiting', [], async (steps) => {
        const counts = await stepCounts(steps.env as unknown as Env, steps.ids.map(Number));
        for (const s of steps) s.waiting = counts.get(Number(s.id))?.waiting ?? 0;
      }),
    }),
    reached: f.integer({
      label: 'Reached',
      help: 'People who passed this step.',
      ...compute('marketing.journey.step', 'reached', [], async (steps) => {
        const counts = await stepCounts(steps.env as unknown as Env, steps.ids.map(Number));
        for (const s of steps) s.reached = counts.get(Number(s.id))?.reached ?? 0;
      }),
    }),
    opened: f.integer({
      label: 'Opened',
      help: 'Of a send step: people who opened its message (or clicked in it).',
      ...compute('marketing.journey.step', 'opened', [], async (steps) => {
        const counts = await stepCounts(steps.env as unknown as Env, steps.ids.map(Number));
        for (const s of steps) s.opened = counts.get(Number(s.id))?.opened ?? 0;
      }),
    }),
    clicked: f.integer({
      label: 'Clicked',
      help: 'Of a send step: people who clicked a link in its message.',
      ...compute('marketing.journey.step', 'clicked', [], async (steps) => {
        const counts = await stepCounts(steps.env as unknown as Env, steps.ids.map(Number));
        for (const s of steps) s.clicked = counts.get(Number(s.id))?.clicked ?? 0;
      }),
    }),
  },
  constraints: {
    // Only forward: a journey has no loops, so every person reaches its end.
    forward: {
      ...check(
        'marketing.journey.step',
        ['about', 'ifYes', 'ifNo', 'goTo', 'sequence', 'journey'],
        async (steps) => {
          const loaded = [
            ...(await steps.load({ about: true, ifYes: true, ifNo: true, goTo: true })),
          ];
          const place = (s: { sequence: number | null; id: unknown }) =>
            [s.sequence ?? 0, Number(s.id)] as const;
          const after = (a: readonly [number, number], b: readonly [number, number]) =>
            a[0] > b[0] || (a[0] === b[0] && a[1] > b[1]);
          return loaded
            .filter((s) => {
              const here = place(s);
              const later = [s.ifYes, s.ifNo, s.goTo].filter((t) => t !== null);
              if (
                later.some((t) => t?.journey.id !== s.journey.id || !after(place(t as never), here))
              )
                return true;
              if (s.about === null) return false;
              return (
                s.about.journey.id !== s.journey.id ||
                s.about.kind !== 'send' ||
                !after(here, place(s.about as never))
              );
            })
            .map((s) => s.id);
        },
      ),
      message:
        'Then go to, If so and If not name later steps of the same journey; a branch is about an earlier send step.',
    },
    complete: {
      ...check(
        'marketing.journey.step',
        [
          'kind',
          'waitDays',
          'waitHours',
          'tags',
          'channel',
          'subject',
          'body',
          'text',
          'condition',
          'about',
          'withinDays',
        ],
        async (steps) =>
          [...(await steps.load({ tags: true }))]
            .filter((s) =>
              s.kind === 'wait'
                ? (s.waitDays ?? 0) < 0 ||
                  (s.waitHours ?? 0) < 0 ||
                  (s.waitDays ?? 0) * 24 + (s.waitHours ?? 0) <= 0
                : s.kind === 'branch'
                  ? (s.withinDays ?? 0) < 1
                  : s.kind === 'tag'
                    ? [...s.tags].length === 0
                    : s.kind === 'send'
                      ? s.channel === 'email'
                        ? (s.subject ?? '').trim() === '' || (s.body ?? '').trim() === ''
                        : (s.text ?? '').trim() === ''
                      : false,
            )
            .map((s) => s.id),
      ),
      message:
        'A send step has its subject and message (an email) or its text; a wait step waits some time; a branch gives at least a day; a tag step names its tags.',
    },
  },
});

export const MarketingJourneyParticipant = defineModel('marketing.journey.participant', {
  label: 'Journey participant',
  recName: 'name',
  order: ['journey asc', 'id asc'],
  companyScoped: { required: true },
  access: { 'marketing.user': READ, 'marketing.manager': READ },
  fields: {
    journey: f.many2one('marketing.journey', { required: true, ondelete: 'cascade', ...system }),
    key: f.char({
      required: true,
      size: 300,
      label: 'Who',
      help: 'The person, once per journey: their address on a list, or their contact.',
      ...system,
    }),
    name: f.char({ label: 'Name', ...system }),
    email: f.char({ size: 254, label: 'Email', ...system }),
    phone: f.char({ size: 32, label: 'Phone', ...system }),
    language: f.char({ size: 8, label: 'Language', ...system }),
    partner: f.many2one('res.partner', { ondelete: 'set null', label: 'Contact', ...system }),
    subscriber: f.many2one('marketing.subscriber', {
      ondelete: 'set null',
      label: 'Subscriber',
      ...system,
    }),
    step: f.many2one('marketing.journey.step', {
      ondelete: 'set null',
      label: 'Next step',
      ...system,
    }),
    nextAt: f.datetime({ label: 'Moves on at', ...system }),
    enteredAt: f.datetime({ label: 'Entered at', ...system }),
    state: f.selection(
      { active: 'In the journey', done: 'Finished', left: 'Left' },
      {
        required: true,
        default: 'active',
        label: 'Status',
        help: 'In the journey until its last step; left when the journey stopped or the person cannot be written to, with the reason.',
        ...system,
      },
    ),
    reason: f.char({ label: 'Why they left', ...system }),
    moves: f.one2many('marketing.journey.move', 'participant', { label: 'Moves' }),
  },
  sqlConstraints: {
    once: { unique: ['journey', 'key'], message: 'A person is in a journey once.' },
  },
});

export const MarketingJourneyMove = defineModel('marketing.journey.move', {
  label: 'Journey move',
  order: ['participant asc', 'id asc'],
  companyScoped: { required: true },
  access: { 'marketing.user': READ, 'marketing.manager': READ },
  fields: {
    participant: f.many2one('marketing.journey.participant', {
      required: true,
      ondelete: 'cascade',
      ...system,
    }),
    step: f.many2one('marketing.journey.step', { ondelete: 'set null', label: 'Step', ...system }),
    delivery: f.many2one('marketing.delivery', {
      ondelete: 'set null',
      label: 'Message',
      help: 'The message a send step queued: a branch looks at whether it was opened or clicked.',
      ...system,
    }),
    at: f.datetime({ required: true, label: 'At', ...system }),
    what: f.char({ required: true, size: 500, label: 'What happened', ...system }),
  },
});

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [marketingShutro];
const MODELS = [
  MarketingJourney,
  MarketingJourneyStep,
  MarketingJourneyParticipant,
  MarketingJourneyMove,
] as const;

export const marketingJourneyShutro: Module<typeof MODELS, readonly ModuleBase[]> = defineModule({
  name: 'marketing_journey',
  version: '0.1.0',
  depends: DEPENDS,
  models: MODELS,
});

/** Refused with the reason, as the API says it. */
export const refuse = (status: number, code: string, title: string, detail: string): HttpProblem =>
  new HttpProblem(status, code, title, detail);
