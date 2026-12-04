/**
 * The data layer of social posts (RFC 0041 item 9, part 3). **Accounts** of networks — a page on Facebook or
 * LinkedIn, an X account, or the test network — each naming the environment variable that holds its token. A
 * **post** goes to its accounts now or at a time; each account gets a **publication**, published **once**: marked
 * as being sent and committed before the network is asked, so a crash never posts twice — such a publication says
 * it is unknown and is retried only by hand.
 */
import { marketingShutro } from '@kosh/marketing';
import { emitting, HttpProblem } from '@kosh/server';
import type { Module, ModuleBase } from '@kosh/server/orm';
import { storageShutro } from '@kosh/storage';
import { check, defineModel, defineModule, type Env, f, records } from './.kosh/bindings.js';
import { queuePublications, retryPublications } from './publish.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;
const READ = ['read'] as const;
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;
const system = { groups: { write: [...SYSTEM] } } as const;

export const NETWORKS = {
  facebook: 'Facebook page',
  linkedin: 'LinkedIn page',
  x: 'X',
  test: 'Test network',
} as const;

export const MarketingSocialAccount = defineModel('marketing.social.account', {
  label: 'Social account',
  recName: 'name',
  order: ['name asc', 'id asc'],
  archivable: true,
  companyScoped: { required: true },
  access: { 'marketing.user': READ, 'marketing.manager': [...ALL, 'export'] },
  fields: {
    name: f.char({ required: true, label: 'Account' }),
    network: f.selection(NETWORKS, {
      required: true,
      default: 'test',
      label: 'Network',
      help: 'Where it posts. The test network posts nowhere real: for trying a post.',
    }),
    target: f.char({
      required: true,
      size: 128,
      label: 'Page or account id',
      help: 'The id of the page or account at the network.',
    }),
    secretEnv: f.char({
      size: 64,
      label: 'Token variable',
      help: 'The name of the server’s environment variable that holds the access token (KOSH_SOCIAL_…). The token itself is never stored.',
    }),
  },
  constraints: {
    secretName: {
      ...check('marketing.social.account', ['secretEnv'], async (all) =>
        [...all]
          .filter((a) => a.secretEnv !== null && !/^KOSH_SOCIAL_[A-Z0-9_]{1,48}$/.test(a.secretEnv))
          .map((a) => a.id),
      ),
      message:
        'The token variable is named KOSH_SOCIAL_ followed by capitals, digits and underscores.',
    },
  },
});

export const MarketingSocialPost = defineModel('marketing.social.post', {
  label: 'Social post',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'scheduledAt'],
  access: {
    'marketing.user': ['read', 'write', 'create'],
    'marketing.manager': [...ALL, 'export'],
  },
  fields: {
    name: f.char({ required: true, label: 'Post', help: 'For you: the networks do not see it.' }),
    text: f.text({ required: true, label: 'Text' }),
    link: f.char({ size: 2000, label: 'Link', help: 'A web address shared with the text.' }),
    image: f.many2one('storage.attachment', { ondelete: 'set null', label: 'Picture' }),
    accounts: f.many2many('marketing.social.account', {
      relation: 'marketing_social_post_account',
      label: 'Post to',
    }),
    scheduledAt: f.datetime({ label: 'Post at' }),
    publications: f.one2many('marketing.social.publication', 'post', { label: 'On each account' }),
    state: f.state({
      states: { draft: 'Draft', scheduled: 'Scheduled', sent: 'Sent' },
      initial: 'draft',
      help: 'Scheduled: it posts by itself at its time. Sent: each account was asked once; what each answered is on its line.',
      transitions: {
        schedule: {
          from: ['draft'],
          to: 'scheduled',
          requires: 'marketing.send',
          guard: records('marketing.social.post', async (posts) =>
            [...(await posts.load({ accounts: true }))]
              .filter((p) => p.scheduledAt === null || [...p.accounts].length === 0)
              .map((p) => p.id),
          ),
          message: 'Say when to post it (Post at) and where (Post to).',
          after: records('marketing.social.post', async (posts): Promise<void> => {
            const env = posts.env as unknown as Env;
            await env.asSuperuser({ reason: 'social post scheduled' }, (su) =>
              queuePublications(su as unknown as Env, posts.ids.map(Number)),
            );
          }),
        },
        unschedule: {
          from: ['scheduled'],
          to: 'draft',
          requires: 'marketing.send',
          // Nothing asked yet is asked: what was queued for the time goes.
          after: records('marketing.social.post', async (posts): Promise<void> => {
            const env = posts.env as unknown as Env;
            await env.asSuperuser({ reason: 'social post unscheduled' }, async (su) => {
              const waiting = await (su as unknown as Env)
                .model('marketing.social.publication')
                .search({
                  where: { post: { in: posts.ids }, state: 'pending' } as never,
                });
              if (waiting.length > 0) await waiting.unlink();
              await su.flush();
            });
          }),
        },
        publish: emitting('marketing.social.post.sent', {
          from: ['draft', 'scheduled'],
          to: 'sent',
          requires: 'marketing.send',
          guard: records('marketing.social.post', async (posts) =>
            [...(await posts.load({ accounts: true }))]
              .filter((p) => [...p.accounts].length === 0)
              .map((p) => p.id),
          ),
          message: 'Say where to post it (Post to).',
          after: records('marketing.social.post', async (posts): Promise<void> => {
            const env = posts.env as unknown as Env;
            await env.asSuperuser({ reason: 'social post sent' }, (su) =>
              queuePublications(su as unknown as Env, posts.ids.map(Number), new Date()),
            );
          }),
        }),
      },
      tracking: true,
    }),
  },
  constraints: {
    // What went out is what each line is about.
    lockedOnceSent: {
      ...check('marketing.social.post', ['text', 'link', 'image', 'accounts'], async (posts) =>
        [...(await posts.load(['state']))].filter((p) => p.state === 'sent').map((p) => p.id),
      ),
      message: 'A sent post is not rewritten: write a new one.',
    },
  },
});

