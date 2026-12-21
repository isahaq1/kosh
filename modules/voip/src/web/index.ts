/**
 * @packageDocumentation
 * The web contribution of `@kosh/voip`: Call beside every phone number, and the incoming-call card.
 */
import { addMessages, type Registry } from '@kosh/ui';
import type { i18n } from 'i18next';
import { messages } from './messages.js';
import { CallButton, IncomingCard } from './Phone.js';

export { CallButton, IncomingCard } from './Phone.js';

/** Registers the phone action and the header item (and the messages in `i18n`, when given). */
export function registerVoipWeb(registry: Registry, i18n?: i18n): Registry {
  registry.registerPhoneAction('voip.Call', CallButton);
  registry.registerHeaderItem('voip.Incoming', IncomingCard, { home: true });
  if (i18n !== undefined) addMessages(i18n, 'voip', messages);
  return registry;
}

// Named after the app, as the starter's main.tsx imports it (`<app>Messages`, under the namespace `<app>`).
export { messages as voipMessages };
