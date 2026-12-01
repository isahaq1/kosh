/** Pay periods by a group's calendar (RFC 0039): months, halves of months, Monday-to-Sunday weeks; the pay day. */
import { expect, test } from 'vitest';
import { paymentDateOf, periodOf } from '../src/periods.js';

test('a month, its halves and a week, leap years and month ends included', () => {
  expect(periodOf('monthly', '2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  expect(periodOf('semimonthly', '2028-02-15')).toEqual({ from: '2028-02-01', to: '2028-02-15' });
  expect(periodOf('semimonthly', '2028-02-16')).toEqual({ from: '2028-02-16', to: '2028-02-29' });
  expect(periodOf('semimonthly', '2026-12-31')).toEqual({ from: '2026-12-16', to: '2026-12-31' });
  // 2028-05-10 is a Wednesday; a Sunday ends its week; a week may cross into the next month or year.
  expect(periodOf('weekly', '2028-05-10')).toEqual({ from: '2028-05-08', to: '2028-05-14' });
  expect(periodOf('weekly', '2028-05-14')).toEqual({ from: '2028-05-08', to: '2028-05-14' });
  expect(periodOf('weekly', '2026-12-31')).toEqual({ from: '2026-12-28', to: '2027-01-03' });
});

test('paid a number of days after the period ends, never before it', () => {
  expect(paymentDateOf('2028-05-31', 0)).toBe('2028-05-31');
  expect(paymentDateOf('2028-05-14', 3)).toBe('2028-05-17');
  expect(paymentDateOf('2028-12-31', 7)).toBe('2029-01-07');
  expect(paymentDateOf('2028-05-31', -2)).toBe('2028-05-31');
});
