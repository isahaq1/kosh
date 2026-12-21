/**
 * Calls (RFC 0042 §2): a voice or video call in a direct conversation, a group or a channel (step 1), or on a
 * record (step 2: a deal, a ticket, a task — whoever reads the record may start it, its followers who still read it
 * are rung, and the record's chatter gets the note), carried by LiveKit. The server is the authority: a person is given a token for one call's room only, minted for
 * them after their membership was checked, and good for a few minutes to join.
 *
 * - **Starting** a call in a channel that has one joins that one instead; the other members of a direct
 *   conversation or a group are rung, a public channel shows the call to whoever opens it.
 * - **Ringing** reaches people through the realtime gateway: every change of a call is announced
 *   (`model:mail.call`), and the browser asks `GET /api/v1/calls/ringing` what rings for it — the change carries no
 *   data, as every other.
 * - **The end.** A call ends when its last person leaves, or when the sweep finds its room empty; one nobody answered
 *   within {@link RING_SECONDS} is missed. Either way the channel gets one note, shown in the reader's language from
 *   the call: who took part and how long, or that it was missed.
 *
 * Calls are written only here, as the system, after the person's rights were checked as themselves; each change of
 * a call takes its row's lock first, so two people leaving at once end it once. LiveKit's webhooks are only nudges:
 * a signed one makes the server ask LiveKit whether the room is empty now, instead of waiting for the sweep.
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { announceChange, HttpProblem } from '@kosh/server';
import type { Env } from '@kosh/server/orm';
import { checkRecord } from '@kosh/storage';
import {
  CHANNEL_MODEL,
  type ChannelItem,
  type ChatContext,
  channelItem,
  channelOf,
  mustBeMember,
  type Row,
  ref,
  rows,
} from './chat.js';
import { needMessaging, type UserRef, userNames } from './chatter.js';
import {
  closeRoom,
  joinToken,
  type LiveKitConfig,
  liveKitConfig,
  roomParticipants,
  verifyToken,
} from './livekit.js';

export const CALL_MODEL = 'mail.call';
const PARTICIPANT_MODEL = 'mail.call.participant';
/** Seconds a call rings before nobody answering makes it missed. */
export const RING_SECONDS = 45;
/** Seconds an answered call's room may stay empty before the sweep ends it (people reconnecting). */
export const EMPTY_SECONDS = 60;

const CALL_KEYS = [
  'channel',
  'resModel',
  'resId',
  'startedBy',
  'video',
  'state',
  'room',
  'answeredAt',
  'endedAt',
  'createdAt',
];

export type CallState = 'ringing' | 'active' | 'ended' | 'missed';
export type ParticipantState = 'invited' | 'declined' | 'joined' | 'left';

export interface CallPerson {
  readonly user: UserRef;
  readonly state: ParticipantState;
  readonly joinedAt: string | null;
  readonly leftAt: string | null;
}

/** The record a call is on. */
export interface CallRecord {
  readonly model: string;
  readonly id: number;
}

export interface CallItem {
  readonly id: number;
  /** The conversation it is in, or null for a call on a record. */
  readonly channel: number | null;
  /** The record it is on, or null for a call in a conversation. */
  readonly record: CallRecord | null;
  readonly video: boolean;
  readonly state: CallState;
  readonly startedBy: UserRef | null;
  readonly startedAt: string;
  readonly answeredAt: string | null;
  readonly endedAt: string | null;
  /** Whole minutes from the answer to the end (0 for a call nobody answered). */
  readonly minutes: number;
  readonly people: readonly CallPerson[];
  /** The caller's own place in it, or null. */
  readonly mine: ParticipantState | null;
}

/** What a person joins a call with: LiveKit's address, their token for this call's room, and the call. */
export interface CallJoin {
  readonly call: CallItem;
  readonly url: string;
  readonly token: string;
  readonly room: string;
  readonly identity: string;
}

