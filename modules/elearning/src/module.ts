/**
 * The data layer of Learning (RFC 0038, step 10): **courses** made of **lessons**, people **enrolled** on them,
 * and what each has **done**.
 *
 * Nobody types progress: a lesson is marked done through Learning's routes, which write as the system, and an
 * enrolment's progress, its start and its completion follow from the lessons done. The fields that say so are
 * written by the system alone, and the enrolment's steps are refused to anyone else.
 *
 * Who reads what is decided by record rules: a learner reads the published courses open to everyone and those
 * they are enrolled on, and their own enrolments and progress; Learning managers read and write everything.
 */
import { messagingShutro } from '@kosh/messaging';
import { baseShutro, emitting } from '@kosh/server';
import { orm } from '@kosh/server/orm';
import { compute, defineModel, defineModule, type Env, f, records } from './.kosh/bindings.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;
const READ = ['read'] as const;
const me = { $env: 'uid' } as const;
const USER = 'elearning.user';
const MANAGER = 'elearning.manager';
/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;

export const LEVELS = {
  beginner: 'Beginner',
  intermediate: 'Intermediate',
  advanced: 'Advanced',
} as const;

export const LESSON_KINDS = { article: 'Article', video: 'Video' } as const;

/**
 * A course a learner may see: published and open to everyone, or one they are enrolled on — a retired course too,
 * so what they did on it stays theirs to see and to finish.
 */
const visibleCourse = (prefix: '' | 'course.') => ({
  or: [
    { [`${prefix}state`]: 'published', [`${prefix}enrol`]: 'open' },
    {
      [`${prefix}state`]: { in: ['published', 'archived'] },
      [`${prefix}enrolments`]: { any: { user: me } },
    },
  ],
});

export const Course = defineModel('elearning.course', {
  label: 'Course',
  recName: 'name',
  order: ['name asc'],
  archivable: true,
  companyScoped: { required: true },
  tracking: ['name', 'state', 'enrol', 'sequential', 'responsible'],
  access: { [USER]: [...READ], [MANAGER]: [...ALL, 'export', 'import'] },
  rules: {
    learn: { groups: [USER], perms: ['read'], domain: visibleCourse('') },
    all: { groups: [MANAGER], perms: [...ALL], domain: {} },
  },
  fields: {
    name: f.char({ required: true, label: 'Title' }),
    summary: f.char({ label: 'In one line', help: 'What one learns, shown in the catalogue.' }),
    description: f.html({ label: 'About the course' }),
    topic: f.char({
      index: true,
      label: 'Topic',
      help: 'Safety, Sales, Onboarding: courses are grouped by it.',
    }),
    level: f.selection(LEVELS, {
      required: true,
      default: 'beginner',
      label: 'Level',
      help: 'How much one should know already: shown in the catalogue.',
    }),
    responsible: f.many2one('res.users', {
      required: true,
      ondelete: 'restrict',
      default: (env: Env) => orm.asId(env.uid, 'res.users'),
      label: 'Responsible',
      help: 'Who answers for the course’s content.',
    }),
    enrol: f.selection(
      { open: 'Anyone may enrol', assigned: 'Only those it is given to' },
      {
        required: true,
        default: 'open',
        label: 'Who may take it',
        help: 'Open: everyone with Learning sees it in the catalogue and enrols. Otherwise a Learning manager enrols people, and only they see it.',
      },
    ),
    sequential: f.boolean({
      default: false,
      label: 'Lessons in order',
      help: 'A lesson opens once the required lessons before it are done.',
    }),
    lessons: f.one2many('elearning.lesson', 'course', { label: 'Lessons' }),
    enrolments: f.one2many('elearning.enrolment', 'course', { label: 'Enrolments' }),
    lessonCount: f.integer({
      store: true,
      label: 'Lessons',
      help: 'How many lessons the course has.',
      ...compute('elearning.course', 'lessonCount', ['lessons'], (courses) => {
        for (const c of courses) c.lessonCount = [...c.lessons].length;
      }),
    }),
    minutes: f.integer({
      store: true,
      label: 'Minutes',
      help: 'The time the course takes: the sum of its lessons’ minutes.',
      ...compute('elearning.course', 'minutes', ['lessons.minutes'], (courses) => {
        for (const c of courses)
          c.minutes = [...c.lessons].reduce((sum, l) => sum + (l.minutes ?? 0), 0);
      }),
    }),
    state: f.state({
      states: { draft: 'Draft', published: 'Published', archived: 'Retired' },
      initial: 'draft',
      help: 'A draft is seen by Learning managers only; a published course can be taken; a retired one is taken by nobody new — those enrolled may finish it, and what they did stays.',
      transitions: {
        publish: emitting('elearning.course.published', {
          from: ['draft', 'archived'],
          to: 'published',
          guard: records('elearning.course', async (courses) =>
            [...(await courses.load(['lessonCount']))]
              .filter((c) => (c.lessonCount ?? 0) === 0)
              .map((c) => c.id),
          ),
          message: 'A course is published once it has a lesson.',
        }),
        retire: { from: ['published'], to: 'archived' },
      },
    }),
  },
});

