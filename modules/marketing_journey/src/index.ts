/**
 * @packageDocumentation
 * `@kosh/marketing_journey` (RFC 0041 item 9): journeys in Campaigns. Who enters — a mailing list, the list as it is
 * when it starts, or the contact of each record a named event announces —, then steps in order: send, wait, tag,
 * end. Nobody is in a journey twice; every move is on record with its time; a send step's messages are a campaign
 * Campaigns sends and tracks.
 *
 * - `POST /api/v1/marketing/journeys/run`  Campaigns managers: the company's journeys moved on now
 * - `GET  /api/v1/marketing/journeys/events`  the named events a journey can start from, with their records
 * - `GET  /api/v1/marketing/journeys/:id/preview?days=30`  what it would have done over the past days, sending nothing
 */

import { marketing } from '@kosh/marketing';
import { type DemoContext, defineModule } from '@kosh/modules-sdk';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { action, form, list, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import { eventCatalogue, previewJourney, runJourneys, setEventCatalogue } from './engine.js';
import {
  MarketingJourney,
  MarketingJourneyMove,
  MarketingJourneyParticipant,
  marketingJourneyShutro,
} from './module.js';

export {
  eventCatalogue,
  ordersCredited,
  type Preview,
  previewJourney,
  type Run,
  runJourneys,
  setEventCatalogue,
  startJourneys,
  stepCounts,
  stopJourneys,
} from './engine.js';
export {
  MarketingJourney,
  MarketingJourneyMove,
  MarketingJourneyParticipant,
  MarketingJourneyStep,
  marketingJourneyShutro,
} from './module.js';

/** Every company's journeys, moved on once (the server's minute, or a test). */
export async function runAllJourneys(context: Pick<ModuleContext, 'shutro'>): Promise<number> {
  const companies = await context.shutro.bootstrap(
    { reason: 'journeys' },
    async (env) => (await (env as unknown as Env).model('res.company').search({})).ids,
  );
  let moved = 0;
  for (const company of companies)
    moved += await context.shutro.bootstrap({ reason: 'journeys', company }, (env) =>
      (env as unknown as Env).asSuperuser({ reason: 'journeys moved on' }, async (su) => {
        const run = await runJourneys(su as unknown as Env, company as number);
        return run.entered + run.moved;
      }),
    );
  return moved;
}

function registerJourneyRoutes(context: ModuleContext): void {
  const { app } = context;
  // The named events of the installed apps: what an event journey may start from.
  setEventCatalogue(
    new Map(
      context.registry.loaded.modules.flatMap((m) =>
        (m.events ?? []).map((e) => [e.topic, e.model] as const),
      ),
    ),
  );
  app.get('/api/v1/marketing/journeys/events', async (request) =>
    request.env(async (raw) => {
      const env = raw as unknown as Env;
      if (!env.administrator && !env.groups.has('marketing.user'))
        throw new HttpProblem(403, 'access', 'Forbidden', 'Journeys are Campaigns’.');
      const labels = new Map(
        context.registry.loaded.modules.flatMap((m) =>
          (m.events ?? []).map((e) => [e.topic, e.label] as const),
        ),
      );
      return {
        events: [...eventCatalogue()].map(([topic, model]) => ({
          topic,
          model,
          label: labels.get(topic) ?? topic,
        })),
      };
    }),
  );
  app.get('/api/v1/marketing/journeys/:id/preview', async (request) => {
    const id = Number((request.params as { id?: unknown }).id);
    const asked = Number((request.query as { days?: unknown } | null)?.days ?? 30);
    if (
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      !Number.isSafeInteger(asked) ||
      asked < 1 ||
      asked > 730
    )
      throw new HttpProblem(
        400,
        'invalid-query',
        'Invalid request',
        'A journey id, and days from 1 to 730.',
      );
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        // The journey as the caller sees it: its rules decide whether it is theirs to preview.
        const [mine] = await env
          .model('marketing.journey')
          .browse([id] as never)
          .load({});
        if (mine === undefined)
          throw new HttpProblem(404, 'not-found', 'Not found', 'No such journey.');
        return env.asSuperuser({ reason: 'journey previewed' }, (su) =>
          previewJourney(su as unknown as Env, id, asked),
        );
      },
      // Read-write: reading past the record rules as the system is itself audited.
      { write: true },
    );
  });
  app.post('/api/v1/marketing/journeys/run', async (request) =>
    request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        if (!env.administrator && !env.groups.has('marketing.manager'))
          throw new HttpProblem(
            403,
            'access',
            'Forbidden',
            'Journeys are run by Campaigns managers.',
          );
        const company = Number(env.companyRef);
        return env.asSuperuser({ reason: 'journeys moved on' }, (su) =>
          runJourneys(su as unknown as Env, company),
        );
      },
      { write: true },
    ),
  );
  if (process.env['KOSH_SCHEDULES'] === 'off') return;
  const tick = async (): Promise<void> => {
    try {
      await runAllJourneys(context);
    } catch (error) {
      app.log.error({ err: error }, 'journeys');
    }
  };
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref();
  app.addHook('onClose', async () => {
    clearInterval(timer);
  });
}

