/**
 * @packageDocumentation
 * `@kosh/production_floor` (RFC 0043 §4): the shop floor. A tablet at a work centre, signed in once with the *Shop
 * floor screen* role, shows the centre's queue of work orders with what each waits for; operators start, join,
 * pause with a reason, resume, leave and finish them, each named by the badge or PIN Attendance keeps — checked by
 * the server, paused after three wrong PINs. Every stretch of time is logged per operator; the minutes a work order
 * took come from those logs, with what was produced and scrapped.
 *
 * - `GET  /api/v1/floor/workcenters`                     the company's work centres
 * - `GET  /api/v1/floor/workcenters/:id/queue`           its work orders still to do, by planned start
 * - `GET  /api/v1/floor/people`                          names to choose before typing a PIN
 * - `POST /api/v1/floor/workorders/:id/:action`          start | pause | resume | leave | finish, with the operator
 */
import { attendance } from '@kosh/attendance';
import { defineModule } from '@kosh/modules-sdk';
import { production } from '@kosh/production';
import { audit, HttpProblem, type ModuleContext } from '@kosh/server';
import { action, field, form, list, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import { productionFloorDemo } from './demo.js';
import { act, type FloorAction, identify, type Operator, queueOf } from './floor.js';
import {
  installPauseReasons,
  ProductionPauseReason,
  ProductionWorkorderTime,
  productionFloorShutro,
} from './module.js';

export {
  act,
  type FloorAction,
  identify,
  type Operator,
  PIN_PAUSE_MS,
  PIN_TRIES,
  type QueueItem,
  queueOf,
} from './floor.js';
export {
  DEFAULT_PAUSE_REASONS,
  installPauseReasons,
  ProductionFloorAttempt,
  ProductionPauseReason,
  ProductionWorkorderTime,
  productionFloorShutro,
  TIME_KINDS,
  WorkorderFloor,
} from './module.js';

const ACTIONS: readonly FloorAction[] = ['start', 'pause', 'resume', 'leave', 'finish'];

/** Who may use the floor: its screen, Production's users, Administrators. */
function mayUse(env: Env): void {
  const groups = (env as unknown as { groups: ReadonlySet<string> }).groups;
  const admin = (env as unknown as { administrator?: boolean }).administrator === true;
  if (!admin && !groups.has('production_floor.device') && !groups.has('production.user'))
    throw new HttpProblem(403, 'access', 'Shop floor', 'This needs the Shop floor screen role.');
}

const idOf = (raw: unknown): number => {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new HttpProblem(400, 'invalid-id', 'Invalid id', 'An id is a positive whole number.');
  return id;
};

function operatorOf(body: Record<string, unknown>): Operator {
  const who = (body['operator'] ?? {}) as Record<string, unknown>;
  if (typeof who['badge'] === 'string' && who['badge'].trim() !== '')
    return { badge: who['badge'] };
  if (typeof who['pin'] === 'string' && Number.isSafeInteger(Number(who['employee'])))
    return { employee: Number(who['employee']), pin: who['pin'] };
  throw new HttpProblem(
    422,
    'who',
    'Who is it?',
    'Scan your badge, or choose your name and type your PIN.',
  );
}

function registerFloorRoutes({ app }: ModuleContext): void {
  app.get('/api/v1/floor/workcenters', async (request) =>
    request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        mayUse(env);
        return env.asSuperuser({ reason: 'the shop floor’s work centres' }, async (su) => ({
          workcenters: (
            await su.model('production.workcenter').search({
              where: { company: { in: [...env.companyIds] } } as never,
              order: ['name asc'],
            })
          ).map((w) => ({ id: w.id as number, name: w.name, code: w.code ?? null })),
        }));
      },
      { write: true }, // the system read is audited
    ),
  );

  app.get('/api/v1/floor/workcenters/:id/queue', async (request) => {
    const id = idOf((request.params as { id?: string }).id);
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        mayUse(env);
        return env.asSuperuser({ reason: 'the shop floor’s queue' }, async (su) => {
          const [centre] = await su.model('production.workcenter').search({
            where: { id: id as never, company: { in: [...env.companyIds] } } as never,
            limit: 1,
          });
          if (centre === undefined)
            throw new HttpProblem(404, 'not-found', 'Not found', 'No such work centre here.');
          const reasons = (
            await su.model('production.pause.reason').search({ order: ['sequence asc', 'id asc'] })
          ).map((r) => ({ id: r.id as number, name: r.name }));
          return {
            workcenter: { id, name: centre.name },
            queue: await queueOf(su as Env, id),
            reasons,
          };
        });
      },
      { write: true },
    );
  });

  app.get('/api/v1/floor/people', async (request) =>
    request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        mayUse(env);
        return env.asSuperuser({ reason: 'names on the shop floor' }, async (su) => ({
          people: (
            await su.model('hr.employee').search({
              where: { company: env.companyId as never, attendancePin: { isNull: false } } as never,
              order: ['name asc'],
              limit: 500,
            })
          ).map((e) => ({ id: e.id as number, name: e.name })),
        }));
      },
      { write: true },
    ),
  );

  app.post('/api/v1/floor/workorders/:id/:action', async (request, reply) => {
    const params = request.params as { id?: string; action?: string };
    const id = idOf(params.id);
    const what = params.action as FloorAction;
    if (!ACTIONS.includes(what))
      throw new HttpProblem(
        404,
        'not-found',
        'Not found',
        `No such action: ${String(params.action)}.`,
      );
    const body = (request.body ?? {}) as Record<string, unknown>;
    const who = operatorOf(body);
    const outcome = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        mayUse(env);
        return env.asSuperuser({ reason: `shop floor: ${what}` }, async (su) => {
          const [w] = await su
            .model('production.workorder')
            .search({
              where: { id: id as never, company: { in: [...env.companyIds] } } as never,
              limit: 1,
            })
            .then((r) => r.load({ company: true }));
          if (w === undefined)
            throw new HttpProblem(404, 'not-found', 'Not found', 'No such work order here.');
          const operator = await identify(su as Env, w.company.id as number, who);
          if ('wrong' in operator) {
            await audit(env as never, {
              kind: 'production_floor.pin_failed',
              summary: `A wrong shop floor PIN for employee ${'employee' in who ? who.employee : '?'}.`,
              targetModel: 'hr.employee',
              targetId: 'employee' in who ? who.employee : 0,
              ip: request.ip,
            });
            return operator;
          }
          const out = await act(su as Env, id, operator, what, {
            ...(body['reason'] === undefined ? {} : { reason: Number(body['reason']) }),
            ...(typeof body['produced'] === 'string' ? { produced: body['produced'] } : {}),
            ...(typeof body['scrapped'] === 'string' ? { scrapped: body['scrapped'] } : {}),
            ...(typeof body['scrapReason'] === 'string'
              ? { scrapReason: body['scrapReason'] }
              : {}),
          });
          await audit(env as never, {
            kind: `production_floor.${what}`,
            summary: `${operator.name}: ${what} on ${w.name}.`,
            targetModel: 'production.workorder',
            targetId: id,
            ip: request.ip,
          });
          return { operator, ...out };
        });
      },
      { write: true },
    );
    if ('wrong' in outcome)
      return reply.status(401).send({
        type: 'https://kosh.dev/problems/wrong-pin',
        title: 'Wrong PIN',
        status: 401,
        detail:
          outcome.wrong === 0
            ? 'The PIN does not match. Three wrong PINs: it is paused for 15 minutes; use the badge.'
            : `The PIN does not match: ${outcome.wrong} more ${outcome.wrong === 1 ? 'try' : 'tries'}.`,
        triesLeft: outcome.wrong,
      });
    return outcome;
  });
}

