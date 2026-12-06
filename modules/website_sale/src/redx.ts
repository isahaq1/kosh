/**
 * RedX (RFC 0041 item 11, part 2): the courier adapter for RedX's open API (`openapi.redx.com.bd/v1.0.0-beta`,
 * sandbox `sandbox.redx.com.bd`), from Codeboxr's package and the community OpenAPI file — **to verify on RedX's
 * sandbox** before it is called certified.
 *
 * - Signed in by `API-ACCESS-TOKEN: Bearer <token>` from the environment only (`KOSH_REDX_TOKEN`).
 * - Parcels go to a RedX **area** (its id and name): loaded into the company's courier areas and chosen on the
 *   shipment.
 * - Our reference is the merchant invoice id; RedX cannot be asked by it, so a booking whose answer was lost is said
 *   in words — look in RedX's panel before booking again.
 * - Its status is read by tracking id and said in the Shop's words; cancelled by a status change.
 */
import type {
  Booked,
  CourierAdapter,
  CourierArea,
  Parcel,
  ParcelStatus,
  Tracking,
} from './couriers.js';

export const REDX_URL = 'https://openapi.redx.com.bd/v1.0.0-beta';
export const REDX_SANDBOX_URL = 'https://sandbox.redx.com.bd/v1.0.0-beta';

export interface RedxOptions {
  readonly token: string;
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** RedX's status in the Shop's words. */
export function redxStatus(raw: string): ParcelStatus {
  const s = raw.toLowerCase();
  if (s === 'delivered') return 'delivered';
  if (s === 'returned' || s === 'agent-returning') return 'returned';
  if (s === 'cancelled') return 'cancelled';
  if (s === 'pickup-pending') return 'booked';
  if (s === 'ready-for-delivery' || s === 'delivery-in-progress' || s.startsWith('agent-'))
    return 'in_transit';
  return 'booked';
}

const LOST = 'RedX did not answer.';

export function redxCourier(options: RedxOptions): CourierAdapter {
  const base = (options.baseUrl ?? REDX_URL).replace(/\/+$/, '');
  const fetchOf = options.fetch ?? fetch;
  const call = async (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> => {
    let response: Response;
    try {
      response = await fetchOf(`${base}${path}`, {
        method,
        headers: {
          'API-ACCESS-TOKEN': `Bearer ${options.token}`,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      });
    } catch {
      throw new Error(LOST);
    }
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (response.status === 401) throw new Error('RedX refused the access token.');
    if (!response.ok) {
      const parts: string[] = [];
      if (typeof json['message'] === 'string') parts.push(json['message']);
      const errors = json['validation_errors'] ?? json['errors'];
      if (errors !== null && typeof errors === 'object')
        for (const [field, value] of Object.entries(errors as Record<string, unknown>))
          for (const m of Array.isArray(value) ? value : [value])
            if (typeof m === 'string') parts.push(`${field}: ${m}`);
      throw new Error(parts.join('; ') || `RedX refused the request (${response.status}).`);
    }
    return json;
  };
  return {
    code: 'redx',
    needsArea: true,
    configured: () => options.token !== '',
    areas: async (): Promise<CourierArea[]> => {
      const json = await call('GET', '/areas');
      const items = Array.isArray(json['areas'])
        ? (json['areas'] as Record<string, unknown>[])
        : [];
      return items
        .filter((a) => a['id'] !== undefined && a['name'] !== undefined)
        .map((a) => ({
          code: String(a['id']),
          name: String(a['name']),
          city: String(a['district_name'] ?? a['division_name'] ?? ''),
        }));
    },
    book: async (parcel: Parcel): Promise<Booked> => {
      if (parcel.area === undefined || !/^\d+$/.test(parcel.area.code))
        throw new Error('Choose RedX’s area for this parcel first.');
      let json: Record<string, unknown>;
      try {
        json = await call('POST', '/parcel', {
          customer_name: parcel.recipient.name,
          customer_phone: parcel.recipient.phone.replace(/[^\d+]/g, ''),
          delivery_area: parcel.area.name,
          delivery_area_id: Number(parcel.area.code),
          customer_address: `${parcel.recipient.address}, ${parcel.recipient.city}`,
          merchant_invoice_id: parcel.reference,
          cash_collection_amount: parcel.cod,
          // RedX weighs in grams.
          parcel_weight: Math.max(1, Math.round(Number(parcel.weightKg) * 1000)),
          // The declared value: what is collected, at least one taka.
          value: Math.max(1, Math.round(Number(parcel.cod))),
          instruction: parcel.note,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message === LOST)
          throw new Error(
            `RedX did not answer, and it cannot be asked whether ${parcel.reference} was booked: look for it in RedX’s panel before booking again.`,
          );
        throw error;
      }
      const id = json['tracking_id'];
      if (typeof id !== 'string' && typeof id !== 'number')
        throw new Error('RedX booked nothing it named.');
      return { trackingRef: String(id) };
    },
    track: async (ref: string): Promise<Tracking> => {
      const json = await call('GET', `/parcel/info/${encodeURIComponent(ref)}`);
      const parcel = (json['parcel'] ?? {}) as Record<string, unknown>;
      const word = String(parcel['status'] ?? '');
      if (word === '') throw new Error('RedX did not say where the parcel is.');
      const status = redxStatus(word);
      return {
        status,
        events: [{ at: new Date().toISOString(), status, note: `RedX: ${word}` }],
        latestOnly: true,
        codCollected: status === 'delivered',
      };
    },
    cancel: async (ref: string) => {
      await call('PATCH', '/parcels', {
        entity_type: 'parcel-tracking-id',
        entity_id: ref,
        update_details: {
          property_name: 'status',
          new_value: 'cancelled',
          reason: 'Cancelled by the seller',
        },
      });
    },
  };
}

/** RedX from the environment, when its token is set (`KOSH_REDX_SANDBOX=1`: the sandbox). */
export function redxFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CourierAdapter | null {
  const token = env['KOSH_REDX_TOKEN'] ?? '';
  if (token === '') return null;
  return redxCourier({
    token,
    baseUrl: env['KOSH_REDX_SANDBOX'] === '1' ? REDX_SANDBOX_URL : REDX_URL,
  });
}
