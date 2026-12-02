/**
 * Sales teams (RFC 0041 item 3): a deal that has a team and no salesperson is given to one of the team's members
 * **by the server**, by the team's rule — in turn, or to whoever has the fewest open deals —, and the deal says who
 * got it and why. Members who are away (another app says so, through `crm.team`'s `awayUsers`) are skipped.
 */
import type { Env } from './.kosh/bindings.js';

export type Assignment = 'manual' | 'turn' | 'load';

/**
 * Who takes the next deal: `in turn` — the member after the one who took the last, by the members' order —, or by
 * `load` — the member with the fewest open deals, the earlier in the order on a tie. Null when nobody can.
 */
export function nextMember(
  rule: Assignment,
  members: readonly number[],
  last: number | null,
  open: ReadonlyMap<number, number>,
): number | null {
  if (rule === 'manual' || members.length === 0) return null;
  if (rule === 'load')
    return [...members].sort((a, b) => (open.get(a) ?? 0) - (open.get(b) ?? 0) || a - b)[0] ?? null;
  const order = [...members].sort((a, b) => a - b);
  // After the last one, by id — whether or not they are still a member.
  return order.find((m) => last !== null && m > last) ?? order[0] ?? null;
}

/**
 * Gives a deal to a member of its team, **as the system**, when it is open, has a team that assigns and has no
 * salesperson. Returns the salesperson, or null when nothing was to do or nobody could take it.
 */
export async function assignDeal(su: Env, deal: number): Promise<number | null> {
  // One at a time per team: two deals arriving together go to two people.
  const [row] = await su.sql<{ team: number | null }>`
    SELECT team_id AS team FROM crm_deal WHERE id = ${deal} AND salesperson_id IS NULL AND active`;
  if (row === undefined || row.team === null) return null;
  await su.sql`SELECT id FROM crm_team WHERE id = ${row.team} FOR UPDATE`;
  const [d] = await su
    .model('crm.deal')
    .browse([deal] as never)
    .load({ team: { members: true, lastAssigned: true } });
  if (d === undefined || d.team === null || d.salesperson !== null || d.status !== 'open')
    return null;
  const team = d.team;
  const rule = team.assignment as Assignment;
  const away = new Set(
    await su
      .model('crm.team')
      .browse([team.id] as never)
      .awayUsers(),
  );
  const members = [...team.members]
    .filter((u) => u.active !== false && !away.has(u.id as number))
    .map((u) => u.id as number);
  const open = new Map<number, number>();
  if (rule === 'load' && members.length > 0)
    for (const r of await su.sql<{ user: number; n: number }>`
      SELECT salesperson_id AS user, count(*)::int AS n FROM crm_deal
       WHERE salesperson_id = ANY(${members}::bigint[]) AND status = 'open' AND active
       GROUP BY salesperson_id`)
      open.set(Number(r.user), Number(r.n));
  const last = team.lastAssigned === null ? null : (team.lastAssigned.id as number);
  const chosen = nextMember(rule, members, last, open);
  if (chosen === null) return null;
  const lastName = team.lastAssigned?.name ?? null;
  await su
    .model('crm.deal')
    .browse([deal] as never)
    .write({
      salesperson: chosen,
      assignedWhy:
        rule === 'load'
          ? `Fewest open deals in ${team.name} (${open.get(chosen) ?? 0})`
          : lastName === null
            ? `In turn in ${team.name}: the first`
            : `In turn in ${team.name}: after ${lastName}`,
    } as never);
  await su
    .model('crm.team')
    .browse([team.id] as never)
    .write({ lastAssigned: chosen } as never);
  await su.flush();
  return chosen;
}

/** The team that takes enquiries nobody typed in (the website, the chat): the first that says so, or null. */
export async function intakeTeam(su: Env): Promise<number | null> {
  const [team] = (
    await su
      .model('crm.team')
      .search({ where: { intake: true } as never, order: ['id asc'] as never, limit: 1 })
  ).ids;
  return team === undefined ? null : (team as number);
}