/** A call ringing for the caller, with the conversation it is in or the record it is on (and its name). */
export interface RingingCall {
  readonly call: CallItem;
  readonly channel: ChannelItem | null;
  readonly record: (CallRecord & { readonly name: string }) | null;
}

/** What calls need from the server: the chat's context, and whether a person may read a record (to ring them). */
export interface CallContext extends ChatContext {
  /** Whether `uid` may read the record now, as themselves; absent: followers are not rung. */
  readonly mayRead?:
    | ((uid: number, company: number, model: string, id: number) => Promise<boolean>)
    | undefined;
}

const refuse = (status: number, type: string, title: string, detail: string): never => {
  throw new HttpProblem(status, type, title, detail);
};
const iso = (value: unknown): string | null =>
  value instanceof Date ? value.toISOString() : value == null ? null : String(value);
const ms = (value: unknown): number | null =>
  value instanceof Date ? value.getTime() : value == null ? null : Date.parse(String(value));
const open = (state: unknown): boolean => state === 'ringing' || state === 'active';
const identityOf = (uid: number): string => `u${uid}`;

/** LiveKit's settings, or a 503 that says calls are not set up. */
export function needLiveKit(config: LiveKitConfig | null = liveKitConfig()): LiveKitConfig {
  if (config === null)
    refuse(
      503,
      'calls-not-set-up',
      'Calls are not set up',
      'Calls need LiveKit: set KOSH_LIVEKIT_URL, KOSH_LIVEKIT_API_KEY and KOSH_LIVEKIT_API_SECRET.',
    );
  return config as LiveKitConfig;
}

/**
 * Calls as items, with their people's names. `checked`: the caller's right to these calls was checked already
 * (a record's reader who was not asked to its call), so their people are read without the rules.
 */
async function callItems(env: Env, calls: Row[], checked = false): Promise<CallItem[]> {
  if (calls.length === 0) return [];
  const uid = env.uid;
  const ids = calls.map((c) => c['id'] as number);
  const people = checked
    ? await systemParticipants(env, ids)
    : await rows(env, PARTICIPANT_MODEL, { call: { in: ids } }, [
        'call',
        'user',
        'state',
        'joinedAt',
        'leftAt',
      ]);
  const names = await userNames(env, [
    ...people.map((p) => p['user'] as number),
    ...calls.map((c) => c['startedBy']).filter((u): u is number => typeof u === 'number'),
  ]);
  const person = (u: unknown): UserRef | null =>
    typeof u === 'number' ? { id: u, name: names.get(u) ?? '' } : null;
  return calls.map((c) => {
    const id = c['id'] as number;
    const mineRow = people.find((p) => p['call'] === id && p['user'] === uid);
    const answered = ms(c['answeredAt']);
    const ended = ms(c['endedAt']);
    return {
      id,
      channel: (c['channel'] as number | null) ?? null,
      record:
        typeof c['resModel'] === 'string' && typeof c['resId'] === 'number'
          ? { model: c['resModel'], id: c['resId'] }
          : null,
      video: c['video'] === true,
      state: c['state'] as CallState,
      startedBy: person(c['startedBy']),
      startedAt: iso(c['createdAt']) ?? '',
      answeredAt: iso(c['answeredAt']),
      endedAt: iso(c['endedAt']),
      minutes:
        answered === null || ended === null
          ? 0
          : Math.max(1, Math.round((ended - answered) / 60_000)),
      people: people
        .filter((p) => p['call'] === id)
        .map((p) => ({
          user: person(p['user']) as UserRef,
          state: p['state'] as ParticipantState,
          joinedAt: iso(p['joinedAt']),
          leftAt: iso(p['leftAt']),
        })),
      mine: (mineRow?.['state'] as ParticipantState | undefined) ?? null,
    };
  });
}

const served = (context: ChatContext): ReadonlySet<string> => new Set(context.models.keys());

