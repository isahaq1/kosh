/**
 * Inter-company's demo data (RFC 0008 §5.8): none to make. Rules join two companies and the demo is one company, so
 * its tables stay empty in the demo (listed with this reason in the demo test); a second company made in Settings ›
 * Companies, with its contacts under Inter-company › Companies and a rule, shows it at work.
 */
import type { DemoContext } from '@kosh/modules-sdk';

export async function interCompanyDemo(_ctx: DemoContext): Promise<string> {
  return 'Inter-company: nothing to show with one company — add a sister company, its contacts and a rule';
}
