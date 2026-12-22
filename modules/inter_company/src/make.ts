/**
 * Making the sister company's document (RFC 0043 §2.2–2.3), once per source document:
 *
 * 1. As the system, the source is read and its sister found: the company whose *Known as* holds the source's partner,
 *    a rule of the source's company for that company and kind, and the contact that stands for the source's company in
 *    the sister's books. A document made by this module never makes another (no ping-pong between two companies).
 * 2. As the **rule's user in the sister company** — its record rules, prices, approvals and credit control applying as
 *    they would to that person —, the document is made, a draft unless the rule confirms it; the link is written in
 *    the same transaction, its unique key keeping it once whatever happens to the outbox event.
 * 3. A note on both documents says what was made from what; what could not be made is kept on a failed link with
 *    the reason, noted on the source, never forced.
 *
 * A source cancelled cancels the draft it made; a sister document already confirmed is left as it is, with a note.
 */
import { groupsOf } from '@kosh/permissions';
import type { ModuleContext } from '@kosh/server';
import type { Env as AnyEnv } from '@kosh/server/orm';
import type { RuleKind } from './module.js';

type Row = Record<string, unknown>;
interface Generic {
  search(q: { where?: unknown; limit?: number; order?: unknown }): Promise<GenericSet>;
  browse(ids: readonly number[]): GenericSet;
  create(values: readonly Row[]): Promise<{ readonly ids: readonly number[] }>;
}
interface GenericSet {
  readonly ids: readonly number[];
  readonly length: number;
  load(fields: readonly string[]): Promise<{ read(fields: readonly string[]): Row[] }>;
  write(values: Row): Promise<void>;
}
const ref = (env: AnyEnv, model: string): Generic =>
  env.model(model as never) as unknown as Generic;
async function rows(
  env: AnyEnv,
  model: string,
  where: unknown,
  fields: readonly string[],
  options: { limit?: number; order?: unknown } = {},
): Promise<Row[]> {
  const found = await ref(env, model).search({ where, ...options });
  if (found.length === 0) return [];
  return (await found.load(fields)).read(['id', ...fields]);
}
const idOf = (value: unknown): number | null =>
  typeof value === 'number'
    ? value
    : typeof value === 'object' && value !== null && 'id' in value
      ? Number((value as { id: unknown }).id)
      : null;
/** The ids a to-many field of one record holds (relations are loaded by `{ field: true }`). */
async function relIds(env: AnyEnv, model: string, id: number, field: string): Promise<number[]> {
  const set = env.model(model as never).browse([id] as never) as unknown as {
    load(spec: Record<string, true>): Promise<Iterable<Record<string, { ids: readonly number[] }>>>;
  };
  const [record] = [...(await set.load({ [field]: true }))];
  return [...(record?.[field]?.ids ?? [])];
}
const escapeHtml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );

export type SourceModel = 'purchase.order' | 'sale.order';

/** What each source makes, and the transition that confirms what it made. */
const SOURCES: Readonly<
  Record<
    SourceModel,
    { readonly kind: RuleKind; readonly target: SourceModel; readonly what: string }
  >
> = {
  'purchase.order': { kind: 'purchase_to_sale', target: 'sale.order', what: 'sales order' },
  'sale.order': { kind: 'sale_to_purchase', target: 'purchase.order', what: 'purchase order' },
};

export interface MakeOutcome {
  readonly state: 'made' | 'failed' | 'skipped';
  readonly message?: string;
  readonly target?: { readonly model: string; readonly id: number; readonly name: string };
}

interface Plan {
  readonly source: { readonly id: number; readonly name: string; readonly company: number };
  readonly companyName: string;
  readonly target: number;
  readonly targetName: string;
  readonly rule: {
    readonly id: number;
    readonly user: number;
    readonly confirm: boolean;
    readonly pricing: string;
  };
  readonly groups: string[];
  readonly partner: number | null;
  readonly currency: number | null;
  readonly lines: readonly {
    readonly product: number | null;
    readonly name: string;
    readonly quantity: string;
    readonly uom: number | null;
    readonly price: string;
  }[];
}

