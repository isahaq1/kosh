/**
 * Learning's demo data (RFC 0008 §5.8): a published safety course open to everyone, taken in order, that Rahim is
 * half way through; a sales course given to him by the manager, with a quiz he passed at his second try, completed;
 * and a draft still being written.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { submitSurvey } from '@kosh/survey';
import type { Env } from './.kosh/bindings.js';
import { lessonRows, recordLessonDone, recordQuizResponse, startAttempt } from './routes.js';

const NAFISA = {
  login: 'nafisa',
  name: 'Nafisa Haque',
  groups: ['elearning.manager', 'survey.manager'],
} as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['elearning.user'] } as const;

export async function elearningDemo(ctx: DemoContext): Promise<string> {
  const rahim = await ctx.as(RAHIM, async (raw) => (raw as Env).uid as unknown as number);
  const made = await ctx.as(NAFISA, async (raw) => {
    const env = raw as Env;
    // The sales course's quiz: a survey whose choices give points.
    const quizzes = await env.model('survey.survey').create([
      {
        name: 'Key accounts: check what you know',
        description: 'Two questions on the course.',
        audience: 'invited',
        questions: {
          create: [
            {
              sequence: 10,
              title: 'What do you read before meeting a key account?',
              kind: 'choice',
              required: true,
              choices: {
                create: [
                  { sequence: 10, label: 'Its last orders and open invoices', score: '10' },
                  { sequence: 20, label: 'Nothing: the meeting will tell', score: '0' },
                ],
              },
            },
            {
              sequence: 20,
              title: 'When do you write down what was agreed?',
              kind: 'choice',
              required: true,
              choices: {
                create: [
                  { sequence: 10, label: 'The same day', score: '10' },
                  { sequence: 20, label: 'At the end of the month', score: '0' },
                ],
              },
            },
          ],
        },
      },
    ] as never);
    const quizId = quizzes.ids[0] as number;
    await env.flush(); // the questions are saved before the survey opens: an open survey's questions are fixed
    await env
      .model('survey.survey')
      .browse([quizId] as never)
      .publish();
    const [quizLoaded] = await env
      .model('survey.survey')
      .browse([quizId] as never)
      .load({ questions: { choices: true } });
    // Each question with its right and its wrong choice.
    const questions = [...(quizLoaded?.questions ?? [])].map((q) => {
      const choices = [...q.choices].sort((a, b) => Number(b.score ?? 0) - Number(a.score ?? 0));
      return {
        id: q.id as number,
        right: choices[0]?.id as number,
        wrong: choices[choices.length - 1]?.id as number,
      };
    });
    const courses = await env.model('elearning.course').create([
      {
        name: 'Fire safety at work',
        summary: 'What to do when the alarm sounds, and how to keep it from sounding.',
        topic: 'Safety',
        level: 'beginner',
        enrol: 'open',
        sequential: true,
        description:
          '<p>Every person in the building takes this course. It takes half an hour.</p><ul><li>Where the exits and the assembly point are</li><li>Which extinguisher for which fire</li><li>Who calls whom</li></ul>',
        lessons: {
          create: [
            {
              name: 'Why fires start',
              section: 'Before a fire',
              sequence: 1,
              kind: 'article',
              minutes: 5,
              body: '<p>Most fires at work start from <strong>electricity</strong>, <strong>heat left unattended</strong> or <strong>things stored where they should not be</strong>.</p><p>Look around your desk: a loaded extension lead, a heater under paper, boxes in front of a panel.</p>',
            },
            {
              name: 'Keeping the exits clear',
              section: 'Before a fire',
              sequence: 2,
              kind: 'article',
              minutes: 5,
              body: '<p>An exit is clear when two people can walk through it side by side, in the dark.</p><ol><li>Nothing stored in corridors or stairwells.</li><li>Fire doors closed, never wedged open.</li><li>The assembly point is the car park by the main gate.</li></ol>',
            },
            {
              name: 'When the alarm sounds',
              section: 'During a fire',
              sequence: 3,
              kind: 'article',
              minutes: 10,
              body: '<p>Leave at once by the nearest exit. Do not take the lift, do not go back for anything.</p><p>At the assembly point, tell your floor warden you are there.</p>',
            },
            {
              name: 'Using an extinguisher',
              section: 'During a fire',
              sequence: 4,
              kind: 'video',
              minutes: 8,
              videoUrl: 'https://example.com/training/extinguisher.mp4',
              body: '<p>Pull the pin, aim at the base, squeeze, sweep. Only a small fire, and only with your back to an exit.</p>',
            },
            {
              name: 'Further reading',
              section: 'After',
              sequence: 5,
              kind: 'article',
              minutes: 2,
              required: false,
              body: '<p>The building’s fire plan hangs by each lift. The floor wardens are listed on the notice board.</p>',
            },
          ],
        },
      },
      {
        name: 'Selling to key accounts',
        summary: 'How we prepare, meet and follow up our largest customers.',
        topic: 'Sales',
        level: 'intermediate',
        enrol: 'assigned',
        description: '<p>For the sales team: given by the sales manager.</p>',
        lessons: {
          create: [
            {
              name: 'Before the meeting',
              sequence: 1,
              kind: 'article',
              minutes: 10,
              body: '<p>Read the account’s last three orders and its open invoices. Know who signs.</p>',
            },
            {
              name: 'After the meeting',
              sequence: 2,
              kind: 'article',
              minutes: 10,
              body: '<p>Write what was agreed on the deal the same day, and schedule the next step.</p>',
            },
            {
              name: 'Check what you know',
              sequence: 3,
              kind: 'quiz',
              minutes: 5,
              quiz: quizId,
            },
          ],
        },
      },
      {
        name: 'Onboarding: your first week',
        summary: 'Still being written.',
        topic: 'Onboarding',
        level: 'beginner',
        enrol: 'open',
        lessons: {
          create: [
            {
              name: 'Welcome',
              sequence: 1,
              kind: 'article',
              minutes: 3,
              body: '<p>Welcome to Padma Traders.</p>',
            },
          ],
        },
      },
    ] as never);
    const [fire, selling] = courses.ids as readonly number[];
    if (fire === undefined || selling === undefined) return null;
    await env
      .model('elearning.course')
      .browse([fire, selling] as never)
      .publish();
    await env.flush();
    return { fire, selling, quizId, questions };
  });
  if (made === null) return 'Learning: nothing made';
  const courses = made;
  // What Rahim did, recorded the way the routes record it: as the system.
  await ctx.system('learning demo: enrolments and lessons done', async (raw) => {
    const su = raw as Env;
    const enrolments = await su.model('elearning.enrolment').create([
      { course: made.fire, user: rahim },
      { course: made.selling, user: rahim },
    ] as never);
    await su.flush();
    const [onFire, onSelling] = enrolments.ids as readonly number[];
    if (onFire === undefined || onSelling === undefined) return;
    const fireLessons = await lessonRows(su, made.fire);
    for (const lesson of fireLessons.slice(0, 2))
      await recordLessonDone(su, onFire, lesson.id, fireLessons);
    const sellingLessons = await lessonRows(su, made.selling);
    for (const lesson of sellingLessons.filter((l) => l.kind !== 'quiz'))
      await recordLessonDone(su, onSelling, lesson.id, sellingLessons);
    // The quiz: a first try with one wrong answer (50 %), a second all right — scored from the responses.
    const quizLesson = sellingLessons.find((l) => l.kind === 'quiz');
    if (quizLesson === undefined) return;
    for (const [number, allRight] of [
      [1, false],
      [2, true],
    ] as const) {
      const started = await startAttempt(su, {
        enrolment: onSelling,
        lesson: quizLesson.id,
        quiz: made.quizId,
        course: made.selling,
        user: rahim,
        number,
        lang: 'en',
      });
      const key = /surveys\/([^/]+)\/page$/.exec(started.link ?? '')?.[1];
      if (key === undefined) return;
      const sent = await submitSurvey(su as never, key, {
        answers: Object.fromEntries(
          made.questions.map((q, i) => [q.id, allRight || i === 0 ? q.right : q.wrong]),
        ),
      });
      if (sent.ok) await recordQuizResponse(su, sent.response);
    }
  });
  // Fire safety is mandatory for Rahim: his enrolment, half done, gets its due date.
  await ctx.as(NAFISA, async (raw) => {
    const env = raw as Env;
    const made = await env.model('elearning.assignment').create([
      {
        name: 'Fire safety for everyone',
        course: courses.fire,
        dueDays: 30,
        users: { set: [rahim] },
      },
    ] as never);
    await env.flush();
    await env
      .model('elearning.assignment')
      .browse(made.ids as never)
      .activate();
    await env.flush();
  });
  return 'Learning: a fire safety course open to everyone that Rahim is half way through, a sales course given to him and completed with its quiz passed at the second try, a fire safety assignment that makes it mandatory for him, and a draft';
}
