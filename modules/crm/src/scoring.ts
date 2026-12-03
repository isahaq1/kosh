/**
 * Lead scoring (RFC 0041 item 7, part 1). A **rule** gives points for a fact about a deal — a field, a comparison,
 * a value. The server keeps each open deal's **score** (the sum of the rules it matches, never below 0) and **why**:
 * one line per rule that gave points. The database decides which deals match a rule — one search per rule for any
 * number of deals — so scoring is the same arithmetic for one deal and for ten thousand.
 *
 * A rule can be **previewed on past deals**: how many closed deals it matches, and the share of those that were won
 * against the share of all — whether it tells winners apart.
 */
import type { Env } from './.kosh/bindings.js';

/** What a rule may look at, and how the value is read. */
export const SCORE_FIELDS = {
  source: { label: 'Source', path: 'source', kind: 'text' },
  priority: { label: 'Priority', path: 'priority', kind: 'text' },
  revenue: { label: 'Expected revenue', path: 'expectedRevenue', kind: 'number' },
  probability: { label: 'Probability (%)', path: 'probability', kind: 'number' },
  email: { label: 'Email', path: 'email', kind: 'text' },
  phone: { label: 'Phone', path: 'phone', kind: 'text' },
  company: { label: 'Company (prospect)', path: 'companyName', kind: 'text' },
  partner: { label: 'Customer', path: 'partner', kind: 'link' },
  team: { label: 'Sales team (its name)', path: 'team.name', kind: 'text' },
} as const;
export type ScoreField = keyof typeof SCORE_FIELDS;
export const SCORE_OPERATORS = {
  is: 'is',
  is_not: 'is not',
  contains: 'contains',
  gte: 'is at least',
  lte: 'is at most',
  set: 'is filled in',
  unset: 'is empty',
} as const;
export type ScoreOperator = keyof typeof SCORE_OPERATORS;

/** A rule as scoring reads it. */
export interface ScoreRule {
  readonly field: ScoreField;
  readonly operator: ScoreOperator;
  readonly value: string | null;
}

/**
 * The search condition of a rule, or the reason it has none: a comparison its field cannot make, a missing value,
 * a number that is not one.
 */
export function ruleDomain(
  rule: ScoreRule,
): { domain: Record<string, unknown> } | { problem: string } {
  const spec = SCORE_FIELDS[rule.field];
  const path = spec.path;
  const value = (rule.value ?? '').trim();
  if (rule.operator === 'set')
    return {
      domain:
        spec.kind === 'text'
          ? { and: [{ [path]: { isNull: false } }, { [path]: { ne: '' } }] }
          : { [path]: { isNull: false } },
    };
  if (rule.operator === 'unset')
    return {
      domain:
        spec.kind === 'text'
          ? { or: [{ [path]: { isNull: true } }, { [path]: '' }] }
          : { [path]: { isNull: true } },
    };
  if (spec.kind === 'link') return { problem: `${spec.label} is only “filled in” or “empty”.` };
  if (value === '') return { problem: 'This comparison needs a value.' };
  if (rule.operator === 'gte' || rule.operator === 'lte') {
    if (spec.kind !== 'number')
      return { problem: `${spec.label} is not a number: use “is” or “contains”.` };
    if (!/^-?\d{1,12}(\.\d{1,4})?$/.test(value)) return { problem: `${value} is not a number.` };
    return { domain: { [path]: { [rule.operator]: value } } };
  }
  if (rule.operator === 'contains') {
    if (spec.kind !== 'text')
      return { problem: `${spec.label} is a number: use “is at least” or “is at most”.` };
    return { domain: { [path]: { ilike: `%${value.replace(/[%_\\]/g, '\\$&')}%` } } };
  }
  if (spec.kind === 'number' && !/^-?\d{1,12}(\.\d{1,4})?$/.test(value))
    return { problem: `${value} is not a number.` };
  return { domain: { [path]: rule.operator === 'is' ? value : { ne: value } } };
}

const BATCH = 1000;

/**
 * The scores of these deals — every open deal when `ids` is null — written down again, **as the system**: only where
 * the score or its reasons changed, so that scoring a scored deal writes nothing. Returns how many were written.
 */
export async function scoreDeals(su: Env, ids: readonly number[] | null): Promise<number> {
  const rules = await (
    await su.model('crm.score.rule').search({ order: ['sequence asc', 'id asc'] })
  ).load({});
  let written = 0;
  let after = 0;
  for (;;) {
    const batch = await (
      await su.model('crm.deal').search({
        where: (ids === null
          ? { status: 'open', id: { gt: after } }
          : { id: { in: ids.filter((id) => id > after) } }) as never,
        order: ['id asc'],
        limit: BATCH,
      })
    ).load(['score', 'scoreWhy', 'status']);
    const deals = [...batch];
    if (deals.length === 0) break;
    after = deals[deals.length - 1]?.id as number;
    const open = deals.filter((d) => d.status === 'open').map((d) => d.id as number);
    const points = new Map<number, number>();
    const why = new Map<number, string[]>();
    for (const rule of rules) {
      if (open.length === 0) break;
      const built = ruleDomain(rule as unknown as ScoreRule);
      if ('problem' in built) continue;
      const matched = (
        await su.model('crm.deal').search({
          where: { and: [{ id: { in: open } }, built.domain] } as never,
        })
      ).ids as unknown as readonly number[];
      for (const id of matched) {
        points.set(id, (points.get(id) ?? 0) + rule.points);
        why.set(id, [
          ...(why.get(id) ?? []),
          `${rule.points > 0 ? '+' : '−'}${Math.abs(rule.points)} ${rule.name}`,
        ]);
      }
    }
    for (const d of deals) {
      const id = d.id as number;
      // A closed deal keeps the score it closed with: that is what a preview learns from.
      if (d.status !== 'open') continue;
      const score = Math.max(0, points.get(id) ?? 0);
      const reasons = (why.get(id) ?? []).join('\n');
      if ((d.score ?? 0) === score && (d.scoreWhy ?? '') === reasons) continue;
      await su
        .model('crm.deal')
        .browse([d.id])
        .write({ score, scoreWhy: reasons } as never);
      written += 1;
    }
    await su.flush();
    if (deals.length < BATCH) break;
  }
  return written;
}

/** What a rule would have said about the deals already closed. */
export interface ScorePreview {
  /** Closed deals — won or lost —, and how many were won. */
  readonly closed: number;
  readonly won: number;
  /** Those the rule matches, and how many of them were won. */
  readonly matched: number;
  readonly matchedWon: number;
  /** Open deals it matches now. */
  readonly open: number;
}

/**
 * A rule on the company's own history, **as the user** (their record rules decide which deals they learn from): of
 * the deals closed, how many it matches and how many of those were won.
 */
export async function previewRule(
  env: Env,
  rule: ScoreRule,
): Promise<ScorePreview | { problem: string }> {
  const built = ruleDomain(rule);
  if ('problem' in built) return built;
  const count = async (where: Record<string, unknown>): Promise<number> =>
    (await env.model('crm.deal').search({ where: where as never })).length;
  const closed = { status: { in: ['won', 'lost'] } };
  return {
    closed: await count(closed),
    won: await count({ status: 'won' }),
    matched: await count({ and: [closed, built.domain] }),
    matchedWon: await count({ and: [{ status: 'won' }, built.domain] }),
    open: await count({ and: [{ status: 'open' }, built.domain] }),
  };
}
