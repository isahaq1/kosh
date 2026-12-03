/**
 * Production's demo data (RFC 0008 §5.8): work centres — Assembly with its batches, setup and effectiveness target,
 * a second assembly line as its alternative, a batching plant — and the day's three shifts; a bill of materials for
 * an LED fixture (an LED panel and copper cable, 20 minutes of assembly, copper offcuts as a by-product); an order
 * for 10 fixtures made — its work order started and finished, the offcuts in stock —, one for 5 confirmed with its
 * work order scheduled and one checked; a ready-mix concrete formula with ratios, a loss, specifications reached
 * from its raw materials and the categories its components may come from, submitted and approved by a second
 * Production manager into its costing history; and next week's plan for 60 fixtures over both assembly lines forecast,
 * approved and scheduled into batches, the first in the morning shift with its pre-flight.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { idByName, maybeIdByName } from '@kosh/modules-sdk';
import { decide, requestsOf } from '@kosh/permissions';
import { orm } from '@kosh/server/orm';
import { defaultLocations } from '@kosh/stock';
import type { Env } from './.kosh/bindings.js';
import { refreshEco } from './eco.js';

const DINA = {
  login: 'dina',
  name: 'Dina Rahman',
  groups: ['production.manager', 'stock.manager'],
} as const;
/** A second Production manager: the shipped policies ask someone other than the one who submitted. */
const QASIM = { login: 'qasim', name: 'Qasim Ali', groups: ['production.manager'] } as const;

type ApprovalEnv = Parameters<typeof decide>[0];
const at = (day: string, time: string) => new Date(`${day}T${time}:00Z`);

