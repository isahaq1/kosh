/**
 * Demo data of the shop floor (RFC 0008 §5.8): the Assembly work order of the confirmed fixture order, started this
 * morning by one operator and joined by a second, with a pause for material in between — so the queue shows two
 * people on it and its form their time logs. The two operators get a badge (`FLOOR-1`, `FLOOR-2`) and the first a
 * PIN (`1234`) when they have none, to try the floor with.
 */
import type { DemoContext } from '@kosh/modules-sdk';
import { hashPassword } from '@kosh/server';
import type { Env } from './.kosh/bindings.js';

export async function productionFloorDemo(ctx: DemoContext): Promise<string | undefined> {
  return ctx.system('the shop floor', async (raw) => {
    const env = raw as unknown as Env;
    const [w] = await env
      .model('production.workorder')
      .search({ where: { state: 'ready' }, order: ['plannedStart asc', 'id asc'], limit: 1 })
      .then((r) => r.load({ company: true, workcenter: true }));
    const people = await env
      .model('hr.employee')
      .search({ where: { company: ctx.company as never }, order: ['id asc'], limit: 2 })
      .then((r) => r.load(['name', 'attendanceBadge', 'attendancePin']));
    const [first, second] = people;
    if (w === undefined || first === undefined || second === undefined) return undefined;
    for (const [i, p] of [first, second].entries())
      if (p.attendanceBadge === null || p.attendanceBadge === undefined)
        await p.write({ attendanceBadge: `FLOOR-${i + 1}` });
    if (first.attendancePin === null || first.attendancePin === undefined)
      await first.write({ attendancePin: await hashPassword('1234') });
    await env.model('production.workorder').browse([w.id]).start();
    // This morning: worked, paused for material, back at it; a colleague joined half an hour in.
    const today = new Date();
    const at = (h: number, m: number) =>
      new Date(today.getFullYear(), today.getMonth(), today.getDate(), h, m);
    const [material] = await env
      .model('production.pause.reason')
      .search({ where: { code: 'material' }, limit: 1 });
    const base = { workorder: w.id, workcenter: w.workcenter.id, company: w.company.id };
    await env.model('production.workorder.time').create([
      { ...base, employee: first.id, kind: 'work', start: at(8, 0), stop: at(9, 15) },
      {
        ...base,
        employee: first.id,
        kind: 'pause',
        reason: material?.id ?? null,
        start: at(9, 15),
        stop: at(9, 40),
      },
      { ...base, employee: first.id, kind: 'work', start: at(9, 40) },
      { ...base, employee: second.id, kind: 'work', start: at(8, 30) },
    ] as never);
    await env.flush();
    return `Shop floor: the first work order at ${w.workcenter.name} in progress with ${first.name} and ${second.name}, a pause for material logged`;
  });
}
