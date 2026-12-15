/**
 * @packageDocumentation
 * `@kosh/recruitment` (RFC 0021): the **Hiring** app. Openings for Workforce positions with their headcount,
 * applicants on a board of stages, independent scorecards (each interviewer sees only their own; the average shows
 * to all), and hiring in one step: the applicant becomes a Workforce employee, and a filled opening closes itself.
 *
 * - `POST /api/v1/hiring/applicants/:id/hire`   hiring managers: the employee made, the applicant hired
 */
import { assistantService, languageName } from '@kosh/assistant';
import { hr } from '@kosh/hr';
import { defineModule } from '@kosh/modules-sdk';
import { reporting } from '@kosh/reporting';
import { audit, HttpProblem, type ModuleContext } from '@kosh/server';
import type { Env } from '@kosh/server/orm';
import { attachmentsOf, openAttachment, storageOf } from '@kosh/storage';
import { action, form, kanban, list, search } from '@kosh/views';
import { CV_SCHEMA, CV_TYPES, cvInstructions, MAX_CV_BYTES, readCv } from './cv.js';
import { recruitmentDemo } from './demo.js';
import {
  HiringApplicant,
  HiringOpening,
  HiringScorecard,
  HiringStage,
  recruitmentShutro,
} from './module.js';
import { HiringOffer } from './offers.js';

export {
  HiringApplicant,
  HiringOpening,
  HiringScorecard,
  HiringStage,
  recruitmentShutro,
} from './module.js';
export { HiringOffer } from './offers.js';

type Row = Record<string, unknown>;
interface Records {
  readonly length: number;
  readonly ids: readonly number[];
  load(keys: readonly string[]): Promise<Records>;
  read(keys: readonly string[]): Row[];
  write(values: Row): Promise<void>;
}
interface Ref {
  search(q: unknown): Promise<Records>;
  browse(ids: readonly number[]): Records;
  create(rows: readonly Row[]): Promise<Records>;
}
/** Today in the server's time zone (a date, not an instant). */
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** A date-only value as `YYYY-MM-DD` (read back as a local midnight). */
const isoDate = (v: Date | string): string =>
  v instanceof Date
    ? `${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')}`
    : String(v).slice(0, 10);
const ref = (env: Env, model: string) => env.model(model as never) as unknown as Ref;
const one = async (env: Env, model: string, where: unknown, keys: readonly string[]) => {
  const set = await ref(env, model).search({ where, limit: 1 });
  return set.length === 0 ? undefined : (await set.load(keys)).read(['id', ...keys])[0];
};

/** The models whose attachments the CV reader opens. */
const CV_MODELS = new Set(['hiring.applicant']);

