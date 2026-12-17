/**
 * What a candidate may read and do on their own page (RFC 0021, Hiring step 2): everything as the system, for the one
 * applicant their secret link names. They see where the application stands in words written for them, the interviews
 * to come and the offer made to them — never the scorecards, the notes, the reason they were refused or a draft —;
 * they accept or decline the offer, write to the company and withdraw. Each answer is on the record and audited.
 */
import { createHash } from 'node:crypto';
import { type ChatterContext, postExternalMessage, setFollower } from '@kosh/messaging';
import { audit, HttpProblem } from '@kosh/server';
import type { Env } from './.kosh/bindings.js';
import type { CandidateView } from './page.js';

/** A candidate's secret, as it may be written in an address. */
const TOKEN = /^[A-Za-z0-9_-]{32}$/;

/** The applicant of a secret link and their company, whatever the company; null when it opens nothing. */
export async function applicantOf(
  env: Env,
  token: string,
): Promise<{ readonly id: number; readonly company: number } | null> {
  if (!TOKEN.test(token)) return null;
  const [row] = await env.sql<{ id: number; company: number }>`
    SELECT id, company_id AS company FROM hiring_applicant WHERE follow_token = ${token}`;
  return row === undefined ? null : { id: Number(row.id), company: Number(row.company) };
}

const load = async (su: Env, id: number) => {
  const [a] = await su
    .model('hiring.applicant')
    .browse([id as never])
    .load({
      stage: true,
      opening: { manager: true },
      company: { currency: true },
      employee: true,
    });
  if (a === undefined)
    throw new HttpProblem(404, 'missing-record', 'Not found', 'This link does not open anything.');
  return a;
};
type Applicant = Awaited<ReturnType<typeof load>>;

/** The offer the candidate may see: the last one made to them that was not withdrawn. */
const offerOf = async (su: Env, applicant: number) => {
  const [offer] = await su
    .model('hiring.offer')
    .search({
      where: {
        applicant: applicant as never,
        state: { in: ['offered', 'accepted', 'declined'] },
      },
      order: ['id desc'],
      limit: 1,
    })
    .then((rows) => rows.load([]));
  return offer ?? null;
};

const standingOf = (a: Applicant): CandidateView['standing'] =>
  a.employee !== null ? 'hired' : a.refused ? 'closed' : 'active';

/** The offer of an application that is still open, or of someone who accepted it. */
const shownOffer = async (su: Env, a: Applicant) => {
  const offer = await offerOf(su, a.id as number);
  return offer !== null && (standingOf(a) !== 'closed' || offer.state === 'declined')
    ? offer
    : null;
};

/** The candidate's page in `language`. `interviews`: whether Agenda's interviews are installed. */
export async function candidateView(
  raw: Env,
  id: number,
  options: { readonly language: 'en' | 'bn'; readonly interviews: boolean },
): Promise<CandidateView> {
  const su = raw.withLang(options.language === 'bn' ? 'bn_BD' : 'en_US') as Env;
  const a = await load(su, id);
  const standing = standingOf(a);
  const offer = await shownOffer(su, a);
  const meetings =
    options.interviews && standing === 'active'
      ? await su.sql<{ start: Date; location: string | null; video: string | null }>`
          SELECT e.start, coalesce(nullif(e.location, ''), r.name::text) AS location, e.video_url AS video
            FROM calendar_event e LEFT JOIN calendar_room r ON r.id = e.room_id
           WHERE e.applicant_id = ${id} AND e.state = 'confirmed' AND e.stop > now()
           ORDER BY e.start LIMIT 20`
      : [];
  return {
    company: a.company.name,
    opening: a.opening.name,
    candidate: a.name,
    appliedOn: a.createdAt.toISOString().slice(0, 10),
    standing,
    step: (a.stage?.candidateText ?? '').trim() || null,
    interviews: meetings.map((m) => ({
      start: m.start.toISOString(),
      location: m.location,
      videoUrl: m.video,
    })),
    offer:
      offer === null
        ? null
        : {
            reference: offer.name,
            state: offer.state as 'offered' | 'accepted' | 'declined',
            salary: `${a.company.currency.name} ${offer.salary
              .toFixed(2)
              .replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`,
            joiningDate: String(offer.joiningDate),
            validUntil: String(offer.validUntil),
            terms: offer.terms,
            lapsed: offer.state === 'offered' && String(offer.validUntil) < su.today(),
          },
  };
}

/** The id of the offer whose letter the candidate may download. */
export async function letterOf(su: Env, id: number): Promise<number> {
  const offer = await shownOffer(su, await load(su, id));
  if (offer === null)
    throw new HttpProblem(404, 'missing-record', 'Not found', 'There is no offer to read.');
  return offer.id as number;
}

