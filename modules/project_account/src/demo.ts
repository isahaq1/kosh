/**
 * Demo data of the Projects ↔ Accounting bridge (RFC 0026 step 4): a posted vendor bill on the plant extension's cost
 * centre, so the project shows booked costs against its budget beside the labour of its timesheets.
 */

import type { DemoContext } from '@kosh/modules-sdk';
import { idByName, maybeIdByName } from '@kosh/modules-sdk';
import { refreshProjects } from '@kosh/project';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

const DINA = {
  login: 'dina',
  name: 'Dina Rahman',
  groups: ['account.manager', 'project_account.user'],
} as const;

const STEEL = 'Bengal Steel plant extension';

/** The cost centre of a project: the one it has, else made by refreshing its figures. */
async function costCentreOf(env: Env, project: number): Promise<number | null> {
  const read = async () => {
    const [p] = await env
      .model('project.project')
      .browse([orm.asId(project, 'project.project')])
      .load({ analytic: true });
    return p?.analytic?.id ?? null;
  };
  const found = await read();
  if (found !== null) return found as number;
  await env.asSuperuser({ reason: 'demo project cost centre' }, async (su) => {
    await refreshProjects(su as never, [project]);
    await su.flush();
  });
  return (await read()) as number | null;
}

export async function projectAccountDemo(context: DemoContext): Promise<string> {
  return context.as(DINA, async (raw) => {
    const env = raw as Env;
    const project = await maybeIdByName(env, 'project.project', STEEL);
    const vendor = await maybeIdByName(env, 'res.partner', 'Padma Cement');
    const product = await maybeIdByName(env, 'product.product', 'Cement bag 50 kg');
    const journal = (
      await env.model('account.journal').search({ where: { code: 'BILL' }, limit: 1 })
    ).ids[0];
    if (project === null || vendor === null || product === null || journal === undefined)
      return 'nothing: the plant extension, its vendor or the bill journal is missing';
    const analytic = await costCentreOf(env, project);
    if (analytic === null) return 'nothing: the plant extension has no cost centre';
    const [company] = await env
      .model('res.company')
      .browse([env.companyRef])
      .load({ currency: true });
    if (company === undefined) throw new Error('Demo data: no company.');
    const vat = await maybeIdByName(env, 'account.tax', 'VAT 15% (purchases)');
    const created = await env.model('account.move').create([
      {
        kind: 'in_invoice',
        journal: orm.asId(journal, 'account.journal'),
        partner: orm.asId(vendor, 'res.partner'),
        currency: company.currency.id,
        date: context.date(-12),
        ref: 'PC-2291',
        lines: {
          create: [
            {
              lineKind: 'product',
              product: orm.asId(product, 'product.product'),
              name: 'Cement for the hall foundations',
              quantity: '120',
              priceUnit: '480',
              taxes: { set: vat === null ? [] : [orm.asId(vat, 'account.tax')] },
              analytic,
            },
          ],
        },
      } as never,
    ]);
    await env.model('account.move').browse(created.ids).post();
    // The project's booked costs and health, as the hourly refresh would.
    await env.asSuperuser({ reason: 'demo project figures' }, async (su) => {
      await refreshProjects(su as never, [await idByName(env, 'project.project', STEEL)]);
      await su.flush();
    });
    return 'a posted vendor bill on the plant extension’s cost centre';
  });
}
