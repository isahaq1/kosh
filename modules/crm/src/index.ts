/**
 * @packageDocumentation
 * `@kosh/crm` (RFC 0021): the **Pipeline** app. Deals on a board of stages with their probability and stage rules
 * (fields a deal needs to enter a stage), won by reaching a winning stage, lost with a reason and reopened in one
 * step, duplicates found on demand, and the weighted forecast by salesperson and month.
 *
 * - `POST /api/v1/pipeline/deals/:id/lose`        `{ reason?: id }`: lost (the reason required unless switched off)
 * - `POST /api/v1/pipeline/deals/:id/reopen`      open again, in its stage
 * - `GET  /api/v1/pipeline/deals/:id/duplicates`  other deals and contacts with the same email, phone or company
 */
import { contacts } from '@kosh/contacts';
import { messaging } from '@kosh/messaging';
import { defineModule } from '@kosh/modules-sdk';
import { reporting } from '@kosh/reporting';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import type { Env } from '@kosh/server/orm';
import { action, form, kanban, list, pivot, search } from '@kosh/views';
import { crmDemo } from './demo.js';
import { CrmDeal, CrmLostReason, CrmScoreRule, CrmStage, CrmTeam, crmShutro } from './module.js';
import {
  previewRule,
  SCORE_FIELDS,
  SCORE_OPERATORS,
  type ScoreField,
  type ScoreOperator,
  scoreDeals,
} from './scoring.js';
import { assignDeal } from './teams.js';

export {
  CrmDeal,
  CrmLostReason,
  CrmScoreRule,
  CrmStage,
  CrmTeam,
  crmShutro,
  REQUIRABLE,
} from './module.js';
export {
  previewRule,
  ruleDomain,
  SCORE_FIELDS,
  SCORE_OPERATORS,
  type ScoreField,
  type ScoreOperator,
  type ScorePreview,
  type ScoreRule,
  scoreDeals,
} from './scoring.js';
export { type Assignment, assignDeal, intakeTeam, nextMember } from './teams.js';

type Row = Record<string, unknown>;
interface Records {
  readonly length: number;
  readonly ids: readonly number[];
  load(keys: readonly string[]): Promise<Records>;
  read(keys: readonly string[]): Row[];
  write(values: Row): Promise<void>;
}
const find = async (env: Env, model: string, where: unknown, keys: readonly string[]) => {
  const set = await (
    env.model(model as never) as unknown as { search(q: unknown): Promise<Records> }
  ).search({
    where,
    limit: 20,
  });
  return { set, rows: set.length === 0 ? [] : (await set.load(keys)).read(['id', ...keys]) };
};
const idOf = (params: unknown) => {
  const id = Number((params as { id?: string }).id);
  if (!Number.isSafeInteger(id) || id <= 0)
    throw new HttpProblem(400, 'invalid-id', 'Invalid id', 'A deal id.');
  return id;
};