/** The demo: a welcome journey for the newsletter, drafted — it starts once the server can send email. */
async function journeyDemo(ctx: DemoContext): Promise<string> {
  const MIA = { login: 'mia', name: 'Mia Chowdhury', groups: ['marketing.manager'] } as const;
  const made = await ctx.as(MIA, async (raw) => {
    const env = raw as unknown as Env;
    const [list] = (await env.model('marketing.list').search({ limit: 1 })).ids;
    if (list === undefined) return false;
    const [tag] = (await env.model('res.partner.tag').search({ limit: 1 })).ids;
    await env.model('marketing.journey').create([
      {
        name: 'Welcome to the newsletter',
        entry: 'list',
        list,
        steps: {
          create: [
            {
              sequence: 10,
              name: 'Welcome',
              kind: 'send',
              channel: 'email',
              subject: 'Welcome, {{first_name}}',
              body: '<p>Dear {{name}},</p><p>Thank you for joining us. <a href="https://example.com/start">Start here</a>.</p>',
            },
            { sequence: 20, name: 'Three days later', kind: 'wait', waitDays: 3 },
            {
              sequence: 30,
              name: 'What our customers say',
              kind: 'send',
              channel: 'email',
              subject: 'What our customers say',
              body: '<p>Dear {{name}},</p><p><a href="https://example.com/stories">Their stories</a>.</p>',
            },
            ...(tag === undefined
              ? []
              : [{ sequence: 40, name: 'Mark as welcomed', kind: 'tag', tags: { set: [tag] } }]),
            { sequence: 50, name: 'Done', kind: 'end' },
          ],
        },
      },
    ] as never);
    await env.flush();
    return true;
  });
  return made
    ? 'Journeys: a welcome journey for the newsletter — two emails three days apart, then a tag —, drafted'
    : 'Journeys: no mailing list, nothing made.';
}

