/**
 * Phone calls (RFC 0042 §3, step 3): click-to-call, what providers report, and inbound calls.
 *
 * - **Click-to-call** is two steps. `prepareCall` checks the caller as themselves — Phone, their phone and line, the
 *   record they call from, which they must read — and writes the call, *dialing*; once that is committed,
 *   `placeCall` asks the provider, which rings the person's own phone and then the number. A provider is never asked
 *   for a call the database does not hold; one it refuses is *failed* with its reason.
 * - **What providers report** (`handleEvents`, from a verified webhook or the test line) moves a call forward under
 *   its row's lock and never back: ringing, answered, then ended — or missed, or failed. An incoming call is written
 *   once per provider id, on the line its number reached, with the contact found by the caller's number.
 * - **The end** of a call is logged once: a note on the record it was made from, or on the contact; an incoming call
 *   nobody answered becomes a *Call back* activity for the line's responsible.
 */
import { announceChange, HttpProblem, type ModuleContext } from '@kosh/server';
import type { Env as AnyEnv } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import { type ProviderEvent, voipAdapter } from './adapters.js';
import { type CallState, LIVE_STATES } from './module.js';
import { phoneKey, phoneTail } from './phone.js';

export const CALL_MODEL = 'voip.call';
/** Seconds an incoming call is shown to the line's people while it rings. */
export const INCOMING_SECONDS = 120;

/** What the calls service needs from the server. */
export interface VoipContext {
  readonly shutro: ModuleContext['shutro'];
  readonly driver: ModuleContext['driver'];
}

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
const ref = (env: AnyEnv | Env, model: string): Generic =>
  (env as AnyEnv).model(model as never) as unknown as Generic;
async function rows(
  env: AnyEnv | Env,
  model: string,
  where: unknown,
  fields: readonly string[],
  options: { limit?: number; order?: unknown } = {},
): Promise<Row[]> {
  const found = await ref(env, model).search({ where, ...options });
  if (found.length === 0) return [];
  return (await found.load(fields)).read(['id', ...fields]);
}

const refuse = (status: number, type: string, title: string, detail: string): never => {
  throw new HttpProblem(status, type, title, detail);
};
const iso = (value: unknown): string | null =>
  value instanceof Date ? value.toISOString() : value == null ? null : String(value);
const idOf = (value: unknown): number | null =>
  typeof value === 'number'
    ? value
    : typeof value === 'object' && value !== null && 'id' in value
      ? Number((value as { id: unknown }).id)
      : null;

const CALL_KEYS = [
  'name',
  'direction',
  'state',
  'line',
  'user',
  'number',
  'partner',
  'resModel',
  'resId',
  'reason',
  'externalId',
  'answeredAt',
  'endedAt',
  'duration',
  'error',
  'createdAt',
] as const;

export interface CallItem {
  readonly id: number;
  readonly name: string;
  readonly direction: 'outbound' | 'inbound';
  readonly state: CallState;
  readonly number: string;
  readonly partner: { readonly id: number; readonly name: string } | null;
  readonly record: { readonly model: string; readonly id: number } | null;
  readonly reason: string | null;
  readonly startedAt: string | null;
  readonly answeredAt: string | null;
  readonly endedAt: string | null;
  readonly duration: number;
  readonly error: string | null;
}

/** What the person taking an incoming call sees of the caller. */
export interface ContactCard {
  readonly id: number;
  readonly name: string;
  readonly email: string | null;
  readonly phone: string | null;
  /** Their open documents in the apps the person may read: open orders, unpaid invoices, open tickets. */
  readonly facts: readonly {
    readonly key: string;
    readonly label: string;
    readonly count: number;
    readonly model: string;
  }[];
}

export interface IncomingCall {
  readonly call: CallItem;
  readonly line: string;
  readonly contact: ContactCard | null;
}

