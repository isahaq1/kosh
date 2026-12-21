/**
 * @packageDocumentation
 * `@kosh/voip`: Phone (RFC 0042 §3, step 3) — click-to-call on every phone field, inbound calls with the caller's
 * card, each call logged on its record or contact, missed calls as Call back activities, calls as data with a list,
 * a pivot and an overview. Providers behind an adapter: the test line built in, Twilio in step 4. Never recorded.
 *
 * - `GET  /api/v1/voip/me`                      `{ enabled, phone, line }`: whether the caller can make calls
 * - `POST /api/v1/voip/calls`                   `{ number? | partner? | model, id, reason? }` click-to-call
 * - `GET  /api/v1/voip/calls/:id`               one call (the button follows it)
 * - `POST /api/v1/voip/calls/:id/hangup`
 * - `GET  /api/v1/voip/incoming`                calls ringing on the caller's lines, with the caller's card
 * - `POST /api/v1/voip/webhooks/:provider`      the provider's webhook: no session, verified by its adapter
 * - `POST /api/v1/voip/test-line/events`        Phone managers: `{ events }` played on the test line
 */
import { contacts } from '@kosh/contacts';
import { messaging } from '@kosh/messaging';
import { defineModule } from '@kosh/modules-sdk';
import { reporting } from '@kosh/reporting';
import { announceChange, HttpProblem, type ModuleContext } from '@kosh/server';
import type { Env as AnyEnv } from '@kosh/server/orm';
import { action, form, list, pivot, search } from '@kosh/views';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Env } from './.kosh/bindings.js';
import { type ProviderEvent, registerVoipAdapter, voipAdapter } from './adapters.js';
import {
  CALL_MODEL,
  callItem,
  handleEvents,
  hangupCall,
  incomingCalls,
  myPhone,
  placeCall,
  prepareCall,
  ringFor,
  type VoipContext,
} from './calls.js';
import { voipDemo } from './demo.js';
import { VoipAgent, VoipCall, VoipLine, voipShutro } from './module.js';
import { twilioFromEnv } from './twilio.js';

// Twilio, configured from the environment (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `KOSH_API_URL`).
registerVoipAdapter(twilioFromEnv());

export {
  type DialInput,
  type ProviderEvent,
  type ProviderEventKind,
  type Ring,
  registerVoipAdapter,
  signTestWebhook,
  type TestLine,
  testLine,
  type VoipAdapter,
  voipAdapter,
  type WebhookReply,
  type WebhookRequest,
} from './adapters.js';
export {
  type CallItem,
  type ContactCard,
  callItem,
  contactCard,
  handleEvents,
  INCOMING_SECONDS,
  type IncomingCall,
  incomingCalls,
  myPhone,
  placeCall,
  prepareCall,
  ringFor,
  type VoipContext,
} from './calls.js';
export {
  CALL_STATES,
  LIVE_STATES,
  PROVIDERS,
  VoipAgent,
  VoipCall,
  VoipLine,
  voipShutro,
} from './module.js';
export { phoneKey } from './phone.js';
export {
  signTwilioWebhook,
  TWILIO_WEBHOOK_PATH,
  type TwilioVoiceOptions,
  twilioEvents,
  twilioVoice,
} from './twilio.js';

type Body = Record<string, unknown>;
const bodyOf = (request: FastifyRequest): Body => {
  const body = request.body;
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Body) : {};
};
const idOf = (request: FastifyRequest): number => {
  const id = Number((request.params as { id?: unknown }).id);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new HttpProblem(400, 'invalid-query', 'Invalid request', 'A call id.');
  return id;
};