export const MarketingSocialPublication = defineModel('marketing.social.publication', {
  label: 'Social publication',
  order: ['post asc', 'id asc'],
  companyScoped: { required: true },
  access: { 'marketing.user': READ, 'marketing.manager': READ },
  fields: {
    post: f.many2one('marketing.social.post', { required: true, ondelete: 'cascade', ...system }),
    account: f.many2one('marketing.social.account', {
      required: true,
      ondelete: 'restrict',
      label: 'Account',
      ...system,
    }),
    at: f.datetime({ label: 'To post at', ...system }),
    state: f.selection(
      {
        pending: 'Waiting',
        sending: 'Being sent',
        posted: 'Posted',
        failed: 'Failed',
        unknown: 'Unknown',
      },
      {
        required: true,
        default: 'pending',
        label: 'Status',
        help: 'Being sent: the network is being asked. Unknown: the server stopped while asking — look at the account before retrying, it may be there.',
        ...system,
      },
    ),
    externalId: f.char({ size: 128, label: 'Id at the network', ...system }),
    url: f.char({ size: 2000, label: 'Where it is', ...system }),
    error: f.char({ size: 500, label: 'Why not', ...system }),
    postedAt: f.datetime({ label: 'Posted at', ...system }),
    likes: f.integer({ default: 0, label: 'Likes', ...system }),
    comments: f.integer({ default: 0, label: 'Comments', ...system }),
    shares: f.integer({ default: 0, label: 'Shares', ...system }),
    figuresAt: f.datetime({ label: 'Figures read at', ...system }),
  },
  sqlConstraints: {
    once: { unique: ['post', 'account'], message: 'A post goes to an account once.' },
  },
});

/** Retrying is a Campaigns manager's: a failed or unknown publication asked again. */
export async function retry(env: Env, ids: readonly number[]): Promise<number> {
  if (!env.administrator && !env.groups.has('marketing.manager'))
    throw new HttpProblem(
      403,
      'access',
      'Forbidden',
      'Publications are retried by Campaigns managers.',
    );
  return env.asSuperuser({ reason: 'social publications retried' }, (su) =>
    retryPublications(su as unknown as Env, ids),
  );
}

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [marketingShutro, storageShutro];
const MODELS = [MarketingSocialAccount, MarketingSocialPost, MarketingSocialPublication] as const;

export const marketingSocialShutro: Module<typeof MODELS, readonly ModuleBase[]> = defineModule({
  name: 'marketing_social',
  version: '0.1.0',
  depends: DEPENDS,
  models: MODELS,
});