/** Writes as the system, for `env`'s person: after their rights to the call's channel or record were checked. */
const asSystem = <T>(env: Env, why: string, work: (su: Env) => Promise<T>): Promise<T> =>
  env.asSuperuser({ reason: `${why} (${env.uid})` }, work);

type CallSqlRow = {
  readonly id: number;
  readonly channel_id: number | null;
  readonly res_model: string | null;
  readonly res_id: number | null;
  readonly started_by_id: number | null;
  readonly video: boolean | null;
  readonly state: string;
  readonly room: string;
  readonly answered_at: Date | null;
  readonly ended_at: Date | null;
  readonly created_at: Date | null;
};
const callRow = (r: CallSqlRow): Row => ({
  id: r.id,
  channel: r.channel_id,
  resModel: r.res_model,
  resId: r.res_id,
  startedBy: r.started_by_id,
  video: r.video === true,
  state: r.state,
  room: r.room,
  answeredAt: r.answered_at,
  endedAt: r.ended_at,
  createdAt: r.created_at,
});

/**
 * Calls read past the rules (plain reads: a GET runs read-only, where the system's audited elevation cannot), for
 * callers whose right to them is checked right after or was checked before: by ids, or a record's open call.
 */
async function systemCalls(
  env: Env,
  where:
    | { readonly ids: readonly number[] }
    | { readonly model: string; readonly id: number; readonly open?: boolean },
): Promise<Row[]> {
  if ('ids' in where) {
    if (where.ids.length === 0) return [];
    const found = await env.sql<CallSqlRow>`
      SELECT id, channel_id, res_model, res_id, started_by_id, video, state, room, answered_at, ended_at, created_at
      FROM mail_call WHERE id = ANY(${[...where.ids]}) ORDER BY id DESC`;
    return found.map(callRow);
  }
  const found = await env.sql<CallSqlRow>`
    SELECT id, channel_id, res_model, res_id, started_by_id, video, state, room, answered_at, ended_at, created_at
    FROM mail_call
    WHERE res_model = ${where.model} AND res_id = ${where.id} AND company_id = ${env.companyId}
      AND state IN ('ringing', 'active')
    ORDER BY id DESC LIMIT 1`;
  return found.map(callRow);
}

async function systemParticipants(env: Env, calls: readonly number[]): Promise<Row[]> {
  const found = await env.sql<{
    id: number;
    call_id: number;
    user_id: number;
    state: string;
    joined_at: Date | null;
    left_at: Date | null;
  }>`SELECT id, call_id, user_id, state, joined_at, left_at FROM mail_call_participant
     WHERE call_id = ANY(${[...calls]}) ORDER BY id`;
  return found.map((p) => ({
    id: p.id,
    call: p.call_id,
    user: p.user_id,
    state: p.state,
    joinedAt: p.joined_at,
    leftAt: p.left_at,
  }));
}

/** Checks that the caller may read the record, as themselves (404 for a model not served, 403 / 404 by its rules). */
async function readsRecord(
  env: Env,
  context: ChatContext,
  model: string,
  id: number,
): Promise<void> {
  needMessaging(env);
  await checkRecord(env, served(context), model, id);
}

/**
 * One call, after the caller's right to it was checked: its channel read as them (404 when its rules hide it), or
 * its record read as them. Read as the system, so a record's reader sees a call they were not asked to.
 */
async function callOf(env: Env, context: ChatContext, id: number): Promise<Row> {
  needMessaging(env);
  const [call] = await systemCalls(env, { ids: [id] });
  if (call === undefined) return refuse(404, 'missing-record', 'Not found', 'No such call.');
  if (typeof call['channel'] === 'number') await channelOf(env, call['channel']);
  else
    await readsRecord(env, context, String(call['resModel']), call['resId'] as number).catch(
      (error: unknown) => {
        if (error instanceof HttpProblem) throw error;
        refuse(404, 'missing-record', 'Not found', 'No such call.');
      },
    );
  return call;
}

