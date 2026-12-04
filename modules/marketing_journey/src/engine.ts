/**
 * The engine of journeys (RFC 0041 item 9, part 1), **as the system**: people enter — from a list, or from the
 * events a journey names, each event looked at once past the journey's own position —, never twice; participants
 * whose time has come move on in batches, each under a lock and written in the same transaction as what the step
 * does; a send step queues the person on the step's campaign, which Campaigns sends and tracks.
 */
import { emailKey, phoneKey, SEND_JOB } from '@kosh/marketing';
import { HttpProblem } from '@kosh/server';
import type { Env } from './.kosh/bindings.js';

/** Topic → the model its events are about: the catalogue of named events the installed apps declare. */
let catalogue: ReadonlyMap<string, string> = new Map();
export function setEventCatalogue(events: ReadonlyMap<string, string>): void {
  catalogue = events;
}
export function eventCatalogue(): ReadonlyMap<string, string> {
  return catalogue;
}

const BATCH = 500;

/** Shutro makes its outbox table with its first event: a new database may not have it yet. */
async function outboxExists(su: Env): Promise<boolean> {
  const [row] = await su.sql<{
    there: boolean;
  }>`SELECT to_regclass('shutro_outbox') IS NOT NULL AS there`;
  return row?.there === true;
}
const at = (d: Date): string => d.toISOString();

interface StepRow {
  readonly id: number;
  readonly name: string;
  readonly kind: 'send' | 'wait' | 'tag' | 'end';
  readonly channel: string | null;
  readonly waitDays: number;
  readonly waitHours: number;
  readonly tags: readonly number[];
  readonly tagNames: string;
  readonly campaign: number | null;
}

/** A journey's steps in their order. */
async function stepsOf(su: Env, journey: number): Promise<StepRow[]> {
  const steps = await (
    await su.model('marketing.journey.step').search({
      where: { journey } as never,
      order: ['sequence asc', 'id asc'],
    })
  ).load({ tags: true, campaign: true });
  return [...steps].map((s) => ({
    id: s.id as number,
    name: s.name,
    kind: s.kind as StepRow['kind'],
    channel: s.channel ?? null,
    waitDays: s.waitDays ?? 0,
    waitHours: s.waitHours ?? 0,
    tags: [...s.tags].map((t) => t.id as number),
    tagNames: [...s.tags].map((t) => String(t.name)).join(', '),
    campaign: (s.campaign?.id as number | undefined) ?? null,
  }));
}

/**
 * Journeys started: an event journey's event looked up in the catalogue and its position set to the last event so
 * far; each send step given its campaign, run as the person starting it (who may send). Refused whole when an
 * event is not an installed app's or a channel cannot be sent.
 */
export async function startJourneys(env: Env, ids: readonly number[]): Promise<void> {
  const made: number[] = [];
  await env.asSuperuser({ reason: 'journey started' }, async (raw) => {
    const su = raw as unknown as Env;
    const last = (await outboxExists(su))
      ? (
          await su.sql<{ id: string }>`SELECT coalesce(max(id), 0)::text AS id FROM shutro_outbox`
        )[0]
      : { id: '0' };
    for (const j of await su
      .model('marketing.journey')
      .browse(ids as never)
      .load({ company: true })) {
      let eventModel: string | null = null;
      if (j.entry === 'event') {
        eventModel = catalogue.get((j.topic ?? '').trim()) ?? null;
        if (eventModel === null)
          throw new HttpProblem(
            409,
            'unknown-event',
            'Unknown event',
            `${j.topic} is not an event of an installed app.`,
          );
      }
      for (const s of await stepsOf(su, j.id as number)) {
        if (s.kind !== 'send' || s.campaign !== null) continue;
        const [step] = await su
          .model('marketing.journey.step')
          .browse([s.id] as never)
          .load({});
        const campaign = await su.model('marketing.campaign').create([
          {
            name: `${j.name} · ${s.name}`,
            company: j.company.id,
            channel: step?.channel ?? 'email',
            subject: step?.subject ?? null,
            body: step?.body ?? null,
            text: step?.text ?? null,
            journey: true,
          },
        ] as never);
        await su
          .model('marketing.journey.step')
          .browse([s.id] as never)
          .write({ campaign: campaign.ids[0] } as never);
        made.push(campaign.ids[0] as number);
      }
      await su
        .model('marketing.journey')
        .browse([j.id])
        .write({ eventModel, position: last?.id ?? '0', startedAt: new Date() } as never);
    }
    await su.flush();
  });
  // Run as the person: the right to send and the channel's transport are theirs to have.
  if (made.length > 0)
    await env
      .model('marketing.campaign')
      .browse(made as never)
      .run();
  await env.flush();
}

