/**
 * The data layer of the Live chat ↔ Pipeline bridge (RFC 0034 §2.6): a conversation that ended may become
 * a deal — by the channel's routing rules, or when an operator says so — with what was said.
 */
import { crmShutro, intakeTeam } from '@kosh/crm';
import { livechatShutro, type Routed } from '@kosh/livechat';
import { type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { defineModule, type Env, extendModel, type Records } from './.kosh/bindings.js';

const TARGET = 'crm.deal';

/**
 * The contact an email address is of — the company's or shared, active, the address in any case —, if there is
 * exactly that one (the server reads as the superuser here, so the company is filtered by hand).
 */
async function contactOf(su: Env, company: number, email: string | null): Promise<number | null> {
  const wanted = email?.trim().toLowerCase() ?? '';
  if (wanted === '') return null;
  const found = await su.sql<{ id: number }>`
    SELECT id FROM res_partner
     WHERE active AND (company_id IS NULL OR company_id = ${company})
       AND lower(trim(email)) = ${wanted}
     LIMIT 2`;
  return found.length === 1 ? Number(found[0]?.id) : null;
}

export const ChatDeals = extendModel('livechat.channel', {
  overrides: {
    routeTargets: async function (this: unknown, next: () => Promise<string[]>): Promise<string[]> {
      return [...(await next()), TARGET];
    },
  },
});

export const ChatDeal = extendModel('livechat.session', {
  overrides: {
    makeRecord: async function (
      this: unknown,
      next: (target: string, about: Routed) => Promise<{ id: number; name: string } | null>,
      target: string,
      about: Routed,
    ): Promise<{ id: number; name: string } | null> {
      if (target !== TARGET) return next(target, about);
      const su = (this as Records<'livechat.session'>).env as unknown as Env;
      // From the website, in the first stage, for no salesperson yet: every Pipeline user sees it.
      const [stage] = (
        await su.model('crm.stage').search({ order: ['sequence asc', 'id asc'], limit: 1 })
      ).ids;
      const partner = await contactOf(su, about.company, about.visitorEmail);
      // To the team that takes new enquiries, when there is one: its rule gives the deal to a member.
      const team = await intakeTeam(su as never);
      const made = await su.model('crm.deal').create([
        {
          company: about.company,
          name: about.subject === '' ? 'Chat enquiry' : about.subject,
          description: about.transcript,
          contactName: about.visitorName,
          email: about.visitorEmail,
          partner,
          source: 'website',
          salesperson: null,
          ...(team === null ? {} : { team }),
          ...(stage === undefined ? {} : { stage }),
        } as never,
      ]);
      await su.flush();
      const [deal] = await made.load(['name']);
      return deal === undefined ? null : { id: deal.id as number, name: deal.name };
    },
  },
});

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [livechatShutro, crmShutro];
const MODELS = [] as const;
const EXTENSIONS = [ChatDeals, ChatDeal] as const;

export const livechatCrmShutro: Module<typeof MODELS, readonly ModuleBase[], typeof EXTENSIONS> =
  defineModule({
    name: 'livechat_crm',
    version: '0.1.0',
    depends: DEPENDS,
    groups: [
      orm.defineGroup({
        code: 'livechat_crm.user',
        label: 'Chats to deals',
        implies: ['livechat.user'],
      }),
    ],
    models: MODELS,
    extensions: EXTENSIONS,
  });
