/**
 * @packageDocumentation
 * `@kosh/inter_company` (RFC 0043 §2): documents between sister companies of one installation. A confirmed purchase
 * order to a contact that stands for a sister company makes that company's sales order; a confirmed sales order to
 * one makes its purchase order — once, through the outbox, as a user of the sister company the rule names, so that
 * company's record rules, prices, approvals and credit control apply. Made documents are drafts unless the rule
 * confirms them; a source cancelled cancels the draft it made. Each company says which contacts stand for it
 * (*Known as*); Inter-company managers keep the rules and read every link.
 */
import { accounting } from '@kosh/accounting';
import { defineModule } from '@kosh/modules-sdk';
import { purchase } from '@kosh/purchase';
import { reporting } from '@kosh/reporting';
import { sales } from '@kosh/sales';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import type { Env as AnyEnv, Worker } from '@kosh/server/orm';
import { action, form, list, search } from '@kosh/views';
import { interCompanyDemo } from './demo.js';
import { cancelSister, makeSister, type SourceModel } from './make.js';
import { InterCompanyLink, InterCompanyRule, interCompanyShutro } from './module.js';
import { interCompanyDataChecks } from './pairs.js';

export { cancelSister, type MakeOutcome, makeSister, type SourceModel } from './make.js';
export {
  CompanyInterCompany,
  InterCompanyLink,
  InterCompanyRule,
  interCompanyShutro,
  LINK_STATES,
  PRICINGS,
  RULE_KINDS,
  type RuleKind,
} from './module.js';

/** The subscribers: confirmations make the sister document, cancellations follow. Tests `drain()` them. */
export function interCompanyWorkers(context: Pick<ModuleContext, 'shutro'>): Worker[] {
  const serve = (
    name: string,
    topic: string,
    model: SourceModel,
    fn: typeof makeSister | typeof cancelSister,
  ): Worker =>
    context.shutro.subscribe(
      `inter_company.${name}`,
      topic,
      async (event, env) => {
        const id = Number(((event.payload ?? {}) as { id?: unknown }).id);
        if (Number.isInteger(id) && id > 0) await fn(context, env as unknown as AnyEnv, model, id);
      },
      { pollMs: 5000 },
    );
  return [
    serve('purchase_confirmed', 'purchase.order.confirmed', 'purchase.order', makeSister),
    serve('sale_confirmed', 'sale.order.confirmed', 'sale.order', makeSister),
    // Every posted entry is announced; only customer invoices and credit notes make anything.
    serve('move_posted', 'account.move.posted', 'account.move', makeSister),
    serve('purchase_cancelled', 'purchase.order.cancelled', 'purchase.order', cancelSister),
    serve('sale_cancelled', 'sale.order.cancelled', 'sale.order', cancelSister),
  ];
}

const SOURCE_MODELS = new Set<string>(['purchase.order', 'sale.order', 'account.move']);

/**
 * `POST /api/v1/inter_company/links/:id/retry` — Inter-company managers: a link *Not made* is tried again once its
 * cause is fixed (a contact added, a user given a role). The failed link is taken away in a transaction of its own —
 * one retry gets it, another finds nothing —, then the sister document is made as on the first attempt, which
 * records its link, made or not made, again.
 */
export async function takeFailedLink(
  env: AnyEnv,
  id: number,
): Promise<{ readonly model: SourceModel; readonly id: number }> {
  if (!env.administrator && !env.groups.has('inter_company.manager'))
    throw new HttpProblem(
      403,
      'access',
      'Forbidden',
      'Sister documents are retried by Inter-company managers.',
    );
  const taken = await env.asSuperuser({ reason: 'inter-company: retry' }, async (su) => {
    const [row] = await (su as AnyEnv).sql<{ source_model: string; source_id: number }>`
      DELETE FROM inter_company_link
      WHERE id = ${id}::int AND state = 'failed' AND source_company_id = ANY(${
        [...env.companyIds] as number[]
      }::int[])
      RETURNING source_model, source_id`;
    return row;
  });
  if (taken === undefined || !SOURCE_MODELS.has(taken.source_model))
    throw new HttpProblem(
      409,
      'not-failed',
      'Nothing to retry',
      'Only a sister document that was not made, of one of your companies, is tried again.',
    );
  return { model: taken.source_model as SourceModel, id: Number(taken.source_id) };
}