/** Journeys stopped: whoever is in them leaves; their campaigns finish once what was queued has gone out. */
export async function stopJourneys(su: Env, ids: readonly number[]): Promise<void> {
  const now = new Date();
  const active = await su.model('marketing.journey.participant').search({
    where: { journey: { in: ids }, state: 'active' } as never,
  });
  if (active.length > 0) {
    await active.write({
      state: 'left',
      reason: 'The journey was stopped.',
      nextAt: null,
    } as never);
    await su.model('marketing.journey.move').create(
      [...(await active.load({ company: true }))].map((p) => ({
        participant: p.id,
        company: p.company.id,
        at: now,
        what: 'Left: the journey was stopped.',
      })) as never,
    );
  }
  const campaigns = [
    ...(await (
      await su.model('marketing.journey.step').search({
        where: { journey: { in: ids }, campaign: { isNull: false } } as never,
      })
    ).load({ campaign: true })),
  ].map((s) => s.campaign?.id as number);
  if (campaigns.length > 0) {
    await su
      .model('marketing.campaign')
      .browse(campaigns as never)
      .write({ journey: false } as never);
    await su.flush();
    const [idle] = [
      await su.sql<{ id: number }>`
        SELECT c.id FROM marketing_campaign c
         WHERE c.id = ANY(${campaigns}::bigint[]) AND c.state = 'sending'
           AND NOT EXISTS (SELECT 1 FROM marketing_delivery d WHERE d.campaign_id = c.id AND d.state = 'queued')`,
    ];
    const finished = (idle ?? []).map((r) => Number(r.id));
    if (finished.length > 0)
      await su
        .model('marketing.campaign')
        .browse(finished as never)
        .done();
  }
  await su.flush();
}

interface Entrant {
  readonly key: string;
  readonly name: string | null;
  readonly email: string | null;
  readonly phone: string | null;
  readonly language: string;
  readonly partner: number | null;
  readonly subscriber: number | null;
  readonly how: string;
}

/** People into a journey at its first step, each once: who is in it already is told so on their own record. */
async function enter(
  su: Env,
  journey: { id: number; company: number },
  first: number | null,
  people: readonly Entrant[],
  now: Date,
): Promise<number> {
  if (people.length === 0) return 0;
  const there = new Map(
    [
      ...(await (
        await su.model('marketing.journey.participant').search({
          where: { journey: journey.id, key: { in: people.map((p) => p.key) } } as never,
        })
      ).load(['key'])),
    ].map((p) => [p.key, p.id as number]),
  );
  const fresh = new Map<string, Entrant>();
  const again: { participant: number; how: string }[] = [];
  for (const p of people) {
    const id = there.get(p.key);
    if (id !== undefined) again.push({ participant: id, how: p.how });
    else if (!fresh.has(p.key)) fresh.set(p.key, p);
  }
  if (again.length > 0)
    await su.model('marketing.journey.move').create(
      again.map((a) => ({
        participant: a.participant,
        company: journey.company,
        at: now,
        what: `${a.how} again: not entered twice.`,
      })) as never,
    );
  if (fresh.size === 0) return 0;
  const made = await su.model('marketing.journey.participant').create(
    [...fresh.values()].map((p) => ({
      journey: journey.id,
      company: journey.company,
      key: p.key,
      name: p.name,
      email: p.email,
      phone: p.phone,
      language: p.language,
      partner: p.partner,
      subscriber: p.subscriber,
      step: first,
      nextAt: now,
      enteredAt: now,
      state: 'active',
    })) as never,
  );
  const entrants = [...fresh.values()];
  await su.model('marketing.journey.move').create(
    (made.ids as unknown as number[]).map((id, n) => ({
      participant: id,
      company: journey.company,
      at: now,
      what: `Entered: ${entrants[n]?.how ?? ''}.`,
    })) as never,
  );
  await su.flush();
  return made.length;
}

