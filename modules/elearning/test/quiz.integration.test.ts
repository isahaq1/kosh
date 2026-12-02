/**
 * Quizzes through Surveys (RFC 0038 step 10, part 2) on real PostgreSQL: a quiz lesson asks a survey's questions; a
 * course is not published over a quiz whose survey is closed; a try is started with a one-time link, never marked
 * done by hand; a failed try leaves the lesson undone and may be taken again; a passed one does the lesson and, as
 * the last required one, completes the course — scored by the server from the response, once.
 */
import { base } from '@kosh/server';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { elearning, elearningWorker } from '../src/index.js';

let erp: TestInstallation;
let drain: () => Promise<number>;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
/** The survey's public page sends its answers without a sign-in. */
const answer = async (link: string, answers: Record<number, unknown>) => {
  const res = await erp.host.server.app.inject({
    method: 'POST',
    url: link.replace(/\/page$/, ''),
    payload: { answers },
  });
  return { status: res.statusCode, json: res.json() as Json };
};

const L = '/api/v1/learning';
let course = 0;
let article = 0;
let quiz = 0;
let question = 0;
let right = 0;
let wrong = 0;

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off'; // the test drains the subscriber itself
  erp = await testInstallation({
    modules: [base, settings, elearning],
    users: {
      nafisa: ['elearning.manager', 'survey.manager'],
      tania: ['elearning.user'],
      sumi: ['elearning.user'],
    },
  });
  const worker = elearningWorker({ shutro: erp.host.server.shutro });
  drain = () => worker.drain();
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('a quiz lesson names an open survey; the course is published only then', async () => {
  const survey = await call('POST', '/api/v1/models/survey.survey', 'nafisa', {
    name: 'Fire safety quiz',
    audience: 'invited',
    questions: {
      create: [
        {
          sequence: 10,
          title: 'Which extinguisher for an electrical fire?',
          kind: 'choice',
          required: true,
          choices: {
            create: [
              { sequence: 10, label: 'CO₂', score: '10' },
              { sequence: 20, label: 'Water', score: '0' },
            ],
          },
        },
      ],
    },
  });
  expect(survey.status, JSON.stringify(survey.json)).toBe(201);
  const loaded = await call(
    'GET',
    `/api/v1/models/survey.question?filter=${encodeURIComponent(JSON.stringify({ survey: survey.json.id }))}`,
    'nafisa',
  );
  question = loaded.json.items[0].id;
  const choices = await call(
    'GET',
    `/api/v1/models/survey.choice?filter=${encodeURIComponent(JSON.stringify({ question }))}`,
    'nafisa',
  );
  right = choices.json.items.find((c: Json) => c.label === 'CO₂').id;
  wrong = choices.json.items.find((c: Json) => c.label === 'Water').id;

  // A quiz without its survey is refused.
  const made = await call('POST', '/api/v1/models/elearning.course', 'nafisa', {
    name: 'Fire safety',
    passMark: 70,
    lessons: {
      create: [
        { name: 'Extinguishers', sequence: 1, body: '<p>CO₂ for electricity.</p>' },
        { name: 'Check what you know', sequence: 2, kind: 'quiz', quiz: survey.json.id },
      ],
    },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  course = made.json.id;
  const bad = await call('POST', '/api/v1/models/elearning.lesson', 'nafisa', {
    course,
    name: 'A quiz of nothing',
    kind: 'quiz',
  });
  expect(bad.status).toBe(422);
  expect(JSON.stringify(bad.json)).toContain('names the survey');

  // The survey is still a draft: nobody could answer the quiz.
  const early = await call(
    'POST',
    `/api/v1/models/elearning.course/${course}/transitions/publish`,
    'nafisa',
  );
  expect(early.status).toBe(409);
  expect(JSON.stringify(early.json)).toContain('a survey that is open');
  expect(
    (
      await call(
        'POST',
        `/api/v1/models/survey.survey/${survey.json.id}/transitions/publish`,
        'nafisa',
      )
    ).status,
  ).toBe(200);
  const published = await call(
    'POST',
    `/api/v1/models/elearning.course/${course}/transitions/publish`,
    'nafisa',
  );
  expect(published.status, JSON.stringify(published.json)).toBe(200);
});

test('a try is started with a one-time link; a quiz is not marked done by hand', async () => {
  expect((await call('POST', `${L}/courses/${course}/enrol`, 'tania', {})).status).toBe(201);
  const view = await call('GET', `${L}/courses/${course}`, 'tania');
  [article, quiz] = view.json.lessons.map((l: Json) => l.id);
  expect(view.json.lessons[1]).toMatchObject({ kind: 'quiz', done: false });

  const byHand = await call('POST', `${L}/lessons/${quiz}/done`, 'tania', {});
  expect(byHand.status).toBe(409);
  expect(byHand.json.type).toContain('quiz');
  // Not a quiz: no try.
  expect((await call('POST', `${L}/lessons/${article}/attempt`, 'tania', {})).status).toBe(409);

  const lesson = await call('GET', `${L}/lessons/${quiz}`, 'tania');
  expect(lesson.json.quiz).toEqual({ passMark: 70, attempts: [] });
  const started = await call('POST', `${L}/lessons/${quiz}/attempt`, 'tania', {});
  expect(started.status, JSON.stringify(started.json)).toBe(201);
  expect(started.json).toMatchObject({ number: 1 });
  expect(started.json.link).toMatch(/^\/api\/v1\/public\/surveys\/[\w-]+\/page$/);
  // Started twice: the same try and link, not a second one.
  const again = await call('POST', `${L}/lessons/${quiz}/attempt`, 'tania', {});
  expect(again.status).toBe(200);
  expect(again.json).toMatchObject({ attempt: started.json.attempt, link: started.json.link });
  // Someone not enrolled starts nothing.
  expect((await call('POST', `${L}/lessons/${quiz}/attempt`, 'sumi', {})).status).toBe(403);
});

test('a failed try leaves the lesson undone and is taken again; a passed one does it and completes the course', async () => {
  const first = await call('POST', `${L}/lessons/${quiz}/attempt`, 'tania', {});
  const failed = await answer(first.json.link, { [question]: wrong });
  expect(failed.status, JSON.stringify(failed.json)).toBeLessThan(300);
  expect(await drain()).toBe(1);
  let lesson = await call('GET', `${L}/lessons/${quiz}`, 'tania');
  expect(lesson.json.done).toBe(false);
  expect(lesson.json.quiz.attempts).toEqual([
    expect.objectContaining({ number: 1, result: 'failed', percent: 0, link: null }),
  ]);
  // The link is used up.
  expect((await answer(first.json.link, { [question]: right })).status).toBeGreaterThanOrEqual(400);

  // The article first, so that the quiz is the last required lesson.
  expect((await call('POST', `${L}/lessons/${article}/done`, 'tania', {})).json).toMatchObject({
    progress: 50,
    state: 'in_progress',
  });
  const second = await call('POST', `${L}/lessons/${quiz}/attempt`, 'tania', {});
  expect(second.status).toBe(201);
  expect(second.json.number).toBe(2);
  expect(second.json.link).not.toBe(first.json.link);
  expect((await answer(second.json.link, { [question]: right })).status).toBeLessThan(300);
  expect(await drain()).toBe(1);
  // Handled once: a second drain has nothing, and nothing changes.
  expect(await drain()).toBe(0);

  lesson = await call('GET', `${L}/lessons/${quiz}`, 'tania');
  expect(lesson.json.done).toBe(true);
  expect(lesson.json.quiz.attempts.map((a: Json) => [a.number, a.result, a.percent])).toEqual([
    [1, 'failed', 0],
    [2, 'passed', 100],
  ]);
  const mine = await call('GET', '/api/v1/models/elearning.enrolment', 'tania');
  expect(mine.json.items[0]).toMatchObject({ state: 'completed', progress: 100 });
  // Passed: no third try.
  const more = await call('POST', `${L}/lessons/${quiz}/attempt`, 'tania', {});
  expect(more.status).toBe(409);
  expect(more.json.type).toContain('quiz-passed');
});

test('a try is the person’s: nobody types its result, and another learner does not see it', async () => {
  const A = '/api/v1/models/elearning.attempt';
  expect((await call('GET', A, 'tania')).json.items).toHaveLength(2);
  expect((await call('GET', A, 'sumi')).json.items).toEqual([]);
  expect((await call('GET', A, 'nafisa')).json.items).toHaveLength(2);
  const [{ id } = { id: 0 }] = await erp.host.server.driver.query<{ id: number }>({
    text: "SELECT id FROM elearning_attempt WHERE result = 'failed' LIMIT 1",
    params: [],
  });
  for (const who of ['tania', 'nafisa'])
    expect((await call('PATCH', `${A}/${id}`, who, { result: 'passed' })).status, who).toBe(403);
});
