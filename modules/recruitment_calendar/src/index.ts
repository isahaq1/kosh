/**
 * @packageDocumentation
 * `@kosh/recruitment_calendar` (RFC 0021, Hiring step 2): the bridge between Hiring and Agenda, proposed whenever both
 * apps are installed. "Schedule interview" on an applicant opens an Agenda event titled after them and linked to
 * the application; the applicant shows their interviews; the event shows whom it interviews, to Hiring users.
 */
import { calendarApp } from '@kosh/calendar';
import { defineModule } from '@kosh/modules-sdk';
import { recruitment } from '@kosh/recruitment';
import { field, stat } from '@kosh/views';
import { recruitmentCalendarShutro } from './module.js';

export { ApplicantInterviews, EventApplicant, recruitmentCalendarShutro } from './module.js';

export const recruitmentCalendar: ReturnType<typeof defineModule> = defineModule({
  shutro: recruitmentCalendarShutro,
  kosh: '^0.1.0',
  depends: [recruitment, calendarApp],
  bridge: [recruitment, calendarApp],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Interviews in Agenda', groups: ['recruitment_calendar.user'] },
  },
  viewExtensions: [
    {
      view: 'hiring.applicant.form',
      operations: [
        {
          append: 'header',
          nodes: [
            {
              kind: 'button',
              id: 'schedule_interview',
              label: 'Schedule interview',
              open: { model: 'calendar.event', values: { applicant: { $record: 'id' } } },
              visibleWhen: { refused: false, employee: null },
            },
          ],
        },
        {
          append: 'related',
          nodes: [
            stat({
              id: 'applicant_interviews',
              label: 'Interviews',
              model: 'calendar.event',
              where: { applicant: { $record: 'id' }, state: { ne: 'cancelled' } },
              action: 'agenda.action_events',
            }),
          ],
        },
      ],
    },
    {
      view: 'calendar.event.form',
      operations: [
        { append: 'when', nodes: [field({ field: 'applicant', id: 'event_applicant' })] },
      ],
    },
  ],
});
