/**
 * @packageDocumentation
 * `@kosh/elearning`: Learning (RFC 0038, step 10) — courses made of lessons, people enrolled on them, and progress
 * the server records as lessons are done. Part 1: courses and lessons (articles, videos), enrolment, the player,
 * completion. Quizzes, certificates, mandatory training and the training matrix follow in the next parts.
 */
import { messaging } from '@kosh/messaging';
import { defineModule } from '@kosh/modules-sdk';
import { reporting } from '@kosh/reporting';
import { base, type ModuleContext } from '@kosh/server';
import { survey } from '@kosh/survey';
import { action, form, list, search } from '@kosh/views';
import { elearningDemo } from './demo.js';
import {
  Assignment,
  Attempt,
  Course,
  Enrolment,
  elearningShutro,
  Lesson,
  Progress,
} from './module.js';
import { elearningWorker, registerLearningRoutes } from './routes.js';

export {
  addMonths,
  type CertificateCheck,
  certificatePath,
  checkCertificate,
  issueCertificate,
  lapseCertificates,
} from './certificates.js';
export {
  Assignment,
  Attempt,
  Course,
  Enrolment,
  elearningShutro,
  LESSON_KINDS,
  LEVELS,
  Lesson,
  Progress,
} from './module.js';
export {
  ATTEMPT_MODEL,
  elearningWorker,
  lessonsFor,
  progressOf,
  recordQuizResponse,
} from './routes.js';
export {
  applyAssignment,
  applyAssignments,
  EXPIRY_NOTICE_DAYS,
  type Matrix,
  type MatrixCell,
  type MatrixStatus,
  peopleOf,
  tellPeople,
  trainingMatrix,
  trainingNotice,
} from './training.js';

