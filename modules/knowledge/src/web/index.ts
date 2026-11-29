/**
 * @packageDocumentation
 * The web contribution of `@kosh/knowledge`: Knowledge › Ask.
 */
import { addMessages, type Registry } from '@kosh/ui';
import type { i18n } from 'i18next';
import { AskPage } from './AskPage.js';
import { messages } from './messages.js';

export { AskPage } from './AskPage.js';

/** Registers the page (and the messages in `i18n`, when given). */
export function registerKnowledgeWeb(registry: Registry, i18n?: i18n): Registry {
  registry.registerPage('knowledge.Ask', AskPage);
  if (i18n !== undefined) addMessages(i18n, 'knowledge', messages);
  return registry;
}

// Named after the app, as the starter's main.tsx imports it (`<app>Messages`, under the namespace `<app>`).
export { messages as knowledgeMessages };
