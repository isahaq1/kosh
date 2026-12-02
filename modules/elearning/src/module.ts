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
import { surveyShutro } from '@kosh/survey';
import {
  compute,
  defineModel,
  defineModule,
  type Env,
  f,
  method,
  records,
} from './.kosh/bindings.js';
import { applyAssignment } from './training.js';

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

export const LESSON_KINDS = { article: 'Article', video: 'Video', quiz: 'Quiz' } as const;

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
  sqlConstraints: {
    passMark: {
      check: orm.sql`pass_mark BETWEEN 0 AND 100`,
      message: 'A pass mark is from 0 to 100.',
    },
    validMonths: {
      check: orm.sql`valid_months IS NULL OR valid_months BETWEEN 1 AND 120`,
      message: 'A certificate is valid for 1 to 120 months, or for good.',
    },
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
    passMark: f.integer({
      required: true,
      default: 70,
      label: 'Pass mark %',
      help: 'A quiz of the course is passed at this share of its points or more.',
    }),
    validMonths: f.integer({
      label: 'Certificate valid for (months)',
      help: 'How long a completion counts: fire safety for 12 months, a licence for 36. Empty: for good. After that the certificate lapses and the course is taken again.',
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
          guard: records('elearning.course', async (courses) => {
            const empty = [...(await courses.load(['lessonCount']))]
              .filter((c) => (c.lessonCount ?? 0) === 0)
              .map((c) => c.id);
            // A quiz that cannot be answered would close the course behind it: its survey is open.
            const closed = await (courses.env as unknown as Env).asSuperuser(
              { reason: 'learning: quizzes of a course to publish' },
              (su) =>
                su.sql<{ id: number }>`
                  SELECT DISTINCT l.course_id AS id
                    FROM elearning_lesson l
                    LEFT JOIN survey_survey s ON s.id = l.quiz_id
                   WHERE l.course_id = ANY(${courses.ids.map(Number)}::bigint[]) AND l.active
                     AND l.kind = 'quiz' AND (s.id IS NULL OR s.state <> 'open')`,
            );
            return [...new Set([...empty, ...closed.map((c) => Number(c.id))])] as never;
          }),
          message:
            'A course is published once it has a lesson, and each of its quizzes is a survey that is open.',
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
      help: 'An article is read on the page; a video is watched, with its text under it; a quiz is a survey answered and scored.',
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
    quiz: f.many2one('survey.survey', {
      ondelete: 'restrict',
      label: 'Quiz',
      help: 'For a quiz: the survey whose questions are asked. Give its choices points; the lesson is done when a try reaches the course’s pass mark.',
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
    quizHasSurvey: {
      check: orm.sql`kind <> 'quiz' OR quiz_id IS NOT NULL`,
      message: 'A quiz names the survey whose questions are asked.',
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
    /** The person's enrolment that counts now; a lapsed one is history, and the course can be taken again. */
    current: f.boolean({ default: true, label: 'Current', groups: { write: [...SYSTEM] } }),
    certificate: f.char({
      readonly: true,
      sequence: { code: 'elearning.certificate', on: 'manual' },
      label: 'Certificate',
      help: 'The certificate’s number, given when the course is completed.',
    }),
    certificateKey: f.char({
      size: 64,
      index: true,
      label: 'Verification key',
      help: 'In the address a certificate is checked at, by anyone who holds it.',
      groups: { write: [...SYSTEM] },
    }),
    verifyUrl: f.char({
      size: 300,
      label: 'Checked at',
      help: 'The address where anyone holding the certificate checks that it is genuine and still valid.',
      groups: { write: [...SYSTEM] },
    }),
    validUntil: f.date({
      label: 'Valid until',
      help: 'From the course’s validity; empty: for good.',
      groups: { write: [...SYSTEM] },
    }),
    /** What the certificate says, fixed as text when it was issued, its hash and the installation's signature. */
    sealed: f.text({ label: 'Sealed content', groups: { write: [...SYSTEM] } }),
    seal: f.char({ size: 64, label: 'Seal', groups: { write: [...SYSTEM] } }),
    signature: f.char({ size: 64, label: 'Signature', groups: { write: [...SYSTEM] } }),
    /** Mandatory training (part 3b): set by an assignment, with the date it is due. */
    mandatory: f.boolean({
      default: false,
      label: 'Mandatory',
      help: 'Given by an assignment: the person must complete it by its due date.',
      groups: { write: [...SYSTEM] },
    }),
    assignment: f.many2one('elearning.assignment', {
      ondelete: 'set null',
      label: 'Assignment',
      groups: { write: [...SYSTEM] },
    }),
    dueDate: f.date({
      label: 'Due',
      help: 'By when mandatory training is to be completed.',
      groups: { write: [...SYSTEM] },
    }),
    overdueTold: f.datetime({ label: 'Told it is overdue', groups: { write: [...SYSTEM] } }),
    expiringTold: f.datetime({
      label: 'Told the certificate lapses',
      groups: { write: [...SYSTEM] },
    }),
    done: f.one2many('elearning.progress', 'enrolment', { label: 'Lessons done' }),
    state: f.state({
      states: {
        enrolled: 'Enrolled',
        in_progress: 'In progress',
        completed: 'Completed',
        lapsed: 'Lapsed',
      },
      initial: 'enrolled',
      help: 'Enrolled until the first lesson is done, in progress until the last required one is; then completed, with its certificate. Lapsed once the certificate’s validity has run out. The server moves it.',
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
        lapse: emitting('elearning.certificate.lapsed', {
          from: ['completed'],
          to: 'lapsed',
          guard: systemOnly,
          message: 'A certificate lapses by itself when its validity has run out.',
        }),
      },
    }),
  },
  sqlConstraints: {
    // One enrolment that counts a person and course; lapsed ones stay as history.
    once: {
      unique: ['course', 'user'],
      where: orm.sql`current`,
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

/**
 * A course made mandatory (part 3b) for named people, due so many days after it applies to each. Activating it
 * enrols them at once; the server then keeps it true for people added later and for certificates that lapse.
 */
export const Assignment = defineModel('elearning.assignment', {
  label: 'Training assignment',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  tracking: ['state', 'course', 'dueDays', 'users'],
  access: { [USER]: [], [MANAGER]: [...ALL, 'export'] },
  rules: { all: { groups: [MANAGER], perms: [...ALL], domain: {} } },
  fields: {
    name: f.char({ required: true, label: 'Title', help: 'Fire safety for everyone, 2027.' }),
    course: f.many2one('elearning.course', {
      required: true,
      checkCompany: true,
      ondelete: 'restrict',
      label: 'Course',
    }),
    users: f.many2many('res.users', {
      relation: 'elearning_assignment_user',
      label: 'People',
      help: 'Who must complete the course.',
    }),
    dueDays: f.integer({
      required: true,
      default: 30,
      label: 'Due within (days)',
      help: 'Counted from the day the assignment applies to a person: when it is activated, when they are added, or when their certificate lapses.',
    }),
    enrolments: f.one2many('elearning.enrolment', 'assignment', { label: 'Enrolments' }),
    state: f.state({
      states: { draft: 'Draft', active: 'Active', closed: 'Closed' },
      initial: 'draft',
      help: 'Activating it enrols its people on the course, mandatory, with a due date; while active, people added later and certificates that lapse are enrolled again. Closed: it asks for nothing more.',
      transitions: {
        activate: emitting('elearning.assignment.activated', {
          from: ['draft', 'closed'],
          to: 'active',
          guard: records('elearning.assignment', async (assignments) => {
            const failing: unknown[] = [];
            for (const a of await assignments.load({ course: true, users: true })) {
              // Named people, or those another app adds (a department's, through the Workforce bridge).
              const others = await (assignments.env as unknown as Env).asSuperuser(
                { reason: 'learning: who an assignment is for' },
                (su) =>
                  su
                    .model('elearning.assignment')
                    .browse([a.id] as never)
                    .extraPeople(),
              );
              if (a.course.state !== 'published' || [...a.users].length + others.length === 0)
                failing.push(a.id);
            }
            return failing as never;
          }),
          message: 'An assignment is activated for a published course and at least one person.',
          after: records('elearning.assignment', async (assignments): Promise<void> => {
            const env = assignments.env as unknown as Env;
            await env.asSuperuser({ reason: 'learning: an assignment activated' }, async (su) => {
              for (const id of assignments.ids) await applyAssignment(su, id as number);
            });
          }),
        }),
        close: { from: ['active'], to: 'closed' },
      },
    }),
  },
  methods: {
    /**
     * The users an assignment is for beyond the people it names: none here. The Workforce bridge adds the people
     * of its departments and employment types. Called as the system, on one assignment.
     */
    extraPeople: method('elearning.assignment', async (): Promise<number[]> => []),
  },
  sqlConstraints: {
    dueDays: {
      check: orm.sql`due_days BETWEEN 0 AND 730`,
      message: 'Training is due within 0 to 730 days.',
    },
  },
});

/**
 * A try at a quiz (part 2): made when the person starts it, with a one-time invitation to the quiz's survey;
 * scored when Surveys says the response is in. Written by the server alone.
 */
export const Attempt = defineModel('elearning.attempt', {
  label: 'Quiz attempt',
  order: ['id desc'],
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
    number: f.integer({ required: true, default: 1, label: 'Try' }),
    invitation: f.many2one('survey.invitation', { ondelete: 'set null', label: 'Invitation' }),
    link: f.char({
      label: 'Link',
      help: 'Where this try is answered, once. A learner may not read Surveys’ own records, so the address is kept here.',
    }),
    response: f.many2one('survey.response', { ondelete: 'set null', label: 'Response' }),
    percent: f.decimal({ scale: 1, label: 'Score %' }),
    result: f.selection(
      { open: 'Not answered yet', passed: 'Passed', failed: 'Did not pass' },
      {
        required: true,
        default: 'open',
        label: 'Result',
        help: 'Against the course’s pass mark, once the answers are in.',
      },
    ),
    startedAt: f.datetime({ required: true, label: 'Started' }),
    finishedAt: f.datetime({ label: 'Answered' }),
  },
  sqlConstraints: {
    once: { unique: ['enrolment', 'lesson', 'number'], message: 'This try exists already.' },
  },
});

export const elearningShutro = defineModule({
  name: 'elearning',
  version: '0.1.0',
  depends: [baseShutro, messagingShutro, surveyShutro],
  groups: [
    orm.defineGroup({ code: USER, label: 'Learning: take courses', implies: ['base.user'] }),
    orm.defineGroup({ code: MANAGER, label: 'Learning manager', implies: [USER] }),
  ],
  sequences: [
    orm.defineSequence({
      code: 'elearning.certificate',
      prefix: 'CERT/{year}/',
      padding: 5,
      reset: 'yearly',
    }),
  ],
  models: [Course, Lesson, Enrolment, Progress, Attempt, Assignment],
});
