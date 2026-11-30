/**
 * Settings' demo data, so its pages are not empty: a role made on screen (a receptionist who reads contacts and
 * changes only those they made), a special permission given to one person until a date, a colleague invited
 * and not yet joined, an app registered to sign in with OAuth, and a numbering of the company's own.
 *
 * Done as the system, through the same Shutro administration the Settings pages use.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from '@kosh/server/orm';

const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['base.user'] } as const;
const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['base.user'] } as const;

type Model = { create(rows: readonly unknown[]): Promise<{ readonly ids: readonly number[] }> };
const model = (env: Env, name: string) => env.model(name as never) as unknown as Model;
const digest = (text: string) => createHash('sha256').update(text).digest('hex');

export async function settingsDemo(ctx: DemoContext): Promise<string> {
  const rahim = await ctx.as(RAHIM, async (raw) => (raw as Env).userId as unknown as number);
  const done: string[] = [];
  await ctx.as(DINA, async (raw) => {
    const dina = (raw as Env).userId as unknown as number;
    await (raw as Env).asSuperuser({ reason: 'demo: settings made on screen' }, async (env) => {
      const admin = env.securityAdmin;
      // A role of the company's own, beside the apps' roles.
      await admin.saveRole({
        code: 'company.receptionist',
        label: 'Receptionist',
        implies: ['base.user'],
      });
      await admin.setAccess('company.receptionist', 'res.partner', ['read', 'write', 'create']);
      await admin.saveRule({
        name: 'company.receptionist_own_contacts',
        role: 'company.receptionist',
        model: 'res.partner',
        perms: ['write'],
        domain: { createdBy: { $env: 'uid' } },
      });
      // A permission an installed app declares (reconciling the bank, approving payroll, sending campaigns).
      const permission = (
        [
          ['accounting', 'account.reconcile'],
          ['payroll', 'payroll.approve'],
          ['marketing', 'marketing.send'],
        ] as const
      ).find(([app]) => ctx.modules.some((m) => m.name === app))?.[1];
      if (permission !== undefined) {
        await admin.grantPermission('company.receptionist', permission);
        // One person may do it on their own, until the month's close.
        await model(env, 'auth.user_grant').create([
          {
            user: rahim,
            company: ctx.company,
            grant: permission,
            expiresAt: new Date(`${ctx.date(14)}T18:00:00Z`),
            reason: 'Covers for the accounts manager while she is on leave.',
          },
        ]);
      }
      done.push('a role of your own');
      // A colleague invited by email who has not chosen a password yet.
      const [invited] = (
        await model(env, 'res.users').create([
          {
            login: 'farzana@padma.example',
            name: 'Farzana Akter',
            email: 'farzana@padma.example',
            company: ctx.company,
            companies: { set: [ctx.company] },
          },
        ])
      ).ids;
      await model(env, 'settings.invitation').create([
        {
          user: invited,
          tokenHash: digest(randomBytes(32).toString('base64url')),
          expiresAt: new Date(Date.now() + 6 * 86_400_000),
          invitedBy: dina,
        },
      ]);
      done.push('an invitation waiting');
      // The field team's phone app, signing in with OAuth (a public app: PKCE, no secret).
      await model(env, 'oauth.app').create([
        {
          name: 'Field sales (phone app)',
          clientId: 'padma-field-sales',
          confidential: false,
          redirectUris: 'com.padma.fieldsales:/oauth/callback',
          scopes: 'contacts:read sales:read sales:write',
          homepage: 'https://padma.example/apps',
          owner: dina,
        },
      ]);
      done.push('an OAuth app');
      // Repair orders numbered the company's way.
      if (ctx.modules.some((m) => m.name === 'repair')) {
        await env.sequenceAdmin.setFormat('repair.order', {
          prefix: 'SRV-{year}-',
          padding: 4,
          reset: 'yearly',
        } as never);
        done.push('a numbering of your own');
      }
      await env.flush();
    });
  });
  return `Settings: ${done.join(', ')}`;
}
