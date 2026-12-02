/**
 * @packageDocumentation
 * The web contribution of `@kosh/elearning`: Learning › My learning (the catalogue and the course player).
 */
import { addMessages, type Registry } from '@kosh/ui';
import type { i18n } from 'i18next';
import { LearnPage } from './Learn.js';
import { MatrixPage } from './Matrix.js';
import { messages } from './messages.js';

export { LearnPage } from './Learn.js';
export { MatrixPage } from './Matrix.js';

/** Registers the page (and the messages in `i18n`, when given). */
export function registerElearningWeb(registry: Registry, i18n?: i18n): Registry {
  registry.registerPage('elearning.Learn', LearnPage);
  registry.registerPage('elearning.Matrix', MatrixPage);
  if (i18n !== undefined) addMessages(i18n, 'elearning', messages);
  return registry;
}

// Named after the app, as the starter's main.tsx imports it (`<app>Messages`, under the namespace `<app>`).
export { messages as elearningMessages };