async function callItems(env: AnyEnv | Env, found: Row[]): Promise<CallItem[]> {
  const partners = new Map<number, string>();
  const ids = [...new Set(found.map((c) => idOf(c['partner'])).filter((p) => p !== null))];
  if (ids.length > 0)
    for (const p of await rows(env, 'res.partner', { id: { in: ids } }, ['displayName']))
      partners.set(p['id'] as number, String(p['displayName']));
  return found.map((c) => {
    const partner = idOf(c['partner']);
    return {
      id: c['id'] as number,
      name: String(c['name']),
      direction: c['direction'] as CallItem['direction'],
      state: c['state'] as CallState,
      number: String(c['number']),
      partner:
        partner === null ? null : { id: partner, name: partners.get(partner) ?? String(partner) },
      record:
        typeof c['resModel'] === 'string' && typeof c['resId'] === 'number'
          ? { model: c['resModel'], id: c['resId'] }
          : null,
      reason: (c['reason'] as string | null) ?? null,
      startedAt: iso(c['createdAt']),
      answeredAt: iso(c['answeredAt']),
      endedAt: iso(c['endedAt']),
      duration: Number(c['duration'] ?? 0),
      error: (c['error'] as string | null) ?? null,
    };
  });
}

/** Refuses people without Phone. */
export function needPhone(env: AnyEnv | Env): void {
  if (!(env as AnyEnv).access.can('voip.call' as never, 'read'))
    refuse(403, 'forbidden', 'Forbidden', 'Calls need the Phone access level.');
}

/** One call as the caller reads it (404 when its rules hide it). */
export async function callItem(env: AnyEnv | Env, id: number): Promise<CallItem> {
  needPhone(env);
  const [found] = await rows(env, CALL_MODEL, { id }, CALL_KEYS);
  if (found === undefined) return refuse(404, 'missing-record', 'Not found', 'No such call.');
  return (await callItems(env, [found]))[0] as CallItem;
}

/** The caller's phone and line: what click-to-call needs, or null when they have none. */
export async function myPhone(env: AnyEnv | Env): Promise<{
  readonly phone: string;
  readonly line: { readonly id: number; readonly name: string; readonly number: string };
} | null> {
  needPhone(env);
  const [agent] = await rows(env, 'voip.agent', { user: env.uid }, ['phone', 'line'], { limit: 1 });
  const lineId = idOf(agent?.['line']);
  if (agent === undefined || lineId === null) return null;
  const [line] = await rows(env, 'voip.line', { id: lineId }, ['name', 'number']);
  if (line === undefined) return null;
  return {
    phone: String(agent['phone']),
    line: { id: lineId, name: String(line['name']), number: String(line['number']) },
  };
}

/**
 * The contacts of the company whose phone or mobile is `key`: narrowed down by their last digits in SQL, then
 * compared whole in the line's country.
 */
async function contactsByNumber(
  env: AnyEnv | Env,
  key: string,
  countryCode: string | null,
): Promise<number[]> {
  const found = await (env as AnyEnv).sql<{
    id: number;
    phone: string | null;
    mobile: string | null;
  }>`
    SELECT id, phone, mobile FROM res_partner
    WHERE active AND (company_id IS NULL OR company_id = ${env.companyId})
      AND (right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 9) = ${phoneTail(key)}
        OR right(regexp_replace(coalesce(mobile, ''), '\\D', '', 'g'), 9) = ${phoneTail(key)})
    ORDER BY id LIMIT 20`;
  return found
    .filter(
      (p) => phoneKey(p.phone, countryCode) === key || phoneKey(p.mobile, countryCode) === key,
    )
    .map((p) => p.id);
}

/** What the caller gives to make a call: a number, or a contact or record whose number is used. */
export interface DialRequest {
  readonly number?: unknown;
  readonly partner?: unknown;
  readonly model?: unknown;
  readonly id?: unknown;
  readonly reason?: unknown;
}

const positive = (value: unknown, what: string): number => {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0)
    refuse(400, 'invalid-body', 'Invalid call', `${what} is a record id.`);
  return n;
};

/**
 * Checks and writes a call the caller makes (dialing); `placeCall` asks the provider once it is committed. From a
 * record (`model`, `id`), the caller must read it; its number is the one given, or the contact's.
 */
