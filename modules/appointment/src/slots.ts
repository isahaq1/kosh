/**
 * The arithmetic of appointment slots (RFC 0041 item 7, part 2), with nothing but numbers: the starts a host can
 * offer are inside their working hours — Working time's schedule, holidays and days off out —, every `step`
 * minutes, far enough from now, and clear of what they already have by the buffer on both sides.
 */
import { addDays, dateIn, hoursOn, instantOf, type Schedule } from '@kosh/worktime';

/** Something that takes time already: from and to, as instants. */
export type Busy = readonly [from: number, to: number];

export interface SlotRules {
  /** Minutes an appointment lasts. */
  readonly duration: number;
  /** Minutes between two offered starts. */
  readonly step: number;
  /** Minutes kept free before and after an appointment. */
  readonly buffer: number;
}

const MINUTE = 60_000;

/** Whether `[start, end]` widened by the buffer touches anything busy. */
export function isFree(start: number, end: number, busy: readonly Busy[], buffer: number): boolean {
  const from = start - buffer * MINUTE;
  const to = end + buffer * MINUTE;
  return !busy.some(([a, b]) => a < to && b > from);
}

/**
 * The starts — instants — a schedule offers between `earliest` and `latest`, clear of `busy`, in order. An
 * appointment fits whole inside one working window: none runs over a break or the end of the day.
 */
export function freeStarts(
  schedule: Schedule,
  busy: readonly Busy[],
  rules: SlotRules,
  earliest: number,
  latest: number,
): number[] {
  const out: number[] = [];
  if (rules.duration <= 0 || rules.step <= 0 || latest <= earliest) return out;
  const last = dateIn(new Date(latest), schedule.tz);
  for (let date = dateIn(new Date(earliest), schedule.tz); date <= last; date = addDays(date, 1))
    for (const [open, close] of [...hoursOn(schedule, date)].sort((x, y) => x[0] - y[0]))
      for (let at = open; at + rules.duration <= close; at += rules.step) {
        const start = instantOf(date, at, schedule.tz);
        const end = start + rules.duration * MINUTE;
        if (start < earliest || start > latest) continue;
        if (isFree(start, end, busy, rules.buffer)) out.push(start);
      }
  return out;
}

/**
 * Who takes an appointment among the hosts free for it: the one with the fewest bookings that week, then the
 * lowest id — so that the same question always has the same answer. Null when nobody is free.
 */
export function chooseHost(
  free: readonly number[],
  bookedThisWeek: ReadonlyMap<number, number>,
): number | null {
  return (
    [...free].sort(
      (a, b) => (bookedThisWeek.get(a) ?? 0) - (bookedThisWeek.get(b) ?? 0) || a - b,
    )[0] ?? null
  );
}

/** The Monday-to-Sunday week an instant falls in, in UTC: `[from, to)`. */
export function weekOf(at: number): readonly [number, number] {
  const day = new Date(at);
  const monday = Date.UTC(
    day.getUTCFullYear(),
    day.getUTCMonth(),
    day.getUTCDate() - ((day.getUTCDay() + 6) % 7),
  );
  return [monday, monday + 7 * 24 * 60 * MINUTE];
}
