/**
 * @packageDocumentation
 * The web contribution of `@kosh/pos`: the register page and the customer display.
 */
import { addMessages, type Registry } from '@kosh/ui';
import type { i18n } from 'i18next';
import { CustomerDisplay } from './Display.js';
import { messages } from './messages.js';
import { Register } from './Register.js';

export { CustomerDisplay } from './Display.js';
export { Register } from './Register.js';

/** Registers the page (and the messages in `i18n`, when given). */
export function registerPosWeb(registry: Registry, i18n?: i18n): Registry {
  registry.registerPage('counter.Register', Register);
  registry.registerPage('counter.CustomerDisplay', CustomerDisplay);
  if (i18n !== undefined) addMessages(i18n, 'pos', messages);
  return registry;
}

export { messages as posMessages };
