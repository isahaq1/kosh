/**
 * Publishing social posts (RFC 0041 item 9, part 3), **as the system**. Each post's accounts get a publication,
 * queued as a job for its time. The job marks it *being sent* in its own transaction; only once that has committed
 * is the network asked, and what it answers is written in another — so a publication is posted at most once: a
 * server that stops while asking leaves it *being sent*, turned *unknown* later, and only a person retries it.
 */
import type { Storage } from '@kosh/storage';
import type { Env } from './.kosh/bindings.js';
import { socialAdapter } from './adapters.js';

export const PUBLISH_JOB = 'marketing.social.publish';
/** How long a publication may be *being sent* before it is called unknown. */
export const UNKNOWN_AFTER_MS = 10 * 60_000;

/** The publications of posts for each of their accounts, once each, queued for `at` (else the post's time). */
export async function queuePublications(
  su: Env,
  posts: readonly number[],
  at?: Date,
): Promise<number> {
  let queued = 0;
  for (const p of await su
    .model('marketing.social.post')
    .browse(posts as never)
    .load({ accounts: true, publications: true, company: true })) {
    const when =
      at ?? (p.scheduledAt === null ? new Date() : new Date(p.scheduledAt as unknown as string));
    const there = new Set([...p.publications].map((x) => x.account.id as number));
    const fresh = [...p.accounts].filter((a) => !there.has(a.id as number));
    if (fresh.length === 0) continue;
    const made = await su.model('marketing.social.publication').create(
      fresh.map((a) => ({
        post: p.id,
        account: a.id,
        company: p.company.id,
        at: when,
        state: 'pending',
      })) as never,
    );
    await su.flush();
    for (const id of made.ids as unknown as number[])
      await su.enqueue(
        PUBLISH_JOB,
        { publication: id },
        { key: `${PUBLISH_JOB}:${id}`, runAt: when },
      );
    queued += made.length;
  }
  return queued;
}

/** Failed or unknown publications asked again, now. */
export async function retryPublications(su: Env, ids: readonly number[]): Promise<number> {
  const again = await su.model('marketing.social.publication').search({
    where: { id: { in: ids }, state: { in: ['failed', 'unknown'] } } as never,
  });
  if (again.length === 0) return 0;
  await again.write({ state: 'pending', error: null, at: new Date() } as never);
  await su.flush();
  const now = Date.now();
  for (const id of again.ids as unknown as number[])
    await su.enqueue(PUBLISH_JOB, { publication: id }, { key: `${PUBLISH_JOB}:${id}:r${now}` });
  return again.length;
}

/** Publications left *being sent* too long: the server stopped while asking — unknown, for a person to look at. */
export async function markUnknown(su: Env, now: Date = new Date()): Promise<number> {
  const stuck = await su.sql<{ id: number }>`
    SELECT id FROM marketing_social_publication
     WHERE state = 'sending' AND updated_at < ${new Date(now.getTime() - UNKNOWN_AFTER_MS)}`;
  if (stuck.length === 0) return 0;
  await su
    .model('marketing.social.publication')
    .browse(stuck.map((r) => Number(r.id)) as never)
    .write({
      state: 'unknown',
      error: 'The server stopped while asking the network: look at the account before retrying.',
    } as never);
  await su.flush();
  return stuck.length;
}

/** What one publication needs to be asked for, read in the job's transaction. */
export interface Asking {
  readonly publication: number;
  readonly network: string;
  readonly target: string;
  readonly secretEnv: string | null;
  readonly text: string;
  readonly link: string | null;
  readonly image: { readonly key: string; readonly name: string; readonly mime: string } | null;
}

/**
 * The job's first half, in its transaction: the publication taken under a lock if it is still waiting, marked
 * being sent; a scheduled post becomes sent with its first publication. Null when there is nothing to ask.
 */