function registerPipelineRoutes({ app }: ModuleContext): void {
  /** The deal as the user may change it (their rules apply), or 404. */
  const deal = async (env: Env, id: number) => {
    const found = await find(env, 'crm.deal', { id }, [
      'name',
      'email',
      'phone',
      'companyName',
      'partner',
    ]);
    if (found.rows.length === 0)
      throw new HttpProblem(404, 'missing-record', 'Not found', `There is no deal ${id}.`);
    return found;
  };

  app.post('/api/v1/pipeline/deals/:id/lose', async (request) => {
    const id = idOf(request.params);
    const reason = (request.body as Row | null)?.['reason'];
    if (
      reason !== undefined &&
      reason !== null &&
      !(Number.isSafeInteger(reason) && (reason as number) > 0)
    )
      throw new HttpProblem(422, 'invalid-reason', 'Invalid reason', 'reason is a lost reason id.');
    return request.env(async (env) => {
      const { set } = await deal(env, id);
      await set.write({ lost: true, lostReason: reason ?? null });
      return { id, status: 'lost' };
    });
  });

  app.post('/api/v1/pipeline/deals/:id/reopen', async (request) => {
    const id = idOf(request.params);
    return request.env(async (env) => {
      const { set } = await deal(env, id);
      await set.write({ lost: false, lostReason: null });
      return { id, status: 'open' };
    });
  });

  app.get('/api/v1/pipeline/deals/:id/duplicates', async (request) => {
    const id = idOf(request.params);
    return request.env(async (env) => {
      const [d] = (await deal(env, id)).rows;
      const email = String(d?.['email'] ?? '').trim();
      const phone = String(d?.['phone'] ?? '').replace(/[^\d+]/g, '');
      const company = String(d?.['companyName'] ?? '').trim();
      const same: unknown[] = [];
      if (email !== '') same.push({ email: { ilike: email } });
      if (phone.length >= 6) same.push({ phone: { ilike: `%${phone.slice(-8)}%` } });
      if (company !== '') same.push({ companyName: { ilike: company } });
      if (same.length === 0) return { deals: [], contacts: [] };
      // As the user: only what they may read is offered.
      const deals = await find(env, 'crm.deal', { id: { ne: id }, or: same }, ['name', 'status']);
      const partnerSame: unknown[] = [];
      if (email !== '') partnerSame.push({ email: { ilike: email } });
      if (phone.length >= 6) partnerSame.push({ phone: { ilike: `%${phone.slice(-8)}%` } });
      if (company !== '') partnerSame.push({ name: { ilike: company } });
      const partners = await find(env, 'res.partner', { or: partnerSame }, ['name', 'email']);
      return {
        deals: deals.rows.map((r) => ({ id: r['id'], name: r['name'], status: r['status'] })),
        contacts: partners.rows.map((r) => ({
          id: r['id'],
          name: r['name'],
          email: r['email'] ?? null,
        })),
      };
    });
  });
}

/**
 * `POST /api/v1/pipeline/score-rules/preview` `{ field, operator, value? }`: what a rule would have said about the
 * deals already closed — how many it matches and how many of those were won, against all — for Pipeline managers,
 * on the deals they may read. Nothing is written.
 */
function registerScoreRoutes(context: ModuleContext): void {
  context.app.post('/api/v1/pipeline/score-rules/preview', async (request) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const field = body['field'];
    const operator = body['operator'];
    const value = body['value'];
    if (
      typeof field !== 'string' ||
      !(field in SCORE_FIELDS) ||
      typeof operator !== 'string' ||
      !(operator in SCORE_OPERATORS) ||
      (value !== undefined && value !== null && typeof value !== 'string')
    )
      throw new HttpProblem(
        400,
        'invalid-rule',
        'Invalid request',
        'Give the field, the comparison and, when it needs one, the value of the rule.',
      );
    return request.env(async (env) => {
      if (!env.administrator && !env.groups.has('crm.manager'))
        throw new HttpProblem(
          403,
          'access',
          'Forbidden',
          'Scoring rules are the Pipeline managers’.',
        );
      const preview = await previewRule(env as never, {
        field: field as ScoreField,
        operator: operator as ScoreOperator,
        value: (value as string | null | undefined) ?? null,
      });
      if ('problem' in preview)
        throw new HttpProblem(422, 'invalid-rule', 'Invalid rule', preview.problem);
      return preview;
    });
  });
}

/**
 * The subscriber that gives deals to their team's members: every deal made or changed that has a team and no
 * salesperson. Tests `drain()` it, the server starts it.
 */
export function crmWorker(
  context: Pick<ModuleContext, 'shutro'>,
): ReturnType<ModuleContext['shutro']['subscribe']> {
  return context.shutro.subscribe(
    'crm.assign',
    'record.changed',
    async (event, env) => {
      const payload = (event.payload ?? {}) as Record<string, unknown>;
      // A rule written, changed or removed: every open deal is scored again (RFC 0041 item 7).
      if (payload['model'] === 'crm.score.rule') {
        await (env as unknown as Env).asSuperuser({ reason: 'deals scored again' }, (su) =>
          scoreDeals(su as never, null).then(() => undefined),
        );
        return;
      }
      if (payload['model'] !== 'crm.deal' || payload['action'] === 'unlink') return;
      const ids = (Array.isArray(payload['ids']) ? payload['ids'] : [])
        .map(Number)
        .filter((id) => Number.isSafeInteger(id) && id > 0);
      await (env as unknown as Env).asSuperuser(
        { reason: 'a deal scored and given to its team' },
        async (su) => {
          // Scored first; a scored deal scored again writes nothing, so this ends.
          await scoreDeals(su as never, ids);
          for (const id of ids) await assignDeal(su as unknown as Env, id);
        },
      );
    },
    { pollMs: 3000 },
  );
}

