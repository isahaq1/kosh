/**
 * The data layer of the Hiring ↔ Agenda bridge (RFC 0021, Hiring step 2): an Agenda event may be an interview of an
 * applicant. Choosing the applicant titles an untitled event after them; the applicant counts their interviews.
 * Who the applicant is stays with Hiring: the link is read only by Hiring users.
 */
import { calendarShutro } from '@kosh/calendar';
import { recruitmentShutro } from '@kosh/recruitment';
import { orm } from '@kosh/server/orm';
import { defineModule, extendModel, f, onchange } from './.kosh/bindings.js';

export const EventApplicant = extendModel('calendar.event', {
  fields: {
    applicant: f.many2one('hiring.applicant', {
      ondelete: 'set null',
      label: 'Interview of',
      help: 'The applicant this event interviews: it is counted on their application.',
      groups: ['hiring.user'],
    }),
  },
  onchange: {
    // An untitled event takes the applicant's name.
    applicant: onchange('calendar.event', async (d) => {
      const applicant = await d.record('applicant');
      const name = d.get('name');
      if (applicant !== null && (name === null || name === undefined || name === ''))
        d.set('name', `Interview: ${String(applicant.name)}`);
    }),
  },
});

export const ApplicantInterviews = extendModel('hiring.applicant', {
  fields: {
    interviews: f.one2many('calendar.event', 'applicant', { label: 'Interviews' }),
  },
});

export const recruitmentCalendarShutro = defineModule({
  name: 'recruitment_calendar',
  version: '0.1.0',
  depends: [recruitmentShutro, calendarShutro],
  groups: [
    orm.defineGroup({
      code: 'recruitment_calendar.user',
      label: 'Interviews in Agenda',
      implies: ['hiring.user', 'calendar.user'],
    }),
  ],
  models: [],
  extensions: [EventApplicant, ApplicantInterviews],
});
