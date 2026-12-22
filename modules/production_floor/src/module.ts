/**
 * The data layer of the shop floor (RFC 0043 §4): who worked on each work order and when. A tablet at a work
 * centre is signed in once with the *Shop floor screen* role; each action there names its operator by the badge or
 * the PIN Attendance keeps on the employee, checked by the server and paused after three wrong. Starting a work
 * order opens the operator's time log; others join it with their own; a pause closes the productive log and opens
 * one with its reason; finishing closes every log, records what was produced and scrapped, and sets the minutes
 * the work order took from the productive logs — never from a typed total.
 */

import { attendanceShutro } from '@kosh/attendance';
import { productionShutro } from '@kosh/production';
import { type Decimal, type Module, type ModuleBase, orm } from '@kosh/server/orm';
import { compute, defineModel, defineModule, type Env, extendModel, f } from './.kosh/bindings.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;
const zero = orm.toDecimal(0);

/** Why work stopped: kept by Production managers, chosen on the floor. */
export const ProductionPauseReason = defineModel('production.pause.reason', {
  label: 'Pause reason',
  archivable: true,
  order: ['sequence asc', 'id asc'],
  access: {
    'production.user': ['read'],
    'production_floor.device': ['read'],
    'production.manager': [...ALL, 'export', 'import'],
  },
  fields: {
    name: f.char({ required: true, translate: true, label: 'Reason' }),
    code: f.char({ index: 'unique', label: 'Code' }),
    sequence: f.integer({ default: 10 }),
    productive: f.boolean({
      default: false,
      label: 'Counts as working',
      help: 'On: the time still counts as the operation’s (a changeover planned in it). Off: the work centre stood still.',
    }),
  },
});

/** The reasons a database starts with. */
export const DEFAULT_PAUSE_REASONS = [
  { code: 'material', en: 'Waiting for material', bn: 'উপকরণের অপেক্ষায়' },
  { code: 'machine', en: 'Machine problem', bn: 'যন্ত্রের সমস্যা' },
  { code: 'quality', en: 'Waiting for quality', bn: 'মান যাচাইয়ের অপেক্ষায়' },
  { code: 'break', en: 'Break', bn: 'বিরতি' },
  { code: 'changeover', en: 'Changeover', bn: 'পরিবর্তন' },
] as const;

export async function installPauseReasons(env: Env): Promise<number> {
  let made = 0;
  const model = env.withFlags({ activeTest: false }).model('production.pause.reason');
  for (const [i, r] of DEFAULT_PAUSE_REASONS.entries()) {
    if ((await model.search({ where: { code: r.code } })).ids.length > 0) continue;
    await model.create([
      {
        code: r.code,
        name: { en_US: r.en, bn_BD: r.bn },
        sequence: (i + 1) * 10,
        productive: r.code === 'changeover',
      } as never,
    ]);
    made++;
  }
  return made;
}

export const TIME_KINDS = {
  work: 'Working',
  pause: 'Paused',
} as const;

/** One operator's stretch of time on a work order: working, or paused for a reason. Written by the server. */
export const ProductionWorkorderTime = defineModel('production.workorder.time', {
  label: 'Work order time',
  order: ['start desc', 'id desc'],
  companyScoped: { required: true },
  access: {
    'production.user': ['read'],
    'production.manager': ['read', 'export'],
  },
  fields: {
    workorder: f.many2one('production.workorder', {
      required: true,
      ondelete: 'cascade',
      label: 'Work order',
    }),
    workcenter: f.many2one('production.workcenter', {
      required: true,
      ondelete: 'restrict',
      label: 'Work centre',
    }),
    employee: f.many2one('hr.employee', {
      required: true,
      ondelete: 'restrict',
      label: 'Operator',
    }),
    kind: f.selection(TIME_KINDS, {
      required: true,
      default: 'work',
      label: 'What',
      help: 'Working: the operation’s time. Paused: stopped for the reason given.',
    }),
    reason: f.many2one('production.pause.reason', { ondelete: 'restrict', label: 'Reason' }),
    start: f.datetime({ required: true, label: 'From' }),
    stop: f.datetime({ label: 'To' }),
    minutes: f.decimal({
      scale: 2,
      store: true,
      label: 'Minutes',
      help: 'From its start to its end; empty while it runs.',
      ...compute('production.workorder.time', 'minutes', ['start', 'stop'], (rows) => {
        for (const r of rows)
          r.minutes =
            r.start instanceof Date && r.stop instanceof Date
              ? orm
                  .toDecimal(r.stop.getTime() - r.start.getTime())
                  .div(60_000)
                  .toDecimalPlaces(2)
              : null;
      }),
    }),
  },
  sqlConstraints: {
    ordered: {
      check: orm.sql`stop IS NULL OR stop >= start`,
      message: 'A time log ends after it starts.',
    },
  },
});

export const WorkorderFloor = extendModel('production.workorder', {
  fields: {
    times: f.one2many('production.workorder.time', 'workorder', { label: 'Time logs' }),
    producedQty: f.decimal({
      scale: 4,
      label: 'Produced',
      help: 'Good units reported when the work order was finished on the floor.',
    }),
    scrappedQty: f.decimal({
      scale: 4,
      label: 'Scrapped',
      help: 'Units spoilt in this operation, reported when it was finished on the floor.',
    }),
    scrapReason: f.char({ label: 'Why scrapped' }),
    workedMinutes: f.decimal({
      scale: 2,
      label: 'Minutes worked',
      help: 'The operators’ working time on it, from their time logs (each operator counted).',
      ...compute(
        'production.workorder',
        'workedMinutes',
        ['times.minutes', 'times.kind', 'times.reason.productive'],
        (orders) => {
          for (const w of orders)
            w.workedMinutes = [...w.times]
              .filter((t) => t.kind === 'work' || t.reason?.productive === true)
              .reduce((s, t) => s.plus(t.minutes ?? zero), zero);
        },
      ),
    }),
  },
});

/** A wrong PIN counted per employee: three pause their PIN for 15 minutes, on every server. */
export const ProductionFloorAttempt = defineModel('production.floor.attempt', {
  label: 'Shop floor PIN attempts',
  order: ['id asc'],
  access: { 'production.manager': ['read'] },
  fields: {
    employee: f.many2one('hr.employee', { required: true, ondelete: 'cascade' }),
    failures: f.integer({ required: true, default: 0 }),
    pausedUntil: f.datetime({ label: 'Paused until' }),
  },
  sqlConstraints: {
    one: { unique: ['employee'], message: 'One count per employee.' },
  },
});

/** The minutes between two moments, as the server writes them. */
export const minutesBetween = (from: Date, to: Date): Decimal =>
  orm
    .toDecimal(to.getTime() - from.getTime())
    .div(60_000)
    .toDecimalPlaces(2);

// Named so the module's type stays short enough to emit (TS7056) with every model its dependencies carry.
const DEPENDS: readonly ModuleBase[] = [productionShutro, attendanceShutro];
const MODELS = [ProductionPauseReason, ProductionWorkorderTime, ProductionFloorAttempt] as const;
const EXTENSIONS = [WorkorderFloor] as const;

export const productionFloorShutro: Module<
  typeof MODELS,
  readonly ModuleBase[],
  typeof EXTENSIONS
> = defineModule({
  name: 'production_floor',
  version: '0.1.0',
  depends: DEPENDS,
  groups: [
    orm.defineGroup({
      code: 'production_floor.device',
      label: 'Shop floor screen (a tablet at a work centre)',
      implies: [],
    }),
  ],
  models: MODELS,
  extensions: EXTENSIONS,
});
