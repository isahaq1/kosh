/**
 * The Scanner's own queue (RFC 0041 item 4): scans wait on the device — in `localStorage`, so a closed tab or a
 * dead battery loses none — and are sent in the order they were made. The server counts each once by its device
 * reference, so sending one again after a lost answer is harmless.
 */

/** A scan as the server takes it. */
export interface QueuedScan {
  readonly clientId: string;
  /** The transfer it is for; or the batch, where the server finds the transfer. */
  readonly picking?: number;
  readonly batch?: number;
  readonly barcode: string;
  readonly quantity: string;
  readonly at: string;
  /** On a receipt of a tracked product: the lot or serial number that came in. */
  readonly lot?: string;
  /** *Pack*: what was scanned and is not packed yet goes into a new package. */
  readonly pack?: true;
}

const KEY = 'kosh.scanner.queue';

/** The scans waiting on this device, the oldest first (empty where storage is closed). */
export function readQueue(): QueuedScan[] {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    return Array.isArray(kept) ? (kept as QueuedScan[]) : [];
  } catch {
    return [];
  }
}

/** Keeps `scans` as the queue; false when the device could not keep them. */
export function writeQueue(scans: readonly QueuedScan[]): boolean {
  try {
    if (scans.length === 0) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(scans));
    return true;
  } catch {
    return false;
  }
}

/** `3*8901234` is three of `8901234` (as at the Counter); otherwise one. */
export function parseScan(typed: string): { barcode: string; quantity: string } | null {
  const text = typed.trim();
  if (text === '') return null;
  const times = /^(\d{1,6}(?:\.\d{1,4})?)\*(.+)$/.exec(text);
  if (times === null) return { barcode: text, quantity: '1' };
  const barcode = (times[2] ?? '').trim();
  if (barcode === '' || Number(times[1]) <= 0) return null;
  return { barcode, quantity: times[1] ?? '1' };
}
