/**
 * Ask Knowledge (RFC 0038): `POST /api/v1/knowledge/ask { question }` answers a question from the articles the
 * person asking may read — found by the database by the question's words, kept only where their record rules
 * allow —, through the AI assistant (RFC 0013) when it is installed, switched on for the company and within its
 * budget. The answer names the articles it comes from; no other article is ever named. Nothing is called when no
 * article has the question's words, and no transaction stays open while the model answers.
 */
import { assistantService, languageName } from '@kosh/assistant';
import { HttpProblem, htmlToText, type ModuleContext } from '@kosh/server';
import type { Env } from './.kosh/bindings.js';
import {
  ANSWER_SCHEMA,
  type ArticleText,
  articlesText,
  askInstructions,
  MAX_ARTICLES,
  MAX_QUESTION,
  questionText,
  readAnswer,
  wordsOf,
} from './ask.js';

/** What a question comes to. `state` says why there is no answer: the assistant off, over budget, failed. */
/** An article found, with its icon for the answer's sources. */
type Found = ArticleText & { readonly icon: string | null };

export interface AskAnswer {
  readonly state: 'ok' | 'off' | 'budget' | 'refused' | 'failed';
  /** Whether the articles answer it. */
  readonly found: boolean;
  readonly answer: string | null;
  readonly sources: readonly {
    readonly id: number;
    readonly name: string;
    readonly icon: string | null;
  }[];
  /** How many articles the assistant read. */
  readonly read: number;
}

export function registerAskRoute(context: ModuleContext): void {
  const { app } = context;
  app.post('/api/v1/knowledge/ask', async (request) => {
    const asked = (request.body as { question?: unknown } | null)?.question;
    const question = typeof asked === 'string' ? asked.trim() : '';
    if (question.length < 3 || question.length > MAX_QUESTION)
      throw new HttpProblem(
        400,
        'invalid-question',
        'Invalid question',
        `Ask in 3 to ${MAX_QUESTION} characters.`,
      );
    const service = assistantService(context);

    // What the person may read that has the question's words, best first — in one transaction, as them.
    const read = await request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const company = env.companyId as number;
        const words = wordsOf(question);
        const base = { company, uid: env.uid as number, lang: env.lang ?? null };
        if (words.length === 0) return { ...base, companyName: '', articles: [] as Found[] };
        const patterns = words.map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        const { found, companyName } = await env.asSuperuser(
          { reason: 'knowledge: ask' },
          async (su) => ({
            found: await su.sql<{ id: number }>`
              SELECT a.id FROM knowledge_article a,
                LATERAL (SELECT regexp_replace(coalesce(a.body, ''), '<[^>]*>', ' ', 'g') AS text) t,
                LATERAL (SELECT
                  (SELECT count(*) FROM unnest(${patterns}::text[]) p WHERE a.name ILIKE p) * 3
                  + (SELECT count(*) FROM unnest(${patterns}::text[]) p WHERE t.text ILIKE p) AS score) s
               WHERE a.company_id = ${company} AND a.active AND s.score > 0
               ORDER BY s.score DESC, a.id DESC
               LIMIT ${MAX_ARTICLES * 5}`,
            companyName: String(
              [
                ...(await su
                  .model('res.company')
                  .browse([company as never])
                  .load(['name'])),
              ][0]?.name ?? '',
            ),
          }),
        );
        if (found.length === 0) return { ...base, companyName, articles: [] as Found[] };
        const readable = await env
          .model('knowledge.article')
          .search({ where: { id: { in: found.map((r) => Number(r.id)) } } as never })
          .then((r) => r.load(['name', 'icon', 'body']))
          .then((r) => r.load({ parent: true }));
        const order = new Map(found.map((r, i) => [Number(r.id), i]));
        const articles = [...readable]
          .sort((a, b) => (order.get(a.id as number) ?? 0) - (order.get(b.id as number) ?? 0))
          .slice(0, MAX_ARTICLES)
          .map((a) => ({
            id: a.id as number,
            name: a.name,
            icon: a.icon ?? null,
            path: a.parent === null ? [] : [a.parent.name],
            text: htmlToText(a.body ?? ''),
          }));
        return { ...base, companyName, articles };
      },
      { write: true },
    );

    const nothing = (state: AskAnswer['state'], readCount = 0): AskAnswer => ({
      state,
      found: false,
      answer: null,
      sources: [],
      read: readCount,
    });
    if (service === null) return nothing('off');
    const ready = await service.ready(read.company);
    if (ready !== 'ok') return nothing(ready);
    // No article has the question's words: nothing to read, nothing asked.
    if (read.articles.length === 0) return nothing('ok');

    const given = articlesText(read.articles);
    const result = await service.json(
      {
        company: read.company,
        feature: 'knowledge',
        resModel: 'knowledge.article',
        user: read.uid,
      },
      {
        system: askInstructions({ company: read.companyName, articles: given.text }),
        user: questionText(question, languageName(read.lang)),
        schema: ANSWER_SCHEMA,
        effort: 'low',
        maxTokens: 900,
      },
    );
    if (!result.ok) return nothing(result.why, given.ids.length);
    const answer = readAnswer(result.data, given.ids);
    if (answer === null) return nothing('failed', given.ids.length);
    const byId = new Map(read.articles.map((a) => [a.id, a]));
    return {
      state: 'ok',
      found: answer.found,
      answer: answer.answer,
      sources: answer.sources.map((id) => {
        const a = byId.get(id);
        return { id, name: a?.name ?? '', icon: a?.icon ?? null };
      }),
      read: given.ids.length,
    } satisfies AskAnswer;
  });
}