const clip = (value: unknown, size: number): string =>
  typeof value === 'string' ? value.trim().slice(0, size) : '';
const needed = (what: string): HttpProblem =>
  new HttpProblem(422, 'invalid-answer', 'Something is missing', what);
const tooLate = (what: string): HttpProblem =>
  new HttpProblem(409, 'not-available', 'Not possible any more', what);

export type CandidateAction = 'accept' | 'decline' | 'message' | 'withdraw';

/** Does what the candidate asked on their page. */
export async function candidateDoes(
  su: Env,
  chatter: ChatterContext,
  id: number,
  action: CandidateAction,
  body: Readonly<Record<string, unknown>>,
  ip: string,
): Promise<void> {
  // One answer at a time for an applicant: a second click while the first is worked on is refused, not queued.
  const free =
    await su.sql`SELECT id FROM hiring_applicant WHERE id = ${id} FOR UPDATE SKIP LOCKED`;
  if (free.length === 0)
    throw tooLate('Your application is being updated at this moment: try again in a few seconds.');
  const a = await load(su, id);
  const who = `${a.name} (${a.email})`;
  /** On the record's thread in the candidate's name, with the opening's hiring manager following it. */
  const say = async (model: string, record: number, text: string) => {
    const manager = a.opening.manager;
    if (manager?.active)
      await setFollower(su as never, chatter, model, record, {
        user: manager.id as number,
        follow: true,
      });
    await postExternalMessage(su as never, chatter, model, record, {
      // A candidate mentions nobody: the markup stays text.
      text: text.replace(/@\[/g, '@ ['),
      authorEmail: a.email,
      authorName: a.name,
    });
  };
  const log = (
    summary: string,
    target: { model: string; id: number },
    details: Record<string, unknown> = {},
  ) =>
    audit(su as never, {
      kind: 'hiring.candidate',
      summary: `${who} ${summary} on their page.`,
      actor: null,
      company: a.company.id as number,
      targetModel: target.model,
      targetId: target.id,
      details: { action, ...details },
      ip,
    });

  if (action === 'message') {
    const text = clip(body['text'], 5000);
    if (text === '') throw needed('Write your message first.');
    await say('hiring.applicant', id, text);
    return;
  }

  if (standingOf(a) !== 'active') throw tooLate('This application is closed.');

  if (action === 'withdraw') {
    const reason = clip(body['reason'], 500);
    const why =
      reason === '' ? 'Withdrawn by the candidate' : `Withdrawn by the candidate: ${reason}`;
    const open = await su.model('hiring.offer').search({
      where: { applicant: id as never, state: { in: ['draft', 'offered', 'accepted'] } },
    });
    for (const offer of await open.load([])) {
      const one = su.model('hiring.offer').browse([offer.id]);
      if (offer.state === 'draft') await one.withdraw();
      else if (offer.state === 'offered') {
        await one.write({ declineReason: why });
        await one.decline();
      } else throw tooLate('You accepted an offer: write to us, and we will settle it with you.');
    }
    await su
      .model('hiring.applicant')
      .browse([id as never])
      .write({ refused: true, refuseReason: why });
    await say('hiring.applicant', id, `${why}.`);
    await log('withdrew the application', { model: 'hiring.applicant', id }, { reason });
    await su.flush();
    return;
  }

  const offer = await offerOf(su, id);
  if (offer === null || offer.state !== 'offered')
    throw tooLate('There is no offer waiting for your answer.');
  if (String(offer.validUntil) < su.today())
    throw tooLate(
      'The time to answer this offer has passed. Write to us if you are still interested.',
    );
  const target = { model: 'hiring.offer', id: offer.id as number };
  const one = su.model('hiring.offer').browse([offer.id]);
  // What they answered, as it was on their page: an offer made does not change, and this proves it.
  const documentHash = createHash('sha256')
    .update(
      JSON.stringify([
        offer.name,
        offer.salary.toFixed(2),
        offer.joiningDate,
        offer.validUntil,
        offer.terms,
      ]),
    )
    .digest('hex');
  if (action === 'accept') {
    const signed = clip(body['name'], 120);
    if (signed.length < 2) throw needed('Type your full name to accept the offer.');
    await one.accept();
    await say(
      target.model,
      target.id,
      `Offer accepted on the candidate’s page, signed as “${signed}”.`,
    );
    await log(`accepted offer ${offer.name}`, target, { signed, documentHash });
  } else {
    const reason = clip(body['reason'], 500);
    if (reason === '') throw needed('Please tell us why you decline the offer.');
    await one.write({ declineReason: reason });
    await one.decline();
    await say(target.model, target.id, `Offer declined on the candidate’s page: ${reason}`);
    await log(`declined offer ${offer.name}`, target, { reason, documentHash });
  }
  await su.flush();
}
