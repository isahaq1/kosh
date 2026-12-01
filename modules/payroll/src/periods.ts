/**
 * Pay periods (RFC 0039 §5b, pay groups): each group is paid monthly, twice a month (the 1st to the 15th, the 16th
 * to the month's end) or weekly (Monday to Sunday), a number of days after its period ends. Dates are calendar
 * days (`YYYY-MM-DD`), worked out without time zones.
 */
export const FREQUENCIES = {
  monthly: 'Monthly',
  semimonthly: 'Twice a month',
  weekly: 'Weekly',
} as const;
export type Frequency = keyof typeof FREQUENCIES;

const day = (d: Date): string => d.toISOString().slice(0, 10);
const parse = (iso: string): Date => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
};

/** The period of `frequency` that `date` falls in. */
export function periodOf(frequency: Frequency, date: string): { from: string; to: string } {
  const d = parse(date);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const monthEnd = day(new Date(Date.UTC(y, m + 1, 0)));
  if (frequency === 'weekly') {
    const monday = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 86_400_000);
    return { from: day(monday), to: day(new Date(monday.getTime() + 6 * 86_400_000)) };
  }
  if (frequency === 'semimonthly')
    return d.getUTCDate() <= 15
      ? { from: day(new Date(Date.UTC(y, m, 1))), to: day(new Date(Date.UTC(y, m, 15))) }
      : { from: day(new Date(Date.UTC(y, m, 16))), to: monthEnd };
  return { from: day(new Date(Date.UTC(y, m, 1))), to: monthEnd };
}

/** The day a period ending on `to` is paid: `delay` days after. */
export function paymentDateOf(to: string, delay: number): string {
  return day(new Date(parse(to).getTime() + Math.max(0, delay) * 86_400_000));
}