/** Items of calls the caller's rights were checked for, read as the system. */
const checkedItems = (env: Env, calls: Row[]): Promise<CallItem[]> => callItems(env, calls, true);

/** One call as the caller reads it: 404 when they may not read its channel or its record. */
export async function callItem(env: Env, context: ChatContext, id: number): Promise<CallItem> {
  const [item] = await checkedItems(env, [await callOf(env, context, id)]);
  return item as CallItem;
}

/** The record's call that rings or is under way, or null (the caller must read the record). */
export async function recordCall(
  env: Env,
  context: ChatContext,
  model: string,
  id: number,
): Promise<CallItem | null> {
  await readsRecord(env, context, model, id);
  return (await checkedItems(env, await systemCalls(env, { model, id })))[0] ?? null;
}

/** The channel's call that rings or is under way, or null. */
export async function channelCall(env: Env, channel: number): Promise<CallItem | null> {
  await channelOf(env, channel);
  const found = await rows(
    env,
    CALL_MODEL,
    { channel, state: { in: ['ringing', 'active'] } },
    CALL_KEYS,
    { order: ['id desc'], limit: 1 },
  );
  return (await callItems(env, found))[0] ?? null;
}

/** Calls each of the given messages notes (a channel's messages are read by its readers, and so are its calls). */
export async function callNotes(env: Env, ids: readonly number[]): Promise<Map<number, CallItem>> {
  if (ids.length === 0) return new Map();
  const found = await rows(env, CALL_MODEL, { id: { in: [...new Set(ids)] } }, CALL_KEYS);
  return new Map((await callItems(env, found)).map((c) => [c.id, c]));
}

/**
 * Calls the notes of a record's chatter are of, for a caller who reads the record (checked by the chatter): only
 * calls on that same record.
 */
export async function recordCallNotes(
  env: Env,
  model: string,
  id: number,
  ids: readonly number[],
): Promise<Map<number, CallItem>> {
  if (ids.length === 0) return new Map();
  const found = (await systemCalls(env, { ids: [...new Set(ids)] })).filter(
    (c) => c['resModel'] === model && c['resId'] === id,
  );
  return new Map((await checkedItems(env, found)).map((c) => [c.id, c]));
}

const touched = (context: ChatContext, env: Env, call: number, channel?: unknown): void => {
  announceChange(env, context.driver, { model: CALL_MODEL, ids: [call], op: 'update' });
  if (typeof channel === 'number')
    announceChange(env, context.driver, { model: CHANNEL_MODEL, ids: [channel], op: 'update' });
};

/** A new LiveKit room: the database and a random key, never a name. */
async function newRoom(env: Env): Promise<string> {
  const [{ db }] = (await env.sql`SELECT current_database() AS db`) as unknown as [{ db: string }];
  return `${db.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40)}-call-${randomUUID()}`;
}

async function joinOf(
  env: Env,
  config: LiveKitConfig,
  call: CallItem,
  room: string,
): Promise<CallJoin> {
  const name = (await userNames(env, [env.uid])).get(env.uid) ?? '';
  const identity = identityOf(env.uid);
  return {
    call,
    url: config.url,
    token: joinToken(config, room, { identity, name }),
    room,
    identity,
  };
}

/** Takes the call's row lock (two people leaving at once end it once) and reads it as the system. */
async function locked(su: Env, id: number): Promise<Row> {
  await su.sql`SELECT id FROM mail_call WHERE id = ${id} FOR UPDATE`;
  const [call] = await rows(su, CALL_MODEL, { id }, CALL_KEYS);
  return call as Row;
}

async function participant(su: Env, call: number, user: number): Promise<Row | undefined> {
  const [row] = await rows(su, PARTICIPANT_MODEL, { call, user }, ['state']);
  return row;
}

