/**
 * Automation's demo data: rules a manager would make in the rule editor — a welcome note on every new contact,
 * and the managers told when a contact's email changes.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from '@kosh/server/orm';

const DINA = { login: 'dina', name: 'Dina Rahman', groups: ['automation.manager'] } as const;

type Model = { create(rows: readonly unknown[]): Promise<{ readonly ids: readonly number[] }> };

export async function automationDemo(ctx: DemoContext): Promise<string> {
  // The rules watch contacts: without Contacts there is nothing for them to watch.
  if (!ctx.modules.some((m) => m.name === 'contacts')) return 'Automation: no contacts to watch';
  return ctx.as(DINA, async (raw) => {
    // Saved as the system: the rule editor's check that its maker reads the model is for people, and a demo
    // manager may not read contacts in every installation.
    return (raw as Env).asSuperuser({ reason: 'demo: automation rules' }, async (env) => {
      await (env.model('automation.rule' as never) as unknown as Model).create([
        {
          name: 'Welcome note on new contacts',
          targetModel: 'res.partner',
          sequence: 10,
          trigger: 'created',
          // As the system: every contact gets its note, whoever made it (people without Messaging too).
          runAs: 'system',
          actions: [
            { kind: 'note', text: 'Added by {{actor.name}}: check the address and the phone.' },
          ],
          logOnRecord: true,
          description: 'A note on every new contact, so the team checks the details once.',
        },
        {
          name: 'Tell the managers when an email changes',
          targetModel: 'res.partner',
          sequence: 20,
          trigger: 'updated',
          watchFields: ['email'],
          actions: [
            {
              kind: 'notify',
              users: ['role:automation.manager'],
              text: '{{name}}: the email is now {{email}}',
            },
          ],
          description: 'Invoices and reminders go to this address: a change is worth a look.',
        },
      ]);
      await env.flush();
      return 'Automation: two rules — a welcome note on new contacts, a notification when an email changes';
    });
  });
}