export async function prepareCall(env: Env, input: DialRequest): Promise<CallItem> {
  needPhone(env);
  const mine = await myPhone(env);
  if (mine === null)
    refuse(
      409,
      'no-phone',
      'Set your phone first',
      'Calls ring your own phone first: an administrator of Phone gives you a line and your number (Phone › Phone users).',
    );
  const { line } = mine as NonNullable<typeof mine>;
  const [lineRow] = await rows(env, 'voip.line', { id: line.id }, ['provider', 'countryCode']);
  const provider = String(lineRow?.['provider'] ?? '');
  const countryCode = (lineRow?.['countryCode'] as string | null) ?? null;
  const adapter = voipAdapter(provider);
  if (adapter === undefined || !adapter.configured())
    refuse(
      503,
      'phone-not-set-up',
      'The line is not set up',
      `The line's provider (${provider}) has no credentials on this server.`,
    );

  let model: string | null = null;
  let recordId: number | null = null;
  if (input.model !== undefined && input.model !== null) {
    model = String(input.model);
    recordId = positive(input.id, 'id');
    try {
      // As the caller: a record they may not read is refused like its form would be.
      await ref(env, model)
        .browse([recordId as number])
        .load(['id']);
    } catch (error) {
      if (error instanceof Error && error.name === 'AccessError') throw error;
      refuse(404, 'missing-record', 'Not found', `No record ${model} ${recordId}.`);
    }
  }
  let partner: number | null =
    input.partner !== undefined && input.partner !== null
      ? positive(input.partner, 'partner')
      : model === 'res.partner'
        ? recordId
        : null;
  let written = typeof input.number === 'string' ? input.number : null;
  if (partner !== null) {
    const [contact] = await rows(env, 'res.partner', { id: partner }, ['phone', 'mobile']);
    if (contact === undefined) refuse(404, 'missing-record', 'Not found', 'No such contact.');
    written ??=
      (contact?.['mobile'] as string | null) ?? (contact?.['phone'] as string | null) ?? null;
  }
  const number = phoneKey(written, countryCode);
  if (number === null)
    refuse(
      400,
      'invalid-number',
      'Not a phone number',
      'Give a number in international form (+8801711000000), or a local one on a line with a country code.',
    );
  if (partner === null)
    partner = (await contactsByNumber(env, number as string, countryCode))[0] ?? null;
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 200) : '';
  const id = await env.asSuperuser({ reason: `a call made by ${env.uid}` }, async (su) => {
    const created = await ref(su, CALL_MODEL).create([
      {
        direction: 'outbound',
        state: 'dialing',
        line: line.id,
        user: env.uid,
        number,
        partner,
        resModel: model === 'res.partner' ? null : model,
        resId: model === 'res.partner' ? null : recordId,
        reason: reason === '' ? null : reason,
      },
    ]);
    return created.ids[0] as number;
  });
  return callItem(env, id);
}

/**
 * Asks the provider to place a call written by `prepareCall` (after its commit): the person's phone rings, then the
 * number. Records the provider's id, or the call failed with the reason. Never asks twice for one call.
 */
export async function placeCall(context: VoipContext, id: number): Promise<void> {
  const asking = await context.shutro.bootstrap({ reason: `call ${id} placed` }, async (raw) => {
    const su = (raw as unknown as AnyEnv).withFlags({ checkCompany: false }) as AnyEnv;
    await su.sql`SELECT id FROM voip_call WHERE id = ${id} FOR UPDATE`;
    const [call] = await rows(su, CALL_MODEL, { id }, [
      'state',
      'externalId',
      'line',
      'user',
      'number',
      'name',
    ]);
    if (call === undefined || call['state'] !== 'dialing' || call['externalId'] != null)
      return null;
    const [line] = await rows(su, 'voip.line', { id: idOf(call['line']) }, ['provider', 'number']);
    const [agent] = await rows(
      su,
      'voip.agent',
      { user: idOf(call['user']), line: idOf(call['line']) },
      ['phone'],
      {
        limit: 1,
      },
    );
    return {
      provider: String(line?.['provider']),
      dial: {
        line: String(line?.['number']),
        agent: String(agent?.['phone'] ?? ''),
        to: String(call['number']),
        reference: String(call['name']),
      },
    };
  });
  if (asking === null) return;
  const adapter = voipAdapter(asking.provider);
  let outcome: { externalId: string } | { error: string };
  try {
    if (adapter === undefined) throw new Error(`No adapter for ${asking.provider}.`);
    outcome = await adapter.dial(asking.dial);
  } catch (error) {
    outcome = { error: (error instanceof Error ? error.message : String(error)).slice(0, 500) };
  }
  await context.shutro.bootstrap({ reason: `call ${id} answered by its provider` }, async (raw) => {
    const su = (raw as unknown as AnyEnv).withFlags({ checkCompany: false }) as AnyEnv;
    await su.sql`SELECT id FROM voip_call WHERE id = ${id} FOR UPDATE`;
    if ('externalId' in outcome)
      await ref(su, CALL_MODEL).browse([id]).write({ externalId: outcome.externalId });
    else await finish(su, id, 'failed', { error: outcome.error });
    announceChange(su, context.driver, { model: CALL_MODEL, ids: [id], op: 'update' });
  });
}

