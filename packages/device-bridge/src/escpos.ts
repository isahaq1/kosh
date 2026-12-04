/**
 * ESC/POS, the command language of receipt printers (RFC 0041 item 10, part 3): a receipt is text lines, then the
 * paper fed and cut; the cash drawer opens by a pulse on the printer's drawer port. Only the commands every ESC/POS
 * printer has: initialise, bold, centre, feed, cut, the drawer kick. Text is sent as ASCII with what it cannot
 * hold replaced — printing Bangla needs the printer's own code page or a picture of the text, a step of its own.
 */

const ESC = 0x1b;
const GS = 0x1d;

/** One line of a receipt: its text, centred and bold when asked. */
export interface ReceiptLine {
  readonly text: string;
  readonly bold?: boolean;
  readonly center?: boolean;
}

export interface Receipt {
  readonly lines: readonly ReceiptLine[];
  /** Cut the paper after the receipt (default: yes). */
  readonly cut?: boolean;
  /** Open the cash drawer with it (a cash sale). */
  readonly kick?: boolean;
}

/** Text as the printer's single bytes: printable ASCII kept, anything else a `?`. */
export function asciiOf(text: string): number[] {
  const out: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 63;
    out.push(code >= 0x20 && code <= 0x7e ? code : 63);
  }
  return out;
}

/** The pulse on drawer pin 2 that opens a cash drawer: ESC p 0 t1 t2. */
export const DRAWER_KICK: readonly number[] = [ESC, 0x70, 0x00, 0x19, 0xfa];

/** A receipt as the bytes an ESC/POS printer takes. */
export function encodeReceipt(receipt: Receipt): Uint8Array {
  const bytes: number[] = [ESC, 0x40]; // initialise
  for (const line of receipt.lines) {
    bytes.push(ESC, 0x61, line.center === true ? 1 : 0); // align
    bytes.push(ESC, 0x45, line.bold === true ? 1 : 0); // bold
    bytes.push(...asciiOf(line.text), 0x0a);
  }
  bytes.push(ESC, 0x61, 0, ESC, 0x45, 0); // back to plain
  if (receipt.cut !== false) bytes.push(ESC, 0x64, 4, GS, 0x56, 0x42, 0); // feed four lines, cut
  if (receipt.kick === true) bytes.push(...DRAWER_KICK);
  return Uint8Array.from(bytes);
}
