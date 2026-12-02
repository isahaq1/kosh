/**
 * Sales teams (RFC 0041 item 3) on real PostgreSQL: a deal with a team and no salesperson is given by the server —
 * in turn, or to whoever has the fewest open deals —, saying who got it and why; a deal with a salesperson, or of a
 * team that gives by hand, is left alone; a team's leader reads and reassigns its deals, another salesperson does
 * not; only managers set teams up.
 */
import { base } from '@kosh/server';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { crm, crmWorker, intakeTeam, nextMember } from '../src/index.js';

let erp: TestInstallation;
let drain: () => Promise<number>;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });

const D = '/api/v1/models/crm.deal';
const T = '/api/v1/models/crm.team';
const users: Record<string, number> = {};
let field = 0;
/** A deal of a team, with nobody on it. */
const deal = async (name: string, team: number, more: Record<string, unknown> = {}) => {
  const made = await call('POST', D, 'dina', { name, team, salesperson: null, ...more });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  return made.json.id as number;
};
const who = async (id: number) =>
  (
    await sql<{ login: string | null; why: string | null }>(
      `SELECT u.login, d.assigned_why AS why FROM crm_deal d
         LEFT JOIN res_users u ON u.id = d.salesperson_id WHERE d.id = $1`,
      [id],
    )
  )[0];

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  erp = await testInstallation({
    modules: [base, crm],
    users: {
      dina: ['crm.manager'],
      karim: ['crm.user'],
      rahim: ['crm.user'],
      sumi: ['crm.user'],
      tania: ['crm.user'],
    },
  });
  for (const u of await sql<{ id: number; login: string }>('SELECT id, login FROM res_users'))
    users[u.login] = Number(u.id);
  const worker = crmWorker({ shutro: erp.host.server.shutro });
  drain = () => worker.drain();
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('who takes the next deal: in turn after the last, or the fewest open deals', () => {
  const open = new Map([
    [3, 2],
    [5, 1],
    [8, 1],
  ]);
  expect(nextMember('turn', [5, 3, 8], null, open)).toBe(3);
  expect(nextMember('turn', [5, 3, 8], 3, open)).toBe(5);
  expect(nextMember('turn', [5, 3, 8], 8, open)).toBe(3); // round again
  // The last one left the team: the next by the order all the same.
  expect(nextMember('turn', [3, 8], 5, open)).toBe(8);
  // The fewest open deals; on a tie, the earlier in the order.
  expect(nextMember('load', [3, 5, 8], null, open)).toBe(5);
  expect(nextMember('load', [3, 9], null, open)).toBe(9); // none open yet
  expect(nextMember('manual', [3, 5], null, open)).toBeNull();
  expect(nextMember('turn', [], null, open)).toBeNull();
});

