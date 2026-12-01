/**
 * The rule form's list of what a formula may read is shown in Bangla too (RFC 0039): every variable and family of
 * `variables.ts` has its description in the Payroll page messages, so the list cannot grow in English only.
 */
import { expect, test } from 'vitest';
import { PAYROLL_VARIABLES, VARIABLE_FAMILIES } from '../src/variables.js';
import { messages } from '../src/web/messages.js';

test('every variable and family has a Bangla description, and every group a Bangla title', () => {
  const bn = messages['bn'] as Record<string, string>;
  const keyOf = (name: string) => `var_${name.replace(/[^A-Z0-9_]/g, '')}`;
  const missing = [
    ...PAYROLL_VARIABLES.flatMap((g) => g.variables.map((v) => keyOf(v.name))),
    ...VARIABLE_FAMILIES.map((f) => keyOf(f.name)),
    ...PAYROLL_VARIABLES.map((g) => `group_${g.key}`),
  ].filter((key) => typeof bn[key] !== 'string' || bn[key] === '');
  expect(missing).toEqual([]);
});
