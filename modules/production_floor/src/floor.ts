/**
 * The shop floor on the server (RFC 0043 §4.1): the operator named by badge or PIN, a work centre's queue with what
 * each work order waits for, and the actions — start or join, pause with a reason, resume, leave, finish with what
 * was produced and scrapped. Every action is checked here and written as the system for the operator named: the
 * device is a screen, not a person.
 */
import { HttpProblem, verifyPassword } from '@kosh/server';
import { type Decimal, orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import { minutesBetween } from './module.js';

const zero = orm.toDecimal(0);
export const PIN_TRIES = 3;
export const PIN_PAUSE_MS = 15 * 60_000;

/** How an operator is named on the floor. */
export type Operator =
  | { readonly badge: string }
  | { readonly employee: number; readonly pin: string };

/** The operator, by badge or PIN, among the company's employees; three wrong PINs pause theirs. As the system. */
export async function identify(
  su: Env,
  company: number,
  who: Operator,
): Promise<{ id: number; name: string } | { wrong: number }> {
  if ('badge' in who) {
    const badge = who.badge.trim();
    const [e] =
      badge === ''
        ? []
        : await su
            .model('hr.employee')
            .search({ where: { attendanceBadge: badge, company: company as never }, limit: 1 })
            .then((r) => r.load(['name']));
    if (e === undefined)
      throw new HttpProblem(
        404,
        'unknown-badge',
        'Unknown badge',
        'This badge belongs to nobody here.',
      );
    return { id: e.id as number, name: e.name };
  }
  const [e] = await su
    .model('hr.employee')
    .search({ where: { id: who.employee as never, company: company as never }, limit: 1 })
    .then((r) => r.load(['name', 'attendancePin']));
  if (e === undefined)
    throw new HttpProblem(404, 'unknown-employee', 'Unknown person', 'Choose your name again.');
  const attempts = su.model('production.floor.attempt');
  const [held] = await attempts
    .search({ where: { employee: e.id }, limit: 1 })
    .then((r) => r.load(['failures', 'pausedUntil']));
  const now = new Date();
  if (held?.pausedUntil instanceof Date && held.pausedUntil > now)
    throw new HttpProblem(
      429,
      'pin-paused',
      'PIN paused',
      `Three wrong PINs: ${e.name}’s PIN works again at ${held.pausedUntil.toISOString().slice(11, 16)} UTC, or use the badge.`,
    );
  const ok = e.attendancePin != null && (await verifyPassword(who.pin, e.attendancePin));
  if (!ok) {
    const failures = (held?.pausedUntil instanceof Date ? 0 : (held?.failures ?? 0)) + 1;
    const values = {
      failures: failures >= PIN_TRIES ? 0 : failures,
      pausedUntil: failures >= PIN_TRIES ? new Date(now.getTime() + PIN_PAUSE_MS) : null,
    };
    if (held === undefined) await attempts.create([{ employee: e.id, ...values }]);
    else await held.write(values);
    await su.flush();
    // Returned, not thrown: the count has to be committed with the request.
    return { wrong: failures >= PIN_TRIES ? 0 : PIN_TRIES - failures };
  }
  if (held !== undefined && (held.failures > 0 || held.pausedUntil !== null))
    await held.write({ failures: 0, pausedUntil: null });
  return { id: e.id as number, name: e.name };
}

/** A work order on the floor's queue. */
export interface QueueItem {
  readonly id: number;
  readonly name: string;
  readonly order: string;
  readonly product: string;
  readonly quantity: string;
  readonly state: 'ready' | 'progress';
  readonly plannedStart: string | null;
  readonly plannedMinutes: string;
  /** What it waits for, in words: components short, the step before it. */
  readonly waits: readonly ('components' | 'previous')[];
  /** Who is on it now, working or paused. */
  readonly operators: readonly {
    id: number;
    name: string;
    kind: 'work' | 'pause';
    reason: string | null;
  }[];
}

/** The work centre's work orders still to do, by planned start, with what each waits for and who is on it. */
export async function queueOf(su: Env, workcenter: number): Promise<QueueItem[]> {
  const orders = await su
    .model('production.workorder')
    .search({
      where: { workcenter: workcenter as never, state: { in: ['ready', 'progress'] } },
      order: ['plannedStart asc', 'id asc'],
      limit: 100,
    })
    .then((r) =>
      r.load({
        production: { product: true, consumption: true, workorders: true },
        times: { employee: true, reason: true },
      }),
    );
  return orders.map((w) => {
    const p = w.production;
    const waits: ('components' | 'previous')[] = [];
    if (p.consumption !== null && p.consumption.availability !== 'full') waits.push('components');
    const before = [...p.workorders].filter(
      (o) =>
        o.id !== w.id &&
        o.state !== 'done' &&
        o.state !== 'cancel' &&
        (o.plannedStart?.getTime() ?? 0) <= (w.plannedStart?.getTime() ?? 0) &&
        o.id < w.id,
    );
    if (before.length > 0) waits.push('previous');
    return {
      id: w.id as number,
      name: w.name,
      order: p.name,
      product: p.product.name,
      quantity: p.quantity.toString(),
      state: w.state as 'ready' | 'progress',
      plannedStart: w.plannedStart instanceof Date ? w.plannedStart.toISOString() : null,
      plannedMinutes: w.plannedMinutes.toString(),
      waits,
      operators: [...w.times]
        .filter((t) => t.stop === null)
        .map((t) => ({
          id: t.employee.id as number,
          name: t.employee.name,
          kind: t.kind as 'work' | 'pause',
          reason: t.reason?.name ?? null,
        })),
    };
  });
}

export type FloorAction = 'start' | 'pause' | 'resume' | 'leave' | 'finish';

/** What an action may carry. */
export interface ActionInput {
  readonly reason?: number;
  readonly produced?: string;
  readonly scrapped?: string;
  readonly scrapReason?: string;
}

const QUANTITY = /^\d{1,12}(\.\d{1,4})?$/;

/**
 * One action on a work order for an operator, as the system: checked, then the time logs written. Returns the
 * work order's state and who is on it.
 */
export async function act(
  su: Env,
  workorderId: number,
  employee: { id: number; name: string },
  action: FloorAction,
  input: ActionInput = {},
): Promise<{ state: string; operators: QueueItem['operators'] }> {
  const [w] = await su
    .model('production.workorder')
    .search({ where: { id: workorderId as never }, limit: 1 })
    .then((r) => r.load({ company: true, workcenter: true, times: { employee: true } }));
  if (w === undefined)
    throw new HttpProblem(404, 'not-found', 'Not found', 'No such work order here.');
  if (w.state !== 'ready' && w.state !== 'progress')
    throw new HttpProblem(
      409,
      'closed',
      'Not open',
      `${w.name} is ${w.state === 'done' ? 'done' : 'cancelled'}: nothing more is recorded on it.`,
    );
  const now = new Date();
  const open = [...w.times].filter((t) => t.stop === null);
  const mine = open.find((t) => t.employee.id === employee.id);
  const times = su.model('production.workorder.time');
  const close = async (ids: readonly number[]) => {
    for (const id of ids) await times.browse([id] as never).write({ stop: now });
  };
  const begin = async (kind: 'work' | 'pause', reason: number | null) => {
    await times.create([
      {
        workorder: w.id,
        workcenter: w.workcenter.id,
        company: w.company.id,
        employee: employee.id,
        kind,
        reason,
        start: now,
      } as never,
    ]);
  };
  switch (action) {
    case 'start':
    case 'resume': {
      if (mine?.kind === 'work') break; // working already: a second tap changes nothing
      // One place at a time: working elsewhere is left first.
      const [elsewhere] = await times
        .search({
          where: {
            employee: employee.id as never,
            stop: { isNull: true },
            workorder: { ne: w.id } as never,
          },
          limit: 1,
        })
        .then((r) => r.load({ workorder: true }));
      if (elsewhere !== undefined)
        throw new HttpProblem(
          409,
          'elsewhere',
          'Working elsewhere',
          `${employee.name} is on ${elsewhere.workorder.name}: leave it there first.`,
        );
      if (w.state === 'ready') await su.model('production.workorder').browse([w.id]).start();
      if (mine !== undefined) await close([mine.id as number]);
      await begin('work', null);
      break;
    }
    case 'pause': {
      if (mine?.kind !== 'work')
        throw new HttpProblem(
          409,
          'not-working',
          'Not working',
          `${employee.name} is not working on ${w.name}.`,
        );
      const [reason] =
        input.reason === undefined
          ? []
          : await su
              .model('production.pause.reason')
              .search({ where: { id: input.reason as never }, limit: 1 });
      if (reason === undefined)
        throw new HttpProblem(422, 'reason', 'Why?', 'Choose why the work stops.');
      await close([mine.id as number]);
      await begin('pause', reason.id as number);
      break;
    }
    case 'leave': {
      if (mine === undefined)
        throw new HttpProblem(
          409,
          'not-here',
          'Not on it',
          `${employee.name} is not on ${w.name}.`,
        );
      await close([mine.id as number]);
      break;
    }
    case 'finish': {
      if (w.state !== 'progress')
        throw new HttpProblem(409, 'not-started', 'Not started', `${w.name} has not been started.`);
      const produced = (input.produced ?? '').trim();
      const scrapped = (input.scrapped ?? '').trim() || '0';
      if ((produced !== '' && !QUANTITY.test(produced)) || !QUANTITY.test(scrapped))
        throw new HttpProblem(422, 'quantity', 'Quantities', 'Quantities are numbers, 0 or more.');
      const spoilt: Decimal = orm.toDecimal(scrapped);
      const why = (input.scrapReason ?? '').trim();
      if (spoilt.gt(0) && why === '')
        throw new HttpProblem(422, 'scrap-reason', 'Why scrapped?', 'Say why units were scrapped.');
      await close(open.map((t) => t.id as number));
      await su.model('production.workorder').browse([w.id]).finish();
      await su.flush();
      const [done] = await su.model('production.workorder').browse([w.id]).load(['workedMinutes']);
      await su
        .model('production.workorder')
        .browse([w.id])
        .write({
          // The operators' working time, not the clock between start and finish.
          actualMinutes: (done?.workedMinutes ?? zero).toDecimalPlaces(2),
          producedQty: produced === '' ? null : orm.toDecimal(produced),
          scrappedQty: spoilt,
          scrapReason: why === '' ? null : why,
        } as never);
      break;
    }
  }
  await su.flush();
  const [after] = await su
    .model('production.workorder')
    .browse([w.id])
    .load({ times: { employee: true, reason: true } });
  return {
    state: after?.state ?? w.state,
    operators: [...(after?.times ?? [])]
      .filter((t) => t.stop === null)
      .map((t) => ({
        id: t.employee.id as number,
        name: t.employee.name,
        kind: t.kind as 'work' | 'pause',
        reason: t.reason?.name ?? null,
      })),
  };
}

export { minutesBetween };
