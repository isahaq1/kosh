/**
 * Learning on real PostgreSQL (RFC 0038 step 10, part 1): a manager writes and publishes a course; a learner sees
 * what is published and open, enrols, takes the lessons in order — a locked lesson is refused —, and the server
 * records progress, the start and the completion, once; nobody types progress, not even a manager; a person's
 * learning is theirs; a course given by the manager is seen only by those it is given to.
 */
import { base } from '@kosh/server';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { elearning, lessonsFor, progressOf } from '../src/index.js';

let erp: TestInstallation;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method as 'GET', url, as, payload)) as { status: number; json: Json };

const C = '/api/v1/models/elearning.course';
const L = '/api/v1/learning';
let fire = 0;
let lessons: number[] = [];
let selling = 0;

beforeAll(async () => {
  erp = await testInstallation({
    modules: [base, settings, elearning],
    users: {
      nafisa: ['elearning.manager'],
      rahim: ['elearning.user'],
      sumi: ['elearning.user'],
      tania: ['elearning.user'],
      bob: [],
    },
  });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('what is open and what is locked, and the share done, are worked out from the lessons', () => {
  const row = (id: number, required = true) => ({
    id,
    name: `L${id}`,
    section: null,
    kind: 'article',
    minutes: 5,
    required,
  });
  const rows = [row(1), row(2), row(3, false), row(4)];
  // In order: after the first undone required lesson, the rest are locked.
  expect(lessonsFor(rows, new Set([1]), true).map((l) => [l.done, l.locked])).toEqual([
    [true, false],
    [false, false],
    [false, true],
    [false, true],
  ]);
  expect(lessonsFor(rows, new Set(), false).every((l) => !l.locked)).toBe(true);
  // Optional lessons do not count: two of three required.
  expect(progressOf(rows, new Set([1, 2, 3]))).toBe(66);
  expect(progressOf(rows, new Set([1, 2, 4]))).toBe(100);
  expect(progressOf([row(1, false), row(2, false)], new Set([1]))).toBe(50);
  expect(progressOf([], new Set())).toBe(0);
});

test('a manager writes a course and publishes it once it has a lesson; a learner cannot write one', async () => {
  expect((await call('POST', C, 'rahim', { name: 'Mine' })).status).toBe(403);
  const empty = await call('POST', C, 'nafisa', { name: 'Empty course' });
  expect(empty.status, JSON.stringify(empty.json)).toBe(201);
  const refused = await call('POST', `${C}/${empty.json.id}/transitions/publish`, 'nafisa');
  expect(refused.status).toBe(409);
  expect(JSON.stringify(refused.json)).toContain('once it has a lesson');

  const made = await call('POST', C, 'nafisa', {
    name: 'Fire safety at work',
    summary: 'What to do when the alarm sounds.',
    topic: 'Safety',
    sequential: true,
    lessons: {
      create: [
        { name: 'Why fires start', sequence: 1, minutes: 5, body: '<p>Electricity.</p>' },
        { name: 'When the alarm sounds', sequence: 2, minutes: 10, body: '<p>Leave.</p>' },
        { name: 'Further reading', sequence: 3, minutes: 2, required: false },
        {
          name: 'Using an extinguisher',
          sequence: 4,
          kind: 'video',
          minutes: 8,
          videoUrl: 'https://example.com/extinguisher.mp4',
        },
      ],
    },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  fire = made.json.id;
  // A draft is not in a learner's catalogue.
  expect((await call('GET', `${L}/catalogue`, 'rahim')).json.courses).toEqual([]);
  expect((await call('GET', `${L}/courses/${fire}`, 'rahim')).status).toBe(404);
  const published = await call('POST', `${C}/${fire}/transitions/publish`, 'nafisa');
  expect(published.status, JSON.stringify(published.json)).toBe(200);
  expect(published.json).toMatchObject({ state: 'published', lessonCount: 4, minutes: 25 });
  // A video's address is https.
  const bad = await call('POST', '/api/v1/models/elearning.lesson', 'nafisa', {
    course: fire,
    name: 'Bad video',
    kind: 'video',
    videoUrl: 'javascript:alert(1)',
  });
  expect(bad.status).toBe(422);

  // A course given by the manager: published, but not for everyone.
  const given = await call('POST', C, 'nafisa', {
    name: 'Selling to key accounts',
    enrol: 'assigned',
    lessons: { create: [{ name: 'Before the meeting', sequence: 1 }] },
  });
  selling = given.json.id;
  expect((await call('POST', `${C}/${selling}/transitions/publish`, 'nafisa')).status).toBe(200);
});

test('the catalogue shows what is published and open; the course, its plan before enrolling', async () => {
  const catalogue = await call('GET', `${L}/catalogue`, 'rahim');
  expect(catalogue.status, JSON.stringify(catalogue.json)).toBe(200);
  expect(catalogue.json.courses).toEqual([
    expect.objectContaining({
      id: fire,
      name: 'Fire safety at work',
      topic: 'Safety',
      lessons: 4,
      minutes: 25,
      enrolment: null,
    }),
  ]);
  const view = await call('GET', `${L}/courses/${fire}`, 'rahim');
  expect(view.status).toBe(200);
  expect(view.json.enrolment).toBeNull();
  expect(view.json.lessons.map((l: Json) => l.name)).toEqual([
    'Why fires start',
    'When the alarm sounds',
    'Further reading',
    'Using an extinguisher',
  ]);
  lessons = view.json.lessons.map((l: Json) => l.id);
  // Not enrolled: no lesson is open, and its content is refused.
  expect(view.json.lessons.every((l: Json) => l.locked)).toBe(true);
  const closed = await call('GET', `${L}/lessons/${lessons[0]}`, 'rahim');
  expect(closed.status).toBe(403);
  expect(closed.json.type).toContain('not-enrolled');
  // Someone without Learning gets nothing.
  expect((await call('GET', `${L}/catalogue`, 'bob')).status).toBe(403);
});

test('enrolled once; lessons in order; the server records progress, the start and the completion', async () => {
  const enrolled = await call('POST', `${L}/courses/${fire}/enrol`, 'rahim', {});
  expect(enrolled.status, JSON.stringify(enrolled.json)).toBe(201);
  expect((await call('POST', `${L}/courses/${fire}/enrol`, 'rahim', {})).status).toBe(200);

  // In order: the second lesson is not open yet — to read or to mark done.
  const locked = await call('GET', `${L}/lessons/${lessons[1]}`, 'rahim');
  expect(locked.status).toBe(409);
  expect(locked.json.type).toContain('lesson-locked');
  expect((await call('POST', `${L}/lessons/${lessons[1]}/done`, 'rahim', {})).status).toBe(409);

  const first = await call('GET', `${L}/lessons/${lessons[0]}`, 'rahim');
  expect(first.status, JSON.stringify(first.json)).toBe(200);
  expect(first.json).toMatchObject({
    name: 'Why fires start',
    body: '<p>Electricity.</p>',
    done: false,
  });
  const done1 = await call('POST', `${L}/lessons/${lessons[0]}/done`, 'rahim', {});
  expect(done1.status, JSON.stringify(done1.json)).toBe(200);
  expect(done1.json).toMatchObject({ progress: 33, state: 'in_progress', next: lessons[1] });
  // Marked twice: counted once.
  const again = await call('POST', `${L}/lessons/${lessons[0]}/done`, 'rahim', {});
  expect(again.json).toMatchObject({ progress: 33, state: 'in_progress' });

  const done2 = await call('POST', `${L}/lessons/${lessons[1]}/done`, 'rahim', {});
  expect(done2.json).toMatchObject({ progress: 66, next: lessons[2] });
  // The optional lesson does not hold the last one back, and is not needed to complete.
  const last = await call('POST', `${L}/lessons/${lessons[3]}/done`, 'rahim', {});
  expect(last.status, JSON.stringify(last.json)).toBe(200);
  expect(last.json).toMatchObject({ progress: 100, state: 'completed', next: lessons[2] });
  // The optional one afterwards changes nothing.
  const extra = await call('POST', `${L}/lessons/${lessons[2]}/done`, 'rahim', {});
  expect(extra.json).toMatchObject({ progress: 100, state: 'completed', next: null });

  const mine = await call('GET', '/api/v1/models/elearning.enrolment', 'rahim');
  expect(mine.json.items).toHaveLength(1);
  expect(mine.json.items[0]).toMatchObject({ state: 'completed', progress: 100 });
  expect(mine.json.items[0].startedAt).toBeTruthy();
  expect(mine.json.items[0].completedAt).toBeTruthy();
  // Said once to the other apps.
  const events = await erp.host.server.driver.query<{ payload: Json }>({
    text: "SELECT payload FROM shutro_outbox WHERE topic = 'elearning.course.completed'",
    params: [],
  });
  expect(events).toHaveLength(1);
  const catalogue = await call('GET', `${L}/catalogue`, 'rahim');
  expect(catalogue.json.courses[0].enrolment).toMatchObject({ state: 'completed', progress: 100 });
});

test('nobody types progress: not the learner, not a manager, and the steps are the server’s', async () => {
  const [{ id } = { id: 0 }] = await erp.host.server.driver.query<{ id: number }>({
    text: 'SELECT id FROM elearning_enrolment LIMIT 1',
    params: [],
  });
  const E = '/api/v1/models/elearning.enrolment';
  for (const who of ['rahim', 'nafisa']) {
    expect((await call('PATCH', `${E}/${id}`, who, { progress: 10 })).status, who).toBe(403);
    expect((await call('POST', E, who, { course: selling, user: 1 })).status, who).toBe(403);
    expect(
      (
        await call('POST', '/api/v1/models/elearning.progress', who, {
          enrolment: id,
          lesson: lessons[0],
          doneAt: new Date().toISOString(),
        })
      ).status,
      who,
    ).toBe(403);
  }
  // A new enrolment's steps, by hand: refused.
  expect((await call('POST', `${L}/courses/${fire}/enrol`, 'sumi', {})).status).toBe(201);
  const [{ id: hers } = { id: 0 }] = await erp.host.server.driver.query<{ id: number }>({
    text: 'SELECT id FROM elearning_enrolment ORDER BY id DESC LIMIT 1',
    params: [],
  });
  for (const who of ['sumi', 'nafisa']) {
    const forced = await call('POST', `${E}/${hers}/transitions/complete`, who);
    expect([403, 422], `${who}: ${JSON.stringify(forced.json)}`).toContain(forced.status);
  }
  const [{ state } = { state: '' }] = await erp.host.server.driver.query<{ state: string }>({
    text: 'SELECT state FROM elearning_enrolment WHERE id = $1',
    params: [hers],
  });
  expect(state).toBe('enrolled');
});

test('a person’s learning is theirs: another learner sees neither the enrolment nor what was done', async () => {
  const hers = await call('GET', '/api/v1/models/elearning.enrolment', 'sumi');
  expect(hers.json.items).toHaveLength(1);
  expect(hers.json.items[0].progress).toBe(0);
  const [{ id } = { id: 0 }] = await erp.host.server.driver.query<{ id: number }>({
    text: 'SELECT id FROM elearning_enrolment ORDER BY id LIMIT 1',
    params: [],
  });
  expect((await call('GET', `/api/v1/models/elearning.enrolment/${id}`, 'sumi')).status).toBe(403);
  expect((await call('GET', '/api/v1/models/elearning.progress', 'sumi')).json.items).toEqual([]);
  // The manager sees everybody's.
  expect(
    (await call('GET', '/api/v1/models/elearning.enrolment', 'nafisa')).json.items,
  ).toHaveLength(2);
});

test('a course given by the manager: seen only by those it is given to; only a manager gives it', async () => {
  expect((await call('GET', `${L}/courses/${selling}`, 'rahim')).status).toBe(404);
  expect((await call('POST', `${L}/courses/${selling}/enrol`, 'rahim', {})).status).toBe(404);
  const [{ id: rahim } = { id: 0 }] = await erp.host.server.driver.query<{ id: number }>({
    text: "SELECT id FROM res_users WHERE login = 'rahim'",
    params: [],
  });
  expect(
    (await call('POST', `${L}/courses/${selling}/assign`, 'rahim', { users: [rahim] })).status,
  ).toBe(403);
  expect(
    (await call('POST', `${L}/courses/${selling}/assign`, 'nafisa', { users: [999_999] })).status,
  ).toBe(422);
  const given = await call('POST', `${L}/courses/${selling}/assign`, 'nafisa', { users: [rahim] });
  expect(given.status, JSON.stringify(given.json)).toBe(200);
  expect(given.json).toEqual({ enrolled: 1 });
  // Given twice: enrolled once.
  expect(
    (await call('POST', `${L}/courses/${selling}/assign`, 'nafisa', { users: [rahim] })).json,
  ).toEqual({ enrolled: 0 });
  const now = await call('GET', `${L}/catalogue`, 'rahim');
  expect(now.json.courses.map((c: Json) => c.name)).toContain('Selling to key accounts');
  // Sumi, who was not given it, still does not see it.
  expect(
    (await call('GET', `${L}/catalogue`, 'sumi')).json.courses.map((c: Json) => c.name),
  ).toEqual(['Fire safety at work']);
  // Its own enrolment refused: one does not enrol oneself on it.
  expect((await call('POST', `${L}/courses/${selling}/enrol`, 'rahim', {})).status).toBe(403);
});

test('a retired course is taken by nobody new; those enrolled still see it and may finish', async () => {
  expect((await call('POST', `${C}/${fire}/transitions/retire`, 'nafisa')).status).toBe(200);
  // Tania, who never enrolled: it is not there for her, to see or to enrol on.
  expect((await call('GET', `${L}/catalogue`, 'tania')).json.courses).toEqual([]);
  expect((await call('GET', `${L}/courses/${fire}`, 'tania')).status).toBe(404);
  expect((await call('POST', `${L}/courses/${fire}/enrol`, 'tania', {})).status).toBe(404);
  // Sumi, enrolled before: still hers, and she finishes a lesson.
  const hers = await call('GET', `${L}/catalogue`, 'sumi');
  expect(hers.status, JSON.stringify(hers.json)).toBe(200);
  expect(hers.json.courses.map((c: Json) => c.name)).toEqual(['Fire safety at work']);
  const done = await call('POST', `${L}/lessons/${lessons[0]}/done`, 'sumi', {});
  expect(done.status, JSON.stringify(done.json)).toBe(200);
  expect(done.json).toMatchObject({ progress: 33, state: 'in_progress' });
  // What Rahim did stays.
  const kept = await call('GET', '/api/v1/models/elearning.enrolment', 'nafisa');
  expect(kept.json.items.filter((e: Json) => e.state === 'completed')).toHaveLength(1);
});