/** Hangs up a call of the caller's that is still going (the provider then reports its end). */
export async function hangupCall(env: Env, id: number): Promise<CallItem> {
  const call = await callItem(env, id);
  const [row] = await rows(env, CALL_MODEL, { id }, ['user', 'externalId', 'line']);
  if (idOf(row?.['user']) !== env.uid && !(env as unknown as AnyEnv).groups.has('voip.manager'))
    refuse(403, 'forbidden', 'Forbidden', 'Only who is on the call hangs it up.');
  if (!LIVE_STATES.includes(call.state)) return call;
  const externalId = row?.['externalId'];
  if (typeof externalId === 'string') {
    const [line] = await rows(env, 'voip.line', { id: idOf(row?.['line']) }, ['provider']);
    await voipAdapter(String(line?.['provider']))?.hangup(externalId);
  }
  return call;
}

/** The calls coming in now on the caller's lines, each with the caller's card. */
export async function incomingCalls(env: Env, now: number = Date.now()): Promise<IncomingCall[]> {
  needPhone(env);
  const found = await rows(
    env,
    CALL_MODEL,
    {
      direction: 'inbound',
      state: 'ringing',
      'line.agents': { any: { user: env.uid } },
      createdAt: { gte: new Date(now - INCOMING_SECONDS * 1000) },
    },
    CALL_KEYS,
    { order: ['id desc'], limit: 5 },
  );
  const items = await callItems(env, found);
  const out: IncomingCall[] = [];
  for (const [i, call] of items.entries()) {
    const [line] = await rows(env, 'voip.line', { id: idOf(found[i]?.['line']) }, ['name']);
    out.push({
      call,
      line: String(line?.['name'] ?? ''),
      contact: call.partner === null ? null : await contactCard(env, call.partner.id),
    });
  }
  return out;
}

/** Open documents a caller may have, counted in the apps that are installed and that the person reads. */
const FACTS: readonly {
  readonly key: string;
  readonly label: string;
  readonly model: string;
  readonly where: (partner: number) => unknown;
}[] = [
  {
    key: 'orders',
    label: 'Open orders and quotations',
    model: 'sale.order',
    where: (partner) => ({ partner, state: { in: ['draft', 'sent', 'sale'] } }),
  },
  {
    key: 'invoices',
    label: 'Unpaid invoices',
    model: 'account.move',
    where: (partner) => ({
      partner,
      kind: { in: ['out_invoice', 'out_debit'] },
      state: 'posted',
      paymentState: { in: ['not_paid', 'partial'] },
    }),
  },
  {
    key: 'tickets',
    label: 'Open tickets',
    model: 'helpdesk.ticket',
    where: (partner) => ({ partner, state: { in: ['open', 'waiting'] } }),
  },
];

/** The caller's card, as the person taking the call may read it. */
export async function contactCard(env: AnyEnv | Env, partner: number): Promise<ContactCard | null> {
  const [contact] = await rows(env, 'res.partner', { id: partner }, [
    'displayName',
    'email',
    'phone',
    'mobile',
  ]).catch(() => [] as Row[]);
  if (contact === undefined) return null;
  const facts: ContactCard['facts'][number][] = [];
  for (const fact of FACTS) {
    try {
      if (!(env as AnyEnv).access.can(fact.model as never, 'read')) continue;
      const count = (await ref(env, fact.model).search({ where: fact.where(partner), limit: 1000 }))
        .length;
      facts.push({ key: fact.key, label: fact.label, count, model: fact.model });
    } catch {
      // Not installed here, or its fields differ: the card goes without it.
    }
  }
  return {
    id: partner,
    name: String(contact['displayName']),
    email: (contact['email'] as string | null) ?? null,
    phone: (contact['mobile'] as string | null) ?? (contact['phone'] as string | null) ?? null,
    facts,
  };
}

const TERMINAL: readonly CallState[] = ['ended', 'missed', 'failed'];
const ORDER: Record<CallState, number> = {
  dialing: 0,
  ringing: 1,
  answered: 2,
  ended: 3,
  missed: 3,
  failed: 3,
};