/** The subscribers of the running list journeys who are not in them yet: the list's, or those on it at the start. */
async function enterFromLists(su: Env, company: number, now: Date): Promise<number> {
  let entered = 0;
  const journeys = await (
    await su.model('marketing.journey').search({
      where: { company, state: 'running', entry: { in: ['list', 'once'] } } as never,
    })
  ).load({ list: true });
  for (const j of journeys) {
    if (j.list === null) continue;
    const listName = String(j.list.name);
    const steps = await stepsOf(su, j.id as number);
    const once = j.entry === 'once';
    const since = j.startedAt === null ? now : new Date(j.startedAt as unknown as string);
    const rows = await su.sql<{
      id: number;
      key: string;
      email: string;
      phone: string | null;
      name: string | null;
      language: string;
      partner_id: number | null;
    }>`
      SELECT s.id, s.key, s.email, s.phone, s.name, s.language, s.partner_id
        FROM marketing_subscriber s
       WHERE s.list_id = ${j.list.id} AND s.state = 'subscribed'
         AND (NOT ${once}::boolean OR s.created_at <= ${since})
         AND NOT EXISTS (SELECT 1 FROM marketing_journey_participant p
                          WHERE p.journey_id = ${j.id} AND p.key = 'l:' || s.key)
       ORDER BY s.id
       LIMIT ${BATCH}`;
    entered += await enter(
      su,
      { id: j.id as number, company },
      steps[0]?.id ?? null,
      rows.map((r) => ({
        key: `l:${r.key}`,
        name: r.name,
        email: r.email,
        phone: r.phone,
        language: r.language === 'bn' ? 'bn' : 'en',
        partner: r.partner_id === null ? null : Number(r.partner_id),
        subscriber: Number(r.id),
        how: `on the list ${listName}`,
      })),
      now,
    );
  }
  return entered;
}