function registerRoutes(context: ModuleContext): void {
  context.app.post('/api/v1/inter_company/links/:id/retry', async (request) => {
    const id = Number((request.params as { id?: unknown }).id);
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new HttpProblem(400, 'invalid-query', 'Invalid request', 'id is a record id.');
    const source = await request.env((raw) => takeFailedLink(raw as unknown as AnyEnv, id), {
      write: true,
    });
    await request.env(
      async (raw) => {
        await makeSister(context, raw as unknown as AnyEnv, source.model, source.id);
      },
      { write: true },
    );
    // Read afresh: a document made as the rule's user committed in a transaction of its own.
    const link = await request.env(
      (raw) =>
        (raw as unknown as AnyEnv).asSuperuser({ reason: 'inter-company: retried' }, async (su) => {
          const [row] = await (su as AnyEnv).sql<{
            id: number;
            state: string;
            message: string | null;
          }>`
            SELECT id, state, message FROM inter_company_link
            WHERE source_model = ${source.model} AND source_id = ${source.id}::int`;
          return row ?? null;
        }),
      { write: true },
    );
    return { link };
  });
}

export const interCompany: ReturnType<typeof defineModule> = defineModule({
  shutro: interCompanyShutro,
  kosh: '^0.1.0',
  hooks: { demo: interCompanyDemo },
  depends: [sales, purchase, accounting, reporting],
  app: {
    code: 'inter_company',
    label: 'Inter-company',
    icon: 'companies',
    sequence: 46,
    category: 'Accounting',
    summary:
      'Sister companies’ orders made once on the other side, as one of its users, under its rules',
  },
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    manager: {
      label: 'Inter-company manager (the rules and every link)',
      groups: ['inter_company.manager'],
    },
  },
  dataChecks: interCompanyDataChecks,
  routes: (context: ModuleContext) => {
    registerRoutes(context);
    if (process.env['KOSH_SCHEDULES'] === 'off') return;
    const workers = interCompanyWorkers(context);
    for (const w of workers) w.start();
    context.app.addHook('onClose', async () => {
      await Promise.all(workers.map((w) => w.stop()));
    });
  },
  importTemplates: [
    {
      key: 'inter_company_rules',
      model: 'inter_company.rule',
      label: 'Inter-company rules',
      columns: [
        { header: 'Rule', field: 'name' },
        { header: 'Sister company', field: 'targetCompany' },
        { header: 'What makes what', field: 'kind' },
        { header: 'Made as', field: 'user' },
        { header: 'Confirm what it makes', field: 'confirm' },
        { header: 'Price', field: 'pricing' },
        { header: 'Margin on cost (%)', field: 'markup' },
      ],
    },
  ],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'inter_company.link',
        reason: 'Links are written by the server when a sister document is made, never imported.',
      },
    ],
  },
  overview: {
    cards: [
      {
        id: 'made_month',
        title: 'Sister documents made this month',
        kind: 'kpi',
        model: 'inter_company.link',
        measure: 'count',
        filter: { state: 'made' },
        comparison: { field: 'createdAt', mode: 'previous' },
        w: 4,
      },
      {
        id: 'failed',
        title: 'Not made: to look at',
        kind: 'kpi',
        model: 'inter_company.link',
        measure: 'count',
        filter: { state: 'failed' },
        w: 4,
      },
      {
        id: 'rules',
        title: 'Rules in use',
        kind: 'kpi',
        model: 'inter_company.rule',
        measure: 'count',
        w: 4,
      },
      {
        id: 'by_company',
        title: 'Made by sister company',
        kind: 'chart',
        model: 'inter_company.link',
        measure: 'count',
        groupBy: 'targetCompany',
        chart: 'bar',
        w: 6,
      },
      {
        id: 'by_state',
        title: 'Links by status',
        kind: 'chart',
        model: 'inter_company.link',
        measure: 'count',
        groupBy: 'state',
        chart: 'bar',
        w: 6,
      },
    ],
  },
  actions: {
    'inter_company.action_links': action(InterCompanyLink, {
      label: 'Sister documents',
      views: ['list', 'form'],
    }),
    'inter_company.action_rules': action(InterCompanyRule, {
      label: 'Rules',
      views: ['list', 'form'],
    }),
    'inter_company.action_companies': action('res.company', {
      label: 'Companies',
      views: ['list', 'form'],
    }),
  },
  menus: [
    { id: 'inter_company.root', label: 'Inter-company', app: 'inter_company' },
    {
      id: 'inter_company.links',
      parent: 'inter_company.root',
      label: 'Sister documents',
      action: 'inter_company.action_links',
      sequence: 1,
    },
    {
      id: 'inter_company.rules',
      parent: 'inter_company.root',
      label: 'Rules',
      action: 'inter_company.action_rules',
      sequence: 2,
    },
    {
      id: 'inter_company.companies',
      parent: 'inter_company.root',
      label: 'Companies',
      action: 'inter_company.action_companies',
      sequence: 3,
      visibleTo: ['base.admin'],
    },
  ],
  views: {
    'inter_company.link.list': list(InterCompanyLink, {
      columns: [
        'createdAt',
        'sourceCompany',
        'sourceName',
        'targetCompany',
        'targetName',
        'rule',
        { field: 'state', widget: 'badge' },
        { field: 'pair', widget: 'badge' },
        'message',
      ],
      decorations: {
        danger: { state: 'failed' },
        neutral: { state: 'cancelled' },
      },
    }),
    'inter_company.link.form': form(InterCompanyLink, (k) => ({
      header: { buttons: [] },
      readonlyWhen: { id: { gt: 0 } },
      sheet: [
        k.group(
          'source',
          ['sourceCompany', 'sourceName', 'sourceState', 'sourceAmount', 'sourceModel', 'sourceId'],
          { label: 'Made from' },
        ),
        k.group(
          'target',
          ['targetCompany', 'targetName', 'targetState', 'targetAmount', 'targetModel', 'targetId'],
          { label: 'Made' },
        ),
        k.group('outcome', ['rule', 'state', 'pair', 'message', 'createdAt'], {
          label: 'Outcome',
        }),
      ],
    })),
    'inter_company.rule.list': list(InterCompanyRule, {
      columns: ['name', 'company', 'targetCompany', 'kind', 'user', 'confirm', 'pricing'],
    }),
    'inter_company.rule.form': form(InterCompanyRule, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name', 'company', 'targetCompany', 'kind'], {
          description:
            'When a document of this company is confirmed with a contact that stands for the sister company, the sister’s document is made.',
        }),
        k.group('how', ['user', 'confirm', 'pricing', 'markup'], { label: 'How it is made' }),
        k.group('notes', ['note'], { label: 'Notes' }),
      ],
    })),
    'res.company.list': list('res.company', { columns: ['name', 'knownAs'] }),
    'res.company.form': form('res.company', (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['name']),
        k.group('known', ['knownAs'], {
          label: 'Known as in the other companies’ books',
          description:
            'Orders with these contacts are made on this company’s side by the rules of the company that issued them.',
        }),
      ],
    })),
  },
  search: {
    'inter_company.link': search(InterCompanyLink, {
      fields: ['name', 'sourceName', 'targetName', 'message'],
      filters: {
        failed: { label: 'Not made', domain: { state: 'failed' }, group: 'state' },
        made: { label: 'Made', domain: { state: 'made' }, group: 'state' },
      },
      groupBy: ['sourceCompany', 'targetCompany', 'state', 'rule', 'createdAt:month'],
    }),
    'inter_company.rule': search(InterCompanyRule, {
      fields: ['name', 'targetCompany.name', 'user.name'],
      groupBy: ['company', 'targetCompany', 'kind'],
    }),
  },
});
