/**
 * Steadfast (RFC 0041 item 11, part 1): the courier adapter for Steadfast Courier's merchant API
 * (`portal.packzy.com/api/v1`), from its published Laravel package — **to verify on a merchant account** before it
 * is called certified (the certification kit, RFC 0034 §2.5).
 *
 * - Signed in by the `Api-Key` and `Secret-Key` headers, from the environment only (`KOSH_STEADFAST_API_KEY`,
 *   `KOSH_STEADFAST_SECRET_KEY`); Steadfast has no sandbox.
 * - **Booked once**: our shipment's reference is Steadfast's `invoice`, which it keeps unique. A booking refused as
 *   a duplicate, or one whose answer was lost (a timeout, a 5xx), is looked up by that invoice before anything is
 *   said: found, it is the parcel already booked.
 * - Its status is read by consignment id (or by invoice for a parcel found that way) and said in the Shop's words;
 *   Steadfast keeps no history to read, so each answer is the latest only.
 * - No cancellation through the API: refused in words, with the return request in its merchant panel named.
 */
import type { Booked, CourierAdapter, Parcel, ParcelStatus, Tracking } from './couriers.js';

export const STEADFAST_URL = 'https://portal.packzy.com/api/v1';

export interface SteadfastOptions {
  readonly apiKey: string;
  readonly secretKey: string;
  readonly baseUrl?: string;
  /** Tests: a stand-in for the network. */
  readonly fetch?: typeof fetch;
  /** How long a request may take (ms). */
  readonly timeoutMs?: number;
}

/** A parcel found by our invoice after a lost answer: tracked by the invoice, as no consignment id came back. */
const BY_INVOICE = 'invoice:';

/** Steadfast's `delivery_status` in the Shop's words (and, for the event, Steadfast's own word kept). */
export function steadfastStatus(raw: string): ParcelStatus {
  if (raw === 'delivered' || raw === 'partial_delivered') return 'delivered';
  if (raw === 'cancelled' || raw.includes('_return_')) return 'returned';
  if (
    raw === 'pending' ||
    raw === 'hold' ||
    raw === 'delivered_approval_pending' ||
    raw === 'partial_delivered_approval_pending' ||
    raw === 'cancelled_approval_pending'
  )
    return 'in_transit';
  // in_review, unknown, exceptional, unknown_approval_pending: nothing to move the shipment on.
  return 'booked';
}