/** Starts a call in a channel the caller belongs to, or joins the one it has. */
export async function startCall(
  env: Env,
  context: ChatContext,
  channelId: number,
  input: { readonly video?: unknown },
  config: LiveKitConfig | null = liveKitConfig(),
): Promise<CallJoin> {
  const livekit = needLiveKit(config);
  const { channel } = await mustBeMember(env, channelId);
  const current = await channelCall(env, channelId);
  if (current !== null) return joinCall(env, context, current.id, livekit);
  const video = input.video === true;
  const members = await rows(env, 'mail.channel.member', { channel: channelId }, ['user']);
  // The others of a direct conversation or a group are rung; a channel shows its call to whoever opens it.
  const rung =
    channel['kind'] === 'channel'
      ? []
      : members.map((m) => m['user'] as number).filter((u) => u !== env.uid);
  const room = await newRoom(env);
  const id = await env.asSuperuser(
    { reason: `a call started by ${env.uid} in channel ${channelId}` },
    async (su) => {
      const created = await ref(su, CALL_MODEL).create([
        { channel: channelId, startedBy: env.uid, video, state: 'ringing', room },
      ]);
      const call = created.ids[0] as number;
      await ref(su, PARTICIPANT_MODEL).create([
        { call, user: env.uid, state: 'joined', joinedAt: new Date() },
        ...rung.map((user) => ({ call, user, state: 'invited' })),
      ]);
      return call;
    },
  );
  await env.emit('chat.call.started', {
    model: CHANNEL_MODEL,
    id: channelId,
    call: id,
    by: env.uid,
    video,
    rung,
  });
  touched(context, env, id, channelId);
  return joinOf(env, livekit, await callItem(env, context, id), room);
}

/**
 * Starts a call on a record the caller reads, or joins the one it has. Its followers are rung — those who may still
 * read the record as themselves, other than the caller —; anyone else who reads the record may join it from there.
 */
export async function startRecordCall(
  env: Env,
  context: CallContext,
  model: string,
  recordId: number,
  input: { readonly video?: unknown },
  config: LiveKitConfig | null = liveKitConfig(),
): Promise<CallJoin> {
  const livekit = needLiveKit(config);
  await readsRecord(env, context, model, recordId);
  const current = await recordCall(env, context, model, recordId);
  if (current !== null) return joinCall(env, context, current.id, livekit);
  const video = input.video === true;
  const followers = await asSystem(env, `${model} ${recordId}'s followers read`, async (su) => {
    const found = await rows(su, 'mail.follower', { resModel: model, resId: recordId }, ['user']);
    const users = [...new Set(found.map((f) => f['user'] as number))].filter((u) => u !== env.uid);
    if (users.length === 0) return [];
    const active = await rows(su, 'res.users', { id: { in: users } }, ['id']);
    return active.map((u) => u['id'] as number);
  });
  const rung: number[] = [];
  if (context.mayRead !== undefined)
    for (const user of followers)
      if (await context.mayRead(user, env.companyId, model, recordId)) rung.push(user);
  const room = await newRoom(env);
  const id = await asSystem(env, `a call started on ${model} ${recordId}`, async (su) => {
    const created = await ref(su, CALL_MODEL).create([
      { resModel: model, resId: recordId, startedBy: env.uid, video, state: 'ringing', room },
    ]);
    const call = created.ids[0] as number;
    await ref(su, PARTICIPANT_MODEL).create([
      { call, user: env.uid, state: 'joined', joinedAt: new Date() },
      ...rung.map((user) => ({ call, user, state: 'invited' })),
    ]);
    return call;
  });
  await env.emit('chat.call.started', { model, id: recordId, call: id, by: env.uid, video, rung });
  touched(context, env, id);
  return joinOf(env, livekit, await callItem(env, context, id), room);
}

