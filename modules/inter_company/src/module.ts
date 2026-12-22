/**
 * The data layer of Inter-company (RFC 0043 §2). Each company says which **contacts stand for it** in the other
 * companies' books (`knownAs`, once for the group: Consolidation reads the same list). A document whose partner is
 * such a contact is inter-company. A **rule** of a company says what its documents make in a sister company — a
 * purchase order its sales order, a sales order its purchase order —, as which user of the sister company, and at
 * which price. A **link** records what was made from what, once per source document; written by the server alone.
 */
import { accountingShutro } from '@kosh/accounting';
import { purchaseShutro } from '@kosh/purchase';
import { salesShutro } from '@kosh/sales';
import { type Env as AnyEnv, orm } from '@kosh/server/orm';
import { check, compute, defineModel, defineModule, extendModel, f } from './.kosh/bindings.js';
import { PAIR_STATES, pairsOf } from './pairs.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;

export const RULE_KINDS = {
  purchase_to_sale: 'A purchase order makes the sales order',
  sale_to_purchase: 'A sales order makes the purchase order',
  invoice_to_bill: 'A customer invoice makes the vendor bill',
} as const;
export type RuleKind = keyof typeof RULE_KINDS;

export const PRICINGS = {
  source: 'The sender’s price',
  pricelist: 'The receiving company’s prices',
  cost_plus: 'Cost plus a margin',
} as const;

export const LINK_STATES = { made: 'Made', failed: 'Failed', cancelled: 'Cancelled' } as const;

export const CompanyInterCompany = extendModel('res.company', {
  fields: {
    knownAs: f.many2many('res.partner', {
      relation: 'inter_company_known_as',
      label: 'Known as',
      help: 'The contacts that stand for this company in the other companies’ books: their orders and invoices with these contacts are inter-company.',
    }),
  },
});

export const InterCompanyRule = defineModel('inter_company.rule', {
  label: 'Inter-company rule',
  recName: 'name',
  order: ['name asc', 'id asc'],
  archivable: true,
  companyScoped: { required: true },
  access: { 'inter_company.manager': [...ALL, 'export'] },
  fields: {
    name: f.char({ required: true, label: 'Rule' }),
    targetCompany: f.many2one('res.company', {
      required: true,
      ondelete: 'restrict',
      label: 'Sister company',
      help: 'The company whose document this one makes.',
    }),
    kind: f.selection(RULE_KINDS, {
      required: true,
      label: 'What makes what',
      help: 'Which confirmed document of this company makes which document in the sister company.',
    }),
    user: f.many2one('res.users', {
      required: true,
      ondelete: 'restrict',
      label: 'Made as',
      help: 'A user of the sister company the document is made as: its record rules, prices and approvals apply as they would to that person. Not an Administrator.',
    }),
    confirm: f.boolean({
      default: false,
      label: 'Confirm what it makes',
      help: 'Off: the document is a draft for the sister company to check and confirm. On: confirmed — a bill posted — as the user above when the sister company’s own checks allow it.',
    }),
    pricing: f.selection(PRICINGS, {
      required: true,
      default: 'source',
      label: 'Price',
      help: 'The sender’s price on each line, typed in on the made document (the user above may type prices), or the receiving company’s own prices. A bill always takes the invoice’s prices: it owes what was invoiced.',
    }),
    markup: f.decimal({
      scale: 2,
      default: '0',
      label: 'Margin on cost (%)',
      help: 'With *Cost plus a margin*: each product’s cost raised by this share — the transfer price agreed in the group.',
    }),
    note: f.text({ label: 'Notes' }),
  },
  constraints: {
    otherCompany: {
      ...check('inter_company.rule', ['company', 'targetCompany'], async (rules) =>
        [...rules].filter((r) => r.company.id === r.targetCompany.id).map((r) => r.id),
      ),
      message: 'A rule makes documents in another company, not in its own.',
    },
  },
  sqlConstraints: {
    markup: { check: orm.sql`markup >= 0`, message: 'A margin on cost is not negative.' },
    onePerKind: {
      unique: ['company', 'targetCompany', 'kind'],
      message: 'There is already a rule for this company and kind.',
    },
  },
});

