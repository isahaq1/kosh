/**
 * Documents' demo data (RFC 0008 §5.8): the company's folders — Contracts and Suppliers open to everyone with
 * Documents, HR kept to its members —, two tags, and a request to a supplier for their trade licence.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { idByName } from '@kosh/modules-sdk';
import { storageFromEnv } from '@kosh/storage';
import type { Env } from './.kosh/bindings.js';
import { addVersion, makeShare } from './documents.js';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['documents.manager'] } as const;
const SUMI = { login: 'sumi', name: 'Sumi Begum', groups: ['documents.user'] } as const;

export async function documentsDemo(ctx: DemoContext): Promise<string> {
  const sumi = await ctx.as(SUMI, async (raw) => (raw as Env).userId as unknown as number);
  await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const folders = await env
      .model('documents.folder')
      .create([
        { name: 'Contracts' },
        { name: 'Suppliers' },
        { name: 'HR', restricted: true, members: { set: [env.userId, sumi] } },
      ] as never);
    const tags = await env
      .model('documents.tag')
      .create([{ name: 'Signed' }, { name: 'To review' }]);
    // Documents with their files, when the installation has a file store: a signed contract with a second
    // version, a policy kept to HR, and a week's share link for the contract.
    const store = storageFromEnv();
    if (store !== null) {
      const docs = await env.model('documents.document').create([
        {
          name: 'Supply agreement — Padma Cement',
          folder: folders.ids[0],
          tags: { set: [tags.ids[0]] },
          description: 'Cement at 470 a bag for 2026, delivered to the Gazipur site.',
        },
        {
          name: 'Leave policy 2026',
          folder: folders.ids[2],
          tags: { set: [tags.ids[1]] },
        },
      ] as never);
      const text = (body: string) => new TextEncoder().encode(body);
      const [contract, policy] = docs.ids as readonly number[];
      if (contract !== undefined) {
        await addVersion(env, store, contract, {
          name: 'supply-agreement-v1.txt',
          mime: 'text/plain',
          data: text('Supply agreement between Padma Traders and Padma Cement (draft).'),
        });
        await addVersion(env, store, contract, {
          name: 'supply-agreement-signed.txt',
          mime: 'text/plain',
          data: text('Supply agreement between Padma Traders and Padma Cement — signed 2 March.'),
        });
        await makeShare(env, { document: contract, days: 7 });
      }
      if (policy !== undefined)
        await addVersion(env, store, policy, {
          name: 'leave-policy-2026.txt',
          mime: 'text/plain',
          data: text('Casual 10 days, sick 14 days, earned 1 day for 18 days worked.'),
        });
    }
    const supplier = (await idByName(env as never, 'res.partner', 'Padma Cement')) as
      | number
      | undefined;
    await env.model('documents.request').create([
      {
        name: 'Your trade licence (2026)',
        folder: folders.ids[1] as never,
        partner: (supplier ?? null) as never,
        email: 'accounts@padmacement.example',
        message: 'A scan or a photo is fine.',
      },
    ]);
  });
  return 'Documents: 3 folders (HR for its members), 2 tags, a request to a supplier; with a file store, 2 documents with versions and a share link.';
}
