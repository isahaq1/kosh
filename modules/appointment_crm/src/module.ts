/**
 * The data layer of the Appointments ↔ Pipeline bridge (RFC 0041 item 7, part 3): an appointment booked by
 * **somebody new** — a contact the booking itself made — becomes a **deal** for the team that takes enquiries, once
 * per person and appointment type. Somebody already known books without a deal: their salesperson knows them.
 */
import { appointmentShutro } from '@kosh/appointment';
import { crmShutro, intakeTeam } from '@kosh/crm';
import type { Module, ModuleBase } from '@kosh/server/orm';
import { defineModule, type Env, extendModel, f } from './.kosh/bindings.js';

/** Written by the system only (Shutro request #38): Administrators are the nearest a field's groups can say. */
const SYSTEM = ['base.admin'] as const;

export const DealAppointment = extendModel('crm.deal', {
  fields: {
    appointment: f.many2one('appointment.booking', {
      ondelete: 'set null',
      label: 'Appointment',
      help: 'The appointment whose booking made this deal.',
      groups: { write: [...SYSTEM] },
    }),
  },
});

/**
 * The deal of a booking, **as the system**: made when the booking's contact is new, once per email and appointment
 * type, for the team that takes enquiries — whose rule then gives it to a member. Returns the deal, or null.
 */
export async function dealFor(su: Env, bookingId: number): Promise<number | null> {
  const [b] = await su
    .model('appointment.booking')
    .browse([bookingId as never])
    .load({ type: true, partner: true, company: true });
  if (b === undefined || b.newContact !== true) return null;
  // Once per person and type: a second booking of the same kind is the same enquiry.
  const earlier = await su.sql<{ id: number }>`
    SELECT d.id FROM crm_deal d JOIN appointment_booking a ON a.id = d.appointment_id
     WHERE a.type_id = ${b.type.id as number} AND lower(a.email) = lower(${b.email}) LIMIT 1`;
  if (earlier.length > 0) return null;
  const team = await intakeTeam(su as never);
  const made = await su.model('crm.deal').create([
    {
      company: b.company.id,
      name: `${b.type.name} — ${b.visitorName}`,
      contactName: b.visitorName,
      email: b.email,
      phone: b.phone ?? null,
      partner: b.partner?.id ?? null,
      source: 'website',
      salesperson: null,
      description: b.note ?? null,
      appointment: b.id,
      ...(team === null ? {} : { team }),
    } as never,
  ]);
  await su.flush();
  return made.ids[0] as number;
}

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [appointmentShutro, crmShutro];
const MODELS = [] as const;
const EXTENSIONS = [DealAppointment] as const;

export const appointmentCrmShutro: Module<typeof MODELS, readonly ModuleBase[], typeof EXTENSIONS> =
  defineModule({
    name: 'appointment_crm',
    version: '0.1.0',
    depends: DEPENDS,
    models: MODELS,
    extensions: EXTENSIONS,
  });