/** Both sides of each link as they stand now, read in one query. */
const pairOf = compute(
  'inter_company.link',
  ['pair', 'sourceState', 'sourceAmount', 'targetState', 'targetAmount'],
  ['state', 'targetId'],
  async (links) => {
    const env = (links as unknown as { env: AnyEnv }).env;
    const byId = new Map(
      (await pairsOf(env, { ids: [...links.ids] as number[] })).map((p) => [p.id, p]),
    );
    for (const l of links) {
      const p = byId.get(l.id as number);
      // Empty when the other side is not there: the generated types know these fields as always set.
      const set = l as unknown as Record<string, unknown>;
      set['pair'] = p?.pair ?? 'none';
      set['sourceState'] = p?.sourceState ?? null;
      set['sourceAmount'] = p?.sourceAmount == null ? null : orm.toDecimal(p.sourceAmount);
      set['targetState'] = p?.targetState ?? null;
      set['targetAmount'] = p?.targetAmount == null ? null : orm.toDecimal(p.targetAmount);
    }
  },
);

export const InterCompanyLink = defineModel('inter_company.link', {
  label: 'Inter-company document',
  recName: 'name',
  order: ['id desc'],
  access: { 'inter_company.manager': ['read', 'export'] },
  fields: {
    name: f.char({ required: true, label: 'Documents' }),
    rule: f.many2one('inter_company.rule', { ondelete: 'set null', label: 'Rule' }),
    sourceModel: f.char({ required: true, label: 'Source model' }),
    sourceId: f.integer({ required: true, label: 'Source id' }),
    sourceName: f.char({ label: 'Made from' }),
    sourceCompany: f.many2one('res.company', {
      required: true,
      ondelete: 'cascade',
      label: 'From company',
    }),
    targetModel: f.char({ label: 'Made model' }),
    targetId: f.integer({ label: 'Made id' }),
    targetName: f.char({ label: 'Made' }),
    targetCompany: f.many2one('res.company', {
      required: true,
      ondelete: 'cascade',
      label: 'In company',
    }),
    state: f.selection(LINK_STATES, {
      required: true,
      default: 'made',
      label: 'Status',
      help: 'Made: the sister company’s document exists. Failed: it could not be made, for the reason given. Cancelled: the source was cancelled and the draft it made with it.',
    }),
    message: f.text({ label: 'What happened' }),
    pair: f.selection(PAIR_STATES, {
      label: 'The two sides',
      help: 'Agree: both documents are for the same untaxed amount. Amounts differ: one side was changed after it was made. Not confirmed on the other side: the made document is still a draft. Cancelled or deleted on the other side: the made document is gone while the source stands.',
      ...pairOf,
    }),
    sourceState: f.char({ label: 'Source status', ...pairOf }),
    sourceAmount: f.decimal({
      scale: 2,
      label: 'Source untaxed',
      help: 'The source document’s untaxed amount now; taxes are each company’s own.',
      ...pairOf,
    }),
    targetState: f.char({ label: 'Made status', ...pairOf }),
    targetAmount: f.decimal({
      scale: 2,
      label: 'Made untaxed',
      help: 'The made document’s untaxed amount now, in the sister company.',
      ...pairOf,
    }),
  },
  sqlConstraints: {
    oncePerSource: {
      unique: ['sourceModel', 'sourceId'],
      message: 'This document already made its sister document.',
    },
  },
});

export const interCompanyShutro = defineModule({
  name: 'inter_company',
  version: '0.1.0',
  depends: [salesShutro, purchaseShutro, accountingShutro],
  groups: [
    orm.defineGroup({
      code: 'inter_company.manager',
      label: 'Inter-company manager',
      implies: ['sales.user', 'purchase.user'],
    }),
  ],
  models: [InterCompanyRule, InterCompanyLink],
  extensions: [CompanyInterCompany],
});