/** A note from the system on a document. */
async function note(su: AnyEnv, model: string, id: number, text: string): Promise<void> {
  await ref(su, 'mail.message').create([
    { resModel: model, resId: id, kind: 'system', text, body: escapeHtml(text) },
  ]);
}

/** The price a source line was agreed at, discount taken off, to two places. */
function agreedPrice(line: Row): string {
  const price = Number(line['priceUnit'] ?? 0);
  const discount = Number(line['discount'] ?? 0);
  return (price * (1 - (Number.isFinite(discount) ? discount : 0) / 100)).toFixed(2);
}

/** Reads the source and finds its sister, as the system; null when it is not inter-company or was served. */
async function planFor(
  su: AnyEnv,
  model: SourceModel,
  id: number,
): Promise<
  Plan | { readonly failed: string; readonly target: number; readonly rule: number } | null
> {
  const spec = SOURCES[model];
  // Made by this module: it makes nothing in return.
  if (
    (await rows(su, 'inter_company.link', { targetModel: model, targetId: id }, ['id'])).length > 0
  )
    return null;
  if (
    (await rows(su, 'inter_company.link', { sourceModel: model, sourceId: id }, ['id'])).length > 0
  )
    return null;
  const [source] = await rows(su, model, { id }, ['name', 'company', 'partner', 'currency']);
  const company = idOf(source?.['company']);
  const partner = idOf(source?.['partner']);
  if (source === undefined || company === null || partner === null) return null;
  const [sister] = await rows(
    su,
    'res.company',
    { id: { ne: company }, knownAs: { any: { id: partner } } },
    ['name'],
    { limit: 1, order: ['id asc'] },
  );
  if (sister === undefined) return null;
  const target = sister['id'] as number;
  const [rule] = await rows(
    su,
    'inter_company.rule',
    { company, targetCompany: target, kind: spec.kind, active: true },
    ['user', 'confirm', 'pricing'],
    { limit: 1 },
  );
  if (rule === undefined) return null;
  const [own] = await rows(su, 'res.company', { id: company }, ['name']);
  const companyName = String(own?.['name'] ?? '');
  const known = await relIds(su, 'res.company', company, 'knownAs');
  const counterpart =
    known.length === 0
      ? []
      : await rows(
          su,
          'res.partner',
          { id: { in: known }, or: [{ company: null }, { company: target }] },
          ['name'],
          { limit: 1, order: ['id asc'] },
        );
  if (counterpart.length === 0)
    return {
      failed: `${companyName} has no contact known in ${String(sister['name'])}’s books: add it under Inter-company › Companies.`,
      target,
      rule: rule['id'] as number,
    };
  const user = idOf(rule['user']) as number;
  const lines = await rows(
    su,
    `${model}.line`,
    { order: id },
    model === 'sale.order'
      ? ['product', 'name', 'quantity', 'uom', 'priceUnit', 'discount']
      : ['product', 'name', 'quantity', 'uom', 'priceUnit'],
    { order: ['id asc'] },
  );
  return {
    source: { id, name: String(source['name']), company },
    companyName,
    target,
    targetName: String(sister['name']),
    rule: {
      id: rule['id'] as number,
      user,
      confirm: rule['confirm'] === true,
      pricing: String(rule['pricing']),
    },
    groups: await groupsOf(su as never, user, target),
    partner: counterpart[0]?.['id'] as number,
    currency: idOf(source['currency']),
    lines: lines.map((l) => ({
      product: idOf(l['product']),
      name: String(l['name'] ?? ''),
      quantity: String(l['quantity'] ?? '0'),
      uom: idOf(l['uom']),
      price: agreedPrice(l),
    })),
  };
}

/** The taxes of a product that belong to the company (the sister's own, never copied from the source). */
async function taxesOf(
  env: AnyEnv,
  product: number | null,
  field: 'taxes' | 'purchaseTaxes',
  company: number,
): Promise<number[]> {
  if (product === null) return [];
  const all = await relIds(env, 'product.product', product, field);
  if (all.length === 0) return [];
  return (await rows(env, 'account.tax', { id: { in: all }, company }, ['id'])).map(
    (t) => t['id'] as number,
  );
}

