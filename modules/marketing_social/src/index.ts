/**
 * @packageDocumentation
 * `@kosh/marketing_social` (RFC 0041 item 9, part 3): social posts in Campaigns. Accounts of networks through
 * adapters — the test network built in, real ones once certified —, posts sent now or at a time to their accounts,
 * each account asked once; failures said per account and retried by hand; the networks' figures read back.
 *
 * - `POST /api/v1/marketing/social/publications/retry` `{ ids }`  Campaigns managers: failed or unknown ones again
 * - `POST /api/v1/marketing/social/posts/:id/figures`             the likes, comments and shares read now
 */
import { marketing } from '@kosh/marketing';
import { type DemoContext, defineModule } from '@kosh/modules-sdk';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import type { Worker } from '@kosh/server/orm';
import { type Storage, storageOf } from '@kosh/storage';
import { action, form, list, search } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import {
  MarketingSocialAccount,
  MarketingSocialPost,
  MarketingSocialPublication,
  marketingSocialShutro,
  retry,
} from './module.js';
import {
  ask,
  markUnknown,
  PUBLISH_JOB,
  recordAnswer,
  refreshFigures,
  takePublication,
} from './publish.js';

export {
  type Published,
  registerSocialAdapter,
  type SocialAdapter,
  type SocialFigures,
  type SocialPostInput,
  socialAdapter,
  type TestNetwork,
  testSocialAdapter,
} from './adapters.js';
export {
  MarketingSocialAccount,
  MarketingSocialPost,
  MarketingSocialPublication,
  marketingSocialShutro,
  NETWORKS,
} from './module.js';
export {
  markUnknown,
  PUBLISH_JOB,
  queuePublications,
  refreshFigures,
  retryPublications,
} from './publish.js';

/** The worker of social posts: each job takes one publication, asks its network after committing, once. */
export function socialWorker(
  context: Pick<ModuleContext, 'shutro'> & {
    readonly log?: (message: string, error: unknown) => void;
  },
  storage?: () => Storage,
): Worker {
  return context.shutro.work(
    {
      [PUBLISH_JOB]: async (payload, raw) => {
        const { publication } = payload as { publication: number };
        const env = raw as unknown as Env;
        const asking = await env.asSuperuser({ reason: 'social publication taken' }, (su) =>
          takePublication(su as unknown as Env, publication),
        );
        if (asking === null) return;
        env.afterCommit(async () => {
          const answer = await ask(asking, storage);
          await context.shutro
            .bootstrap({ reason: 'social publication answered' }, (su) =>
              recordAnswer(su as unknown as Env, publication, answer),
            )
            .catch((error: unknown) =>
              context.log?.('social publication answer not recorded', error),
            );
        });
      },
    },
    { pollMs: 1000 },
  ) as unknown as Worker;
}

const ids = (value: unknown): number[] => {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500)
    throw new HttpProblem(400, 'invalid-body', 'Invalid request', 'ids is a list of record ids.');
  return value.map((v) => {
    const id = Number(v);
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new HttpProblem(400, 'invalid-body', 'Invalid request', 'ids is a list of record ids.');
    return id;
  });
};

