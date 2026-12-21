/**
 * Chat routes (RFC 0006 part 6). Every route reads the channel as the caller first (404 when the rules hide it)
 * and checks membership for what members do.
 *
 * - `GET    /api/v1/chat/channels`                        mine and the public ones, with unread counts
 * - `POST   /api/v1/chat/channels`                        `{ kind: 'group' | 'channel', name, description?, public?, members? }`
 * - `POST   /api/v1/chat/channels/direct/:user`           the direct conversation with a user (made on first use)
 * - `GET    /api/v1/chat/channels/:id`                    one channel
 * - `PATCH  /api/v1/chat/channels/:id`                    `{ name?, description?, add?, remove?, muted?, pinned? }`
 * - `POST   /api/v1/chat/channels/:id/join|leave`
 * - `GET    /api/v1/chat/channels/:id/messages?before=&limit=&thread=`
 * - `POST   /api/v1/chat/channels/:id/messages`           `{ text, parent? }`
 * - `POST   /api/v1/chat/channels/:id/read`               `{ message? }` the read receipt
 * - `PATCH  /api/v1/chat/messages/:id`                    `{ text }` (its author)
 * - `DELETE /api/v1/chat/messages/:id`                    (its author, the channel's creator or a manager)
 * - `POST   /api/v1/chat/messages/:id/reactions`          `{ emoji }`; `DELETE …/reactions/:emoji`
 *
 * Calls (RFC 0042 §2):
 *
 * - `GET    /api/v1/calls/config`                         `{ enabled }`: LiveKit is set up
 * - `GET    /api/v1/calls/ringing`                        the calls ringing for the caller, with their conversations
 * - `GET    /api/v1/chat/channels/:id/call`               `{ call }`: the channel's call that rings or is under way
 * - `POST   /api/v1/chat/channels/:id/call`               `{ video? }` starts one (or joins the one there): the token
 * - `GET    /api/v1/calls/records/:model/:id`             `{ call }`: the record's call that rings or is under way
 * - `POST   /api/v1/calls/records/:model/:id`             `{ video? }` starts one on the record (or joins it): the token
 * - `GET    /api/v1/calls/:id`                            one call (the window follows it to its end)
 * - `POST   /api/v1/calls/:id/join`                       the token for that call's room
 * - `POST   /api/v1/calls/:id/decline|leave`
 * - `POST   /api/v1/calls/livekit`                        LiveKit's webhook: no session, signed with the API secret
 */
import { announceChange, HttpProblem, type ModuleContext } from '@kosh/server';
import type { Env } from '@kosh/server/orm';
import { positive } from '@kosh/storage';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import {
  CALL_MODEL,
  type CallContext,
  callItem,
  channelCall,
  declineCall,
  type EndedCall,
  joinCall,
  leaveCall,
  liveKitWebhook,
  nudgeCall,
  recordCall,
  ringingCalls,
  startCall,
  startRecordCall,
  sweepCalls,
} from './calls.js';
import {
  CHANNEL_MODEL,
  type ChatContext,
  channelItem,
  channelMessages,
  createChannel,
  deleteChatMessage,
  directChannel,
  editChatMessage,
  joinChannel,
  leaveChannel,
  markRead,
  myChannels,
  postChatMessage,
  react,
  unreact,
  updateChannel,
} from './chat.js';
import { type FieldMeta, needMessaging, pageSize } from './chatter.js';
import { liveKitConfig } from './livekit.js';
import { chatterContext } from './routes.js';

type Body = Record<string, unknown>;
const bodyOf = (request: FastifyRequest): Body => {
  const body = request.body;
  return body !== null && typeof body === 'object' && !Array.isArray(body) ? (body as Body) : {};
};
const idOf = (request: FastifyRequest, key = 'id'): number =>
  positive((request.params as Record<string, unknown>)[key], key);
const modelOf = (request: FastifyRequest): string =>
  String((request.params as Record<string, unknown>)['model'] ?? '');

/**
 * Whether a person may read a record now, as themselves (their groups and companies from the sign-in service), to
 * ring them; false when the server has no sign-in service of its own (tests with their own authenticator).
 */