test('only managers set teams up; a salesperson reads them', async () => {
  expect((await call('POST', T, 'rahim', { name: 'Mine' })).status).toBe(403);
  const made = await call('POST', T, 'dina', {
    name: 'Field sales',
    leader: users['karim'],
    assignment: 'turn',
    members: { set: [users['rahim'], users['sumi']] },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  field = made.json.id;
  expect((await call('GET', T, 'rahim')).json.items).toHaveLength(1);
});

test('in turn: each new deal of the team goes to the next member, and says why', async () => {
  const first = await deal('Jute bags for Meghna', field);
  const second = await deal('Tea for Padma Hotel', field);
  expect((await who(first))?.login).toBeNull(); // not yet: the server does it within seconds
  await drain();
  expect(await who(first)).toEqual({ login: 'rahim', why: 'In turn in Field sales: the first' });
  expect(await who(second)).toEqual({ login: 'sumi', why: 'In turn in Field sales: after rahim' });
  const third = await deal('Rice for Bengal Mart', field);
  await drain();
  expect(await who(third)).toEqual({ login: 'rahim', why: 'In turn in Field sales: after sumi' });
  // A deal someone took by hand is theirs: the team's rule leaves it.
  const taken = await call('POST', D, 'dina', {
    name: 'Typed in by Dina',
    team: field,
    salesperson: users['tania'],
  });
  await drain();
  expect((await who(taken.json.id))?.login).toBe('tania');
  // Handled once: nothing more to do.
  await drain();
  expect((await who(first))?.login).toBe('rahim');
});

test('a deal handed back to the team — its salesperson cleared — is given again', async () => {
  const [{ id } = { id: 0 }] = await sql<{ id: number }>(
    "SELECT id FROM crm_deal WHERE name = 'Jute bags for Meghna'",
  );
  expect((await call('PATCH', `${D}/${id}`, 'dina', { salesperson: null })).status).toBe(200);
  await drain();
  // After Rahim (the last given to) comes Sumi.
  expect((await who(id))?.login).toBe('sumi');
});

test('by load: the member with the fewest open deals; by hand: it waits', async () => {
  const load = await call('POST', T, 'dina', {
    name: 'Key accounts',
    assignment: 'load',
    members: { set: [users['rahim'], users['sumi'], users['tania']] },
  });
  // Open deals now: Rahim 1, Sumi 2, Tania 1 → the earlier of the two with one: Rahim, then Tania.
  const a = await deal('Steel for Jamuna Bridge', load.json.id);
  await drain();
  expect(await who(a)).toEqual({
    login: 'rahim',
    why: 'Fewest open deals in Key accounts (1)',
  });
  const b = await deal('Cement for Padma Rail', load.json.id);
  await drain();
  expect((await who(b))?.login).toBe('tania');

  const manual = await call('POST', T, 'dina', {
    name: 'Tenders',
    assignment: 'manual',
    members: { set: [users['rahim']] },
  });
  const waits = await deal('Government tender', manual.json.id);
  await drain();
  expect((await who(waits))?.login).toBeNull();
  // A team nobody is in gives to nobody.
  const empty = await call('POST', T, 'dina', { name: 'Nobody yet', assignment: 'turn' });
  const lonely = await deal('For nobody', empty.json.id);
  await drain();
  expect((await who(lonely))?.login).toBeNull();
});

test('a team’s leader reads and reassigns its deals; another salesperson does not', async () => {
  const [{ id } = { id: 0 }] = await sql<{ id: number }>(
    "SELECT id FROM crm_deal WHERE name = 'Tea for Padma Hotel'",
  );
  // Sumi's deal: Tania, in no way concerned, does not see it.
  expect((await call('GET', `${D}/${id}`, 'tania')).status).toBe(403);
  // Karim leads Field sales.
  const seen = await call('GET', `${D}/${id}`, 'karim');
  expect(seen.status, JSON.stringify(seen.json)).toBe(200);
  const moved = await call('PATCH', `${D}/${id}`, 'karim', { salesperson: users['rahim'] });
  expect(moved.status, JSON.stringify(moved.json)).toBe(200);
  expect((await who(id))?.login).toBe('rahim');
  // Not the deals of a team he does not lead.
  const [{ id: other } = { id: 0 }] = await sql<{ id: number }>(
    "SELECT id FROM crm_deal WHERE name = 'Cement for Padma Rail'",
  );
  expect((await call('GET', `${D}/${other}`, 'karim')).status).toBe(403);
  // Why a deal was given is the server's to say.
  expect((await call('PATCH', `${D}/${id}`, 'karim', { assignedWhy: 'Because' })).status).toBe(403);
});

test('enquiries nobody typed in come to the team that takes them, when there is one', async () => {
  const system = <R>(fn: (env: never) => Promise<R>) =>
    erp.host.server.shutro.bootstrap({ reason: 'test', company: erp.company }, (env) =>
      fn(env as never),
    );
  expect(await system((su) => intakeTeam(su))).toBeNull();
  expect((await call('PATCH', `${T}/${field}`, 'dina', { intake: true })).status).toBe(200);
  expect(await system((su) => intakeTeam(su))).toBe(field);
});