/**
 * What a provider reported, applied as the system: each call moved forward only, under its row's lock; an incoming
 * call written once per provider id. Returns the calls it changed (for announcing).
 */
export async function handleEvents(
  raw: AnyEnv,
  provider: string,
  events: readonly ProviderEvent[],
  now: Date = new Date(),
): Promise<number[]> {
  const su = raw.withFlags({ checkCompany: false }) as AnyEnv;
  const changed: number[] = [];
  for (const event of events) {
    if (typeof event?.externalId !== 'string' || event.externalId === '') continue;
    if (event.kind === 'incoming') {
      const id = await incoming(su, provider, event);
      if (id !== null) changed.push(id);
      continue;
    }
    const [found] = await su.sql<{ id: number }>`
      SELECT c.id FROM voip_call c JOIN voip_line l ON l.id = c.line_id
      WHERE c.external_id = ${event.externalId} AND l.provider = ${provider}
      ORDER BY c.id LIMIT 1 FOR UPDATE OF c`;
    if (found === undefined) continue;
    const [call] = await rows(su, CALL_MODEL, { id: found.id }, ['state', 'line', 'answeredAt']);
    const state = call?.['state'] as CallState;
    if (call === undefined || TERMINAL.includes(state)) continue;
    const next: CallState | null =
      event.kind === 'ringing'
        ? 'ringing'
        : event.kind === 'answered'
          ? 'answered'
          : event.kind === 'ended'
            ? call['answeredAt'] == null
              ? 'missed'
              : 'ended'
            : event.kind === 'missed'
              ? 'missed'
              : event.kind === 'failed'
                ? 'failed'
                : null;
    if (next === null || ORDER[next] < ORDER[state] || next === state) continue;
    if (next === 'ringing')
      await ref(su, CALL_MODEL).browse([found.id]).write({ state: 'ringing' });
    else if (next === 'answered') {
      const values: Row = { state: 'answered', answeredAt: now };
      const by = phoneKey(event.answeredBy);
      if (by !== null) {
        const line = idOf(call['line']);
        const agents = await rows(su, 'voip.agent', { line }, ['phone', 'user']);
        const agent = agents.find((a) => phoneKey(String(a['phone'])) === by);
        if (agent !== undefined) values['user'] = idOf(agent['user']);
      }
      await ref(su, CALL_MODEL).browse([found.id]).write(values);
    } else
      await finish(su, found.id, next, {
        ...(event.duration === undefined
          ? {}
          : { duration: Math.max(0, Math.round(Number(event.duration) || 0)) }),
        ...(event.error === undefined ? {} : { error: String(event.error).slice(0, 500) }),
        at: now,
      });
    changed.push(found.id);
  }
  return changed;
}

/** An incoming call: on the line its number reached, once per provider id; the contact found by the caller's number. */
async function incoming(
  su: AnyEnv,
  provider: string,
  event: ProviderEvent,
): Promise<number | null> {
  const to = phoneKey(event.to);
  if (to === null) return null;
  const lines = await su.sql<{
    id: number;
    company_id: number;
    number: string;
    country_code: string | null;
  }>`
    SELECT id, company_id, number, country_code FROM voip_line
    WHERE provider = ${provider} AND active ORDER BY id`;
  const line = lines.find((l) => phoneKey(l.number, l.country_code) === to);
  if (line === undefined) return null;
  // Once per provider id: a second webhook for the same call finds it (the unique index holds it either way).
  await su.sql`SELECT pg_advisory_xact_lock(hashtext(${`voip:${line.id}:${event.externalId}`}))`;
  const [already] = await su.sql<{ id: number }>`
    SELECT id FROM voip_call WHERE line_id = ${line.id} AND external_id = ${event.externalId}`;
  if (already !== undefined) return null;
  const env = su.withCompany(line.company_id) as AnyEnv;
  const from = phoneKey(event.from, line.country_code) ?? String(event.from ?? '').slice(0, 32);
  const partner =
    phoneKey(event.from, line.country_code) === null
      ? null
      : ((await contactsByNumber(env, from, line.country_code))[0] ?? null);
  const created = await ref(env, CALL_MODEL).create([
    {
      direction: 'inbound',
      state: 'ringing',
      line: line.id,
      number: from === '' ? 'unknown' : from,
      partner,
      externalId: event.externalId,
    },
  ]);
  return created.ids[0] as number;
}