function recordReader(context: ModuleContext): CallContext['mayRead'] {
  const { auth, shutro } = context;
  if (auth === undefined) return undefined;
  return async (uid, company, model, id) => {
    const info = await auth.verify(uid).catch(() => null);
    if (info === null || info === undefined) return false;
    const companies = info.companies.length === 0 ? [company] : info.companies;
    try {
      return await shutro.run(
        {
          user: uid,
          company: companies.includes(company) ? company : (companies[0] as number),
          companies,
          groups: info.groups,
          readOnly: true,
          reason: 'call: may they read the record',
        },
        async (env) => {
          if (!env.access.can(model as never, 'read')) return false;
          if (!env.access.can('mail.message' as never, 'read')) return false;
          await env.access.checkRecords(model as never, [id], 'read');
          return true;
        },
      );
    } catch {
      return false;
    }
  };
}

/** Registers the chat routes. */
export function registerChatRoutes(context: ModuleContext, sweeps = false): void {
  const { app } = context;
  const base = chatterContext(context);
  // The channel is a private model: the attachment helpers learn it (its rules decide who sees what).
  const models = new Map<string, ReadonlyMap<string, FieldMeta>>(base.models);
  models.set(CHANNEL_MODEL, new Map());
  const chat: ChatContext = { models, driver: context.driver };
  const calls: CallContext = { ...chat, mayRead: recordReader(context) };
  const announceEnded = (env: Env, ended: EndedCall): void => {
    announceChange(env, context.driver, { model: CALL_MODEL, ids: [ended.id], op: 'update' });
    if (ended.channel !== null)
      announceChange(env, context.driver, {
        model: CHANNEL_MODEL,
        ids: [ended.channel],
        op: 'update',
      });
  };

  app.get('/api/v1/chat/channels', async (request) =>
    request.env(async (env) => ({ channels: await myChannels(env) })),
  );

  app.post('/api/v1/chat/channels', async (request, reply) => {
    const channel = await request.env((env) => createChannel(env, bodyOf(request)));
    return reply.code(201).send(channel);
  });

  app.post('/api/v1/chat/channels/direct/:user', async (request) => {
    const user = idOf(request, 'user');
    return request.env((env) => directChannel(env, user));
  });

  app.get('/api/v1/chat/channels/:id', async (request) => {
    const id = idOf(request);
    return request.env((env) => channelItem(env, id));
  });

  app.patch('/api/v1/chat/channels/:id', async (request) => {
    const id = idOf(request);
    return request.env((env) => updateChannel(env, id, bodyOf(request)));
  });

  app.post('/api/v1/chat/channels/:id/join', async (request) => {
    const id = idOf(request);
    return request.env((env) => joinChannel(env, id));
  });

  app.post('/api/v1/chat/channels/:id/leave', async (request, reply) => {
    const id = idOf(request);
    await request.env((env) => leaveChannel(env, id));
    return reply.code(204).send();
  });

  app.get('/api/v1/chat/channels/:id/messages', async (request) => {
    const id = idOf(request);
    const query = request.query as Record<string, unknown>;
    return request.env((env) =>
      channelMessages(env, chat, id, {
        before: query['before'] === undefined ? undefined : positive(query['before'], 'before'),
        thread: query['thread'] === undefined ? undefined : positive(query['thread'], 'thread'),
        limit: pageSize(query['limit'], 50),
      }),
    );
  });

  app.post('/api/v1/chat/channels/:id/messages', async (request, reply) => {
    const id = idOf(request);
    const message = await request.env((env) => postChatMessage(env, chat, id, bodyOf(request)));
    return reply.code(201).send(message);
  });

  app.post('/api/v1/chat/channels/:id/read', async (request) => {
    const id = idOf(request);
    const body = bodyOf(request);
    return request.env((env) =>
      markRead(
        env,
        id,
        body['message'] === undefined ? undefined : positive(body['message'], 'message'),
      ),
    );
  });

  app.patch('/api/v1/chat/messages/:id', async (request) => {
    const id = idOf(request);
    return request.env((env) => editChatMessage(env, chat, id, bodyOf(request)));
  });

  app.delete('/api/v1/chat/messages/:id', async (request, reply) => {
    const id = idOf(request);
    await request.env((env) => deleteChatMessage(env, chat, id));
    return reply.code(204).send();
  });

  app.post('/api/v1/chat/messages/:id/reactions', async (request) => {
    const id = idOf(request);
    return request.env(async (env) => ({
      reactions: await react(env, chat, id, bodyOf(request)['emoji']),
    }));
  });

  app.delete('/api/v1/chat/messages/:id/reactions/:emoji', async (request) => {
    const id = idOf(request);
    const emoji = decodeURIComponent(String((request.params as { emoji: string }).emoji));
    return request.env(async (env) => ({ reactions: await unreact(env, chat, id, emoji) }));
  });

  app.get('/api/v1/calls/config', async () => ({ enabled: liveKitConfig() !== null }));

  app.get('/api/v1/calls/ringing', async (request) =>
    request.env(async (env) => ({ calls: await ringingCalls(env) })),
  );

  app.get('/api/v1/chat/channels/:id/call', async (request) => {
    const id = idOf(request);
    return request.env(async (env) => ({ call: await channelCall(env, id) }));
  });

  app.post('/api/v1/chat/channels/:id/call', async (request, reply) => {
    const id = idOf(request);
    const joined = await request.env((env) => startCall(env, chat, id, bodyOf(request)));
    return reply.code(201).send(joined);
  });

  app.get('/api/v1/calls/:id', async (request) => {
    const id = idOf(request);
    return request.env((env) => {
      needMessaging(env);
      return callItem(env, chat, id);
    });
  });

  app.get('/api/v1/calls/records/:model/:id', async (request) => {
    const id = idOf(request);
    const model = modelOf(request);
    return request.env(async (env) => ({ call: await recordCall(env, chat, model, id) }));
  });

  app.post('/api/v1/calls/records/:model/:id', async (request, reply) => {
    const id = idOf(request);
    const model = modelOf(request);
    const joined = await request.env((env) =>
      startRecordCall(env, calls, model, id, bodyOf(request)),
    );
    return reply.code(201).send(joined);
  });

  // LiveKit's webhook: no session; trusted only when signed with the API secret over this very body, and even then
  // only a nudge — the server asks LiveKit whether the room is empty before it ends anything.
  app.register(async (hook: FastifyInstance) => {
    hook.removeAllContentTypeParsers();
    hook.addContentTypeParser(
      '*',
      { parseAs: 'string', bodyLimit: 64 * 1024 },
      (_req, body, done) => done(null, body),
    );
    hook.post('/api/v1/calls/livekit', { config: { public: true } }, async (request, reply) => {
      const config = liveKitConfig();
      if (config === null)
        throw new HttpProblem(404, 'not-found', 'Not found', 'Calls are not set up.');
      const body = typeof request.body === 'string' ? request.body : '';
      const verified = liveKitWebhook(config, request.headers.authorization, body);
      if (verified === null)
        throw new HttpProblem(401, 'unauthenticated', 'Unauthorized', 'The webhook is not signed.');
      const room = verified.room;
      // An event of no interest (someone joined, a track published) is taken and left.
      if (room !== null)
        await context.shutro.bootstrap({ reason: 'LiveKit webhook' }, async (env) => {
          const ended = await nudgeCall(env as never, config, room);
          if (ended !== null) announceEnded(env as never, ended);
        });
      return reply.code(204).send();
    });
  });

  app.post('/api/v1/calls/:id/join', async (request) => {
    const id = idOf(request);
    return request.env((env) => joinCall(env, calls, id));
  });

  app.post('/api/v1/calls/:id/decline', async (request) => {
    const id = idOf(request);
    return request.env((env) => declineCall(env, chat, id));
  });

  app.post('/api/v1/calls/:id/leave', async (request) => {
    const id = idOf(request);
    return request.env((env) => leaveCall(env, chat, id));
  });

  if (!sweeps) return;
  // Every 15 s: calls nobody answered are missed, rooms everyone left are ended. A second server finds nothing left.
  const timer = setInterval(() => {
    const config = liveKitConfig();
    if (config === null) return;
    void context.shutro
      .bootstrap({ reason: 'calls left alone' }, async (env) => {
        for (const call of await sweepCalls(env as never, config))
          announceEnded(env as never, call);
      })
      .catch((error: unknown) => app.log.warn({ err: error }, 'calls were not swept'));
  }, 15_000);
  timer.unref();
  app.addHook('onClose', async () => clearInterval(timer));
}