function registerHiringRoutes(context: ModuleContext): void {
  const { app } = context;
  // `POST /api/v1/hiring/applicants/:id/cv` `{ attachment? }`: the assistant reads the applicant's CV — the file
  // named, or the newest PDF, image or text attached to the applicant — and proposes what it says. Nothing is
  // written: the recruiter checks the proposal and saves what they keep.
  app.post('/api/v1/hiring/applicants/:id/cv', async (request) => {
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new HttpProblem(400, 'invalid-id', 'Invalid id', 'An applicant id.');
    const asked = Number((request.body as { attachment?: unknown } | null)?.attachment);
    const service = assistantService(context);
    // 1. As the recruiter: their right to the applicant, and the file they may read.
    const prepared = await request.env(
      async (env) => {
        if (!env.administrator && !env.groups.has('hiring.user'))
          throw new HttpProblem(403, 'access', 'Hiring', 'This needs a role of Hiring.');
        if (!env.access.can('hiring.applicant' as never, 'write'))
          throw new HttpProblem(403, 'access', 'Forbidden', 'You may not change applicants.');
        const applicant = await one(env, 'hiring.applicant', { id }, [
          'name',
          'email',
          'phone',
          'notes',
        ]);
        if (applicant === undefined)
          throw new HttpProblem(404, 'missing-record', 'Not found', 'No such applicant.');
        if (service === null || (await service.ready(env.companyId)) === 'off')
          throw new HttpProblem(
            409,
            'assistant-off',
            'The assistant is off',
            'An administrator switches the AI assistant on for the company in Settings.',
          );
        const files = (await attachmentsOf(env, CV_MODELS, 'hiring.applicant', id)).filter(
          (a) =>
            (CV_TYPES as readonly string[]).includes(a.mime) &&
            a.size > 0 &&
            a.size <= MAX_CV_BYTES,
        );
        const file = Number.isSafeInteger(asked) ? files.find((a) => a.id === asked) : files[0];
        if (file === undefined)
          throw new HttpProblem(
            422,
            'no-cv',
            'No CV to read',
            'Attach the CV to the applicant first: a PDF, an image or a text file, up to 10 MB.',
          );
        const { body } = await openAttachment(env, storageOf(app), CV_MODELS, file.id);
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of body) {
          const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
          size += part.length;
          if (size > MAX_CV_BYTES)
            throw new HttpProblem(422, 'no-cv', 'No CV to read', 'The file is larger than 10 MB.');
          chunks.push(part);
        }
        return {
          applicant,
          file,
          data: Buffer.concat(chunks),
          company: env.companyId,
          user: env.uid,
          lang: env.lang,
        };
      },
      { write: true },
    );
    // 2. With no transaction open: the assistant reads the file. The call is the company's, budgeted and logged.
    const text = prepared.file.mime === 'text/plain';
    const result = await (service as NonNullable<typeof service>).json(
      {
        company: prepared.company,
        feature: 'cv',
        resModel: 'hiring.applicant',
        user: prepared.user,
      },
      {
        system: cvInstructions(languageName(prepared.lang)),
        user: text
          ? prepared.data.toString('utf8').slice(0, 50_000)
          : 'Read the attached curriculum vitae.',
        ...(text
          ? {}
          : {
              attachments: [
                {
                  mediaType: prepared.file.mime as 'application/pdf',
                  data: prepared.data.toString('base64'),
                },
              ],
            }),
        schema: CV_SCHEMA,
        effort: 'medium',
        maxTokens: 1500,
      },
    );
    if (!result.ok) {
      if (result.why === 'refused') return { refused: true };
      throw new HttpProblem(
        result.why === 'budget' ? 429 : result.why === 'off' ? 409 : 502,
        `assistant-${result.why}`,
        'The assistant did not answer',
        result.why === 'budget'
          ? 'The month’s assistant budget is used up.'
          : result.why === 'off'
            ? 'The AI assistant is off for the company.'
            : 'Try again in a moment.',
      );
    }
    const proposal = readCv(result.data);
    if (proposal === null) return { refused: true };
    return {
      file: { id: prepared.file.id, name: prepared.file.name },
      proposal,
      current: {
        name: prepared.applicant['name'] ?? null,
        email: prepared.applicant['email'] ?? null,
        phone: prepared.applicant['phone'] ?? null,
        notes: prepared.applicant['notes'] ?? null,
      },
    };
  });

  app.post('/api/v1/hiring/applicants/:id/hire', async (request) => {
    const id = Number((request.params as { id?: string }).id);
    if (!Number.isSafeInteger(id) || id <= 0)
      throw new HttpProblem(400, 'invalid-id', 'Invalid id', 'An applicant id.');
    return request.env(
      async (env) => {
        if (!env.administrator && !env.groups.has('hiring.manager'))
          throw new HttpProblem(
            403,
            'access',
            'Hiring managers only',
            'Hiring needs the Hiring manager access.',
          );
        return env.asSuperuser({ reason: 'hire' }, async (su) => {
          const applicant = await one(su, 'hiring.applicant', { id }, [
            'name',
            'email',
            'phone',
            'opening',
            'refused',
            'employee',
            'company',
          ]);
          if (applicant === undefined)
            throw new HttpProblem(
              404,
              'missing-record',
              'Not found',
              `There is no applicant ${id}.`,
            );
          if (applicant['employee'] !== null)
            throw new HttpProblem(
              409,
              'already-hired',
              'Already hired',
              'This applicant is already an employee.',
            );
          if (applicant['refused'] === true)
            throw new HttpProblem(409, 'refused', 'Refused', 'A refused applicant is not hired.');
          const opening = await one(su, 'hiring.opening', { id: applicant['opening'] }, [
            'name',
            'job',
            'department',
            'headcount',
            'hiredCount',
            'state',
          ]);
          if (opening === undefined || opening['state'] !== 'open')
            throw new HttpProblem(
              409,
              'opening-closed',
              'Opening closed',
              'The opening is closed.',
            );
          if (Number(opening['hiredCount']) >= Number(opening['headcount']))
            throw new HttpProblem(
              409,
              'opening-filled',
              'Opening filled',
              'The opening’s headcount is already hired.',
            );
          // An offer still drafted or waiting for the candidate's answer comes first; an accepted one gives the
          // joining date and the contract's wage.
          const waiting = await one(
            su,
            'hiring.offer',
            { applicant: id, state: { in: ['draft', 'offered'] } },
            ['name'],
          );
          if (waiting !== undefined)
            throw new HttpProblem(
              409,
              'offer-waiting',
              'Offer waiting',
              `Offer ${String(waiting['name'])} is not answered yet: mark it accepted, declined or withdrawn first.`,
            );
          const offer = await one(su, 'hiring.offer', { applicant: id, state: 'accepted' }, [
            'name',
            'salary',
            'joiningDate',
          ]);
          const joining =
            offer === undefined ? today() : isoDate(offer['joiningDate'] as Date | string);
          const employee = (
            await ref(su, 'hr.employee').create([
              {
                name: applicant['name'],
                workEmail: applicant['email'],
                workPhone: applicant['phone'] ?? null,
                job: opening['job'] ?? null,
                department: opening['department'] ?? null,
                company: applicant['company'],
                hireDate: joining,
              },
            ])
          ).ids[0] as number;
          // The contract drafted from the offer, for HR to start.
          const contract =
            offer === undefined
              ? null
              : ((
                  await ref(su, 'hr.contract').create([
                    {
                      name: `${String(offer['name'])} · ${String(applicant['name'])}`,
                      employee,
                      company: applicant['company'],
                      dateStart: joining,
                      wage: offer['salary'],
                    },
                  ])
                ).ids[0] as number);
          const hired = await one(su, 'hiring.stage', { hired: true }, ['name']);
          await ref(su, 'hiring.applicant')
            .browse([id])
            .write({ employee, ...(hired === undefined ? {} : { stage: hired['id'] }) });
          // A filled opening closes itself.
          const filled = Number(opening['hiredCount']) + 1 >= Number(opening['headcount']);
          if (filled) {
            const target = ref(su, 'hiring.opening').browse([
              opening['id'] as number,
            ]) as unknown as Records & {
              close(): Promise<void>;
            };
            await target.close();
          }
          await audit(env, {
            kind: 'hiring.hired',
            summary: `${String(applicant['name'])} hired for ${String(opening['name'])}.`,
            targetModel: 'hiring.applicant',
            targetId: id,
            details: { employee, contract, openingClosed: filled },
            ip: request.ip,
          });
          await su.flush();
          return { applicant: id, employee, contract, openingClosed: filled };
        });
      },
      { write: true },
    );
  });
}

