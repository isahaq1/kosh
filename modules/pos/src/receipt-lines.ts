/**
 * A sale's receipt as lines of text for a receipt roll (RFC 0041 item 10, part 3b): what the register prints through
 * the device bridge on an ESC/POS printer — the shop, the sale's reference and date, each line with its quantity,
 * price and amount, the total and the taxes, each payment, the change and the shop's footer — laid out by the
 * server to the roll's width (42 characters on an 80 mm roll).
 */

/** One line of the roll, as the bridge prints it. */
export interface RollLine {
  readonly text: string;
  readonly bold?: boolean;
  readonly center?: boolean;
}

export interface ReceiptOnRoll {
  readonly shop: string;
  readonly name: string;
  /** When it was sold, already written for the reader. */
  readonly date: string;
  readonly refund: boolean;
  readonly lines: readonly {
    readonly name: string;
    readonly quantity: string;
    readonly priceUnit: string;
    readonly subtotal: string;
  }[];
  readonly total: string;
  readonly tax: string;
  readonly payments: readonly { readonly method: string; readonly amount: string }[];
  readonly change: string;
  readonly footer: string | null;
}

/** Text cut to the width, with an ellipsis-like `~` where it was cut. */
const fit = (text: string, width: number): string =>
  text.length <= width ? text : `${text.slice(0, width - 1)}~`;

/** A label on the left and an amount on the right of one line. */
const both = (left: string, right: string, width: number): string => {
  const room = width - right.length - 1;
  return `${fit(left, Math.max(1, room)).padEnd(room)} ${right}`;
};

/** Words wrapped to the width (a footer). */
function wrap(text: string, width: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter((w) => w !== '')) {
    const next = line === '' ? word : `${line} ${word}`;
    if (next.length <= width) line = next;
    else {
      if (line !== '') out.push(line);
      line = fit(word, width);
    }
  }
  if (line !== '') out.push(line);
  return out;
}

/** The receipt laid out on a roll `width` characters wide (32 to 64). */
export function receiptLines(r: ReceiptOnRoll, width = 42): RollLine[] {
  const w = Math.min(64, Math.max(32, Math.trunc(width)));
  const rule = '-'.repeat(w);
  const out: RollLine[] = [
    { text: fit(r.shop, w), bold: true, center: true },
    { text: fit(r.refund ? `Refund ${r.name}` : `Receipt ${r.name}`, w), center: true },
    { text: fit(r.date, w), center: true },
    { text: rule },
  ];
  for (const l of r.lines) {
    out.push({ text: fit(l.name, w) });
    out.push({ text: both(`  ${l.quantity} x ${l.priceUnit}`, l.subtotal, w) });
  }
  out.push({ text: rule });
  out.push({ text: both('TOTAL', r.total, w), bold: true });
  out.push({ text: both('of which taxes', r.tax, w) });
  for (const p of r.payments) out.push({ text: both(p.method, p.amount, w) });
  if (Number(r.change) !== 0) out.push({ text: both('Change', r.change, w) });
  if (r.footer !== null && r.footer.trim() !== '') {
    out.push({ text: '' });
    for (const line of wrap(r.footer, w)) out.push({ text: line, center: true });
  }
  return out;
}
