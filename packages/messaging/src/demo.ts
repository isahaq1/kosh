/**
 * Messaging's demo data: the chatter of a customer in use — notes and a message, a mention and a reaction,
 * followers, a file, an activity scheduled and one done — and the internal chat: a public channel, a group and a
 * direct conversation with their messages, a reply in a thread and a video call.
 *
 * Written as the people who would write them (their own messages, under the record rules), with the same fields
 * the chatter routes write; a file is attached only when the installation has a file store.
 */
import { randomUUID } from 'node:crypto';
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from '@kosh/server/orm';
import { saveAttachment, storageFromEnv } from '@kosh/storage';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['messaging.manager'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['messaging.user'] } as const;
const SUMI = { login: 'sumi', name: 'Sumi Begum', groups: ['messaging.user'] } as const;

type Model = {
  search(q: unknown): Promise<{ readonly ids: readonly number[] }>;
  create(rows: readonly unknown[]): Promise<{ readonly ids: readonly number[] }>;
  browse(ids: readonly number[]): { write(values: unknown): Promise<unknown> };
};
const model = (env: Env, name: string) => env.model(name as never) as unknown as Model;

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const paragraph = (text: string) => `<p>${escapeHtml(text)}</p>`;

export async function messagingDemo(ctx: DemoContext): Promise<string> {
  // They write about a customer: with Contacts installed they read contacts too (this demo may run before the
  // apps that give them their roles).
  const contacts = ctx.modules.some((m) => m.name === 'contacts') ? ['contacts.user'] : [];
  const as = <T>(u: typeof DINA | typeof RAHIM | typeof SUMI, fn: (raw: unknown) => Promise<T>) =>
    ctx.as({ ...u, groups: [...u.groups, ...contacts] }, fn);
  const userOf = (u: typeof DINA | typeof RAHIM | typeof SUMI) =>
    as(u, async (raw) => (raw as Env).userId as unknown as number);
  const dina = await userOf(DINA);
  const rahim = await userOf(RAHIM);
  const sumi = await userOf(SUMI);

  // A customer's chatter, when Contacts is installed (it defines the customers).
  const partner =
    contacts.length === 0
      ? undefined
      : await as(DINA, async (raw) => {
          const env = raw as Env;
          const found = await model(env, 'res.partner').search({
            where: { name: 'Acme Trading' },
            limit: 1,
          });
          return (
            found.ids[0] ??
            (await model(env, 'res.partner').create([{ name: 'Acme Trading', isCompany: true }]))
              .ids[0]
          );
        });
  if (partner !== undefined) {
    const target = { resModel: 'res.partner', resId: partner };
    const note = await as(DINA, async (raw) => {
      const env = raw as Env;
      const text =
        // The chatter's own markup for a mention: the person by their id.
        `Acme asked for 60-day terms on the next cement order. @[Rahim Uddin](user:${rahim}), can you check their payment history first?`;
      const made = await model(env, 'mail.message').create([
        {
          ...target,
          kind: 'note',
          author: dina,
          text,
          body: `<p>Acme asked for 60-day terms on the next cement order. <span class="mention" data-user="${rahim}">@Rahim Uddin</span>, can you check their payment history first?</p>`,
          mentions: { set: [rahim] },
        },
      ]);
      await model(env, 'mail.follower').create([
        { ...target, user: dina },
        { ...target, user: rahim },
      ]);
      const [call] = (
        await model(env, 'mail.activity.type').search({ where: { key: 'call' }, limit: 1 })
      ).ids;
      const [todo] = (
        await model(env, 'mail.activity.type').search({ where: { key: 'todo' }, limit: 1 })
      ).ids;
      const anyType =
        call ?? todo ?? (await model(env, 'mail.activity.type').search({ limit: 1 })).ids[0];
      if (anyType !== undefined)
        await model(env, 'mail.activity').create([
          {
            ...target,
            type: anyType,
            summary: 'Call about the payment terms',
            note: 'Agree 45 days if the March invoice is paid this week.',
            deadline: ctx.date(2),
            assignee: rahim,
          },
          {
            ...target,
            type: todo ?? anyType,
            summary: 'Send the updated price list',
            deadline: ctx.date(-3),
            assignee: dina,
            done: true,
            doneAt: new Date(),
            feedback: 'Sent the wholesale list by email.',
          },
        ]);
      // The price list sent, kept on the record when there is a file store.
      const store = storageFromEnv();
      if (store !== null) {
        const file = await saveAttachment(env, store, new Set(['res.partner']), {
          model: 'res.partner',
          id: partner,
          name: 'Wholesale price list.csv',
          mime: 'text/csv',
          data: new TextEncoder().encode(
            'Product,Unit,Price (BDT)\nCement bag 50 kg,bag,515\nRebar 12 mm,kg,92\n',
          ),
        });
        await model(env, 'mail.message').create([
          {
            ...target,
            kind: 'comment',
            author: dina,
            text: 'The wholesale price list we sent them.',
            body: paragraph('The wholesale price list we sent them.'),
            attachments: { set: [file.id] },
          },
        ]);
      }
      return made.ids[0] as number;
    });
    await as(RAHIM, async (raw) => {
      const env = raw as Env;
      await model(env, 'mail.message').create([
        {
          ...target,
          kind: 'note',
          author: rahim,
          text: 'Always paid within 40 days this year; one invoice late in January. Fine by me.',
          body: paragraph(
            'Always paid within 40 days this year; one invoice late in January. Fine by me.',
          ),
        },
      ]);
      await model(env, 'mail.message.reaction').create([
        { message: note, user: rahim, emoji: '👍' },
      ]);
    });
  }
  // The internal chat: #general for everybody, a procurement group, a direct conversation.
  await as(DINA, async (raw) => {
    const env = raw as Env;
    const channels = await model(env, 'mail.channel').create([
      {
        name: 'general',
        kind: 'channel',
        public: true,
        description: 'Company news and questions for everybody.',
      },
      { name: 'Procurement', kind: 'group', description: 'Orders, vendors and deliveries.' },
      {
        name: 'Dina Rahman, Rahim Uddin',
        kind: 'direct',
        pairKey: [dina, rahim].sort().join(':'),
      },
    ]);
    const [general, procurement, direct] = channels.ids as readonly number[];
    await model(env, 'mail.channel.member').create([
      { channel: general, user: dina, pinned: true },
      { channel: general, user: rahim },
      { channel: general, user: sumi },
      { channel: procurement, user: dina },
      { channel: procurement, user: sumi },
      { channel: direct, user: dina },
      { channel: direct, user: rahim },
    ]);
    const say = async (
      channel: number | undefined,
      author: number,
      text: string,
      parent?: number,
    ) =>
      (
        await model(env, 'mail.message').create([
          {
            resModel: 'mail.channel',
            resId: channel,
            kind: 'comment',
            author,
            text,
            body: paragraph(text),
            ...(parent === undefined ? {} : { parent }),
          },
        ])
      ).ids[0] as number;
    const news = await say(
      general,
      dina,
      'The office is closed on Thursday for Victory Day. Orders due that day go out on Wednesday.',
    );
    await say(procurement, dina, 'Padma Cement confirmed the 400 bags for Sunday morning.');
    await say(direct, dina, 'Can you join the Acme call on Tuesday at 11?');
    // Yesterday's video call in the direct conversation, noted as the chat notes a call (RFC 0042).
    await env.asSuperuser({ reason: 'demo: a call in a conversation' }, async (su) => {
      const started = Date.now() - 24 * 3_600_000;
      const answered = new Date(started + 15_000);
      const ended = new Date(answered.getTime() + 12 * 60_000);
      const call = (
        await model(su, 'mail.call').create([
          {
            channel: direct,
            startedBy: dina,
            video: true,
            state: 'ended',
            room: `demo-call-${randomUUID()}`,
            answeredAt: answered,
            endedAt: ended,
          },
        ])
      ).ids[0];
      await model(su, 'mail.call.participant').create([
        { call, user: dina, state: 'left', joinedAt: new Date(started), leftAt: ended },
        { call, user: rahim, state: 'left', joinedAt: answered, leftAt: ended },
      ]);
      await model(su, 'mail.message').create([
        {
          resModel: 'mail.channel',
          resId: direct,
          kind: 'system',
          author: dina,
          text: 'Call · 12 min',
          body: 'Call · 12 min',
          call,
        },
      ]);
      await su.flush();
    });
    await model(env, 'mail.channel')
      .browse([general as number, procurement as number, direct as number])
      .write({ lastMessageAt: new Date() });
    return news;
  }).then((news) =>
    as(RAHIM, async (raw) => {
      const env = raw as Env;
      const [general] = (
        await model(env, 'mail.channel').search({ where: { name: 'general' }, limit: 1 })
      ).ids;
      await model(env, 'mail.message').create([
        {
          resModel: 'mail.channel',
          resId: general,
          kind: 'comment',
          author: rahim,
          text: 'Noted — I will tell Bengal Steel their delivery moves to Wednesday.',
          body: paragraph('Noted — I will tell Bengal Steel their delivery moves to Wednesday.'),
          parent: news,
        },
      ]);
      await model(env, 'mail.message.reaction').create([
        { message: news, user: rahim, emoji: '🎉' },
      ]);
      // The thread's count, as the chat keeps it when a reply is posted.
      await env.asSuperuser({ reason: 'demo: a reply in a thread' }, async (su) => {
        await model(su, 'mail.message').browse([news]).write({ replyCount: 1 });
        await su.flush();
      });
    }),
  );
  return `Messaging: ${partner === undefined ? '' : 'notes, a mention, a reaction, followers and activities on a customer; '}#general, a group and a direct conversation with messages, a reply and a video call`;
}
