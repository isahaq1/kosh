/**
 * LiveKit, the server that carries calls (RFC 0042 §2), spoken to on Node's crypto: an access token is a JWT signed
 * with HS256 by the API secret, and the room service is JSON over HTTP (Twirp). No SDK: two small, well-documented
 * formats, and nothing else of LiveKit's is needed on the server.
 *
 * Configuration from the environment only: `KOSH_LIVEKIT_URL` (the address browsers connect to, `ws://` or
 * `wss://`), `KOSH_LIVEKIT_API_KEY`, `KOSH_LIVEKIT_API_SECRET`; `KOSH_LIVEKIT_HTTP_URL` when the server reaches
 * LiveKit by another address than browsers do (inside Docker, say). Without the first three, calls are not set up.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface LiveKitConfig {
  /** The address browsers connect to. */
  readonly url: string;
  /** The address the server asks the room service at. */
  readonly httpUrl: string;
  readonly apiKey: string;
  readonly apiSecret: string;
}

/** LiveKit's settings from the environment, or null when calls are not set up. */
export function liveKitConfig(env: NodeJS.ProcessEnv = process.env): LiveKitConfig | null {
  const url = env['KOSH_LIVEKIT_URL']?.trim();
  const apiKey = env['KOSH_LIVEKIT_API_KEY']?.trim();
  const apiSecret = env['KOSH_LIVEKIT_API_SECRET']?.trim();
  if (!url || !apiKey || !apiSecret) return null;
  const httpUrl = (env['KOSH_LIVEKIT_HTTP_URL']?.trim() || url)
    .replace(/^ws:/, 'http:')
    .replace(/^wss:/, 'https:')
    .replace(/\/+$/, '');
  return { url, httpUrl, apiKey, apiSecret };
}

const b64url = (data: Buffer | string): string => Buffer.from(data).toString('base64url');

/** What a token lets its bearer do in LiveKit (its `video` grant). */
export interface VideoGrant {
  readonly room?: string;
  readonly roomJoin?: boolean;
  readonly roomAdmin?: boolean;
  readonly roomCreate?: boolean;
  readonly roomList?: boolean;
  readonly canPublish?: boolean;
  readonly canSubscribe?: boolean;
  readonly canPublishData?: boolean;
}

/** A LiveKit access token (HS256 JWT). */
export function signToken(
  config: LiveKitConfig,
  claims: {
    readonly identity?: string;
    readonly name?: string;
    readonly video: VideoGrant;
    readonly ttlSeconds: number;
  },
  now: number = Date.now(),
): string {
  const at = Math.floor(now / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64url(
    JSON.stringify({
      iss: config.apiKey,
      ...(claims.identity === undefined ? {} : { sub: claims.identity }),
      ...(claims.name === undefined ? {} : { name: claims.name }),
      nbf: at - 5,
      exp: at + claims.ttlSeconds,
      video: claims.video,
    }),
  );
  const signature = createHmac('sha256', config.apiSecret)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

/** Reads a token this installation signed (tests, and LiveKit's webhooks in step 2); null when it is not one. */
export function verifyToken(
  config: LiveKitConfig,
  token: string,
  now: number = Date.now(),
): Record<string, unknown> | null {
  const [header, payload, signature] = token.split('.');
  if (header === undefined || payload === undefined || signature === undefined) return null;
  const expected = createHmac('sha256', config.apiSecret).update(`${header}.${payload}`).digest();
  const given = Buffer.from(signature, 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const head = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as { alg?: unknown };
    if (head.alg !== 'HS256') return null;
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    const at = Math.floor(now / 1000);
    if (typeof claims['exp'] === 'number' && claims['exp'] < at) return null;
    if (typeof claims['nbf'] === 'number' && claims['nbf'] > at + 5) return null;
    if (claims['iss'] !== config.apiKey) return null;
    return claims;
  } catch {
    return null;
  }
}

/** Seconds a join token is good for: the room keeps a person once they are in. */
export const JOIN_TOKEN_SECONDS: number = 5 * 60;

/** The token a person joins one room with, as themselves. */
export function joinToken(
  config: LiveKitConfig,
  room: string,
  person: { readonly identity: string; readonly name: string },
  now?: number,
): string {
  return signToken(
    config,
    {
      identity: person.identity,
      name: person.name,
      ttlSeconds: JOIN_TOKEN_SECONDS,
      video: {
        room,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
      },
    },
    now,
  );
}

async function roomService<T>(
  config: LiveKitConfig,
  method: string,
  body: Record<string, unknown>,
  video: VideoGrant,
): Promise<T> {
  const token = signToken(config, { video, ttlSeconds: 60 });
  const response = await fetch(`${config.httpUrl}/twirp/livekit.RoomService/${method}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    // A room nobody has joined yet, or one that ended, is "not found": nobody is in it.
    if (response.status === 404) return {} as T;
    throw new Error(`LiveKit ${method}: ${response.status} ${text.slice(0, 200)}`);
  }
  return (await response.json()) as T;
}

/** Who is in a room now (their identities); none when the room does not exist. */
export async function roomParticipants(config: LiveKitConfig, room: string): Promise<string[]> {
  const answer = await roomService<{ participants?: { identity?: string }[] }>(
    config,
    'ListParticipants',
    { room },
    { room, roomAdmin: true },
  );
  return (answer.participants ?? [])
    .map((p) => p.identity)
    .filter((identity): identity is string => typeof identity === 'string');
}

/** Ends a room for everyone in it (a call that ended while somebody stayed). */
export async function closeRoom(config: LiveKitConfig, room: string): Promise<void> {
  await roomService(config, 'DeleteRoom', { room }, { room, roomCreate: true });
}

/** LiveKit answers (`shutro-erp doctor`, step 2): the room list with an admin token. */
export async function liveKitAnswers(config: LiveKitConfig): Promise<boolean> {
  try {
    await roomService(config, 'ListRooms', {}, { roomList: true });
    return true;
  } catch {
    return false;
  }
}