export async function productionDemo(ctx: DemoContext): Promise<string> {
  const waiting = await ctx.as(DINA, async (raw) => {
    const env = raw as Env;
    const id = (model: string, name: string) =>
      idByName(env as never, model, name) as Promise<never>;
    const units = await id('uom.uom', 'Units');
    const kg = await id('uom.uom', 'kg');
    const panel = await id('product.product', 'LED panel 40 W');
    const cable = await id('product.product', 'Copper cable 2.5 mm²');
    const [fixture, offcuts] = (
      await env.model('product.product').create([
        { name: 'LED fixture', uom: units, listPrice: '4500', standardPrice: '0' },
        { name: 'Copper offcuts', uom: kg, listPrice: '600', standardPrice: '450' },
      ])
    ).ids;
    if (fixture === undefined || offcuts === undefined) return [];

    // Work centres: Assembly runs batches of 10 to 40, with Assembly line 2 beside it when it is full.
    const [line2, batching] = (
      await env.model('production.workcenter').create([
        { name: 'Assembly line 2', code: 'ASM-2', costPerHour: '550' },
        { name: 'Batching plant', code: 'BAT-1', costPerHour: '1200', hoursPerDay: '10' },
      ])
    ).ids;
    const assembly = (
      await env.model('production.workcenter').create([
        {
          name: 'Assembly',
          code: 'ASM-1',
          costPerHour: '600',
          batchMin: '10',
          batchMax: '40',
          setupMinutes: '15',
          cleanupMinutes: '10',
          oeeTarget: '85',
          alternatives: { set: line2 === undefined ? [] : [line2] },
          note: 'Fixture assembly and burn-in test.',
        },
      ])
    ).ids[0];
    if (assembly === undefined || batching === undefined) return [];
    const [morning] = (
      await env.model('production.shift').create([
        { name: 'Morning', start: '06:00', end: '14:00' },
        { name: 'Evening', start: '14:00', end: '22:00' },
        { name: 'Night', start: '22:00', end: '06:00' },
      ])
    ).ids;

    const bom = (
      await env.model('production.bom').create([
        {
          product: fixture,
          quantity: '1',
          version: 'v1',
          lines: {
            create: [
              { product: panel, quantity: '1', uom: units },
              { product: cable, quantity: '3', uom: await id('uom.uom', 'm') },
            ],
          },
          operations: {
            create: [{ name: 'Assemble and test', workcenter: assembly, minutes: '20' }],
          },
          byproducts: {
            create: [{ product: offcuts, quantity: '0.05', uom: kg, costShare: '2' }],
          },
        },
      ])
    ).ids[0];
    if (bom === undefined) return [];

    // The components for this week's orders, received from Meghna Electronics.
    const places = await defaultLocations(env as never, 'receipt');
    if (places.source !== null && places.destination !== null) {
      const receipt = await env.model('stock.picking').create([
        {
          kind: 'receipt',
          partner: await id('res.partner', 'Meghna Electronics'),
          warehouse: places.warehouse,
          source: places.source,
          destination: places.destination,
          scheduledDate: ctx.date(-4),
          origin: 'Components for fixture production',
          moves: {
            create: [
              { product: panel, quantity: '40' },
              { product: cable, quantity: '300' },
            ],
          },
        } as never,
      ]);
      await receipt.confirm();
      await receipt.validate();
    }

    // An order for 10 made: its work order started and finished, the fixtures and offcuts in stock.
    const made = await env
      .model('production.order')
      .create([{ product: fixture, quantity: '10', bom, date: ctx.date(-2) }]);
    await made.confirm();
    const [first] = await made.load({});
    if (first?.status === 'ready') {
      await made.start();
      const steps = await env
        .model('production.workorder')
        .search({ where: { production: first.id } });
      await steps.start();
      await steps.finish();
      await made.write({ producedQty: '10' } as never);
      await made.produce();
    }
    // One for 5 confirmed (its work order scheduled at Assembly), one for 5 checked only.
    const confirmed = await env
      .model('production.order')
      .create([{ product: fixture, quantity: '5', bom, date: ctx.date(1) }]);
    await confirmed.confirm();
    const checked = await env
      .model('production.order')
      .create([{ product: fixture, quantity: '5', bom, date: ctx.date(3) }]);
    await checked.check();

    // A formula: ready-mix concrete as shares of a 1,000 kg batch, its raw materials measured by specification.
    const construction = await maybeIdByName(env as never, 'product.category', 'Construction');
    const inCategory = construction === null ? {} : { category: construction };
    const [cementBulk, sand, chips, concrete] = (
      await env.model('product.product').create([
        { name: 'Cement (bulk)', uom: kg, standardPrice: '12', ...inCategory },
        { name: 'Sand (coarse)', uom: kg, standardPrice: '2', ...inCategory },
        { name: 'Stone chips 20 mm', uom: kg, standardPrice: '3.5', ...inCategory },
        { name: 'Ready-mix concrete M20', uom: kg, listPrice: '9', standardPrice: '0' },
      ] as never)
    ).ids;
    if (cementBulk === undefined || sand === undefined || chips === undefined) return [];
    if (concrete === undefined) return [];
    const [cementContent, moisture] = (
      await env.model('production.spec.parameter').create([
        { name: 'Cement content', unit: '%', note: 'Share of cement in the dry mix.' },
        { name: 'Moisture', unit: '%', note: 'Free water in the aggregates, by weight.' },
      ])
    ).ids;
    if (cementContent === undefined || moisture === undefined) return [];
    await env.model('production.product.spec').create([
      { product: cementBulk, parameter: cementContent, value: '100' },
      { product: cementBulk, parameter: moisture, value: '0.5' },
      { product: sand, parameter: cementContent, value: '0' },
      { product: sand, parameter: moisture, value: '6' },
      { product: chips, parameter: cementContent, value: '0' },
      { product: chips, parameter: moisture, value: '1.5' },
    ]);
    // Formula components come from Construction materials only.
    if (construction !== null)
      await env.model('production.bom.eligibility').create([
        {
          kind: 'formula',
          categories: { set: [construction] },
          note: 'Concrete and mortar mixes take construction materials only.',
        } as never,
      ]);
    const formula = await env.model('production.bom').create([
      {
        product: concrete,
        kind: 'formula',
        quantity: '1000',
        version: 'M20-1',
        expectedLoss: '1',
        tolerance: '2',
        note: 'Nominal mix 1 : 2 : 3.7 by weight; water added at the plant.',
        lines: {
          create: [
            { product: cementBulk, quantity: '1', uom: kg, ratio: '15' },
            { product: sand, quantity: '1', uom: kg, ratio: '30', loss: '2' },
            { product: chips, quantity: '1', uom: kg, ratio: '55' },
          ],
        },
        operations: {
          create: [{ name: 'Weigh, mix and discharge', workcenter: batching, minutes: '15' }],
        },
        specs: {
          create: [
            { parameter: cementContent, minimum: '12', maximum: '18' },
            { parameter: moisture, minimum: '0', maximum: '4' },
          ],
        },
      },
    ]);
    await env.flush();
    await formula.submit();

    // Next week: 60 fixtures — 40 at Assembly (its largest batch), 20 on line 2 —, forecast and submitted for approval.
    const plan = await env.model('production.plan').create([
      {
        title: 'LED fixtures, next week',
        dateFrom: ctx.date(7),
        dateTo: ctx.date(11),
        workcenters: { set: [assembly, line2 ?? assembly] },
        note: 'For the Gulshan office fit-out and the showroom stock.',
        lines: {
          create: [
            {
              product: fixture,
              bom,
              quantity: '40',
              workcenter: assembly,
              start: at(ctx.date(7), '08:00'),
              end: at(ctx.date(9), '18:00'),
            },
            ...(line2 === undefined
              ? []
              : [
                  {
                    product: fixture,
                    bom,
                    quantity: '20',
                    workcenter: line2,
                    start: at(ctx.date(8), '08:00'),
                    end: at(ctx.date(9), '18:00'),
                  },
                ]),
          ],
        },
      } as never,
    ]);
    await env.flush();
    await plan.forecast();
    await plan.submit();
    return [
      { model: 'production.bom', id: formula.ids[0] as number },
      { model: 'production.plan', id: plan.ids[0] as number, shift: morning ?? null },
    ];
  });

  // The second Production manager approves the formula and the plan.
  await ctx.as(QASIM, async (raw) => {
    const env = raw as ApprovalEnv;
    for (const w of waiting)
      for (const r of (await requestsOf(env, w.model, w.id)).filter((x) => x.state === 'pending'))
        await decide(env, r.id, 'approve', 'Checked against the order book.');
  });

  // The plan scheduled into batches; the first in the morning shift, its stock checked.
  const plan = waiting.find((w) => w.model === 'production.plan');
  if (plan !== undefined)
    await ctx.as(DINA, async (raw) => {
      const env = raw as Env;
      const plans = env.model('production.plan').browse([plan.id as never]);
      const [p] = await plans.load({});
      if (p?.state !== 'approved') return;
      await plans.schedule();
      const batches = await env
        .model('production.schedule')
        .search({ where: { plan: plan.id as never }, order: ['id asc'] });
      const [firstBatch] = batches.ids;
      if (firstBatch === undefined) return;
      const batch = env.model('production.schedule').browse([firstBatch]);
      if ('shift' in plan && plan.shift !== null) await batch.write({ shift: plan.shift } as never);
      await batch.check();
    });
  // An engineering change order on the approved formula: its next version drafted with a little more loss
  // allowed, the difference written by the server, waiting to be submitted (RFC 0041 item 5).
  const formula = waiting.find((w) => w.model === 'production.bom');
  if (formula !== undefined)
    await ctx.as(DINA, async (raw) => {
      const env = raw as Env;
      const [bill] = await env
        .model('production.bom')
        .browse([formula.id as never])
        .load({});
      if (bill?.state !== 'active') return;
      const ecos = await env.model('production.eco').create([
        {
          title: 'Allow for the loss the last batches showed',
          reason: 'quality',
          bom: formula.id,
          effectiveDate: ctx.date(14),
          note: 'The last three batches lost a little more than the bill expects.',
        },
      ] as never);
      await env.flush();
      await ecos.prepare();
      await env.flush();
      const [eco] = await ecos.load({ newBom: true });
      if (eco?.newBom == null) return;
      await env
        .model('production.bom')
        .browse([eco.newBom.id])
        .write({
          expectedLoss: (bill.expectedLoss ?? orm.toDecimal(0)).plus(1).toString(),
        } as never);
      await env.flush();
      await refreshEco(env as never, eco.id as number);
    });
  return 'Production: 3 work centres and 3 shifts, a bill for LED fixtures with a by-product, an order made, one confirmed and one checked, an approved concrete formula with its specifications and eligibility, and an approved plan scheduled into batches.';
}