/** The events of each running event journey past its position: the contact of each record, once. */
async function enterFromEvents(su: Env, company: number, now: Date): Promise<number> {
  let entered = 0;
  const journeys = await su.model('marketing.journey').search({
    where: { company, state: 'running', entry: 'event' } as never,
  });
  if (journeys.length === 0 || !(await outboxExists(su))) return 0;
  for (const id of journeys.ids as unknown as number[]) {
    // One reader per journey at a time; its position read again under the lock.
    await su.sql`SELECT pg_advisory_xact_lock(hashtext(${`marketing.journey:${id}`}))`;
    const [j] = await su
      .model('marketing.journey')
      .browse([id] as never)
      .load({});
    if (j === undefined || j.state !== 'running' || j.eventModel === null) continue;
    const events = await su.sql<{ id: string; payload: unknown }>`
      SELECT id::text, payload FROM shutro_outbox
       WHERE id > ${j.position ?? '0'}::bigint AND topic = ${j.topic ?? ''} AND company_id = ${company}
       ORDER BY id LIMIT ${BATCH}`;
    if (events.length === 0) continue;
    const records = new Map<number, string>();
    for (const e of events) {
      const payload = (typeof e.payload === 'string' ? JSON.parse(e.payload) : e.payload) as {
        id?: unknown;
      } | null;
      const record = Number(payload?.id);
      if (Number.isSafeInteger(record) && record > 0) records.set(record, e.id);
    }
    // The contact of each record: the record itself when it is a contact, else its contact field.
    const field = (j.contactField ?? 'partner').trim() || 'partner';
    const contactOf = new Map<number, number>();
    if (j.eventModel === 'res.partner') for (const r of records.keys()) contactOf.set(r, r);
    else {
      const rows = await (
        su as unknown as {
          model(name: string): {
            browse(ids: readonly number[]): {
              load(fields: readonly string[]): Promise<Iterable<Record<string, unknown>>>;
            };
          };
        }
      )
        .model(j.eventModel)
        .browse([...records.keys()])
        .load([field]);
      for (const r of rows) {
        const value = r[field] as { id?: unknown } | number | null | undefined;
        const contact = Number(typeof value === 'object' && value !== null ? value.id : value);
        if (Number.isSafeInteger(contact) && contact > 0) contactOf.set(Number(r['id']), contact);
      }
    }
    const contacts = new Map(
      [
        ...(await su
          .model('res.partner')
          .browse([...new Set(contactOf.values())] as never)
          .load(['name', 'email', 'mobile', 'phone', 'lang'])),
      ].map((p) => [p.id as number, p]),
    );
    const steps = await stepsOf(su, id);
    const people: Entrant[] = [];
    for (const [record, contact] of contactOf) {
      const p = contacts.get(contact);
      if (p === undefined) continue;
      people.push({
        key: `p:${contact}`,
        name: p.name,
        email: (p.email ?? '').trim() === '' ? null : (p.email ?? '').trim(),
        phone: p.mobile ?? p.phone ?? null,
        language: p.lang === 'bn' ? 'bn' : 'en',
        partner: contact,
        subscriber: null,
        how: `by ${j.topic} of record ${record}`,
      });
    }
    entered += await enter(su, { id, company }, steps[0]?.id ?? null, people, now);
    await su
      .model('marketing.journey')
      .browse([id] as never)
      .write({ position: events[events.length - 1]?.id ?? j.position } as never);
    await su.flush();
  }
  return entered;
}

/**
 * The participants whose time has come, moved on: a batch under a lock (another server takes others), each
 * running its steps until one waits or the journey ends for it. Returns how many moved and how many messages were
 * queued.
 */
