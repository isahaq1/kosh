/**
 * @packageDocumentation
 * The web contribution of `@kosh/pos_restaurant`: the tables and the kitchen screen.
 */
import { addMessages, type Registry } from '@kosh/ui';
import type { i18n } from 'i18next';
import { Kitchen } from './Kitchen.js';
import { messages } from './messages.js';
import { Tables } from './Tables.js';

export { Kitchen } from './Kitchen.js';
export { Tables } from './Tables.js';

/** Registers the pages (and the messages in `i18n`, when given). */
export function registerRestaurantWeb(registry: Registry, i18n?: i18n): Registry {
  registry.registerPage('counter.Tables', Tables);
  registry.registerPage('counter.Kitchen', Kitchen);
  if (i18n !== undefined) addMessages(i18n, 'pos_restaurant', messages);
  return registry;
}

// The starter imports `<app>Messages` by the app's name (`shutro-erp new`).
export { messages as pos_restaurantMessages, messages as restaurantMessages };