/** Makes the sister document as the rule's user; the link in the same transaction. */
async function makeAsUser(
  asUser: AnyEnv,
  model: SourceModel,
  plan: Plan,
): Promise<{ id: number; name: string; confirmed: string | null }> {
  const spec = SOURCES[model];
  const sale = spec.target === 'sale.order';
  const lines = [];
  for (const l of plan.lines) {
    const taxes = await taxesOf(asUser, l.product, sale ? 'taxes' : 'purchaseTaxes', plan.target);
    lines.push({
      ...(l.product === null ? {} : { product: l.product }),
      name: l.name,
      quantity: l.quantity,
      ...(l.uom === null ? {} : { uom: l.uom }),
      ...(plan.rule.pricing === 'source' ? { priceUnit: l.price } : {}),
      taxes: { set: taxes },
    });
  }
  const created = await ref(asUser, spec.target).create([
    {
      partner: plan.partner,
      company: plan.target,
      ...(plan.currency === null ? {} : { currency: plan.currency }),
      ...(sale ? { clientReference: plan.source.name } : { partnerReference: plan.source.name }),
      lines: { create: lines },
    },
  ]);
  const id = created.ids[0] as number;
  let confirmed: string | null = null;
  if (plan.rule.confirm) {
    // The sister company's own checks decide: an approval or a credit limit leaves the document waiting, said.
    const made = asUser.model(spec.target as never).browse([id] as never) as unknown as {
      confirm(): Promise<void>;
      submit(): Promise<void>;
    };
    try {
      await asUser.transaction(async () => {
        if (!sale) await made.submit();
        await made.confirm();
      });
    } catch (error) {
      confirmed = error instanceof Error ? error.message : String(error);
    }
  }
  const [read] = await rows(asUser, spec.target, { id }, ['name']);
  const name = String(read?.['name'] ?? id);
  await asUser.asSuperuser({ reason: 'inter-company link' }, async (su) => {
    await ref(su as AnyEnv, 'inter_company.link').create([
      {
        name: `${plan.source.name} → ${name}`,
        rule: plan.rule.id,
        sourceModel: model,
        sourceId: plan.source.id,
        sourceName: plan.source.name,
        sourceCompany: plan.source.company,
        targetModel: spec.target,
        targetId: id,
        targetName: name,
        targetCompany: plan.target,
        state: 'made',
      },
    ]);
  });
  return { id, name, confirmed };
}

/**
 * Serves one confirmed source document: makes its sister document once, or records why it could not. `env` is the
 * subscriber's (the source's confirmer); the making runs in its own unit of work as the rule's user.
 */
