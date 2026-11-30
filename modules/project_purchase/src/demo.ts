/**
 * Demo data of the Projects ↔ Purchase bridge (RFC 0026 step 4): a confirmed purchase order on the plant extension's
 * cost centre, not billed yet — the project's committed costs against its budget.
 */

import type { DemoContext } from '@kosh/modules-sdk';
import { maybeIdByName } from '@kosh/modules-sdk';
import { refreshProjects } from '@kosh/project';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

const KARIM = {
  login: 'karim',
  name: 'Karim Chowdhury',
  groups: ['purchase.user', 'project_purchase.user'],
} as const;

const STEEL = 'Bengal Steel plant extension';

export async function projectPurchaseDemo(context: DemoContext): Promise<string> {
  return context.as(KARIM, async (raw) => {
    const env = raw as Env;
    const project = await maybeIdByName(env, 'project.project', STEEL);
    const vendor = await maybeIdByName(env, 'res.partner', 'Bengal Steel Ltd');
    const product = await maybeIdByName(env, 'product.product', 'Rebar 12 mm');
    if (project === null || vendor === null || product === null)
      return 'nothing: the plant extension, its vendor or the rebar is missing';
    const [loaded] = await env
      .model('project.project')
      .browse([orm.asId(project, 'project.project')])
      .load({ analytic: true });
    const analytic = loaded?.analytic?.id ?? null;
    if (analytic === null) return 'nothing: the plant extension has no cost centre';
    const [company] = await env
      .model('res.company')
      .browse([env.companyRef])
      .load({ currency: true });
    if (company === undefined) throw new Error('Demo data: no company.');
    const vat = await maybeIdByName(env, 'account.tax', 'VAT 15% (purchases)');
    const created = await env.model('purchase.order').create([
      {
        partner: orm.asId(vendor, 'res.partner'),
        currency: company.currency.id,
        dateOrder: context.date(-3),
        lines: {
          create: [
            {
              product: orm.asId(product, 'product.product'),
              name: 'Rebar 12 mm for the hall foundations',
              quantity: '500',
              priceUnit: '80',
              taxes: { set: vat === null ? [] : [orm.asId(vat, 'account.tax')] },
              datePlanned: context.date(10),
              analytic,
            },
          ],
        },
      } as never,
    ]);
    const order = env.model('purchase.order').browse(created.ids);
    await order.submit();
    await order.confirm();
    // The project's committed costs and health, as the hourly refresh would.
    await env.asSuperuser({ reason: 'demo project figures' }, async (su) => {
      await refreshProjects(su as never, [project]);
      await su.flush();
    });
    return 'a confirmed purchase order on the plant extension’s cost centre, not billed yet';
  });
}