export const Lesson = defineModel('elearning.lesson', {
  label: 'Lesson',
  recName: 'name',
  order: ['sequence asc', 'id asc'],
  archivable: true,
  access: { [USER]: [...READ], [MANAGER]: [...ALL, 'export', 'import'] },
  rules: {
    learn: { groups: [USER], perms: ['read'], domain: visibleCourse('course.') },
    all: { groups: [MANAGER], perms: [...ALL], domain: {} },
  },
  fields: {
    course: f.many2one('elearning.course', { required: true, ondelete: 'cascade', index: true }),
    name: f.char({ required: true, label: 'Title' }),
    section: f.char({
      label: 'Section',
      help: 'Lessons with the same section are shown together.',
    }),
    sequence: f.integer({ required: true, default: 10, label: 'Order' }),
    kind: f.selection(LESSON_KINDS, {
      required: true,
      default: 'article',
      label: 'Kind',
      help: 'An article is read on the page; a video is watched, with its text under it.',
    }),
    body: f.html({
      label: 'Content',
      help: 'An article’s text; for a video, what is said under it.',
    }),
    videoUrl: f.char({
      size: 500,
      label: 'Video address',
      help: 'The address of the video (https://…). A file (.mp4, .webm) plays on the page; another address opens beside it.',
    }),
    minutes: f.integer({ required: true, default: 5, label: 'Minutes' }),
    required: f.boolean({
      default: true,
      label: 'Required',
      help: 'The course is completed when its required lessons are done.',
    }),
  },
  sqlConstraints: {
    minutes: {
      check: orm.sql`minutes >= 0 AND minutes <= 600`,
      message: 'A lesson takes 0 to 600 minutes.',
    },
    videoAddress: {
      check: orm.sql`video_url IS NULL OR video_url = '' OR video_url ~* '^https://'`,
      message: 'A video’s address starts with https://.',
    },
  },
});

/** The enrolment's steps are the server's: taken as lessons are done, by nobody's hand. */
const systemOnly = records('elearning.enrolment', async (enrolments) =>
  (enrolments.env as unknown as Env).su ? [] : enrolments.ids,
);

export const Enrolment = defineModel('elearning.enrolment', {
  label: 'Enrolment',
  recName: 'name',
  order: ['id desc'],
  tracking: ['state', 'progress', 'completedAt'],
  access: { [USER]: [...READ], [MANAGER]: [...READ, 'unlink', 'export'] },
  rules: {
    own: { groups: [USER], perms: ['read'], domain: { user: me } },
    all: { groups: [MANAGER], perms: ['read', 'unlink'], domain: {} },
  },
  fields: {
    name: f.char({
      store: true,
      label: 'Enrolment',
      help: 'The person and the course.',
      ...compute('elearning.enrolment', 'name', ['user.name', 'course.name'], (enrolments) => {
        for (const e of enrolments) e.name = `${e.user?.name ?? ''} · ${e.course?.name ?? ''}`;
      }),
    }),
    course: f.many2one('elearning.course', { required: true, ondelete: 'restrict', index: true }),
    user: f.many2one('res.users', {
      required: true,
      ondelete: 'cascade',
      index: true,
      label: 'Person',
    }),
    progress: f.integer({
      required: true,
      default: 0,
      label: 'Progress %',
      help: 'The share of the course’s required lessons that are done.',
      groups: { write: [...SYSTEM] },
    }),
    startedAt: f.datetime({ label: 'Started', groups: { write: [...SYSTEM] } }),
    completedAt: f.datetime({ label: 'Completed', groups: { write: [...SYSTEM] } }),
    done: f.one2many('elearning.progress', 'enrolment', { label: 'Lessons done' }),
    state: f.state({
      states: { enrolled: 'Enrolled', in_progress: 'In progress', completed: 'Completed' },
      initial: 'enrolled',
      help: 'Enrolled until the first lesson is done, in progress until the last required one is; then completed. The server moves it.',
      transitions: {
        start: {
          from: ['enrolled'],
          to: 'in_progress',
          guard: systemOnly,
          message: 'An enrolment starts by itself with its first lesson done.',
        },
        complete: emitting('elearning.course.completed', {
          from: ['enrolled', 'in_progress'],
          to: 'completed',
          guard: systemOnly,
          message: 'An enrolment is completed by itself once every required lesson is done.',
        }),
      },
    }),
  },
  sqlConstraints: {
    once: {
      unique: ['course', 'user'],
      message: 'This person is enrolled on this course already.',
    },
    progress: {
      check: orm.sql`progress >= 0 AND progress <= 100`,
      message: 'Progress is 0 to 100 %.',
    },
  },
});

export const Progress = defineModel('elearning.progress', {
  label: 'Lesson done',
  order: ['id asc'],
  access: { [USER]: [...READ], [MANAGER]: [...READ, 'export'] },
  rules: {
    own: { groups: [USER], perms: ['read'], domain: { 'enrolment.user': me } },
    all: { groups: [MANAGER], perms: ['read'], domain: {} },
  },
  fields: {
    enrolment: f.many2one('elearning.enrolment', {
      required: true,
      ondelete: 'cascade',
      index: true,
    }),
    lesson: f.many2one('elearning.lesson', { required: true, ondelete: 'restrict', index: true }),
    doneAt: f.datetime({ required: true, label: 'Done' }),
  },
  sqlConstraints: {
    once: { unique: ['enrolment', 'lesson'], message: 'This lesson is done already.' },
  },
});

export const elearningShutro = defineModule({
  name: 'elearning',
  version: '0.1.0',
  depends: [baseShutro, messagingShutro],
  groups: [
    orm.defineGroup({ code: USER, label: 'Learning: take courses', implies: ['base.user'] }),
    orm.defineGroup({ code: MANAGER, label: 'Learning manager', implies: [USER] }),
  ],
  models: [Course, Lesson, Enrolment, Progress],
});
