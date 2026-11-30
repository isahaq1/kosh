/**
 * Weight and price barcodes (RFC 0040 §2): the labels a supermarket's scale prints for loose goods. An EAN-13 whose
 * first two digits are the shop's prefix (20–29: numbers GS1 keeps for use inside a shop, never a product's own
 * barcode) carries the item's code, then the weight in grams or the price in poisha, then the check digit:
 *
 *   21 00012 00742 c   → item 00012 (product P00012), 0.742 kg
 *   22 00012 08904 c   → item 00012, ৳89.04
 *
 * Shared by the register (in the browser) and the tests; no dependency.
 */

/** How a shop's scale writes its labels. */
export interface ScaleLayout {
  /** The prefix of weight labels (two digits), or '' when the shop has none. */
  readonly weightPrefix: string;
  /** The prefix of price labels (two digits), or ''. */
  readonly pricePrefix: string;
  /** How many digits the item's code has after the prefix (4 to 6); the value takes the rest. */
  readonly itemDigits: number;
}

/** What a scale label says. */
export interface ScaleReading {
  readonly kind: 'weight' | 'price';
  /** The item's code as printed (its digits). */
  readonly item: string;
  /** Kilograms for a weight label, the currency for a price label. */
  readonly value: number;
}

/** The check digit an EAN-13 (or EAN-8) of these first digits must end with. */
export function eanCheckDigit(digits: string): number {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const n = Number(digits[digits.length - 1 - i]);
    sum += i % 2 === 0 ? n * 3 : n;
  }
  return (10 - (sum % 10)) % 10;
}

/** Whether `code` is an EAN-13 with a right check digit. */
export function eanValid(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  return eanCheckDigit(code.slice(0, 12)) === Number(code[12]);
}

/** What a scale label says, or null when `code` is not one of this shop's labels. */
export function readScaleBarcode(code: string, layout: ScaleLayout): ScaleReading | null {
  const clean = code.trim();
  if (!eanValid(clean)) return null;
  const prefix = clean.slice(0, 2);
  const kind =
    layout.weightPrefix !== '' && prefix === layout.weightPrefix
      ? 'weight'
      : layout.pricePrefix !== '' && prefix === layout.pricePrefix
        ? 'price'
        : null;
  if (kind === null) return null;
  const digits = Math.min(6, Math.max(4, Math.trunc(layout.itemDigits)));
  const item = clean.slice(2, 2 + digits);
  const raw = Number(clean.slice(2 + digits, 12));
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return { kind, item, value: kind === 'weight' ? raw / 1000 : raw / 100 };
}

/** Whether a product's code (P00012) is the item a label names (00012): their numbers are the same. */
export function codeMatches(productCode: string | null, item: string): boolean {
  if (productCode === null) return false;
  const digits = productCode.replace(/\D/g, '');
  return digits !== '' && Number(digits) === Number(item);
}

/** A label for `item` and `value` (kg or currency), with its check digit: for tests and for printing one. */
export function scaleBarcode(
  kind: 'weight' | 'price',
  item: string,
  value: number,
  layout: ScaleLayout,
): string {
  const digits = Math.min(6, Math.max(4, Math.trunc(layout.itemDigits)));
  const prefix = kind === 'weight' ? layout.weightPrefix : layout.pricePrefix;
  const amount = Math.round(kind === 'weight' ? value * 1000 : value * 100);
  const first = `${prefix}${item.padStart(digits, '0').slice(-digits)}${String(amount).padStart(10 - digits, '0')}`;
  return `${first}${eanCheckDigit(first)}`;
}