export async function takePublication(su: Env, id: number): Promise<Asking | null> {
  const [row] = await su.sql<{ state: string }>`
    SELECT state FROM marketing_social_publication WHERE id = ${id} FOR UPDATE SKIP LOCKED`;
  if (row === undefined || row.state !== 'pending') return null;
  const [p] = await su
    .model('marketing.social.publication')
    .browse([id] as never)
    .load({ post: { image: true }, account: true });
  if (p === undefined) return null;
  await su
    .model('marketing.social.publication')
    .browse([id] as never)
    .write({ state: 'sending' } as never);
  if (p.post.state === 'scheduled')
    await su
      .model('marketing.social.post')
      .browse([p.post.id] as never)
      .publish();
  await su.flush();
  const image =
    p.post.image === null
      ? null
      : ((
          await su.sql<{ key: string; name: string; mime: string }>`
            SELECT key, name, mime FROM storage_attachment WHERE id = ${p.post.image.id as number}`
        )[0] ?? null);
  return {
    publication: id,
    network: p.account.network,
    target: p.account.target,
    secretEnv: p.account.secretEnv ?? null,
    text: p.post.text,
    link: p.post.link ?? null,
    image,
  };
}

async function bytesOf(storage: Storage, key: string): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of await storage.read(key)) chunks.push(Buffer.from(chunk as Buffer));
  return new Uint8Array(Buffer.concat(chunks));
}

/** The job's second half, after the first committed: the network asked once, its answer to be written. */
export async function ask(
  asking: Asking,
  storage: (() => Storage) | undefined,
): Promise<{
  state: 'posted' | 'failed';
  externalId?: string;
  url?: string | null;
  error?: string;
}> {
  const adapter = socialAdapter(asking.network);
  if (adapter === undefined)
    return { state: 'failed', error: `No adapter for ${asking.network} on this server yet.` };
  try {
    const image =
      asking.image === null
        ? null
        : storage === undefined
          ? (() => {
              throw new Error('File storage is not configured: the picture cannot be read.');
            })()
          : {
              name: asking.image.name,
              mime: asking.image.mime,
              bytes: await bytesOf(storage(), asking.image.key),
            };
    const published = await adapter.publish({
      target: asking.target,
      secret: asking.secretEnv === null ? undefined : process.env[asking.secretEnv],
      text: asking.text,
      link: asking.link,
      image,
    });
    return { state: 'posted', externalId: published.id, url: published.url };
  } catch (error) {
    return {
      state: 'failed',
      error: (error instanceof Error ? error.message : String(error)).slice(0, 500),
    };
  }
}

/** The answer written: posted with its id and address, or failed with the reason. */
export async function recordAnswer(
  su: Env,
  id: number,
  answer: Awaited<ReturnType<typeof ask>>,
): Promise<void> {
  await su
    .model('marketing.social.publication')
    .browse([id] as never)
    .write(
      (answer.state === 'posted'
        ? {
            state: 'posted',
            externalId: answer.externalId ?? null,
            url: answer.url ?? null,
            postedAt: new Date(),
            error: null,
          }
        : { state: 'failed', error: answer.error ?? 'Refused.' }) as never,
    );
  await su.flush();
}

/** The figures of a post's publications, read from their networks when they give them. */
export async function refreshFigures(su: Env, post: number): Promise<number> {
  const posted = await (
    await su.model('marketing.social.publication').search({
      where: { post, state: 'posted' } as never,
    })
  ).load({ account: true });
  let read = 0;
  for (const p of posted) {
    const adapter = socialAdapter(p.account.network);
    if (adapter?.figures === undefined || p.externalId === null) continue;
    const f = await adapter.figures({
      target: p.account.target,
      secret: p.account.secretEnv === null ? undefined : process.env[p.account.secretEnv],
      id: p.externalId,
    });
    await su
      .model('marketing.social.publication')
      .browse([p.id])
      .write({
        likes: f.likes,
        comments: f.comments,
        shares: f.shares,
        figuresAt: new Date(),
      } as never);
    read += 1;
  }
  await su.flush();
  return read;
}
