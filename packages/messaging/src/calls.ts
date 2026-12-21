/**
 * Calls in the chat (RFC 0042 §2, step 1): a voice or video call in a direct conversation, a group or a channel,
 * carried by LiveKit. The server is the authority: a person is given a token for one call's room only, minted for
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
 * a call takes its row's lock first, so two people leaving at once end it once.
 */
import { randomUUID } from 'node:crypto';
import { announceChange, HttpProblem } from '@kosh/server';
import type { Env } from '@kosh/server/orm';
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
} from './livekit.js';

export const CALL_MODEL = 'mail.call';
const PARTICIPANT_MODEL = 'mail.call.participant';
/** Seconds a call rings before nobody answering makes it missed. */
export const RING_SECONDS = 45;
/** Seconds an answered call's room may stay empty before the sweep ends it (people reconnecting). */
export const EMPTY_SECONDS = 60;

const CALL_KEYS = [
  'channel',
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

export interface CallItem {
  readonly id: number;
  readonly channel: number;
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

/** A call ringing for the caller, with the conversation it is in. */
export interface RingingCall {
  readonly call: CallItem;
  readonly channel: ChannelItem;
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

/** Calls as items, with their people's names. */
async function callItems(env: Env, calls: Row[]): Promise<CallItem[]> {
  if (calls.length === 0) return [];
  const ids = calls.map((c) => c['id'] as number);
  const people = await rows(env, PARTICIPANT_MODEL, { call: { in: ids } }, [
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
    const mineRow = people.find((p) => p['call'] === id && p['user'] === env.uid);
    const answered = ms(c['answeredAt']);
    const ended = ms(c['endedAt']);
    return {
      id,
      channel: c['channel'] as number,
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

/** One call as the caller reads it (404 when they may not read its channel). */
async function callOf(env: Env, id: number): Promise<Row> {
  const [call] = await rows(env, CALL_MODEL, { id }, CALL_KEYS);
  if (call === undefined) return refuse(404, 'missing-record', 'Not found', 'No such call.');
  return call;
}

/** One call as the caller reads it: 404 when they may not read its channel. */
export async function callItem(env: Env, id: number): Promise<CallItem> {
  const [item] = await callItems(env, [await callOf(env, id)]);
  return item as CallItem;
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

const touched = (context: ChatContext, env: Env, call: number, channel?: number): void => {
  announceChange(env, context.driver, { model: CALL_MODEL, ids: [call], op: 'update' });
  if (channel !== undefined)
    announceChange(env, context.driver, { model: CHANNEL_MODEL, ids: [channel], op: 'update' });
};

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
  const [{ db }] = (await env.sql`SELECT current_database() AS db`) as unknown as [{ db: string }];
  const room = `${db.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40)}-call-${randomUUID()}`;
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
  return joinOf(env, livekit, await callItem(env, id), room);
}

/** Joins a call that rings or is under way in a channel the caller belongs to. */
export async function joinCall(
  env: Env,
  context: ChatContext,
  id: number,
  config: LiveKitConfig | null = liveKitConfig(),
): Promise<CallJoin> {
  const livekit = needLiveKit(config);
  const call = await callOf(env, id);
  await mustBeMember(env, call['channel'] as number);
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
  return joinOf(env, livekit, await callItem(env, id), room);
}

/** The caller declines a call that rings for them; when nobody is left to answer, it is missed. */
export async function declineCall(
  env: Env,
  context: ChatContext,
  id: number,
  config: LiveKitConfig | null = liveKitConfig(),
): Promise<CallItem> {
  const call = await callOf(env, id);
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
  touched(context, env, id, call['channel'] as number);
  return callItem(env, id);
}

/** The caller leaves a call; the last one out ends it (missed when nobody had answered). */
export async function leaveCall(
  env: Env,
  context: ChatContext,
  id: number,
  config: LiveKitConfig | null = liveKitConfig(),
): Promise<CallItem> {
  const call = await callOf(env, id);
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
  touched(context, env, id, call['channel'] as number);
  return callItem(env, id);
}

/** The calls ringing for the caller now, each with its conversation. */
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
  for (const call of items) out.push({ call, channel: await channelItem(env, call.channel) });
  return out;
}

/**
 * Ends a call (its row locked by the caller): the state and the time, everyone still inside out, and one note in
 * its channel — by who started it, so it is unread for the others.
 */
async function finish(su: Env, call: Row, state: 'ended' | 'missed', at: Date): Promise<void> {
  const id = call['id'] as number;
  const channel = call['channel'] as number;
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
      resModel: CHANNEL_MODEL,
      resId: channel,
      kind: 'system',
      author: (call['startedBy'] as number | null) ?? null,
      text,
      body: text,
      call: id,
    },
  ]);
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
): Promise<{ readonly id: number; readonly channel: number }[]> {
  const all = su.withFlags({ checkCompany: false }) as Env;
  const found = await rows(all, CALL_MODEL, { state: { in: ['ringing', 'active'] } }, CALL_KEYS, {
    limit: 500,
  });
  const done: { id: number; channel: number }[] = [];
  for (const call of found) {
    const id = call['id'] as number;
    let end: 'ended' | 'missed' | null = null;
    if (call['state'] === 'ringing') {
      if ((ms(call['createdAt']) ?? now) <= now - RING_SECONDS * 1000) end = 'missed';
    } else if (config !== null) {
      const quiet = await all.sql<{ at: Date | null }>`
        SELECT greatest(c.answered_at, max(p.joined_at), max(p.left_at)) AS at
        FROM mail_call c LEFT JOIN mail_call_participant p ON p.call_id = c.id
        WHERE c.id = ${id} GROUP BY c.id`;
      const since = ms(quiet[0]?.at) ?? now;
      if (since <= now - EMPTY_SECONDS * 1000) {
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
    if (ended) done.push({ id, channel: call['channel'] as number });
  }
  return done;
}
