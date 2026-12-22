/**
 * Each inter-company document beside its twin (RFC 0043 §2.3): the status and untaxed amount of both sides, and
 * whether they agree. Untaxed, because each company's taxes are its own. Read by the link's pair fields and by the
 * data check that a posted invoice's bill is for the same amount. Read in SQL: the sister's document belongs to
 * another company, and only its status and amount are shown.
 */
import type { DataCheckSpec, DataFinding } from '@kosh/modules-sdk';
import type { Env as AnyEnv } from '@kosh/server/orm';

export const PAIR_STATES = {
  agrees: 'Agree',
  differs: 'Amounts differ',
  waiting: 'Not confirmed on the other side',
  gone: 'Cancelled or deleted on the other side',
  none: 'Nothing made',
} as const;
export type PairState = keyof typeof PAIR_STATES;

export interface Pair {
  readonly id: number;
  readonly name: string;
  readonly sourceCompany: number;
  readonly sourceState: string | null;
  readonly sourceAmount: string | null;
  readonly targetState: string | null;
  readonly targetAmount: string | null;
  readonly pair: PairState;
}

/** A document not confirmed yet, in any of the three models. */
const OPEN = new Set(['draft', 'sent', 'to_approve']);

export function pairState(row: {
  readonly state: string;
  readonly sourceState: string | null;
  readonly sourceAmount: string | null;
  readonly targetState: string | null;
  readonly targetAmount: string | null;
}): PairState {
  if (row.state !== 'made') return 'none';
  if (row.targetState === null || (row.targetState === 'cancel' && row.sourceState !== 'cancel'))
    return 'gone';
  if (OPEN.has(row.targetState)) return 'waiting';
  return Number(row.sourceAmount ?? 0).toFixed(2) === Number(row.targetAmount ?? 0).toFixed(2)
    ? 'agrees'
    : 'differs';
}

/** The pairs of the given links, or of every link from a company. */
export async function pairsOf(
  env: AnyEnv,
  where: { readonly ids: readonly number[] } | { readonly company: number },
): Promise<Pair[]> {
  const ids = 'ids' in where ? [...where.ids] : [];
  const company = 'company' in where ? where.company : 0;
  const rows = await env.sql<{
    id: number;
    name: string;
    state: string;
    source_company_id: number;
    source_state: string | null;
    source_amount: string | null;
    target_state: string | null;
    target_amount: string | null;
  }>`
    SELECT l.id, l.name, l.state, l.source_company_id,
           COALESCE(ss.state, sp.state, sm.state) AS source_state,
           COALESCE(ss.amount_untaxed, sp.amount_untaxed, sm.amount_untaxed)::text AS source_amount,
           COALESCE(ts.state, tp.state, tm.state) AS target_state,
           COALESCE(ts.amount_untaxed, tp.amount_untaxed, tm.amount_untaxed)::text AS target_amount
    FROM inter_company_link l
    LEFT JOIN sale_order ss ON l.source_model = 'sale.order' AND ss.id = l.source_id
    LEFT JOIN purchase_order sp ON l.source_model = 'purchase.order' AND sp.id = l.source_id
    LEFT JOIN account_move sm ON l.source_model = 'account.move' AND sm.id = l.source_id
    LEFT JOIN sale_order ts ON l.target_model = 'sale.order' AND ts.id = l.target_id
    LEFT JOIN purchase_order tp ON l.target_model = 'purchase.order' AND tp.id = l.target_id
    LEFT JOIN account_move tm ON l.target_model = 'account.move' AND tm.id = l.target_id
    WHERE (${ids.length > 0}::boolean AND l.id = ANY(${ids}::int[]))
       OR (${ids.length === 0}::boolean AND l.source_company_id = ${company}::int)
    ORDER BY l.id`;
  return rows.map((r) => {
    const row = {
      state: r.state,
      sourceState: r.source_state,
      sourceAmount: r.source_amount,
      targetState: r.target_state,
      targetAmount: r.target_amount,
    };
    return {
      id: Number(r.id),
      name: r.name,
      sourceCompany: Number(r.source_company_id),
      ...row,
      pair: pairState(row),
    };
  });
}

/** Every posted inter-company invoice has its bill, posted for the same untaxed amount (RFC 0043 §2.3). */
export const interCompanyDataChecks: readonly DataCheckSpec[] = [
  {
    key: 'invoice_pairs',
    label: 'Each inter-company invoice has its bill, for the same amount',
    run: async (raw: never): Promise<DataFinding[]> => {
      const env = raw as AnyEnv;
      const pairs = await pairsOf(env, { company: env.companyId as number });
      return pairs
        .filter(
          (p) =>
            p.sourceState === 'posted' &&
            p.pair !== 'none' &&
            p.pair !== 'agrees' &&
            p.pair !== 'waiting',
        )
        .map((p) => ({
          what: p.name,
          detail:
            p.pair === 'gone'
              ? 'its bill was cancelled or deleted in the sister company'
              : `invoiced ${Number(p.sourceAmount ?? 0).toFixed(2)} untaxed, billed ${Number(
                  p.targetAmount ?? 0,
                ).toFixed(2)}`,
          records: { model: 'inter_company.link', ids: [p.id] },
        }));
    },
  },
];