export async function makeSister(
  context: Pick<ModuleContext, 'shutro'>,
  env: AnyEnv,
  model: SourceModel,
  id: number,
): Promise<MakeOutcome> {
  const spec = SOURCES[model];
  const plan = await env.asSuperuser({ reason: 'inter-company: the sister of a document' }, (raw) =>
    planFor((raw as AnyEnv).withFlags({ checkCompany: false }) as AnyEnv, model, id),
  );
  if (plan === null) return { state: 'skipped' };
  const fail = async (message: string, target: number, rule: number): Promise<MakeOutcome> => {
    await env.asSuperuser({ reason: 'inter-company: could not make' }, async (raw) => {
      const su = (raw as AnyEnv).withFlags({ checkCompany: false }) as AnyEnv;
      const [source] = await rows(su, model, { id }, ['name', 'company']);
      const name = String(source?.['name'] ?? id);
      await ref(su, 'inter_company.link').create([
        {
          name: `${name} → (not made)`,
          rule,
          sourceModel: model,
          sourceId: id,
          sourceName: name,
          sourceCompany: idOf(source?.['company']),
          targetCompany: target,
          state: 'failed',
          message,
        },
      ]);
      await note(su, model, id, `The sister company’s ${spec.what} could not be made: ${message}`);
    });
    return { state: 'failed', message };
  };
  if ('failed' in plan) return fail(plan.failed, plan.target, plan.rule);
  let made: { id: number; name: string; confirmed: string | null };
  try {
    made = await context.shutro.run(
      {
        user: plan.rule.user,
        company: plan.target,
        companies: [plan.target],
        groups: plan.groups,
        reason: `inter-company: ${plan.source.name}`,
      } as never,
      (asUser) => makeAsUser(asUser as unknown as AnyEnv, model, plan),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Another worker made it first: the link's unique key held. Nothing more to do.
    if (/already made its sister/i.test(message)) return { state: 'skipped' };
    return fail(message, plan.target, plan.rule.id);
  }
  await env.asSuperuser({ reason: 'inter-company: notes' }, async (raw) => {
    const su = (raw as AnyEnv).withFlags({ checkCompany: false }) as AnyEnv;
    await note(su, model, id, `${made.name} made in ${plan.targetName}.`);
    await note(
      su,
      spec.target,
      made.id,
      `Made from ${plan.source.name} of ${plan.companyName}${
        plan.rule.confirm && made.confirmed === null ? ', confirmed' : ''
      }.${made.confirmed === null ? '' : ` Left to confirm: ${made.confirmed}`}`,
    );
  });
  return { state: 'made', target: { model: spec.target, id: made.id, name: made.name } };
}

/**
 * A source cancelled: the draft it made is cancelled too, as the rule's user; a sister document already confirmed
 * is left as it is, with a note for its company.
 */
export async function cancelSister(
  context: Pick<ModuleContext, 'shutro'>,
  env: AnyEnv,
  model: SourceModel,
  id: number,
): Promise<'cancelled' | 'kept' | 'skipped'> {
  const found = await env.asSuperuser(
    { reason: 'inter-company: a cancelled source' },
    async (raw) => {
      const su = (raw as AnyEnv).withFlags({ checkCompany: false }) as AnyEnv;
      const [link] = await rows(
        su,
        'inter_company.link',
        { sourceModel: model, sourceId: id, state: 'made' },
        ['targetModel', 'targetId', 'targetCompany', 'rule', 'sourceName'],
      );
      if (link === undefined) return null;
      const targetModel = String(link['targetModel']);
      const targetId = Number(link['targetId']);
      const [target] = await rows(su, targetModel, { id: targetId }, ['state']);
      const [rule] = await rows(su, 'inter_company.rule', { id: idOf(link['rule']) }, ['user'], {});
      const company = idOf(link['targetCompany']) as number;
      const user = idOf(rule?.['user']);
      return {
        link: link['id'] as number,
        sourceName: String(link['sourceName'] ?? ''),
        targetModel,
        targetId,
        company,
        user,
        state: String(target?.['state'] ?? ''),
        groups: user === null ? [] : await groupsOf(su as never, user, company),
      };
    },
  );
  if (found === null) return 'skipped';
  const draft = ['draft', 'sent'].includes(found.state);
  if (draft && found.user !== null) {
    try {
      await context.shutro.run(
        {
          user: found.user,
          company: found.company,
          companies: [found.company],
          groups: found.groups,
          reason: `inter-company: ${found.sourceName} cancelled`,
        } as never,
        async (asUser) => {
          const target = (asUser as unknown as AnyEnv)
            .model(found.targetModel as never)
            .browse([found.targetId] as never) as unknown as { cancel(): Promise<void> };
          await target.cancel();
        },
      );
    } catch {
      // Could not be cancelled as the rule's user: left with the note below.
      return keep(
        env,
        found,
        `${found.sourceName} was cancelled; cancel this draft if it is not needed.`,
      );
    }
    await env.asSuperuser({ reason: 'inter-company: cancelled' }, async (raw) => {
      const su = (raw as AnyEnv).withFlags({ checkCompany: false }) as AnyEnv;
      await ref(su, 'inter_company.link')
        .browse([found.link])
        .write({ state: 'cancelled', message: `${found.sourceName} was cancelled.` });
      await note(su, found.targetModel, found.targetId, `Cancelled with ${found.sourceName}.`);
    });
    return 'cancelled';
  }
  return keep(
    env,
    found,
    `${found.sourceName} was cancelled after this was confirmed: check whether it is still to be delivered.`,
  );
}

async function keep(
  env: AnyEnv,
  found: { readonly targetModel: string; readonly targetId: number },
  text: string,
): Promise<'kept'> {
  await env.asSuperuser({ reason: 'inter-company: kept' }, async (raw) => {
    const su = (raw as AnyEnv).withFlags({ checkCompany: false }) as AnyEnv;
    await note(su, found.targetModel, found.targetId, text);
  });
  return 'kept';
}