/** Joins a call that rings or is under way in a channel the caller belongs to. */
export async function joinCall(
  env: Env,
  context: ChatContext,
  id: number,
  config: LiveKitConfig | null = liveKitConfig(),
): Promise<CallJoin> {
  const livekit = needLiveKit(config);
  const call = await callOf(env, context, id);
  // A conversation's call is for its members; a record's for whoever reads the record (checked by callOf).
  if (typeof call['channel'] === 'number') await mustBeMember(env, call['channel']);
  const room = await env.asSuperuser({ reason: `${env.uid} joins call ${id}` }, async (su) => {
    const now = await locked(su, id);
    if (!open(now['state']))
      refuse(409, 'call-ended', 'The call has ended', 'This call is over: start a new one.');
    const mine = await participant(su, id, env.uid);
    const joined = { state: 'joined', joinedAt: new Date(), leftAt: null };
    if (mine === undefined)
      await ref(su, PARTICIPANT_MODEL).create([{ call: id, user: env.uid, ...joined }]);
    else
      await ref(su, PARTICIPANT_MODEL)
        .browse([mine['id'] as number])
        .write(joined);
    if (now['state'] === 'ringing' && now['startedBy'] !== env.uid)
      await ref(su, CALL_MODEL).browse([id]).write({ state: 'active', answeredAt: new Date() });
    return String(now['room']);
  });
  touched(context, env, id);
  return joinOf(env, livekit, await callItem(env, context, id), room);
}

/** The caller declines a call that rings for them; when nobody is left to answer, it is missed. */
export async function declineCall(
  env: Env,
  context: ChatContext,
  id: number,
  config: LiveKitConfig | null = liveKitConfig(),
): Promise<CallItem> {
  const call = await callOf(env, context, id);
  const ended = await env.asSuperuser({ reason: `${env.uid} declines call ${id}` }, async (su) => {
    const now = await locked(su, id);
    const mine = await participant(su, id, env.uid);
    if (mine?.['state'] !== 'invited' || now['state'] !== 'ringing') return false;
    await ref(su, PARTICIPANT_MODEL)
      .browse([mine['id'] as number])
      .write({ state: 'declined' });
    const waiting = await rows(su, PARTICIPANT_MODEL, { call: id, state: 'invited' }, []);
    if (waiting.length > 0) return false;
    await finish(su, now, 'missed', new Date());
    return true;
  });
  if (ended && config !== null)
    await closeRoom(config, String(call['room'])).catch(() => undefined);
  touched(context, env, id, call['channel']);
  return callItem(env, context, id);
}

/** The caller leaves a call; the last one out ends it (missed when nobody had answered). */
export async function leaveCall(
  env: Env,
  context: ChatContext,
  id: number,
  config: LiveKitConfig | null = liveKitConfig(),
): Promise<CallItem> {
  const call = await callOf(env, context, id);
  const ended = await env.asSuperuser({ reason: `${env.uid} leaves call ${id}` }, async (su) => {
    const now = await locked(su, id);
    const mine = await participant(su, id, env.uid);
    if (mine?.['state'] !== 'joined' || !open(now['state'])) return false;
    await ref(su, PARTICIPANT_MODEL)
      .browse([mine['id'] as number])
      .write({ state: 'left', leftAt: new Date() });
    const inside = await rows(su, PARTICIPANT_MODEL, { call: id, state: 'joined' }, []);
    if (inside.length > 0) return false;
    await finish(su, now, now['state'] === 'active' ? 'ended' : 'missed', new Date());
    return true;
  });
  if (ended && config !== null)
    await closeRoom(config, String(call['room'])).catch(() => undefined);
  touched(context, env, id, call['channel']);
  return callItem(env, context, id);
}

