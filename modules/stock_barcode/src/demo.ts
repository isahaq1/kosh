/**
 * The Scanner's demo data (RFC 0008 §5.8): a wave rule for the first warehouse's deliveries, and the wave it makes
 * of the deliveries that are ready — or an empty draft batch when none is.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import type { Env } from './.kosh/bindings.js';
import { makeWave } from './batches.js';

export async function stockBarcodeDemo(ctx: DemoContext): Promise<string> {
  return ctx.system('scanner demo: a wave rule and its wave', async (raw) => {
    const su = raw as Env;
    const [warehouse] = await su
      .model('stock.warehouse')
      .search({ where: { company: ctx.company as never }, order: ['id asc'], limit: 1 });
    if (warehouse === undefined) return 'Scanner: no warehouse to make a wave in';
    const rules = await su.model('stock.wave.rule').create([
      {
        name: 'Deliveries of the day',
        warehouse: warehouse.id,
        company: ctx.company,
        kind: 'delivery',
        daysAhead: 1,
        maxTransfers: 8,
        maxLines: 40,
      } as never,
    ]);
    await su.flush();
    const wave = await makeWave(su, rules.ids[0] as number);
    if (wave?.batch == null)
      await su
        .model('stock.batch')
        .create([{ warehouse: warehouse.id, company: ctx.company, kind: 'delivery' } as never]);
    await su.flush();
    return `Scanner: a wave rule for ${warehouse.name} and ${
      wave?.batch == null ? 'an empty batch' : `a wave of ${wave.plan.take.length} deliveries`
    }`;
  });
}