function registerSocialRoutes(context: ModuleContext): void {
  const { app } = context;
  app.post('/api/v1/marketing/social/publications/retry', async (request) => {
    const asked = ids((request.body as { ids?: unknown } | null)?.ids);
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        // The publications as the caller sees them: their rules decide which are theirs.
        const mine = await env
          .model('marketing.social.publication')
          .browse(asked as never)
          .load({});
        return {
          retried: await retry(
            env,
            [...mine].map((p) => p.id as number),
          ),
        };
      },
      { write: true },
    );
  });
  app.post('/api/v1/marketing/social/posts/:id/figures', async (request) => {
    const id = Number((request.params as { id?: unknown }).id);
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new HttpProblem(400, 'invalid-query', 'Invalid request', 'A post id.');
    return request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const [mine] = await env
          .model('marketing.social.post')
          .browse([id] as never)
          .load({});
        if (mine === undefined)
          throw new HttpProblem(404, 'not-found', 'Not found', 'No such post.');
        const read = await env.asSuperuser({ reason: 'social figures read' }, (su) =>
          refreshFigures(su as unknown as Env, id),
        );
        return { post: id, read };
      },
      { write: true },
    );
  });
  if (process.env['KOSH_SCHEDULES'] === 'off') return;
  const worker = socialWorker(
    { shutro: context.shutro, log: (message, error) => app.log.error({ err: error }, message) },
    () => storageOf(app),
  );
  worker.start();
  // Every five minutes: publications whose asking the server never finished are called unknown.
  const sweep = setInterval(() => {
    void context.shutro
      .bootstrap({ reason: 'social publications swept' }, (su) => markUnknown(su as unknown as Env))
      .catch((error: unknown) => app.log.error({ err: error }, 'social sweep'));
  }, 300_000);
  sweep.unref();
  app.addHook('onClose', async () => {
    clearInterval(sweep);
    await worker.stop();
  });
}

/** The demo: an account of the test network and a post scheduled for next week, with its line waiting. */
async function socialDemo(ctx: DemoContext): Promise<string> {
  const MIA = { login: 'mia', name: 'Mia Chowdhury', groups: ['marketing.manager'] } as const;
  await ctx.as(MIA, async (raw) => {
    const env = raw as unknown as Env;
    const account = await env
      .model('marketing.social.account')
      .create([{ name: 'Our page (test network)', network: 'test', target: 'our-page' }] as never);
    const post = await env.model('marketing.social.post').create([
      {
        name: 'Winter offer',
        text: 'Everything in stock is 15% off until Friday.',
        link: 'https://example.com/winter',
        accounts: { set: account.ids },
        scheduledAt: new Date(Date.now() + 7 * 86_400_000),
      },
    ] as never);
    await env.flush();
    await post.schedule();
    await env.flush();
  });
  return 'Social posts: an account that posts nowhere real, and a post scheduled for next week';
}

