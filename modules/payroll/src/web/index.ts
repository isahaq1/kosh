/**
 * @packageDocumentation
 * The web contribution of `@kosh/payroll`: Draft the period's runs, and what a rule may read beside its formula.
 */
import { addMessages, type Registry } from '@kosh/ui';
import type { i18n } from 'i18next';
import { DraftRuns } from './Draft.js';
import { messages } from './messages.js';
import { VariablesPicker } from './Variables.js';

export { DraftRuns } from './Draft.js';
export { VariablesPicker } from './Variables.js';

/** Registers the page (and the messages in `i18n`, when given). */
export function registerPayrollWeb(registry: Registry, i18n?: i18n): Registry {
  registry.registerPage('payroll.DraftRuns', DraftRuns);
  registry.registerComponent('payroll.Variables', VariablesPicker);
  if (i18n !== undefined) addMessages(i18n, 'payroll', messages);
  return registry;
}

export { messages as payrollMessages };
