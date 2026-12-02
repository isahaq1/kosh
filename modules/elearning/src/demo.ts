/**
 * Learning's demo data (RFC 0008 §5.8): a published safety course open to everyone, taken in order, that Rahim is
 * half way through; a sales course given to him by the manager, completed; and a draft still being written.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';
import { lessonRows, recordLessonDone } from './routes.js';

const NAFISA = { login: 'nafisa', name: 'Nafisa Haque', groups: ['elearning.manager'] } as const;
const RAHIM = { login: 'rahim', name: 'Rahim Uddin', groups: ['elearning.user'] } as const;

export async function elearningDemo(ctx: DemoContext): Promise<string> {
  const rahim = await ctx.as(RAHIM, async (raw) => (raw as Env).uid as unknown as number);
  const made = await ctx.as(NAFISA, async (raw) => {
    const env = raw as Env;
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
    return { fire, selling };
  });
  if (made === null) return 'Learning: nothing made';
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
    for (const lesson of sellingLessons)
      await recordLessonDone(su, onSelling, lesson.id, sellingLessons);
  });
  return 'Learning: a fire safety course open to everyone that Rahim is half way through, a sales course given to him and completed, and a draft';
}