function registerVoipRoutes(context: ModuleContext): void {
  const { app } = context;
  const voip: VoipContext = { shutro: context.shutro, driver: context.driver };
  const announce = (env: AnyEnv, ids: readonly number[]): void => {
    if (ids.length > 0)
      announceChange(env, context.driver, { model: CALL_MODEL, ids: [...ids], op: 'update' });
  };

  app.get('/api/v1/voip/me', async (request) =>
    request.env(async (raw) => {
      const env = raw as unknown as Env;
      if (!(raw as AnyEnv).access.can('voip.call' as never, 'read'))
        return { enabled: false, phone: null, line: null };
      const mine = await myPhone(env);
      return { enabled: mine !== null, phone: mine?.phone ?? null, line: mine?.line ?? null };
    }),
  );

  app.post('/api/v1/voip/calls', async (request, reply) => {
    const body = bodyOf(request);
    const prepared = await request.env(
      async (raw) => {
        const call = await prepareCall(raw as unknown as Env, body);
        announce(raw as AnyEnv, [call.id]);
        return call;
      },
      { write: true },
    );
    // Committed: now the provider is asked, once.
    await placeCall(voip, prepared.id);
    return reply.code(201).send(await request.env((raw) => callItem(raw, prepared.id)));
  });

  app.get('/api/v1/voip/calls/:id', async (request) => {
    const id = idOf(request);
    return request.env((raw) => callItem(raw, id));
  });

  app.post('/api/v1/voip/calls/:id/hangup', async (request) => {
    const id = idOf(request);
    return request.env((raw) => hangupCall(raw as unknown as Env, id), { write: true });
  });

  app.get('/api/v1/voip/incoming', async (request) =>
    request.env(async (raw) => ({ calls: await incomingCalls(raw as unknown as Env) })),
  );

  // Phone managers play the test line: the same handling as a provider's webhook, for their company's test lines.
  app.post('/api/v1/voip/test-line/events', async (request) => {
    const events = bodyOf(request)['events'];
    if (!Array.isArray(events) || events.length === 0 || events.length > 50)
      throw new HttpProblem(
        400,
        'invalid-body',
        'Invalid events',
        'events is a list of 1 to 50 events.',
      );
    return request.env(
      async (raw) => {
        const env = raw as AnyEnv;
        if (!env.administrator && !env.groups.has('voip.manager'))
          throw new HttpProblem(
            403,
            'forbidden',
            'Forbidden',
            'The test line is played by Phone managers.',
          );
        const mine = await (
          env.model('voip.line' as never) as unknown as {
            search(q: unknown): Promise<{
              load(f: string[]): Promise<{ read(f: string[]): Record<string, unknown>[] }>;
            }>;
          }
        ).search({ where: { provider: 'test' } });
        const numbers = new Set(
          (await mine.load(['number'])).read(['number']).map((l) => String(l['number'])),
        );
        // Calls that come in within this batch are known to its later events.
        const arriving = new Set<string>();
        for (const event of events as ProviderEvent[]) {
          if (event?.kind === 'incoming') arriving.add(String(event.externalId));
          if (event?.kind === 'incoming' && !numbers.has(String(event.to)))
            throw new HttpProblem(
              400,
              'invalid-body',
              'Not a test line',
              `${String(event.to)} is not a test line of this company.`,
            );
          if (event?.kind !== 'incoming' && !arriving.has(String(event?.externalId))) {
            const known = await (
              env.model('voip.call' as never) as unknown as {
                search(q: unknown): Promise<{ readonly length: number }>;
              }
            ).search({
              where: { externalId: String(event?.externalId), 'line.provider': 'test' },
              limit: 1,
            });
            if (known.length === 0)
              throw new HttpProblem(
                404,
                'missing-record',
                'Not found',
                `No call ${String(event?.externalId)} on a test line you see.`,
              );
          }
        }
        const changed = await env.asSuperuser({ reason: 'test line events' }, (su) =>
          handleEvents(su as AnyEnv, 'test', events as ProviderEvent[]),
        );
        announce(env, changed);
        return { changed };
      },
      { write: true },
    );
  });

  // The providers' webhooks: no session; each adapter verifies its own signature over the body as it came.
  app.register(async (hook: FastifyInstance) => {
    hook.removeAllContentTypeParsers();
    hook.addContentTypeParser(
      '*',
      { parseAs: 'string', bodyLimit: 64 * 1024 },
      (_req, body, done) => done(null, body),
    );
    hook.post(
      '/api/v1/voip/webhooks/:provider',
      { config: { public: true } },
      async (request, reply) => {
        const provider = String((request.params as { provider?: unknown }).provider ?? '');
        const adapter = voipAdapter(provider);
        if (adapter === undefined)
          throw new HttpProblem(404, 'not-found', 'Not found', `No phone provider '${provider}'.`);
        const events = adapter.verify({
          headers: request.headers,
          body: typeof request.body === 'string' ? request.body : '',
          url: request.url,
        });
        if (events === null)
          throw new HttpProblem(
            401,
            'unauthenticated',
            'Unauthorized',
            'The webhook is not signed by the provider.',
          );
        const answer = await context.shutro.bootstrap(
          { reason: `${provider} phone webhook` },
          async (raw) => {
            const env = raw as unknown as AnyEnv;
            const changed = await handleEvents(env, provider, events);
            // An incoming call rings the line's phones, through the provider's reply; with none, it is missed now.
            const arriving = events.find((e) => e.kind === 'incoming');
            const ring =
              arriving === undefined ? null : await ringFor(env, provider, arriving.externalId);
            if (ring !== null && ring.phones.length === 0)
              changed.push(
                ...(await handleEvents(env, provider, [
                  { kind: 'missed', externalId: arriving?.externalId ?? '' },
                ])),
              );
            announce(env, changed);
            return ring;
          },
        );
        if (adapter.reply === undefined) return reply.code(204).send();
        const answered = adapter.reply(
          answer === null ? null : { callerId: answer.callerId, phones: answer.phones },
        );
        return reply.code(200).type(answered.contentType).send(answered.body);
      },
    );
  });
}