async function moveOn(
  su: Env,
  company: number,
  now: Date,
): Promise<{ moved: number; sent: number }> {
  const due = await su.sql<{ id: number }>`
    SELECT p.id FROM marketing_journey_participant p
      JOIN marketing_journey j ON j.id = p.journey_id
     WHERE p.company_id = ${company} AND j.state = 'running' AND p.state = 'active'
       AND p.next_at <= ${now}
     ORDER BY p.next_at, p.id
     LIMIT ${BATCH}
     FOR UPDATE OF p SKIP LOCKED`;
  if (due.length === 0) return { moved: 0, sent: 0 };
  const never = new Set(
    (
      await su.sql<{
        key: string;
      }>`SELECT key FROM marketing_suppression WHERE company_id = ${company}`
    ).map((r) => r.key),
  );
  const participants = await su
    .model('marketing.journey.participant')
    .browse(due.map((r) => Number(r.id)) as never)
    .load({ subscriber: true, step: true });
  const stepsByJourney = new Map<number, StepRow[]>();
  const moves: Record<string, unknown>[] = [];
  const deliveries: Record<string, unknown>[] = [];
  const campaigns = new Set<number>();
  for (const p of participants) {
    const journey = p.journey.id as number;
    if (!stepsByJourney.has(journey)) stepsByJourney.set(journey, await stepsOf(su, journey));
    const steps = stepsByJourney.get(journey) ?? [];
    let index = p.step === null ? steps.length : steps.findIndex((s) => s.id === p.step?.id);
    if (index < 0) index = steps.length;
    let state: 'active' | 'done' | 'left' = 'active';
    let reason: string | null = null;
    let nextAt: Date | null = now;
    const said = (step: StepRow | undefined, what: string) =>
      moves.push({ participant: p.id, company, step: step?.id ?? null, at: now, what });
    // At most every step once in one move: a journey has no loops.
    for (let guard = 0; guard <= steps.length; guard += 1) {
      const step = steps[index];
      if (step === undefined) {
        state = 'done';
        nextAt = null;
        said(undefined, 'Finished the journey.');
        break;
      }
      if (step.kind === 'end') {
        state = 'done';
        nextAt = null;
        said(step, `Ended at “${step.name}”.`);
        break;
      }
      if (step.kind === 'wait') {
        const hours = step.waitDays * 24 + step.waitHours;
        nextAt = new Date(now.getTime() + hours * 3_600_000);
        index += 1;
        said(step, `Waits until ${at(nextAt)}.`);
        break;
      }
      if (step.kind === 'tag') {
        if (p.partner !== null && step.tags.length > 0) {
          await su
            .model('res.partner')
            .browse([p.partner.id] as never)
            .write({ tags: { link: [...step.tags] } } as never);
          said(step, `Tagged “${step.tagNames}”.`);
        } else said(step, 'No contact to tag.');
        index += 1;
        continue;
      }
      // Send: to an address for the channel, unless the person said stop.
      const byText = step.channel !== 'email';
      const key = byText ? phoneKey(p.phone, null) : emailKey(p.email);
      const why =
        key === null
          ? byText
            ? 'No phone number for a text message.'
            : 'No email address.'
          : never.has(key) || (byText && never.has(emailKey(p.email) ?? ''))
            ? 'On the never-email list.'
            : p.subscriber !== null && p.subscriber.state !== 'subscribed'
              ? 'Unsubscribed from the list.'
              : step.campaign === null
                ? 'The step has no campaign.'
                : null;
      if (why !== null) {
        state = 'left';
        reason = why;
        nextAt = null;
        said(step, `Left: ${why}`);
        break;
      }
      deliveries.push({
        campaign: step.campaign,
        company,
        email: p.email,
        phone: byText ? key : p.phone,
        name: p.name,
        language: p.language === 'bn' ? 'bn' : 'en',
        subscriber: p.subscriber?.id ?? null,
        partner: p.partner?.id ?? null,
        variant: 'a',
        state: 'queued',
      });
      campaigns.add(step.campaign as number);
      said(step, `Sent “${step.name}”.`);
      index += 1;
    }
    await su
      .model('marketing.journey.participant')
      .browse([p.id])
      .write({
        state,
        reason,
        nextAt,
        step: state === 'active' ? (steps[index]?.id ?? null) : (p.step?.id ?? null),
      } as never);
  }
  if (deliveries.length > 0) await su.model('marketing.delivery').create(deliveries as never);
  if (moves.length > 0) await su.model('marketing.journey.move').create(moves as never);
  await su.flush();
  // Each campaign with people queued sends them, a job per run.
  for (const c of campaigns)
    await su.enqueue(SEND_JOB, { campaign: c }, { key: `${SEND_JOB}:${c}:j${now.getTime()}` });
  return { moved: participants.length, sent: deliveries.length };
}

export interface Run {
  readonly entered: number;
  readonly moved: number;
  readonly sent: number;
}

/** One run of a company's journeys: who enters, then who moves on. */
export async function runJourneys(su: Env, company: number, now: Date = new Date()): Promise<Run> {
  const fromLists = await enterFromLists(su, company, now);
  const fromEvents = await enterFromEvents(su, company, now);
  const { moved, sent } = await moveOn(su, company, now);
  return { entered: fromLists + fromEvents, moved, sent };
}