export {
  CV_SCHEMA,
  CV_TYPES,
  type CvProposal,
  cvInstructions,
  MAX_CV_BYTES,
  notesWith,
  readCv,
} from './cv.js';

export const recruitment: ReturnType<typeof defineModule> = defineModule({
  shutro: recruitmentShutro,
  kosh: '^0.1.0',
  hooks: { demo: recruitmentDemo },
  depends: [hr, reporting],
  app: {
    code: 'hiring',
    label: 'Hiring',
    icon: 'hiring',
    sequence: 21,
    category: 'People',
    summary: 'Openings, applicants on a board, independent scorecards, hire in one step',
  },
  // Candidates are written to from their application, and sent their offer letter (RFC 0021, Hiring step 2).
  mailTemplates: [
    {
      key: 'applicant',
      name: 'Message to a candidate',
      model: 'hiring.applicant',
      subject: '{{company.name}}: your application for {{opening.name}}',
      body: 'Dear {{name}},\n\nThank you for applying for {{opening.name}}.\n\n\n\nKind regards,\n{{company.name}}',
      translations: {
        bn_BD: {
          subject: '{{company.name}}: {{opening.name}} পদে আপনার আবেদন',
          body: 'প্রিয় {{name}},\n\n{{opening.name}} পদে আবেদনের জন্য ধন্যবাদ।\n\n\n\nশুভেচ্ছান্তে,\n{{company.name}}',
        },
      },
    },
    {
      key: 'offer',
      name: 'Offer letter',
      model: 'hiring.offer',
      document: 'recruitment.offer_letter',
      subject: '{{company.name}}: our offer for {{applicant.opening.name}}',
      body: 'Dear {{candidate}},\n\nWe are pleased to offer you the position of {{applicant.opening.name}}. The letter attached gives the salary, the joining date of {{joiningDate}} and the terms. The offer stands until {{validUntil}}: please reply to let us know.\n\nKind regards,\n{{company.name}}',
      translations: {
        bn_BD: {
          subject: '{{company.name}}: {{applicant.opening.name}} পদের জন্য আমাদের প্রস্তাব',
          body: 'প্রিয় {{candidate}},\n\nআপনাকে {{applicant.opening.name}} পদের প্রস্তাব দিতে পেরে আমরা আনন্দিত। সংযুক্ত চিঠিতে বেতন, যোগদানের তারিখ {{joiningDate}} ও শর্তাবলি দেওয়া আছে। প্রস্তাবটি {{validUntil}} পর্যন্ত বহাল: অনুগ্রহ করে উত্তর দিয়ে জানান।\n\nশুভেচ্ছান্তে,\n{{company.name}}',
        },
      },
    },
  ],
  sendable: [
    {
      model: 'hiring.applicant',
      template: 'recruitment.applicant',
      recipient: { name: 'name', email: 'email' },
    },
    {
      model: 'hiring.offer',
      template: 'recruitment.offer',
      recipient: { name: 'candidate', email: 'email' },
      when: { state: { in: ['offered', 'accepted'] } },
    },
  ],
  documents: [
    {
      key: 'offer_letter',
      name: 'Offer letter',
      model: 'hiring.offer',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: '{{name}} · Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: 'Offer of employment', level: 1 },
          {
            kind: 'fields',
            id: 'to',
            items: [
              { label: 'Reference', bind: 'name' },
              { label: 'To', bind: 'candidate' },
              { label: 'Email', bind: 'email' },
            ],
          },
          { kind: 'text', id: 'dear', text: 'Dear {{candidate}},' },
          {
            kind: 'text',
            id: 'opening',
            text: 'We are pleased to offer you the position of {{applicant.opening.job.name}} in {{applicant.opening.department.name}}, on the terms below.',
          },
          {
            kind: 'fields',
            id: 'offer',
            items: [
              { label: 'Position', bind: 'applicant.opening.job.name' },
              { label: 'Department', bind: 'applicant.opening.department.name' },
              { label: 'Monthly gross salary', bind: 'salary' },
              { label: 'Joining date', bind: 'joiningDate' },
              { label: 'Valid until', bind: 'validUntil' },
            ],
          },
          { kind: 'text', id: 'terms', text: '{{terms}}' },
          {
            kind: 'text',
            id: 'accept',
            text: 'Please sign below and return this letter by {{validUntil}} to accept the offer.',
          },
          {
            kind: 'signature',
            id: 'sign',
            labels: ['For {{company.name}}', 'Accepted by the candidate'],
          },
        ],
      },
    },
    {
      key: 'job_opening',
      name: 'Job opening',
      model: 'hiring.opening',
      layout: {
        paper: 'A4',
        header: '{{company.name}}',
        footer: 'Page {{page}} of {{pages}}',
        blocks: [
          { kind: 'heading', id: 'title', text: '{{name}}', level: 1 },
          {
            kind: 'fields',
            id: 'opening',
            items: [
              { label: 'Position', bind: 'job.name' },
              { label: 'Department', bind: 'department.name' },
              { label: 'Hiring manager', bind: 'manager.name' },
              { label: 'Headcount', bind: 'headcount' },
              { label: 'Hired', bind: 'hiredCount' },
              { label: 'Status', bind: 'state' },
            ],
          },
          { kind: 'text', id: 'about', text: '{{description}}' },
          { kind: 'signature', id: 'sign', labels: ['Hiring manager', 'Approved by'] },
        ],
      },
    },
  ],
  importTemplates: [
    {
      key: 'hiring_stage',
      model: 'hiring.stage',
      label: 'Hiring stage',
      columns: [
        { header: 'Name', field: 'name' },
        { header: 'Folded on the board', field: 'fold' },
        { header: 'Hired', field: 'hired' },
      ],
    },
    {
      key: 'hiring_offer',
      model: 'hiring.offer',
      label: 'Offers',
      columns: [
        { header: 'Applicant', field: 'applicant' },
        { header: 'Monthly gross salary', field: 'salary' },
        { header: 'Joining date', field: 'joiningDate' },
        { header: 'Valid until', field: 'validUntil' },
        { header: 'Terms', field: 'terms' },
      ],
    },
    {
      key: 'hiring_opening',
      model: 'hiring.opening',
      label: 'Opening',
      columns: [
        { header: 'Opening', field: 'name' },
        { header: 'Position', field: 'job' },
        { header: 'Department', field: 'department' },
        { header: 'Hiring manager', field: 'manager' },
        { header: 'To hire', field: 'headcount' },
        { header: 'Description', field: 'description' },
        { header: 'Applicants › Candidate', field: 'applicants.name' },
        { header: 'Applicants › Email', field: 'applicants.email' },
        { header: 'Applicants › Phone', field: 'applicants.phone' },
        { header: 'Applicants › Stage', field: 'applicants.stage' },
        { header: 'Applicants › Source', field: 'applicants.source' },
      ],
    },
  ],
  events: [
    { topic: 'hiring.opening.closed', model: 'hiring.opening', label: 'Job opening closed' },
    { topic: 'hiring.offer.offered', model: 'hiring.offer', label: 'Offer made' },
    { topic: 'hiring.offer.accepted', model: 'hiring.offer', label: 'Offer accepted' },
    { topic: 'hiring.offer.declined', model: 'hiring.offer', label: 'Offer declined' },
    { topic: 'hiring.offer.withdrawn', model: 'hiring.offer', label: 'Offer withdrawn' },
  ],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Interviewer (applicants, own scorecards)', groups: ['hiring.user'] },
    manager: {
      label: 'Hiring manager (everything, salaries, hiring)',
      groups: ['hiring.manager'],
      implies: ['user'],
    },
  },
  routes: (context: ModuleContext) => registerHiringRoutes(context),
  // The Overview (RFC 0022 step 2).
  overview: {
    cards: [
      {
        id: 'openings_open',
        title: 'Open openings',
        kind: 'kpi',
        model: 'hiring.opening',
        measure: 'count',
        filter: { state: 'open' },
        w: 3,
      },
      {
        id: 'to_hire',
        title: 'People to hire',
        kind: 'kpi',
        model: 'hiring.opening',
        measure: 'sum:headcount',
        filter: { state: 'open' },
        w: 3,
      },
      {
        id: 'in_process',
        title: 'Applicants in process',
        kind: 'kpi',
        model: 'hiring.applicant',
        measure: 'count',
        filter: { refused: false, 'stage.hired': false },
        w: 3,
      },
      {
        id: 'hired',
        title: 'Hired',
        kind: 'kpi',
        model: 'hiring.applicant',
        measure: 'count',
        filter: { 'stage.hired': true },
        w: 3,
      },
      {
        id: 'offers_out',
        title: 'Offers awaiting an answer',
        kind: 'kpi',
        model: 'hiring.offer',
        measure: 'count',
        filter: { state: 'offered' },
        w: 3,
      },
      {
        id: 'by_stage',
        title: 'Applicants by stage',
        kind: 'chart',
        model: 'hiring.applicant',
        measure: 'count',
        groupBy: 'stage',
        filter: { refused: false },
        chart: 'bar',
        w: 6,
      },
      {
        id: 'by_source',
        title: 'Where applicants come from',
        kind: 'chart',
        model: 'hiring.applicant',
        measure: 'count',
        groupBy: 'source',
        chart: 'pie',
        w: 6,
      },
      {
        id: 'top_rated',
        title: 'Best rated applicants',
        kind: 'list',
        model: 'hiring.applicant',
        measure: 'sum:rating',
        filter: { refused: false },
        w: 6,
      },
      {
        id: 'by_opening',
        title: 'Applicants by opening',
        kind: 'pivot',
        model: 'hiring.applicant',
        measure: 'count',
        groupBy: 'opening',
        filter: { refused: false },
        w: 6,
      },
    ],
  },
  actions: {
    'hiring.action_applicants': action(HiringApplicant, {
      label: 'Applicants',
      views: ['kanban', 'list', 'form'],
      defaultFilters: ['active'],
    }),
    'hiring.action_openings': action(HiringOpening, {
      label: 'Openings',
      views: ['list', 'form'],
      defaultFilters: ['open'],
    }),
    'hiring.action_scorecards': action(HiringScorecard, {
      label: 'Scorecards',
      views: ['list', 'form'],
    }),
    'hiring.action_offers': action(HiringOffer, { label: 'Offers', views: ['list', 'form'] }),
    'hiring.action_stages': action(HiringStage, { label: 'Stages', views: ['list', 'form'] }),
  },
  menus: [
    { id: 'hiring.root', label: 'Hiring', app: 'hiring' },
    {
      id: 'hiring.applicants',
      parent: 'hiring.root',
      label: 'Applicants',
      action: 'hiring.action_applicants',
      sequence: 1,
    },
    {
      id: 'hiring.openings',
      parent: 'hiring.root',
      label: 'Openings',
      action: 'hiring.action_openings',
      sequence: 2,
    },
    {
      id: 'hiring.offers',
      parent: 'hiring.root',
      label: 'Offers',
      action: 'hiring.action_offers',
      sequence: 3,
    },
    {
      id: 'hiring.scorecards',
      parent: 'hiring.root',
      label: 'Scorecards',
      action: 'hiring.action_scorecards',
      sequence: 3,
    },
    { id: 'hiring.configuration', parent: 'hiring.root', label: 'Configuration', sequence: 9 },
    {
      id: 'hiring.stages',
      parent: 'hiring.configuration',
      label: 'Stages',
      action: 'hiring.action_stages',
      sequence: 1,
    },
  ],
  views: {
    'hiring.applicant.kanban': kanban(HiringApplicant, {
      groupBy: 'stage',
      card: {
        title: 'name',
        subtitle: 'opening',
        footer: [{ field: 'rating', widget: 'rating' }, 'source'],
        badges: [{ field: 'status', widget: 'badge' }],
      },
    }),
    'hiring.applicant.list': list(HiringApplicant, {
      columns: [
        'name',
        'opening',
        'stage',
        { field: 'email', widget: 'email' },
        { field: 'rating', widget: 'rating' },
        { field: 'status', widget: 'badge' },
      ],
      inlineEdit: ['stage'],
    }),
    'hiring.offer.list': list(HiringOffer, {
      columns: [
        'name',
        'candidate',
        'applicant',
        'salary',
        'joiningDate',
        { field: 'validUntil', widget: 'daysLeft' },
        { field: 'state', widget: 'badge' },
      ],
      decorations: {
        success: { state: 'accepted' },
        warning: { state: 'offered' },
        danger: { state: 'declined' },
        neutral: { state: 'withdrawn' },
      },
    }),
    'hiring.offer.form': form(HiringOffer, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [
          k.button('offer', {
            primary: true,
            label: 'Make the offer',
            confirm:
              'Make this offer? Its salary, dates and terms no longer change; Send emails the letter.',
          }),
          k.button('accept', { primary: true, label: 'Accepted' }),
          k.button('decline', { label: 'Declined' }),
          k.button('withdraw', { label: 'Withdraw', confirm: 'Withdraw this offer?' }),
        ],
      },
      sheet: [
        k.group('main', ['name', 'applicant', 'candidate', 'email', 'state']),
        k.group('the_offer', ['salary', 'joiningDate', 'validUntil'], {
          label: 'The offer',
          description:
            'Fixed once made. Accepted, Hire takes the joining date and drafts the contract with this salary.',
        }),
        k.group('offer_terms', ['terms'], { columns: 1 }),
        k.group('answer', ['declineReason'], {
          columns: 1,
          description: 'Needed when the candidate declines: write it, then press Declined.',
        }),
      ],
      chatter: true,
    })),
    'hiring.applicant.form': form(HiringApplicant, (k) => ({
      header: {
        buttons: [
          {
            kind: 'button',
            id: 'make_offer',
            label: 'Make an offer',
            open: { model: 'hiring.offer', values: { applicant: { $record: 'id' } } },
            visibleWhen: { refused: false, employee: null },
          },
        ],
      },
      sheet: [
        // What relates to the application: other apps append their tiles (Agenda's interviews).
        k.stats('related', [
          {
            id: 'applicant_offers',
            label: 'Offers',
            model: HiringOffer,
            where: { applicant: { $record: 'id' } },
            action: 'hiring.action_offers',
          },
        ]),
        k.component('hire', 'hiring.Hire'),
        // The assistant reads the attached CV and proposes what it says (RFC 0034 §2.6).
        k.component('read_cv', 'hiring.ReadCv'),
        k.group('candidate', ['name', 'email', 'phone', 'source']),
        k.group('application', [
          'opening',
          'stage',
          'rating',
          'status',
          'employee',
          'expectedSalary',
        ]),
        k.group('outcome', ['refused', 'refuseReason']),
        k.lines('scorecards', [
          'interviewer',
          'score',
          'recommendation',
          { field: 'notes', id: 'card_notes' },
        ]),
        k.group('about', ['notes'], { columns: 1 }),
      ],
      chatter: true,
    })),
    'hiring.opening.list': list(HiringOpening, {
      columns: [
        'name',
        'job',
        'department',
        'manager',
        'headcount',
        'hiredCount',
        { field: 'state', widget: 'badge' },
      ],
    }),
    'hiring.opening.form': form(HiringOpening, (k) => ({
      header: {
        statusbar: 'state',
        buttons: [k.button('close', { label: 'Close' }), k.button('reopen', { label: 'Reopen' })],
      },
      sheet: [
        k.stats('related', [
          {
            id: 'opening_applicants',
            label: 'Applicants',
            model: HiringApplicant,
            where: { opening: { $record: 'id' } },
            action: 'hiring.action_applicants',
          },
          {
            id: 'opening_in_process',
            label: 'In process',
            model: HiringApplicant,
            where: { opening: { $record: 'id' }, refused: false, 'stage.hired': false },
            action: 'hiring.action_applicants',
            tone: 'info',
          },
          {
            id: 'opening_hired',
            label: 'Hired',
            model: HiringApplicant,
            where: { opening: { $record: 'id' }, 'stage.hired': true },
            action: 'hiring.action_applicants',
            tone: 'success',
          },
        ]),
        k.group('main', ['name', 'job', 'department', 'manager']),
        k.group('count', ['headcount', 'hiredCount']),
        k.group('about', ['description'], { columns: 1 }),
      ],
      chatter: true,
    })),
    'hiring.scorecard.list': list(HiringScorecard, {
      columns: ['applicant', 'interviewer', 'score', 'recommendation'],
    }),
    'hiring.scorecard.form': form(HiringScorecard, (k) => ({
      header: { buttons: [] },
      sheet: [
        k.group('main', ['applicant', 'interviewer', 'score', 'recommendation']),
        k.group('about', ['notes'], { columns: 1 }),
      ],
    })),
    'hiring.stage.list': list(HiringStage, {
      columns: ['sequence', 'name', 'fold', 'hired'],
      inlineEdit: ['name', 'fold', 'hired'],
    }),
    'hiring.stage.form': form(HiringStage, (k) => ({
      header: { buttons: [] },
      sheet: [k.group('main', ['name', 'sequence', 'fold', 'hired'])],
    })),
  },
  search: {
    'hiring.applicant': search(HiringApplicant, {
      fields: ['name', 'email', 'opening.name'],
      filters: {
        active: { label: 'In progress', domain: { status: 'active' }, group: 'status' },
        hired: { label: 'Hired', domain: { status: 'hired' }, group: 'status' },
        refused: { label: 'Refused', domain: { status: 'refused' }, group: 'status' },
      },
      groupBy: ['opening', 'stage', 'source'],
    }),
    'hiring.opening': search(HiringOpening, {
      fields: ['name', 'job.name'],
      filters: { open: { label: 'Open', domain: { state: 'open' } } },
      groupBy: ['department', 'manager'],
    }),
    'hiring.scorecard': search(HiringScorecard, {
      fields: ['applicant.name'],
      groupBy: ['applicant', 'recommendation'],
    }),
    'hiring.stage': search(HiringStage, { fields: ['name'] }),
    'hiring.offer': search(HiringOffer, {
      fields: ['name', 'candidate', 'email'],
      filters: {
        offered: { label: 'Awaiting an answer', domain: { state: 'offered' }, group: 'state' },
        accepted: { label: 'Accepted', domain: { state: 'accepted' }, group: 'state' },
      },
      groupBy: ['state', 'applicant'],
    }),
  },
});