export const crm: ReturnType<typeof defineModule> = defineModule({
  shutro: crmShutro,
  kosh: '^0.1.0',
  hooks: { demo: crmDemo },
  depends: [contacts, messaging, reporting],
  app: {
    code: 'pipeline',
    label: 'Pipeline',
    icon: 'pipeline',
    sequence: 8,
    category: 'Sales',
    summary: 'Deals on a board, stage rules and the weighted forecast',
  },
  importTemplates: [
    {
      key: 'crm_score_rule',
      model: 'crm.score.rule',
      label: 'Scoring rule',
      columns: [
        { header: 'Reason', field: 'name' },
        { header: 'When', field: 'field' },
        { header: 'Comparison', field: 'operator' },
        { header: 'Value', field: 'value' },
        { header: 'Points', field: 'points' },
      ],
    },
    {
      key: 'crm_stage',
      model: 'crm.stage',
      label: 'Stage',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'Probability (%)', field: 'probability' },
        { header: 'Wins the deal', field: 'won' },
        { header: 'Folded on the board', field: 'fold' },
        { header: 'Required to enter', field: 'requiredFields' },
      ],
    },
    {
      key: 'crm_team',
      model: 'crm.team',
      label: 'Sales team',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'Leader', field: 'leader' },
        { header: 'New deals are given', field: 'assignment' },
        { header: 'Monthly target', field: 'monthlyTarget' },
      ],
    },
    {
      key: 'crm_lost_reason',
      model: 'crm.lost.reason',
      label: 'Lost reason',
      columns: [{ header: 'Name', field: 'name' }],
    },
  ],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Salesperson (own and unassigned deals)', groups: ['crm.user'] },
    manager: { label: 'Manager (every deal, stages)', groups: ['crm.manager'], implies: ['user'] },
  },
  settings: {
    sections: [
      {
        key: 'deals',
        label: 'Deals',
        description: 'How deals are closed.',
        keywords: 'lost reason pipeline crm opportunity',
        scope: 'installation',
        editors: ['crm.manager'],
        fields: [
          {
            key: 'requireLostReason',
            type: 'boolean',
            label: 'A lost deal needs a reason',
            default: true,
            help: 'The reasons tell what to improve; switch off to lose deals without one.',
          },
        ],
      },
    ],
  },
  // A deal made or changed is offered to its team's rule (RFC 0041 item 3).
  changeEvents: ['crm.deal', 'crm.score.rule'],
  routes: (context: ModuleContext) => {
    registerPipelineRoutes(context);
    registerScoreRoutes(context);
    if (process.env['KOSH_SCHEDULES'] === 'off') return;
    const worker = crmWorker(context);
    worker.start();
    context.app.addHook('onClose', async () => {
      await worker.stop();
    });
  },
  // The Overview (RFC 0022 step 2): the pipeline and its weighted forecast, the month's wins and losses, who sells.
  overview: {
    cards: [
      {
        id: 'pipeline',
        title: 'Pipeline',
        kind: 'kpi',
        model: 'crm.deal',
        measure: 'sum:expectedRevenue',
        filter: { status: 'open' },
        w: 3,
      },
      {
        id: 'forecast',
        title: 'Weighted forecast',
        kind: 'kpi',
        model: 'crm.deal',
        measure: 'sum:weightedRevenue',
        filter: { status: 'open' },
        w: 3,
      },
      {
        id: 'won_month',
        title: 'Won this month',
        kind: 'kpi',
        model: 'crm.deal',
        measure: 'sum:expectedRevenue',
        filter: { status: 'won' },
        comparison: { field: 'closeDate', mode: 'previous' },
        w: 3,
      },
      {
        id: 'lost_month',
        title: 'Lost this month',
        kind: 'kpi',
        model: 'crm.deal',
        measure: 'count',
        filter: { status: 'lost' },
        comparison: { field: 'closeDate', mode: 'previous' },
        w: 3,
      },
      {
        id: 'funnel',
        title: 'Deals by stage',
        kind: 'chart',
        model: 'crm.deal',
        measure: 'sum:expectedRevenue',
        groupBy: 'stage',
        filter: { status: 'open' },
        chart: 'bar',
        w: 6,
      },
      {
        id: 'forecast_by_month',
        title: 'Forecast by close month',
        kind: 'chart',
        model: 'crm.deal',
        measure: 'sum:weightedRevenue',
        groupBy: 'closeDate:month',
        filter: { status: 'open' },
        chart: 'bar',
        w: 6,
      },
      {
        id: 'by_salesperson',
        title: 'Pipeline by salesperson',
        kind: 'chart',
        model: 'crm.deal',
        measure: 'sum:expectedRevenue',
        groupBy: 'salesperson',
        filter: { status: 'open' },
        chart: 'pie',
        w: 6,
      },
      {
        id: 'biggest_open',
        title: 'Biggest open deals',
        kind: 'list',
        model: 'crm.deal',
        measure: 'sum:expectedRevenue',
        filter: { status: 'open' },
        w: 6,
      },
    ],
  },
  actions: {
    'pipeline.action_deals': action(CrmDeal, {
      label: 'Deals',
      views: ['kanban', 'list', 'form', 'pivot'],
      defaultFilters: ['open'],
    }),
    'pipeline.action_forecast': action(CrmDeal, {
      label: 'Forecast',
      views: ['pivot', 'list'],
      defaultFilters: ['open'],
    }),
    'pipeline.action_stages': action(CrmStage, { label: 'Stages', views: ['list', 'form'] }),
    'pipeline.action_teams': action(CrmTeam, { label: 'Sales teams', views: ['list', 'form'] }),
    'pipeline.action_score_rules': action(CrmScoreRule, {
      label: 'Scoring rules',
      views: ['list', 'form'],
    }),
    'pipeline.action_reasons': action(CrmLostReason, {
      label: 'Lost reasons',
      views: ['list', 'form'],
    }),
  },
  menus: [
    { id: 'pipeline.root', label: 'Pipeline', app: 'pipeline' },
    {
      id: 'pipeline.deals',
      parent: 'pipeline.root',
      label: 'Deals',
      action: 'pipeline.action_deals',
      sequence: 1,
    },
    {
      id: 'pipeline.forecast',
      parent: 'pipeline.root',
      label: 'Forecast',
      action: 'pipeline.action_forecast',
      sequence: 2,
    },
    { id: 'pipeline.configuration', parent: 'pipeline.root', label: 'Configuration', sequence: 9 },
    {
      id: 'pipeline.stages',
      parent: 'pipeline.configuration',
      label: 'Stages',
      action: 'pipeline.action_stages',
      sequence: 1,
    },
    {
      id: 'pipeline.score_rules',
      parent: 'pipeline.configuration',
      label: 'Scoring rules',
      action: 'pipeline.action_score_rules',
      sequence: 0.5,
      visibleTo: ['crm.manager'],
    },
    {
      id: 'pipeline.teams',
      parent: 'pipeline.configuration',
      label: 'Sales teams',
      action: 'pipeline.action_teams',
      sequence: 0,
    },
    {
      id: 'pipeline.reasons',
      parent: 'pipeline.configuration',
      label: 'Lost reasons',
      action: 'pipeline.action_reasons',
      sequence: 2,
    },
  ],
  views: {
    'crm.team.list': list(CrmTeam, {
      columns: ['name', 'leader', 'assignment', 'intake', { field: 'monthlyTarget', sum: true }],
    }),
    'crm.score.rule.list': list(CrmScoreRule, {
      columns: ['sequence', 'name', 'field', 'operator', 'value', 'points'],
      inlineEdit: ['name', 'value', 'points'],
    }),
    'crm.score.rule.form': form(CrmScoreRule, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'points', 'sequence'], {
          description:
            'A deal that matches gets the points, and its score says this reason. Open deals are scored again within seconds of a change here.',
        }),
        k.group('when', ['field', 'operator', 'value'], { label: 'When' }),
      ],
      chatter: true,
    })),
    'crm.team.form': form(CrmTeam, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.stats('related', [
          {
            id: 'team_open',
            label: 'Open deals',
            model: CrmDeal,
            where: { team: { $record: 'id' }, status: 'open' },
            action: 'pipeline.action_deals',
          },
          {
            id: 'team_unassigned',
            label: 'Waiting for a salesperson',
            model: CrmDeal,
            where: { team: { $record: 'id' }, status: 'open', salesperson: { isNull: true } },
            action: 'pipeline.action_deals',
            tone: 'warning',
          },
        ]),
        k.group('main', ['name', 'leader', 'monthlyTarget']),
        k.group('giving', ['assignment', 'intake', 'lastAssigned'], {
          label: 'New deals',
          description:
            'A deal of the team that has no salesperson is given by the server within seconds: in turn, or to the member with the fewest open deals. The deal says who got it and why.',
        }),
        k.group('who', ['members'], { label: 'Members', columns: 1 }),
      ],
    })),
    'crm.deal.kanban': kanban(CrmDeal, {
      groupBy: 'stage',
      card: {
        title: 'name',
        subtitle: 'partner',
        footer: ['expectedRevenue', { field: 'priority', widget: 'priority' }],
        avatar: 'salesperson',
        color: 'stage',
      },
    }),
    'crm.deal.list': list(CrmDeal, {
      columns: [
        'name',
        'partner',
        'companyName',
        'salesperson',
        'team',
        'stage',
        { field: 'expectedRevenue', sum: true },
        'probability',
        { field: 'weightedRevenue', sum: true },
        { field: 'priority', widget: 'priority' },
        'score',
        { field: 'closeDate', widget: 'daysLeft' },
        { field: 'status', widget: 'badge' },
      ],
      inlineEdit: ['stage', 'salesperson', 'closeDate'],
      decorations: { success: { status: 'won' }, neutral: { status: 'lost' } },
    }),
    'crm.deal.form': form(CrmDeal, (k) => ({
      header: { buttons: [] },
      sheet: [
        // The bridges' tiles (website_crm: the submissions that made or touched the deal).
        k.stats('related', []),
        k.group('deal', [
          'name',
          'stage',
          'salesperson',
          'team',
          'assignedWhy',
          'priority',
          'status',
        ]),
        k.group('money', [
          'expectedRevenue',
          'probability',
          'weightedRevenue',
          'closeDate',
          'source',
        ]),
        k.group('who', ['partner', 'companyName', 'contactName', 'email', 'phone']),
        k.group('scoring', ['score', 'scoreWhy'], {
          label: 'Score',
          description:
            'Kept by the server from the scoring rules while the deal is open: each line is a rule that gave or took points.',
        }),
        k.group('outcome', ['lost', 'lostReason']),
        k.group('about', ['description'], { columns: 1 }),
      ],
      chatter: true,
    })),
    'crm.deal.pivot': pivot(CrmDeal, {
      rows: ['salesperson'],
      cols: ['closeDate:month'],
      measures: [{ sum: 'weightedRevenue' }, { sum: 'expectedRevenue' }],
    }),
    'crm.stage.list': list(CrmStage, {
      columns: ['sequence', 'name', 'probability', 'won', 'fold', 'requiredFields'],
      inlineEdit: ['name', 'probability', 'won', 'fold', 'requiredFields'],
    }),
    'crm.stage.form': form(CrmStage, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'sequence', 'probability', 'won', 'fold', 'requiredFields']),
      ],
    })),
    'crm.lost.reason.list': list(CrmLostReason, { columns: ['name'], inlineEdit: ['name'] }),
    'crm.lost.reason.form': form(CrmLostReason, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['name'])],
    })),
  },
  search: {
    'crm.team': search(CrmTeam, { fields: ['name'], groupBy: ['assignment', 'leader'] }),
    'crm.score.rule': search(CrmScoreRule, { fields: ['name'], groupBy: ['field'] }),
    'crm.deal': search(CrmDeal, {
      fields: ['name', 'partner.name', 'companyName', 'contactName', 'email'],
      filters: {
        open: { label: 'Open', domain: { status: 'open' }, group: 'status' },
        won: { label: 'Won', domain: { status: 'won' }, group: 'status' },
        lost: { label: 'Lost', domain: { status: 'lost' }, group: 'status' },
        mine: { label: 'Mine', domain: { salesperson: { $env: 'uid' } } },
        unassigned: { label: 'Unassigned', domain: { salesperson: { isNull: true } } },
        scored: { label: 'Scored 50 or more', domain: { score: { gte: 50 } }, group: 'score' },
      },
      groupBy: ['stage', 'salesperson', 'team', 'source', 'closeDate:month'],
    }),
    'crm.stage': search(CrmStage, { fields: ['name'] }),
    'crm.lost.reason': search(CrmLostReason, { fields: ['name'] }),
  },
});
