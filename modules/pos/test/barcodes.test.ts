/**
 * Weight and price barcodes (RFC 0040 §2): real EAN-13 check digits; a shop's weight and price labels read as the
 * item and its weight or price; anything else — a product's own barcode, a wrong check digit, another prefix — is
 * not a scale label.
 */
import { expect, test } from 'vitest';
import {
  codeMatches,
  eanCheckDigit,
  eanValid,
  readScaleBarcode,
  scaleBarcode,
} from '../src/barcodes.js';

const SHOP = { weightPrefix: '21', pricePrefix: '22', itemDigits: 5 };

test('EAN-13 check digits, as printed on real products', () => {
  expect(eanValid('4006381333931')).toBe(true);
  expect(eanValid('5901234123457')).toBe(true);
  expect(eanValid('4006381333932')).toBe(false); // one digit off
  expect(eanValid('400638133393')).toBe(false); // twelve digits
  expect(eanCheckDigit('400638133393')).toBe(1);
});

test('a weight label: the item and its kilograms; a price label: the item and its price', () => {
  const weight = scaleBarcode('weight', '00012', 0.742, SHOP);
  expect(weight.slice(0, 12)).toBe('210001200742');
  expect(readScaleBarcode(weight, SHOP)).toEqual({ kind: 'weight', item: '00012', value: 0.742 });
  const price = scaleBarcode('price', '12', 89.04, SHOP);
  expect(price.slice(0, 12)).toBe('220001208904');
  expect(readScaleBarcode(price, SHOP)).toEqual({ kind: 'price', item: '00012', value: 89.04 });
  // Four digits for the item leave six for the weight (up to 999.999 kg).
  const four = { ...SHOP, itemDigits: 4 };
  expect(readScaleBarcode(scaleBarcode('weight', '0345', 12.5, four), four)).toEqual({
    kind: 'weight',
    item: '0345',
    value: 12.5,
  });
});

test('not a scale label: a product barcode, another prefix, a wrong check digit, a shop without one', () => {
  expect(readScaleBarcode('4006381333931', SHOP)).toBeNull();
  const weight = scaleBarcode('weight', '00012', 0.742, SHOP);
  const wrong = `${weight.slice(0, 12)}${(Number(weight[12]) + 1) % 10}`;
  expect(readScaleBarcode(wrong, SHOP)).toBeNull();
  expect(readScaleBarcode(weight, { ...SHOP, weightPrefix: '' })).toBeNull();
  expect(readScaleBarcode(weight, { ...SHOP, weightPrefix: '23' })).toBeNull();
  // Nothing weighed.
  expect(readScaleBarcode(scaleBarcode('weight', '00012', 0, SHOP), SHOP)).toBeNull();
});

test('the label names a product by the number of its code', () => {
  expect(codeMatches('P00012', '00012')).toBe(true);
  expect(codeMatches('P00012', '12')).toBe(true);
  expect(codeMatches('P00013', '00012')).toBe(false);
  expect(codeMatches(null, '00012')).toBe(false);
  expect(codeMatches('PX', '00000')).toBe(false);
});