/** The calls ringing for the caller now, each with its conversation or its record. */
export async function ringingCalls(env: Env, now: number = Date.now()): Promise<RingingCall[]> {
  needMessaging(env);
  const mine = await rows(env, PARTICIPANT_MODEL, { user: env.uid, state: 'invited' }, ['call']);
  if (mine.length === 0) return [];
  const since = new Date(now - RING_SECONDS * 1000);
  const found = await rows(
    env,
    CALL_MODEL,
    {
      id: { in: mine.map((p) => p['call'] as number) },
      state: 'ringing',
      createdAt: { gte: since },
    },
    CALL_KEYS,
    { order: ['id desc'] },
  );
  const items = await callItems(env, found);
  const out: RingingCall[] = [];
  for (const call of items) {
    if (call.channel !== null) {
      out.push({ call, channel: await channelItem(env, call.channel), record: null });
      continue;
    }
    if (call.record === null) continue;
    // Rung while they read the record; one they no longer read rings no more.
    if (!env.access.can(call.record.model as never, 'read')) continue;
    const [named] = await rows(env, call.record.model, { id: call.record.id }, [
      'displayName',
    ]).catch(() => [] as Row[]);
    if (named === undefined) continue;
    out.push({
      call,
      channel: null,
      record: { ...call.record, name: String(named['displayName']) },
    });
  }
  return out;
}

/**
 * Ends a call (its row locked by the caller): the state and the time, everyone still inside out, and one note in
 * its channel or its record's chatter — by who started it, so it is unread for the others.
 */
async function finish(su: Env, call: Row, state: 'ended' | 'missed', at: Date): Promise<void> {
  const id = call['id'] as number;
  const channel = (call['channel'] as number | null) ?? null;
  await ref(su, CALL_MODEL).browse([id]).write({ state, endedAt: at });
  const inside = await rows(su, PARTICIPANT_MODEL, { call: id, state: 'joined' }, []);
  if (inside.length > 0)
    await ref(su, PARTICIPANT_MODEL)
      .browse(inside.map((p) => p['id'] as number))
      .write({ state: 'left', leftAt: at });
  const answered = ms(call['answeredAt']);
  const minutes =
    answered === null ? 0 : Math.max(1, Math.round((at.getTime() - answered) / 60_000));
  // The text is what searches and notifications read; the chat shows the note from the call, translated.
  const text = state === 'missed' ? 'Missed call' : `Call · ${minutes} min`;
  await ref(su, 'mail.message').create([
    {
      resModel: channel === null ? String(call['resModel']) : CHANNEL_MODEL,
      resId: channel ?? (call['resId'] as number),
      kind: 'system',
      author: (call['startedBy'] as number | null) ?? null,
      text,
      body: text,
      call: id,
    },
  ]);
  if (channel !== null)
    await su.sql`UPDATE mail_channel SET last_message_at = now() WHERE id = ${channel}`;
}

/**
 * What time does to calls nobody tends (every few seconds on a running server; tests pass `now`): one that rang
 * {@link RING_SECONDS} unanswered is missed; an answered one whose LiveKit room has been empty for
 * {@link EMPTY_SECONDS} is ended (everyone closed their browser). Returns the calls it ended, for announcing.
 */
export async function sweepCalls(
  su: Env,
  config: LiveKitConfig | null = liveKitConfig(),
  now: number = Date.now(),
): Promise<EndedCall[]> {
  const all = su.withFlags({ checkCompany: false }) as Env;
  const found = await rows(all, CALL_MODEL, { state: { in: ['ringing', 'active'] } }, CALL_KEYS, {
    limit: 500,
  });
  const done: EndedCall[] = [];
  for (const call of found) {
    const id = call['id'] as number;
    let end: 'ended' | 'missed' | null = null;
    if (call['state'] === 'ringing') {
      if ((ms(call['createdAt']) ?? now) <= now - RING_SECONDS * 1000) end = 'missed';
    } else if (config !== null) {
      if ((await quietSince(all, id, now)) <= now - EMPTY_SECONDS * 1000) {
        const inside = await roomParticipants(config, String(call['room'])).catch(() => null);
        if (inside !== null && inside.length === 0) end = 'ended';
      }
    }
    if (end === null) continue;
    const which = end;
    const ended = await all.asSuperuser({ reason: `call ${id} ${which} by time` }, async (s) => {
      const fresh = await locked(s, id);
      if (!open(fresh['state'])) return false;
      await finish(s, fresh, which, new Date(now));
      return true;
    });
    if (ended) done.push({ id, channel: (call['channel'] as number | null) ?? null });
  }
  return done;
}