const RECEIVED = { direction: 'inbound' } as const;

export const voip: ReturnType<typeof defineModule> = defineModule({
  shutro: voipShutro,
  kosh: '^0.1.0',
  hooks: { demo: voipDemo },
  depends: [contacts, messaging, reporting],
  app: {
    code: 'voip',
    label: 'Phone',
    icon: 'phone',
    sequence: 19,
    category: 'Sales',
    summary:
      'Click-to-call from any phone number, incoming calls with the caller’s card, every call logged',
  },
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Calls (make and take calls)', groups: ['voip.user'] },
    manager: {
      label: 'Phone manager (lines, phone users, every call)',
      groups: ['voip.manager'],
      implies: ['user'],
    },
  },
  routes: registerVoipRoutes,
  events: [
    { topic: 'voip.call.ended', model: 'voip.call', label: 'Call ended' },
    { topic: 'voip.call.missed', model: 'voip.call', label: 'Call missed' },
    { topic: 'voip.call.failed', model: 'voip.call', label: 'Call failed' },
  ],
  documents: [
    {
      key: 'voip_call',
      name: 'Call record',
      model: 'voip.call',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Call {{name}}', level: 1 },
          {
            kind: 'fields',
            id: 'call',
            items: [
              { label: 'Direction', bind: 'direction' },
              { label: 'Status', bind: 'state' },
              { label: 'Line', bind: 'line.name' },
              { label: 'Person', bind: 'user.name' },
              { label: 'Number', bind: 'number' },
              { label: 'Contact', bind: 'partner.name' },
              { label: 'Why', bind: 'reason' },
              { label: 'Answered at', bind: 'answeredAt' },
              { label: 'Ended at', bind: 'endedAt' },
              { label: 'Seconds', bind: 'duration' },
            ],
          },
        ],
      },
    },
  ],
  importTemplates: [
    {
      key: 'voip_lines',
      model: 'voip.line',
      label: 'Phone lines',
      columns: [
        { header: 'Line', field: 'name' },
        { header: 'Provider', field: 'provider' },
        { header: 'Number', field: 'number' },
        { header: 'Country code for local numbers', field: 'countryCode' },
      ],
    },
    {
      key: 'voip_agents',
      model: 'voip.agent',
      label: 'Phone users',
      columns: [
        { header: 'Person', field: 'user' },
        { header: 'Line', field: 'line' },
        { header: 'Their phone', field: 'phone' },
      ],
    },
  ],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'voip.call',
        reason: 'Calls are written by the server from the click and the provider, never imported.',
      },
    ],
  },
  overview: {
    cards: [
      {
        id: 'calls_month',
        title: 'Calls this month',
        kind: 'kpi',
        model: 'voip.call',
        measure: 'count',
        comparison: { field: 'createdAt', mode: 'previous' },
        w: 3,
      },
      {
        id: 'missed_month',
        title: 'Missed calls this month',
        kind: 'kpi',
        model: 'voip.call',
        measure: 'count',
        filter: { ...RECEIVED, state: 'missed' },
        comparison: { field: 'createdAt', mode: 'previous' },
        w: 3,
      },
      {
        id: 'answered_month',
        title: 'Received and answered this month',
        kind: 'kpi',
        model: 'voip.call',
        measure: 'count',
        filter: { ...RECEIVED, state: 'ended' },
        comparison: { field: 'createdAt', mode: 'previous' },
        w: 3,
      },
      {
        id: 'talk_seconds',
        title: 'Seconds talked this month',
        kind: 'kpi',
        model: 'voip.call',
        measure: 'sum:duration',
        filter: { state: 'ended' },
        comparison: { field: 'createdAt', mode: 'previous' },
        w: 3,
      },
      {
        id: 'by_person_day',
        title: 'Calls by person and day',
        kind: 'pivot',
        model: 'voip.call',
        measure: 'count',
        groupBy: 'user',
        w: 6,
      },
      {
        id: 'by_state',
        title: 'Calls by outcome',
        kind: 'chart',
        model: 'voip.call',
        measure: 'count',
        groupBy: 'state',
        chart: 'bar',
        w: 6,
      },
    ],
  },
  actions: {
    'voip.action_calls': action(VoipCall, {
      label: 'Calls',
      views: ['list', 'pivot', 'form'],
    }),
    'voip.action_lines': action(VoipLine, { label: 'Lines', views: ['list', 'form'] }),
    'voip.action_agents': action(VoipAgent, { label: 'Phone users', views: ['list', 'form'] }),
  },
  menus: [
    { id: 'voip.root', label: 'Phone', app: 'voip' },
    {
      id: 'voip.calls',
      parent: 'voip.root',
      label: 'Calls',
      action: 'voip.action_calls',
      sequence: 1,
    },
    {
      id: 'voip.agents',
      parent: 'voip.root',
      label: 'Phone users',
      action: 'voip.action_agents',
      sequence: 2,
    },
    {
      id: 'voip.lines',
      parent: 'voip.root',
      label: 'Lines',
      action: 'voip.action_lines',
      sequence: 3,
      visibleTo: ['voip.manager'],
    },
  ],
  views: {
    'voip.call.list': list(VoipCall, {
      columns: [
        'name',
        'createdAt',
        'direction',
        'user',
        'number',
        'partner',
        'reason',
        'duration',
        { field: 'state', widget: 'badge' },
      ],
      decorations: {
        danger: { state: { in: ['missed', 'failed'] } },
        info: { state: { in: ['dialing', 'ringing', 'answered'] } },
      },
    }),
    'voip.call.pivot': pivot(VoipCall, {
      rows: ['user'],
      cols: ['createdAt:day'],
      measures: ['count', { sum: 'duration' }],
    }),
    'voip.call.form': form(VoipCall, (k) => ({
      header: { statusbar: 'state', buttons: [] },
      readonlyWhen: { id: { gt: 0 } },
      sheet: [
        k.group('main', ['name', 'direction', 'line', 'user', 'number', 'partner', 'reason']),
        k.group('times', ['createdAt', 'answeredAt', 'endedAt', 'duration'], { label: 'When' }),
        k.group('provider', ['externalId', 'error'], { label: 'At the provider' }),
      ],
      chatter: true,
    })),
    'voip.line.list': list(VoipLine, { columns: ['name', 'provider', 'number', 'responsible'] }),
    'voip.line.form': form(VoipLine, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'provider', 'number', 'countryCode', 'responsible']),
        k.lines('agents', [
          { field: 'user', id: 'agent_user' },
          { field: 'phone', id: 'agent_phone' },
        ]),
      ],
    })),
    'voip.agent.list': list(VoipAgent, { columns: ['user', 'line', 'phone'] }),
    'voip.agent.form': form(VoipAgent, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['user', 'line', 'phone'], {
          description: 'Calls ring this phone first, then the number called.',
        }),
      ],
    })),
  },
  search: {
    'voip.call': search(VoipCall, {
      fields: ['name', 'number', 'partner.name', 'reason'],
      filters: {
        mine: { label: 'My calls', domain: { user: { $env: 'uid' } }, group: 'who' },
        missed: { label: 'Missed', domain: { state: 'missed' }, group: 'state' },
        received: { label: 'Received', domain: RECEIVED, group: 'direction' },
        made: { label: 'Made', domain: { direction: 'outbound' }, group: 'direction' },
      },
      groupBy: ['user', 'state', 'direction', 'line', 'createdAt:day'],
    }),
    'voip.line': search(VoipLine, { fields: ['name', 'number'], groupBy: ['provider'] }),
    'voip.agent': search(VoipAgent, { fields: ['user.name', 'phone'], groupBy: ['line'] }),
  },
});