export const marketingSocial: ReturnType<typeof defineModule> = defineModule({
  shutro: marketingSocialShutro,
  kosh: '^0.1.0',
  hooks: { demo: socialDemo },
  depends: [marketing],
  // Installed with Campaigns: posting is reaching people, like a campaign.
  bridge: [marketing],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Social posts (write; managers send)', groups: ['marketing.user'] },
  },
  routes: (context: ModuleContext) => registerSocialRoutes(context),
  events: [
    {
      topic: 'marketing.social.post.sent',
      model: 'marketing.social.post',
      label: 'Social post sent',
    },
  ],
  documents: [
    {
      key: 'marketing_social_post',
      name: 'Social post',
      model: 'marketing.social.post',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: '{{name}}', level: 1 },
          { kind: 'text', id: 'text', text: '{{text}}' },
          {
            kind: 'fields',
            id: 'when',
            items: [
              { label: 'Link', bind: 'link' },
              { label: 'Post at', bind: 'scheduledAt' },
              { label: 'Status', bind: 'state' },
            ],
          },
          {
            kind: 'table',
            id: 'lines',
            bind: 'publications',
            columns: [
              { label: 'Account', bind: 'account.name' },
              { label: 'Status', bind: 'state' },
              { label: 'Where it is', bind: 'url' },
              { label: 'Likes', bind: 'likes' },
              { label: 'Comments', bind: 'comments' },
              { label: 'Shares', bind: 'shares' },
            ],
          },
        ],
      },
    },
  ],
  importTemplates: [
    {
      key: 'marketing_social_accounts',
      model: 'marketing.social.account',
      label: 'Social accounts',
      columns: [
        { header: 'Account', field: 'name' },
        { header: 'Network', field: 'network' },
        { header: 'Page or account id', field: 'target' },
        { header: 'Token variable', field: 'secretEnv' },
      ],
    },
  ],
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'marketing.social.post',
        reason: 'A post is written on screen, with its picture, and sent from there.',
      },
      {
        rule: 'I1',
        model: 'marketing.social.publication',
        reason: 'A publication is what the server asked a network, on record.',
      },
    ],
  },
  actions: {
    'marketing.action_social_posts': action(MarketingSocialPost, {
      label: 'Social posts',
      views: ['list', 'form'],
    }),
    'marketing.action_social_publications': action(MarketingSocialPublication, {
      label: 'Social publications',
      views: ['list'],
    }),
    'marketing.action_social_accounts': action(MarketingSocialAccount, {
      label: 'Social accounts',
      views: ['list', 'form'],
    }),
  },
  menus: [
    {
      id: 'marketing.social_posts',
      parent: 'marketing.root',
      label: 'Social posts',
      action: 'marketing.action_social_posts',
      sequence: 17,
    },
    {
      id: 'marketing.social_accounts',
      parent: 'marketing.root',
      label: 'Social accounts',
      action: 'marketing.action_social_accounts',
      sequence: 18,
    },
  ],
  views: {
    'marketing.social.account.list': list(MarketingSocialAccount, {
      columns: ['name', 'network', 'target', 'secretEnv'],
    }),
    'marketing.social.account.form': form(MarketingSocialAccount, (k) => ({
      sheet: [
        k.group('main', ['name', 'network', 'target', 'secretEnv'], {
          description:
            'The token stays in the server’s environment: the account only names its variable. Accounts of the test network post nowhere real.',
        }),
      ],
    })),
    'marketing.social.post.list': list(MarketingSocialPost, {
      columns: ['name', 'scheduledAt', { field: 'state', widget: 'badge' }],
    }),
    'marketing.social.post.form': form(MarketingSocialPost, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('publish', {
            primary: true,
            label: 'Post now',
            confirm: 'Each account is asked once, now.',
          }),
          k.button('schedule', { label: 'Schedule' }),
          k.button('unschedule', { label: 'Back to draft' }),
        ],
      },
      readonlyWhen: { state: 'sent' },
      sheet: [
        k.group('main', ['name', 'text', 'link', { field: 'image', widget: 'image' }], {
          description:
            'Each account is asked once: a failure is said on its line and retried by a Campaigns manager.',
        }),
        k.group('where', ['accounts', 'scheduledAt']),
        k.lines('publications', [
          { field: 'account', id: 'line_account' },
          { field: 'state', id: 'line_state' },
          { field: 'url', id: 'line_url', widget: 'url' },
          { field: 'error', id: 'line_error' },
          { field: 'likes', id: 'line_likes' },
          { field: 'comments', id: 'line_comments' },
          { field: 'shares', id: 'line_shares' },
        ]),
      ],
      chatter: true,
    })),
    'marketing.social.publication.list': list(MarketingSocialPublication, {
      columns: [
        'post',
        'account',
        'at',
        { field: 'state', widget: 'badge' },
        { field: 'url', widget: 'url' },
        'error',
        'likes',
        'comments',
        'shares',
      ],
      decorations: {
        success: { state: 'posted' },
        danger: { state: 'failed' },
        warning: { state: 'unknown' },
      },
    }),
  },
  search: {
    'marketing.social.account': search(MarketingSocialAccount, {
      fields: ['name', 'target'],
      filters: { archived: { label: 'Archived', domain: { active: false }, group: 'active' } },
      groupBy: ['network'],
    }),
    'marketing.social.post': search(MarketingSocialPost, {
      fields: ['name', 'text'],
      filters: {
        scheduled: { label: 'Scheduled', domain: { state: 'scheduled' }, group: 'state' },
      },
      groupBy: ['state'],
    }),
    'marketing.social.publication': search(MarketingSocialPublication, {
      fields: ['post.name', 'account.name'],
      filters: {
        failed: {
          label: 'Failed or unknown',
          domain: { state: { in: ['failed', 'unknown'] } },
          group: 'state',
        },
      },
      groupBy: ['account', 'state'],
    }),
  },
});
