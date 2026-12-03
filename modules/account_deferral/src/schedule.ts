/**
 * The arithmetic of a deferral (RFC 0041 item 8, part 1), with nothing but dates and decimals: an amount for a
 * period is shared between the calendar months it covers **by days** — a part month takes its share —, each share
 * rounded to the cent and the **last month taking what is left**, so that the months add up to the amount exactly.
 */
import { type Decimal, orm } from '@kosh/server/orm';

const DAY = 86_400_000;
const utc = (day: string): number => Date.parse(`${day}T00:00:00Z`);
const iso = (at: number): string => new Date(at).toISOString().slice(0, 10);

/** The last day of the month a day is in. */
export function monthEnd(day: string): string {
  const d = new Date(utc(day));
  return iso(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
}

/** One month's share: dated the month's last day — the period's last day for its last month. */
export interface Share {
  readonly date: string;
  readonly days: number;
  readonly amount: Decimal;
}

/**
 * The shares of `amount` over the period from `from` to `to`, both included. Empty when the period is not one
 * (`to` before `from`). A negative amount is shared the same way, negative.
 */
export function monthlyShares(amount: Decimal, from: string, to: string): Share[] {
  const start = utc(from);
  const end = utc(to);
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return [];
  const total = Math.round((end - start) / DAY) + 1;
  const months: { date: string; days: number }[] = [];
  for (let at = start; at <= end; ) {
    const last = Math.min(utc(monthEnd(iso(at))), end);
    months.push({ date: iso(last), days: Math.round((last - at) / DAY) + 1 });
    at = last + DAY;
  }
  let left = amount;
  return months.map((m, i) => {
    const share =
      i === months.length - 1 ? left : amount.times(m.days).div(total).toDecimalPlaces(2);
    left = left.minus(share);
    return { date: m.date, days: m.days, amount: share };
  });
}

/** Zero, as a decimal. */
export const ZERO: Decimal = orm.toDecimal(0);