export const marketingJourney: ReturnType<typeof defineModule> = defineModule({
  shutro: marketingJourneyShutro,
  kosh: '^0.1.0',
  hooks: { demo: journeyDemo },
  depends: [marketing],
  // Installed with Campaigns: a journey is campaigns sent by the server, one person at a time.
  bridge: [marketing],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Journeys (read)', groups: ['marketing.user'] },
  },
  routes: (context: ModuleContext) => registerJourneyRoutes(context),
  events: [
    { topic: 'marketing.journey.started', model: 'marketing.journey', label: 'Journey started' },
    { topic: 'marketing.journey.stopped', model: 'marketing.journey', label: 'Journey stopped' },
  ],
  documents: [
    {
      key: 'marketing_journey',
      name: 'Journey',
      model: 'marketing.journey',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: '{{name}}', level: 1 },
          {
            kind: 'fields',
            id: 'entry',
            items: [
              { label: 'Who enters', bind: 'entry' },
              { label: 'Mailing list', bind: 'list.name' },
              { label: 'Event', bind: 'topic' },
              { label: 'Status', bind: 'state' },
              { label: 'Started at', bind: 'startedAt' },
            ],
          },
          {
            kind: 'table',
            id: 'steps',
            bind: 'steps',
            columns: [
              { label: 'Order', bind: 'sequence' },
              { label: 'Step', bind: 'name' },
              { label: 'Does', bind: 'kind' },
              { label: 'Sent by', bind: 'channel' },
              { label: 'Subject', bind: 'subject' },
              { label: 'Days', bind: 'waitDays' },
              { label: 'Hours', bind: 'waitHours' },
            ],
          },
        ],
      },
    },
  ],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'marketing.journey',
        reason: 'A journey is written on screen, its steps with it, and tried before it runs.',
      },
      {
        rule: 'I1',
        model: 'marketing.journey.step',
        reason: 'Steps are written on their journey’s form.',
      },
      {
        rule: 'I1',
        model: 'marketing.journey.participant',
        reason: 'People enter a journey by the server, from its list or its event.',
      },
      {
        rule: 'I1',
        model: 'marketing.journey.move',
        reason: 'Moves are what the server did, on record.',
      },
    ],
  },
  actions: {
    'marketing.action_journeys': action(MarketingJourney, {
      label: 'Journeys',
      views: ['list', 'form'],
    }),
    'marketing.action_journey_participants': action(MarketingJourneyParticipant, {
      label: 'Journey participants',
      views: ['list', 'form'],
    }),
    'marketing.action_journey_preview': {
      type: 'client',
      page: 'marketing.JourneyPreview',
      label: 'Preview a journey',
    },
    'marketing.action_journey_moves': action(MarketingJourneyMove, {
      label: 'Journey moves',
      views: ['list'],
    }),
  },
  menus: [
    {
      id: 'marketing.journeys',
      parent: 'marketing.root',
      label: 'Journeys',
      action: 'marketing.action_journeys',
      sequence: 15,
    },
    {
      id: 'marketing.journey_preview',
      parent: 'marketing.root',
      label: 'Preview a journey',
      action: 'marketing.action_journey_preview',
      sequence: 15.5,
    },
    {
      id: 'marketing.journey_participants',
      parent: 'marketing.root',
      label: 'Journey participants',
      action: 'marketing.action_journey_participants',
      sequence: 16,
    },
  ],
  views: {
    'marketing.journey.list': list(MarketingJourney, {
      columns: ['name', 'entry', 'list', 'topic', 'startedAt', { field: 'state', widget: 'badge' }],
      decorations: { success: { state: 'running' }, neutral: { state: 'stopped' } },
    }),
    'marketing.journey.form': form(MarketingJourney, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('start', {
            primary: true,
            label: 'Start',
            confirm: 'Started, the journey writes to people on its own, every minute.',
          }),
          k.button('pause', { label: 'Pause' }),
          k.button('resume', { primary: true, label: 'Resume' }),
          k.button('stop', {
            label: 'Stop',
            confirm: 'Stopped, everyone leaves the journey and nobody enters it again.',
          }),
        ],
      },
      readonlyWhen: { state: { in: ['running', 'paused', 'stopped'] } },
      sheet: [
        k.group('main', ['name', 'entry', 'list', 'topic', 'contactField'], {
          description:
            'Nobody is in a journey twice. A list journey takes its subscribers; an event journey the contact of each record the event announces, from the moment it starts.',
        }),
        k.lines('steps', [
          { field: 'sequence', id: 'step_sequence' },
          { field: 'name', id: 'step_name' },
          { field: 'kind', id: 'step_kind' },
          { field: 'channel', id: 'step_channel' },
          { field: 'subject', id: 'step_subject' },
          { field: 'body', id: 'step_body' },
          { field: 'text', id: 'step_text' },
          { field: 'waitDays', id: 'step_days' },
          { field: 'waitHours', id: 'step_hours' },
          { field: 'tags', id: 'step_tags' },
          { field: 'condition', id: 'step_condition' },
          { field: 'about', id: 'step_about' },
          { field: 'withinDays', id: 'step_within' },
          { field: 'ifYes', id: 'step_if_yes' },
          { field: 'ifNo', id: 'step_if_no' },
          { field: 'goTo', id: 'step_go_to' },
          { field: 'campaign', id: 'step_campaign' },
          { field: 'waiting', id: 'step_waiting' },
          { field: 'reached', id: 'step_reached' },
          { field: 'opened', id: 'step_opened' },
          { field: 'clicked', id: 'step_clicked' },
        ]),
        k.group('run', ['startedAt', 'eventModel', 'position']),
      ],
      chatter: true,
    })),
    'marketing.journey.participant.list': list(MarketingJourneyParticipant, {
      columns: [
        'journey',
        'name',
        'email',
        'phone',
        'partner',
        'step',
        'nextAt',
        'enteredAt',
        { field: 'state', widget: 'badge' },
        'reason',
      ],
      decorations: { success: { state: 'done' }, neutral: { state: 'left' } },
    }),
    'marketing.journey.participant.form': form(MarketingJourneyParticipant, (k) => ({
      sheet: [
        k.group('main', ['journey', 'name', 'email', 'phone', 'partner', 'subscriber'], {
          description: 'Every move the server made for this person, with its time.',
        }),
        k.group('where', ['state', 'step', 'nextAt', 'enteredAt', 'reason']),
        k.lines('moves', [
          { field: 'at', id: 'move_at' },
          { field: 'step', id: 'move_step' },
          { field: 'what', id: 'move_what' },
          { field: 'delivery', id: 'move_delivery' },
        ]),
      ],
    })),
    'marketing.journey.move.list': list(MarketingJourneyMove, {
      columns: ['participant', 'step', 'at', 'what'],
    }),
  },
  search: {
    'marketing.journey': search(MarketingJourney, {
      fields: ['name', 'list.name', 'topic'],
      filters: {
        running: { label: 'Running', domain: { state: 'running' }, group: 'state' },
      },
      groupBy: ['state', 'entry', 'list'],
    }),
    'marketing.journey.participant': search(MarketingJourneyParticipant, {
      fields: ['name', 'email', 'phone', 'journey.name'],
      filters: {
        active: { label: 'In the journey', domain: { state: 'active' }, group: 'state' },
        left: { label: 'Left', domain: { state: 'left' }, group: 'state' },
      },
      groupBy: ['journey', 'state', 'step'],
    }),
    'marketing.journey.move': search(MarketingJourneyMove, {
      fields: ['what', 'participant.name'],
      groupBy: ['participant', 'step'],
    }),
  },
});
