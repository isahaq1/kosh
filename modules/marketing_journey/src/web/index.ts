/**
 * @packageDocumentation
 * The web contribution of `@kosh/marketing_journey`: the journey preview page (RFC 0041 item 9).
 */
import { addMessages, type Registry } from '@kosh/ui';
import type { i18n } from 'i18next';
import { JourneyPreview } from './JourneyPreview.js';
import { messages } from './messages.js';

export { JourneyPreview } from './JourneyPreview.js';

/** Registers the page (and the messages in `i18n`, when given). */
export function registerMarketingJourneyWeb(registry: Registry, i18n?: i18n): Registry {
  registry.registerPage('marketing.JourneyPreview', JourneyPreview);
  if (i18n !== undefined) addMessages(i18n, 'marketing_journey', messages);
  return registry;
}

// The starter imports `<app>Messages` by the app's name (`shutro-erp new`).
export { messages as marketing_journeyMessages, messages as marketingJourneyMessages };