/**
 * The phones an incoming call rings — every phone on its line — and the caller's number to show on them; null when
 * no such incoming call is known (an unknown line). Asked again for a repeated webhook, it answers the same.
 */
export async function ringFor(
  raw: AnyEnv,
  provider: string,
  externalId: string,
): Promise<{ readonly callerId: string; readonly phones: string[]; readonly call: number } | null> {
  const [found] = await raw.sql<{ id: number; number: string; line_id: number }>`
    SELECT c.id, c.number, c.line_id FROM voip_call c JOIN voip_line l ON l.id = c.line_id
    WHERE c.external_id = ${externalId} AND l.provider = ${provider} AND c.direction = 'inbound'
    ORDER BY c.id LIMIT 1`;
  if (found === undefined) return null;
  const phones = await raw.sql<{ phone: string }>`
    SELECT a.phone FROM voip_agent a JOIN res_users u ON u.id = a.user_id
    WHERE a.line_id = ${found.line_id} AND u.active ORDER BY a.id`;
  return { callerId: found.number, phones: phones.map((p) => p.phone), call: found.id };
}

const minutes = (seconds: number): number => Math.max(1, Math.round(seconds / 60));

/**
 * Ends a call (its row locked by the caller), once: the state, when, how long; one note on the record it was made
 * from or on the contact; an incoming call nobody answered becomes a Call back activity for the line's responsible.
 */
async function finish(
  su: AnyEnv,
  id: number,
  state: 'ended' | 'missed' | 'failed',
  values: { readonly duration?: number; readonly error?: string; readonly at?: Date },
): Promise<void> {
  const at = values.at ?? new Date();
  const [call] = await rows(su, CALL_MODEL, { id }, [
    'direction',
    'number',
    'partner',
    'resModel',
    'resId',
    'reason',
    'line',
    'user',
    'company',
  ]);
  if (call === undefined) return;
  const env = su.withCompany(idOf(call['company']) ?? su.companyId) as AnyEnv;
  await ref(env, CALL_MODEL)
    .browse([id])
    .write({
      state,
      endedAt: at,
      ...(values.duration === undefined ? {} : { duration: values.duration }),
      ...(values.error === undefined ? {} : { error: values.error }),
    });
  const partner = idOf(call['partner']);
  const target =
    typeof call['resModel'] === 'string' && typeof call['resId'] === 'number'
      ? { model: call['resModel'], id: call['resId'] }
      : partner !== null
        ? { model: 'res.partner', id: partner }
        : { model: CALL_MODEL, id };
  const inbound = call['direction'] === 'inbound';
  const reason = typeof call['reason'] === 'string' ? ` · ${call['reason']}` : '';
  const text =
    state === 'ended'
      ? `${inbound ? 'Call received' : 'Call made'} · ${minutes(values.duration ?? 0)} min · ${String(call['number'])}${reason}`
      : state === 'missed'
        ? `${inbound ? 'Missed call from' : 'Not answered:'} ${String(call['number'])}${reason}`
        : `Call failed: ${String(call['number'])}${values.error === undefined ? '' : ` — ${values.error}`}`;
  await ref(env, 'mail.message').create([
    {
      resModel: target.model,
      resId: target.id,
      kind: 'system',
      author: idOf(call['user']),
      text,
      body: escapeHtml(text),
    },
  ]);
  if (inbound && state === 'missed') {
    const [line] = await rows(env, 'voip.line', { id: idOf(call['line']) }, ['responsible']);
    let assignee = idOf(line?.['responsible']);
    if (assignee === null) {
      const [first] = await rows(env, 'voip.agent', { line: idOf(call['line']) }, ['user'], {
        limit: 1,
        order: ['id asc'],
      });
      assignee = idOf(first?.['user']);
    }
    const [type] = await rows(env, 'mail.activity.type', { key: 'messaging.call' }, ['name'], {
      limit: 1,
    });
    if (assignee !== null && type !== undefined)
      await ref(env, 'mail.activity').create([
        {
          resModel: target.model,
          resId: target.id,
          type: type['id'],
          summary: `Call back ${String(call['number'])}`,
          deadline: at.toISOString().slice(0, 10),
          assignee,
        },
      ]);
  }
  await env.emit(state === 'ended' ? 'voip.call.ended' : `voip.call.${state}`, {
    call: id,
    direction: call['direction'],
    model: target.model,
    id: target.id,
    user: idOf(call['user']),
  });
}

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