export const productionFloor: ReturnType<typeof defineModule> = defineModule({
  shutro: productionFloorShutro,
  kosh: '^0.1.0',
  depends: [production, attendance],
  bridge: [production, attendance],
  hooks: {
    defaults: async (env) =>
      (env as Env).asSuperuser({ reason: 'pause reasons' }, async (su) => {
        const made = await installPauseReasons(su as Env);
        return made > 0 ? `${made} pause reason(s)` : undefined;
      }),
    demo: productionFloorDemo,
  },
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    // Production's people use the floor as they are; a tablet needs nothing more than its screen role.
    user: {
      label: 'Production users and managers',
      groups: ['production.user', 'production.manager'],
    },
    device: {
      label: 'Shop floor screen (a tablet at a work centre)',
      groups: ['production_floor.device'],
    },
  },
  // PIN attempts are the floor routes' own count: not served as a model.
  privateModels: ['production.floor.attempt'],
  routes: (context: ModuleContext) => registerFloorRoutes(context),
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'production.workorder.time',
        reason:
          'Time logs are written by the server as operators work on the floor, never imported.',
      },
    ],
  },
  importTemplates: [
    {
      key: 'production_pause_reasons',
      model: 'production.pause.reason',
      label: 'Pause reasons',
      columns: [
        { header: 'Reason', field: 'name' },
        { header: 'Code', field: 'code' },
        { header: 'Counts as working', field: 'productive' },
      ],
    },
  ],
  actions: {
    'production.action_floor': { type: 'client', page: 'production.Floor', label: 'Shop floor' },
    'production.action_pause_reasons': action(ProductionPauseReason, {
      label: 'Pause reasons',
      views: ['list', 'form'],
    }),
    'production.action_workorder_times': action(ProductionWorkorderTime, {
      label: 'Time logs',
      views: ['list', 'pivot'],
    }),
  },
  views: {
    'production.pause.reason.list': list(ProductionPauseReason, {
      columns: ['name', 'code', 'productive'],
    }),
    'production.pause.reason.form': form(ProductionPauseReason, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'code', 'sequence', 'productive'], {
          description: 'Chosen on the floor when work stops; the time paused is logged with it.',
        }),
      ],
    })),
    'production.workorder.time.list': list(ProductionWorkorderTime, {
      columns: [
        'workorder',
        'workcenter',
        'employee',
        'kind',
        'reason',
        'start',
        'stop',
        'minutes',
      ],
      decorations: { warning: { kind: 'pause' } },
    }),
  },
  search: {
    'production.pause.reason': search(ProductionPauseReason, { fields: ['name', 'code'] }),
    'production.workorder.time': search(ProductionWorkorderTime, {
      fields: ['employee', 'workorder'],
      filters: {
        running: { label: 'Running', domain: { stop: { isNull: true } }, group: 'state' },
        paused: { label: 'Paused', domain: { kind: 'pause' }, group: 'kind' },
      },
      groupBy: ['workcenter', 'employee', 'kind', 'reason'],
    }),
  },
  menus: [
    {
      id: 'production.floor',
      parent: 'production.root',
      label: 'Shop floor',
      action: 'production.action_floor',
      sequence: 0.5,
    },
    {
      id: 'production.workorder_times',
      parent: 'production.root',
      label: 'Time logs',
      action: 'production.action_workorder_times',
      sequence: 8.5,
      visibleTo: ['production.manager'],
    },
    {
      id: 'production.pause_reasons',
      parent: 'production.configuration',
      label: 'Pause reasons',
      action: 'production.action_pause_reasons',
      sequence: 30,
      visibleTo: ['production.manager'],
    },
  ],
  viewExtensions: [
    {
      view: 'production.workorder.form',
      operations: [
        {
          append: 'actual',
          nodes: [
            field({ field: 'workedMinutes', id: 'workorder_worked' }),
            field({ field: 'producedQty', id: 'workorder_produced' }),
            field({ field: 'scrappedQty', id: 'workorder_scrapped' }),
            field({ field: 'scrapReason', id: 'workorder_scrap_reason' }),
          ],
        },
        {
          insertAfter: 'actual',
          nodes: [
            {
              kind: 'lines',
              id: 'times',
              field: 'times',
              columns: [
                field({ field: 'employee', id: 'time_employee', readonlyWhen: {} }),
                field({ field: 'kind', id: 'time_kind', readonlyWhen: {} }),
                field({ field: 'reason', id: 'time_reason', readonlyWhen: {} }),
                field({ field: 'start', id: 'time_start', readonlyWhen: {} }),
                field({ field: 'stop', id: 'time_stop', readonlyWhen: {} }),
                field({ field: 'minutes', id: 'time_minutes', readonlyWhen: {} }),
              ],
            },
          ],
        },
      ],
    },
  ],
});