export const elearning: ReturnType<typeof defineModule> = defineModule({
  shutro: elearningShutro,
  kosh: '^0.1.0',
  hooks: { demo: elearningDemo },
  depends: [base, messaging, reporting, survey],
  app: {
    code: 'elearning',
    label: 'Learning',
    icon: 'knowledge',
    sequence: 66,
    category: 'Human Resources',
    summary: 'Courses made of lessons, taken at one’s own pace; progress recorded by the server',
  },
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Learner (takes courses)', groups: ['elearning.user'] },
    manager: {
      label: 'Learning manager (writes courses, enrols people)',
      groups: ['elearning.manager'],
      implies: ['user'],
    },
  },
  routes: (context: ModuleContext) => {
    registerLearningRoutes(context);
    // Quizzes are scored from Surveys' responses (part 2).
    if (process.env['KOSH_SCHEDULES'] === 'off') return;
    const worker = elearningWorker(context);
    worker.start();
    context.app.addHook('onClose', async () => {
      await worker.stop();
    });
  },
  events: [
    { topic: 'elearning.course.published', model: 'elearning.course', label: 'Course published' },
    {
      topic: 'elearning.course.completed',
      model: 'elearning.enrolment',
      label: 'Course completed by a person',
    },
    {
      topic: 'elearning.assignment.activated',
      model: 'elearning.assignment',
      label: 'Training made mandatory',
    },
    {
      topic: 'elearning.training.overdue',
      model: 'elearning.enrolment',
      label: 'Mandatory training overdue',
    },
    {
      topic: 'elearning.certificate.lapsed',
      model: 'elearning.enrolment',
      label: 'Certificate lapsed',
    },
  ],
  // Exceptions to the module standard (RFC 0023), each with its reason.
  standard: {
    waive: [
      {
        rule: 'I1',
        model: 'elearning.enrolment',
        reason:
          'An enrolment is made by enrolling and moved by the server as lessons are done; an imported one would claim training nobody took.',
      },
      {
        rule: 'I1',
        model: 'elearning.progress',
        reason: 'A lesson done is recorded by the server when the person finishes it.',
      },
      {
        rule: 'I1',
        model: 'elearning.assignment',
        reason:
          'An assignment names a course and the people it is mandatory for, chosen on screen; a few a year.',
      },
      {
        rule: 'I1',
        model: 'elearning.attempt',
        reason: 'A try at a quiz is made when the person starts it and scored from their answers.',
      },
    ],
  },
  importTemplates: [
    {
      key: 'elearning_courses',
      model: 'elearning.course',
      label: 'Courses',
      columns: [
        { header: 'Title', field: 'name' },
        { header: 'In one line', field: 'summary' },
        { header: 'Topic', field: 'topic' },
        { header: 'Level', field: 'level' },
        { header: 'Who may take it', field: 'enrol' },
      ],
    },
    {
      key: 'elearning_lessons',
      model: 'elearning.lesson',
      label: 'Lessons',
      columns: [
        { header: 'Course', field: 'course' },
        { header: 'Title', field: 'name' },
        { header: 'Section', field: 'section' },
        { header: 'Order', field: 'sequence' },
        { header: 'Kind', field: 'kind' },
        { header: 'Minutes', field: 'minutes' },
      ],
    },
  ],
  documents: [
    {
      key: 'elearning_course',
      name: 'Course outline',
      model: 'elearning.course',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: '{{name}}', level: 1 },
          { kind: 'text', id: 'summary', text: '{{summary}}' },
          {
            kind: 'fields',
            id: 'facts',
            items: [
              { label: 'Topic', bind: 'topic' },
              { label: 'Level', bind: 'level' },
              { label: 'Minutes', bind: 'minutes' },
              { label: 'Responsible', bind: 'responsible.name' },
            ],
          },
          {
            kind: 'table',
            id: 'lessons',
            bind: 'lessons',
            columns: [
              { label: 'Section', bind: 'section' },
              { label: 'Lesson', bind: 'name' },
              { label: 'Kind', bind: 'kind' },
              { label: 'Minutes', bind: 'minutes' },
            ],
          },
        ],
      },
    },
    {
      key: 'elearning_assignment',
      name: 'Training assignment',
      model: 'elearning.assignment',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: '{{name}}', level: 1 },
          {
            kind: 'fields',
            id: 'facts',
            items: [
              { label: 'Course', bind: 'course.name' },
              { label: 'Due within (days)', bind: 'dueDays' },
              { label: 'Status', bind: 'state' },
            ],
          },
          {
            kind: 'table',
            id: 'enrolments',
            bind: 'enrolments',
            columns: [
              { label: 'Person', bind: 'user.name' },
              { label: 'Status', bind: 'state' },
              { label: 'Progress %', bind: 'progress' },
              { label: 'Due', bind: 'dueDate' },
              { label: 'Valid until', bind: 'validUntil' },
            ],
          },
        ],
      },
    },
    {
      key: 'elearning_certificate',
      name: 'Certificate',
      model: 'elearning.enrolment',
      layout: {
        paper: 'A4',
        header: '{{course.company.name}}',
        footer: '{{certificate}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Certificate of completion', level: 1 },
          { kind: 'text', id: 'awarded', text: 'This certifies that' },
          { kind: 'heading', id: 'person', text: '{{user.name}}', level: 2 },
          { kind: 'text', id: 'completed', text: 'has completed the course' },
          { kind: 'heading', id: 'course', text: '{{course.name}}', level: 2 },
          {
            kind: 'fields',
            id: 'facts',
            items: [
              { label: 'Certificate', bind: 'certificate' },
              { label: 'Completed', bind: 'completedAt' },
              { label: 'Valid until', bind: 'validUntil' },
            ],
          },
          {
            kind: 'qr',
            id: 'qr',
            bind: 'verifyUrl',
            size: 40,
            label: 'Scan to check that this certificate is genuine and valid',
          },
          { kind: 'text', id: 'seal', text: 'Seal {{seal}}' },
        ],
      },
    },
    {
      key: 'elearning_enrolment',
      name: 'Learning record',
      model: 'elearning.enrolment',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Learning record', level: 1 },
          {
            kind: 'fields',
            id: 'facts',
            items: [
              { label: 'Person', bind: 'user.name' },
              { label: 'Course', bind: 'course.name' },
              { label: 'Status', bind: 'state' },
              { label: 'Progress %', bind: 'progress' },
              { label: 'Started', bind: 'startedAt' },
              { label: 'Completed', bind: 'completedAt' },
            ],
          },
          {
            kind: 'table',
            id: 'done',
            bind: 'done',
            columns: [
              { label: 'Lesson', bind: 'lesson.name' },
              { label: 'Done', bind: 'doneAt' },
            ],
          },
        ],
      },
    },
  ],
  overview: {
    cards: [
      {
        id: 'published',
        title: 'Published courses',
        kind: 'kpi',
        model: 'elearning.course',
        measure: 'count',
        filter: { state: 'published' },
        w: 3,
      },
      {
        id: 'enrolments',
        title: 'Enrolments',
        kind: 'kpi',
        model: 'elearning.enrolment',
        measure: 'count',
        w: 3,
      },
      {
        id: 'in_progress',
        title: 'In progress',
        kind: 'kpi',
        model: 'elearning.enrolment',
        measure: 'count',
        filter: { state: 'in_progress' },
        w: 3,
      },
      {
        id: 'completed',
        title: 'Completed',
        kind: 'kpi',
        model: 'elearning.enrolment',
        measure: 'count',
        filter: { state: 'completed' },
        w: 3,
      },
      {
        id: 'by_state',
        title: 'Enrolments by status',
        kind: 'chart',
        model: 'elearning.enrolment',
        measure: 'count',
        groupBy: 'state',
        chart: 'pie',
        w: 6,
      },
      {
        id: 'by_course',
        title: 'Enrolments by course',
        kind: 'pivot',
        model: 'elearning.enrolment',
        measure: 'count',
        groupBy: 'course',
        w: 6,
      },
      {
        id: 'completed_by_month',
        title: 'Courses completed by month',
        kind: 'chart',
        model: 'elearning.enrolment',
        measure: 'count',
        filter: { state: 'completed' },
        groupBy: 'completedAt:month',
        chart: 'bar',
        w: 6,
      },
      {
        id: 'courses_by_topic',
        title: 'Courses by topic',
        kind: 'pivot',
        model: 'elearning.course',
        measure: 'count',
        groupBy: 'topic',
        w: 6,
      },
    ],
  },
  actions: {
    'elearning.action_learn': { type: 'client', page: 'elearning.Learn', label: 'My learning' },
    'elearning.action_courses': action(Course, { label: 'Courses', views: ['list', 'form'] }),
    'elearning.action_lessons': action(Lesson, { label: 'Lessons', views: ['list', 'form'] }),
    'elearning.action_enrolments': action(Enrolment, {
      label: 'Enrolments',
      views: ['list', 'form'],
    }),
    'elearning.action_matrix': {
      type: 'client',
      page: 'elearning.Matrix',
      label: 'Training matrix',
    },
    'elearning.action_assignments': action(Assignment, {
      label: 'Mandatory training',
      views: ['list', 'form'],
    }),
    'elearning.action_attempts': action(Attempt, {
      label: 'Quiz attempts',
      views: ['list', 'form'],
    }),
    'elearning.action_progress': action(Progress, {
      label: 'Lessons done',
      views: ['list', 'form'],
    }),
  },
  menus: [
    { id: 'elearning.root', label: 'Learning', app: 'elearning' },
    {
      id: 'elearning.learn',
      parent: 'elearning.root',
      label: 'My learning',
      action: 'elearning.action_learn',
      sequence: 1,
    },
    {
      id: 'elearning.courses',
      parent: 'elearning.root',
      label: 'Courses',
      action: 'elearning.action_courses',
      sequence: 2,
      visibleTo: ['elearning.manager'],
    },
    {
      id: 'elearning.lessons',
      parent: 'elearning.root',
      label: 'Lessons',
      action: 'elearning.action_lessons',
      sequence: 3,
      visibleTo: ['elearning.manager'],
    },
    {
      id: 'elearning.enrolments',
      parent: 'elearning.root',
      label: 'Enrolments',
      action: 'elearning.action_enrolments',
      sequence: 4,
    },
    {
      id: 'elearning.progress',
      parent: 'elearning.root',
      label: 'Lessons done',
      action: 'elearning.action_progress',
      sequence: 5,
      visibleTo: ['elearning.manager'],
    },
    {
      id: 'elearning.assignments',
      parent: 'elearning.root',
      label: 'Mandatory training',
      action: 'elearning.action_assignments',
      sequence: 7,
      visibleTo: ['elearning.manager'],
    },
    {
      id: 'elearning.matrix',
      parent: 'elearning.root',
      label: 'Training matrix',
      action: 'elearning.action_matrix',
      sequence: 8,
      visibleTo: ['elearning.manager'],
    },
    {
      id: 'elearning.attempts',
      parent: 'elearning.root',
      label: 'Quiz attempts',
      action: 'elearning.action_attempts',
      sequence: 6,
    },
  ],
  views: {
    'elearning.assignment.list': list(Assignment, {
      columns: ['name', 'course', 'dueDays', 'state'],
      decorations: { neutral: { state: 'draft' }, success: { state: 'active' } },
    }),
    'elearning.assignment.form': form(Assignment, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('activate', { primary: true, label: 'Activate' }),
          k.button('close', { label: 'Close' }),
        ],
      },
      sheet: [
        k.stats('related', [
          {
            id: 'assignment_enrolments',
            label: 'Enrolled',
            model: Enrolment,
            where: { assignment: { $record: 'id' } },
            action: 'elearning.action_enrolments',
          },
          {
            id: 'assignment_completed',
            label: 'Completed',
            model: Enrolment,
            where: { assignment: { $record: 'id' }, state: 'completed' },
            action: 'elearning.action_enrolments',
          },
        ]),
        k.group('main', ['name', 'course', 'dueDays']),
        k.group('who', ['users'], {
          label: 'Who must complete it',
          description:
            'Activating enrols these people at once. A person added later, or whose certificate lapses, is enrolled again within a few hours, with a new due date.',
          columns: 1,
        }),
      ],
      chatter: true,
    })),
    'elearning.attempt.list': list(Attempt, {
      columns: [
        'enrolment',
        'lesson',
        'number',
        'percent',
        { field: 'result', widget: 'badge' },
        'startedAt',
        'finishedAt',
      ],
      decorations: { success: { result: 'passed' }, danger: { result: 'failed' } },
    }),
    'elearning.attempt.form': form(Attempt, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['enrolment', 'lesson', 'number']),
        k.group('outcome', ['percent', 'result', 'startedAt', 'finishedAt', 'response'], {
          label: 'Result',
          description: 'Scored by the server from the answers, against the course’s pass mark.',
        }),
      ],
    })),
    'elearning.course.list': list(Course, {
      columns: [
        'name',
        'topic',
        { field: 'level', widget: 'badge' },
        'lessonCount',
        'minutes',
        'enrol',
        'responsible',
        'state',
      ],
      decorations: { neutral: { state: 'draft' }, warning: { state: 'archived' } },
    }),
    'elearning.course.form': form(Course, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('publish', { primary: true, label: 'Publish' }),
          k.button('retire', { label: 'Retire' }),
        ],
      },
      sheet: [
        k.stats('related', [
          {
            id: 'course_enrolments',
            label: 'Enrolled',
            model: Enrolment,
            where: { course: { $record: 'id' } },
            action: 'elearning.action_enrolments',
          },
          {
            id: 'course_completed',
            label: 'Completed',
            model: Enrolment,
            where: { course: { $record: 'id' }, state: 'completed' },
            action: 'elearning.action_enrolments',
          },
        ]),
        k.group('main', ['name', 'summary', 'topic', 'level', 'responsible']),
        k.group(
          'taking',
          ['enrol', 'sequential', 'passMark', 'validMonths', 'lessonCount', 'minutes'],
          {
            label: 'Taking it',
            description:
              'Who sees the course and enrols, and whether its lessons are taken in order. The time is the sum of its lessons’.',
          },
        ),
        k.group('about', ['description'], { label: 'About the course', columns: 1 }),
        k.lines('lessons', [
          { field: 'sequence', id: 'lesson_sequence' },
          { field: 'section', id: 'lesson_section' },
          { field: 'name', id: 'lesson_name' },
          { field: 'kind', id: 'lesson_kind' },
          { field: 'minutes', id: 'lesson_minutes' },
          { field: 'required', id: 'lesson_required' },
        ]),
      ],
      chatter: true,
    })),
    'elearning.lesson.list': list(Lesson, {
      columns: ['course', 'section', 'sequence', 'name', 'kind', 'minutes', 'required'],
    }),
    'elearning.lesson.form': form(Lesson, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['course', 'name', 'section', 'sequence']),
        k.group('how', ['kind', 'minutes', 'required', 'videoUrl', 'quiz'], {
          label: 'The lesson',
        }),
        k.group('content', ['body'], { label: 'Content', columns: 1 }),
      ],
    })),
    'elearning.enrolment.list': list(Enrolment, {
      columns: [
        'user',
        'course',
        { field: 'progress', widget: 'progress' },
        { field: 'dueDate', widget: 'daysLeft' },
        'completedAt',
        'certificate',
        { field: 'validUntil', widget: 'daysLeft' },
        'state',
      ],
      decorations: { success: { state: 'completed' }, warning: { state: 'lapsed' } },
    }),
    'elearning.enrolment.form': form(Enrolment, (k) => ({
      header: { statusbar: 'state', buttons: [] },
      sheet: [
        k.group('main', ['user', 'course']),
        k.group('recorded', ['progress', 'startedAt', 'completedAt'], {
          label: 'Progress',
          description: 'Recorded by the server as the person finishes lessons: nobody types it.',
        }),
        k.group('must', ['mandatory', 'assignment', 'dueDate'], {
          label: 'Mandatory training',
          description: 'Set by an assignment: by when the course is to be completed.',
        }),
        k.group('issued', ['certificate', 'validUntil', 'verifyUrl', 'current'], {
          label: 'Certificate',
          description:
            'Given when the course is completed: numbered, sealed and signed. Anyone holding it checks it at its address; it lapses when its validity has run out.',
        }),
        k.lines('done', [
          { field: 'lesson', id: 'done_lesson' },
          { field: 'doneAt', id: 'done_at' },
        ]),
      ],
      chatter: true,
    })),
    'elearning.progress.list': list(Progress, { columns: ['enrolment', 'lesson', 'doneAt'] }),
    'elearning.progress.form': form(Progress, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['enrolment', 'lesson', 'doneAt'])],
    })),
  },
  search: {
    'elearning.assignment': search(Assignment, {
      fields: ['name', 'course.name'],
      filters: { active: { label: 'Active', domain: { state: 'active' }, group: 'state' } },
      groupBy: ['course', 'state'],
    }),
    'elearning.attempt': search(Attempt, {
      fields: ['lesson.name', 'enrolment.name'],
      filters: {
        passed: { label: 'Passed', domain: { result: 'passed' }, group: 'result' },
        failed: { label: 'Did not pass', domain: { result: 'failed' }, group: 'result' },
      },
      groupBy: ['lesson', 'enrolment', 'result'],
    }),
    'elearning.course': search(Course, {
      fields: ['name', 'summary', 'topic'],
      filters: {
        published: { label: 'Published', domain: { state: 'published' }, group: 'state' },
        draft: { label: 'Drafts', domain: { state: 'draft' }, group: 'state' },
        open: { label: 'Anyone may enrol', domain: { enrol: 'open' }, group: 'enrol' },
      },
      groupBy: ['topic', 'level', 'state', 'responsible'],
    }),
    'elearning.lesson': search(Lesson, {
      fields: ['name', 'section', 'course.name'],
      groupBy: ['course', 'kind', 'section'],
    }),
    'elearning.enrolment': search(Enrolment, {
      fields: ['user.name', 'course.name'],
      filters: {
        mine: { label: 'Mine', domain: { user: { $env: 'uid' } }, group: 'who' },
        mandatory: { label: 'Mandatory', domain: { mandatory: true }, group: 'kind' },
        in_progress: { label: 'In progress', domain: { state: 'in_progress' }, group: 'state' },
        completed: { label: 'Completed', domain: { state: 'completed' }, group: 'state' },
      },
      groupBy: ['course', 'user', 'state'],
    }),
    'elearning.progress': search(Progress, {
      fields: ['lesson.name', 'enrolment.name'],
      groupBy: ['enrolment', 'lesson'],
    }),
  },
});
