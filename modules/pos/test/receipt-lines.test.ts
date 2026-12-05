/**
 * The receipt on the till's roll (RFC 0041 item 10, part 3b): laid out to the roll's width — names cut, amounts on
 * the right, the footer wrapped and centred, the change only when there is some.
 */
import { expect, test } from 'vitest';
import { receiptLines } from '../src/receipt-lines.js';

const sale = {
  shop: 'Gulshan Superstore',
  name: 'R/0042',
  date: '5 Dec 2026, 10:15',
  refund: false,
  lines: [
    {
      name: 'Miniket rice, premium quality, 25 kg sack, new crop',
      quantity: '1',
      priceUnit: '1950.00',
      subtotal: '1950.00',
    },
    { name: 'Tomatoes', quantity: '0.750', priceUnit: '80.00', subtotal: '60.00' },
  ],
  total: '2010.00',
  tax: '0.00',
  payments: [{ method: 'Cash', amount: '2100.00' }],
  change: '90.00',
  footer: 'Thank you — exchanges within 7 days with this receipt.',
};

test('a sale on a 42-character roll', () => {
  const lines = receiptLines(sale);
  const texts = lines.map((l) => l.text);
  expect(texts.every((t) => t.length <= 42)).toBe(true);
  expect(lines[0]).toEqual({ text: 'Gulshan Superstore', bold: true, center: true });
  expect(texts).toContain('Receipt R/0042');
  expect(texts).toContain('Miniket rice, premium quality, 25 kg sack~');
  expect(texts).toContain(`  0.750 x 80.00${' '.repeat(42 - 15 - 5)}60.00`);
  expect(lines.find((l) => l.text.startsWith('TOTAL'))).toEqual({
    text: `TOTAL${' '.repeat(42 - 5 - 7)}2010.00`,
    bold: true,
  });
  expect(texts.some((t) => t.startsWith('Change') && t.endsWith(' 90.00'))).toBe(true);
  expect(lines.slice(-2).every((l) => l.center === true)).toBe(true);
  expect(texts.at(-2)).toBe('Thank you — exchanges within 7 days with');
});

test('a refund with no change on a 32-character roll', () => {
  const texts = receiptLines({ ...sale, refund: true, change: '0.00', footer: null }, 32).map(
    (l) => l.text,
  );
  expect(texts).toContain('Refund R/0042');
  expect(texts.every((t) => t.length <= 32)).toBe(true);
  expect(texts.some((t) => t.startsWith('Change'))).toBe(false);
  expect(texts.at(-1)).toMatch(/^Cash +2100\.00$/);
});
