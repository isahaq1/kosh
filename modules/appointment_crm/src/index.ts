/**
 * @packageDocumentation
 * `@kosh/appointment_crm` (RFC 0041 item 7, part 3): installed by itself when Appointments and Pipeline are. An
 * appointment booked by somebody new becomes a deal for the team that takes enquiries, once per person and type.
 */
import { appointment } from '@kosh/appointment';
import { crm } from '@kosh/crm';
import { defineModule } from '@kosh/modules-sdk';
import type { ModuleContext } from '@kosh/server';
import type { Worker } from '@kosh/server/orm';
import { field } from '@kosh/views';
import type { Env } from './.kosh/bindings.js';
import { appointmentCrmShutro, dealFor } from './module.js';

export { appointmentCrmShutro, DealAppointment, dealFor } from './module.js';

/** The subscriber that makes deals of new people's bookings (tests drain it, the server starts it). */
export function appointmentCrmWorker(context: Pick<ModuleContext, 'shutro'>): Worker {
  return context.shutro.subscribe(
    'appointment_crm.deals',
    'appointment.booking.made',
    async (event, env) => {
      const id = Number((event.payload as { id?: unknown } | null)?.id);
      if (Number.isSafeInteger(id) && id > 0)
        await (env as unknown as Env).asSuperuser(
          { reason: 'a deal of a new person’s appointment' },
          (su) => dealFor(su as unknown as Env, id).then(() => undefined),
        );
    },
    { pollMs: 5000 },
  );
}

export const appointmentCrm: ReturnType<typeof defineModule> = defineModule({
  shutro: appointmentCrmShutro,
  kosh: '^0.1.0',
  depends: [appointment, crm],
  bridge: [appointment, crm],
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('./i18n/bn.js') },
  accessLevels: {
    user: { label: 'Deals from appointments', groups: ['crm.user'] },
  },
  viewExtensions: [
    {
      view: 'crm.deal.form',
      operations: [
        { append: 'who', nodes: [field({ field: 'appointment', id: 'deal_appointment' })] },
      ],
    },
  ],
  routes: (context: ModuleContext) => {
    if (process.env['KOSH_SCHEDULES'] === 'off') return;
    const worker = appointmentCrmWorker(context);
    worker.start();
    context.app.addHook('onClose', async () => worker.stop());
  },
});