/** A call the server ended, with its conversation (null for a call on a record), for announcing. */
export interface EndedCall {
  readonly id: number;
  readonly channel: number | null;
}

/** When anyone last joined, left or answered the call: an empty room is given a moment to be rejoined. */
async function quietSince(all: Env, id: number, now: number): Promise<number> {
  const quiet = await all.sql<{ at: Date | null }>`
    SELECT greatest(c.answered_at, c.created_at, max(p.joined_at), max(p.left_at)) AS at
    FROM mail_call c LEFT JOIN mail_call_participant p ON p.call_id = c.id
    WHERE c.id = ${id} GROUP BY c.id`;
  return ms(quiet[0]?.at) ?? now;
}

/** Seconds since anyone joined or left before a webhook's empty room ends a call (a browser reconnecting). */
export const NUDGE_SECONDS = 10;

/**
 * A LiveKit webhook (`POST /api/v1/calls/livekit`): its `Authorization` is a token signed with the API secret whose
 * `sha256` claim is the body's hash. Returns null when it is not signed so, otherwise the room it is about — null
 * when it is not about a person leaving or a room closing (nothing to do).
 */
export function liveKitWebhook(
  config: LiveKitConfig,
  authorization: unknown,
  body: string,
  now: number = Date.now(),
): { readonly room: string | null } | null {
  if (typeof authorization !== 'string') return null;
  const claims = verifyToken(config, authorization.replace(/^Bearer\s+/i, ''), now);
  if (claims === null || typeof claims['sha256'] !== 'string') return null;
  const given = Buffer.from(claims['sha256'], 'base64');
  const hash = createHash('sha256').update(body, 'utf8').digest();
  if (given.length !== hash.length || !timingSafeEqual(given, hash)) return null;
  let event: { event?: unknown; room?: { name?: unknown } };
  try {
    event = JSON.parse(body) as typeof event;
  } catch {
    return { room: null };
  }
  if (event.event !== 'participant_left' && event.event !== 'room_finished') return { room: null };
  return { room: typeof event.room?.name === 'string' ? event.room.name : null };
}

/**
 * What a webhook nudges: the open call of that room ends when LiveKit says the room is empty now — missed when
 * nobody had answered — unless someone joined or left in the last {@link NUDGE_SECONDS}. LiveKit is asked; the
 * webhook is never believed by itself. Returns the call it ended, or null.
 */
export async function nudgeCall(
  su: Env,
  config: LiveKitConfig,
  room: string,
  now: number = Date.now(),
): Promise<EndedCall | null> {
  const all = su.withFlags({ checkCompany: false }) as Env;
  const [call] = await rows(
    all,
    CALL_MODEL,
    { room, state: { in: ['ringing', 'active'] } },
    CALL_KEYS,
  );
  if (call === undefined) return null;
  const id = call['id'] as number;
  if ((await quietSince(all, id, now)) > now - NUDGE_SECONDS * 1000) return null;
  const inside = await roomParticipants(config, room).catch(() => null);
  if (inside === null || inside.length > 0) return null;
  const ended = await all.asSuperuser({ reason: `call ${id}'s room is empty` }, async (s) => {
    const fresh = await locked(s, id);
    if (!open(fresh['state'])) return false;
    await finish(s, fresh, fresh['state'] === 'active' ? 'ended' : 'missed', new Date(now));
    return true;
  });
  return ended ? { id, channel: (call['channel'] as number | null) ?? null } : null;
}
