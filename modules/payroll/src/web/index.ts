/**
 * @packageDocumentation
 * The web contribution of `@kosh/payroll`: Draft the period's runs.
 */
import { addMessages, type Registry } from '@kosh/ui';
import type { i18n } from 'i18next';
import { DraftRuns } from './Draft.js';
import { messages } from './messages.js';

export { DraftRuns } from './Draft.js';

/** Registers the page (and the messages in `i18n`, when given). */
export function registerPayrollWeb(registry: Registry, i18n?: i18n): Registry {
  registry.registerPage('payroll.DraftRuns', DraftRuns);
  if (i18n !== undefined) addMessages(i18n, 'payroll', messages);
  return registry;
}

export { messages as payrollMessages };
