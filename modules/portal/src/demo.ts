/**
 * The portal's demo data: Acme Trading's buyer has portal access — invited, the invitation used, so `acme` signs
 * in to the portal with the demo password —; with the invoice portal, Acme's invoice was announced to them; with
 * the quotation portal, they accepted a quotation there and signed it.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from '@kosh/server/orm';

const ACME = {
  login: 'acme',
  name: 'Kamrul Hasan (Acme Trading)',
  groups: ['portal.user'],
} as const;
const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['base.user'] } as const;

type Model = {
  search(q: unknown): Promise<{ readonly ids: readonly number[] }>;
  create(rows: readonly unknown[]): Promise<{ readonly ids: readonly number[] }>;
  browse(ids: readonly number[]): { write(values: unknown): Promise<unknown> };
};
const model = (env: Env, name: string) => env.model(name as never) as unknown as Model;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
/** A signature as the portal's pad draws it: a small PNG. */
const SIGNATURE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

export async function portalDemo(ctx: DemoContext): Promise<string> {
  const dina = await ctx.as(DINA, async (raw) => (raw as Env).userId as unknown as number);
  const buyer = await ctx.as(ACME, async (raw) => (raw as Env).userId as unknown as number);
  const done: string[] = [];
  await ctx.as(DINA, (raw) =>
    (raw as Env).asSuperuser({ reason: 'demo: portal access for a customer' }, async (env) => {
      const [partner] = (
        await model(env, 'res.partner').search({ where: { name: 'Acme Trading' }, limit: 1 })
      ).ids;
      if (partner === undefined) return;
      await model(env, 'res.users')
        .browse([buyer])
        .write({ portalPartner: partner, email: 'kamrul@acme.example' });
      // Invited by Dina a week ago; the link was used to choose a password.
      await model(env, 'portal.invitation').create([
        {
          user: buyer,
          tokenHash: digest(randomBytes(32).toString('base64url')),
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
          usedAt: new Date(Date.now() - 6 * 86_400_000),
          invitedBy: dina,
        },
      ]);
      done.push('portal access for Acme Trading');
      const installed = (name: string) => ctx.modules.some((m) => m.name === name);
      if (installed('account_portal')) {
        const [invoice] = (
          await model(env, 'account.move').search({
            where: { partner, kind: 'out_invoice', state: 'posted' },
            limit: 1,
          })
        ).ids;
        if (invoice !== undefined) {
          await model(env, 'portal.announcement').create([
            { resModel: 'account.move', resId: invoice, document: 'invoices', recipients: 1 },
          ]);
          done.push('an invoice announced');
        }
      }
      if (installed('sale_portal')) {
        const [quotation] = (
          await model(env, 'sale.order').search({ where: { partner }, limit: 1, order: ['id'] })
        ).ids;
        if (quotation !== undefined) {
          await model(env, 'portal.signature').create([
            {
              resModel: 'sale.order',
              resId: quotation,
              action: 'accept',
              user: buyer,
              signedName: 'Kamrul Hasan',
              image: SIGNATURE,
              documentHash: digest(`sale.order:${quotation}`),
              ip: '103.4.145.10',
            },
          ]);
          done.push('a quotation signed');
        }
      }
      await env.flush();
    }),
  );
  return `Portal: ${done.join(', ') || 'no customer to invite'}`;
}
