/**
 * @packageDocumentation
 * The web contribution of `@kosh/production_floor`: the shop floor page.
 */
import { addMessages, type Registry } from '@kosh/ui';
import type { i18n } from 'i18next';
import { Floor } from './Floor.js';
import { messages } from './messages.js';

export { Floor } from './Floor.js';

/** Registers the page (and the messages in `i18n`, when given). */
export function registerProductionFloorWeb(registry: Registry, i18n?: i18n): Registry {
  registry.registerPage('production.Floor', Floor);
  if (i18n !== undefined) addMessages(i18n, 'production_floor', messages);
  return registry;
}

export { messages as production_floorMessages, messages as productionFloorMessages };