/** Characters Steadfast strips silently: taken out here so what is booked is what was sent. */
const clean = (text: string, max: number): string =>
  text
    .replace(/[{};<>$]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

class SteadfastError extends Error {
  readonly status: number;
  readonly duplicate: boolean;
  constructor(message: string, status: number, duplicate = false) {
    super(message);
    this.status = status;
    this.duplicate = duplicate;
  }
}

/** What an error answer says, in a sentence: its message and the fields' messages. */
function problemOf(json: Record<string, unknown>): { message: string; duplicate: boolean } {
  const parts: string[] = [];
  if (typeof json['message'] === 'string') parts.push(json['message']);
  const errors = json['errors'];
  if (errors !== null && typeof errors === 'object')
    for (const [field, value] of Object.entries(errors as Record<string, unknown>))
      for (const m of Array.isArray(value) ? value : [value])
        if (typeof m === 'string') parts.push(`${field}: ${m}`);
  const message = parts.join('; ') || 'Steadfast refused the request.';
  return {
    message,
    duplicate: /invoice/i.test(message) && /(taken|already|exist|duplicate)/i.test(message),
  };
}

export function steadfastCourier(options: SteadfastOptions): CourierAdapter {
  const base = (options.baseUrl ?? STEADFAST_URL).replace(/\/+$/, '');
  const fetchOf = options.fetch ?? fetch;
  const call = async (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> => {
    let response: Response;
    try {
      response = await fetchOf(`${base}${path}`, {
        method,
        headers: {
          'Api-Key': options.apiKey,
          'Secret-Key': options.secretKey,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      });
    } catch {
      throw new SteadfastError('Steadfast did not answer.', 0);
    }
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    // Steadfast answers some refusals with 200 and a status of its own in the body.
    const status = typeof json['status'] === 'number' ? json['status'] : response.status;
    if (!response.ok || status >= 400) {
      if (response.status === 401 || status === 401)
        throw new SteadfastError('Steadfast refused the API keys.', 401);
      if (response.status === 429)
        throw new SteadfastError(
          'Steadfast is refusing this server for a while (too many requests).',
          429,
        );
      const problem = problemOf(json);
      throw new SteadfastError(
        problem.message,
        response.ok ? status : response.status,
        problem.duplicate,
      );
    }
    return json;
  };
  const statusOf = async (ref: string): Promise<string> => {
    const json = ref.startsWith(BY_INVOICE)
      ? await call('GET', `/status_by_invoice/${encodeURIComponent(ref.slice(BY_INVOICE.length))}`)
      : await call('GET', `/status_by_cid/${encodeURIComponent(ref)}`);
    const raw = json['delivery_status'];
    if (typeof raw !== 'string')
      throw new SteadfastError('Steadfast did not say where the parcel is.', 502);
    return raw;
  };
  return {
    code: 'steadfast',
    configured: () => options.apiKey !== '' && options.secretKey !== '',
    book: async (parcel: Parcel): Promise<Booked> => {
      try {
        const json = await call('POST', '/create_order', {
          invoice: clean(parcel.reference, 100),
          recipient_name: clean(parcel.recipient.name, 100),
          recipient_phone: clean(parcel.recipient.phone, 40),
          recipient_address: clean(`${parcel.recipient.address}, ${parcel.recipient.city}`, 490),
          cod_amount: parcel.cod,
          note: clean(parcel.note, 480),
        });
        const consignment = (json['consignment'] ?? {}) as Record<string, unknown>;
        const id = consignment['consignment_id'];
        if (typeof id !== 'number' && typeof id !== 'string')
          throw new SteadfastError('Steadfast booked nothing it named.', 502);
        return { trackingRef: String(id) };
      } catch (error) {
        const e = error instanceof SteadfastError ? error : new SteadfastError(String(error), 0);
        // Refused as a duplicate, or the answer lost: the parcel may be booked already — asked by our invoice.
        if (e.duplicate || e.status === 0 || e.status >= 500) {
          const ref = `${BY_INVOICE}${clean(parcel.reference, 100)}`;
          const found = await statusOf(ref).catch(() => null);
          if (found !== null) return { trackingRef: ref };
          if (e.duplicate)
            throw new Error(`${e.message} (and Steadfast does not find it by the invoice)`);
        }
        throw new Error(e.message);
      }
    },
    track: async (ref: string): Promise<Tracking> => {
      const raw = await statusOf(ref);
      const status = steadfastStatus(raw);
      return {
        status,
        events: [{ at: new Date().toISOString(), status, note: `Steadfast: ${raw}` }],
        latestOnly: true,
        codCollected: raw === 'delivered' || raw === 'partial_delivered',
      };
    },
    cancel: async () => {
      throw new Error(
        'Steadfast takes no cancellations through its API: ask for the parcel back in its merchant panel (a return request).',
      );
    },
  };
}

/** Steadfast from the environment, when both keys are set. */
export function steadfastFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CourierAdapter | null {
  const apiKey = env['KOSH_STEADFAST_API_KEY'] ?? '';
  const secretKey = env['KOSH_STEADFAST_SECRET_KEY'] ?? '';
  if (apiKey === '' || secretKey === '') return null;
  return steadfastCourier({
    apiKey,
    secretKey,
    ...(env['KOSH_STEADFAST_URL'] === undefined ? {} : { baseUrl: env['KOSH_STEADFAST_URL'] }),
  });
}
