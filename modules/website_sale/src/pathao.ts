/**
 * Pathao (RFC 0041 item 11, part 2): the courier adapter for Pathao Courier's merchant API ("Aladdin",
 * `api-hermes.pathao.com`, sandbox `courier-api-sandbox.pathao.com`), from Codeboxr's package and community SDKs —
 * **to verify on Pathao's sandbox** before it is called certified.
 *
 * - Signed in with the password grant (`issue-token`) from the environment only (`KOSH_PATHAO_CLIENT_ID`,
 *   `…_CLIENT_SECRET`, `…_USERNAME`, `…_PASSWORD`) for the store `KOSH_PATHAO_STORE_ID`; the token kept in memory
 *   and asked for again when it lapses or is refused.
 * - Parcels go to a **city and zone** of Pathao's: loaded into the company's courier areas (`city/zone` ids) and
 *   chosen on the shipment.
 * - Our reference is the merchant order id; Pathao cannot be asked by it, so a booking whose answer was lost is
 *   said in words — look in Pathao's panel before booking again — never booked blindly a second time.
 * - Its status is read by consignment id and said in the Shop's words; cancelled through its API while not picked.
 */
import type {
  Booked,
  CourierAdapter,
  CourierArea,
  Parcel,
  ParcelStatus,
  Tracking,
} from './couriers.js';

export const PATHAO_URL = 'https://api-hermes.pathao.com';
export const PATHAO_SANDBOX_URL = 'https://courier-api-sandbox.pathao.com';

export interface PathaoOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly username: string;
  readonly password: string;
  readonly storeId: string;
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** Pathao's status (its slug or its words) in the Shop's words. */
export function pathaoStatus(raw: string): ParcelStatus {
  const s = raw.toLowerCase().replace(/[\s-]+/g, '_');
  if (s.includes('return')) return 'returned';
  if (s.includes('cancel')) return 'cancelled';
  if (s.includes('deliver') && !s.includes('fail') && !s.includes('pending')) return 'delivered';
  if (s === 'picked' || s.includes('pickup_success') || s === 'picked_up') return 'picked';
  if (
    s.includes('transit') ||
    s.includes('hub') ||
    s.includes('sort') ||
    s.includes('assigned') ||
    s.includes('fail') ||
    s.includes('hold')
  )
    return 'in_transit';
  return 'booked';
}

const LOST = 'Pathao did not answer.';

export function pathaoCourier(options: PathaoOptions): CourierAdapter {
  const base = (options.baseUrl ?? PATHAO_URL).replace(/\/+$/, '');
  const fetchOf = options.fetch ?? fetch;
  let token: { value: string; until: number } | null = null;

  const raw = async (
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    bearer: string | null,
  ): Promise<{ status: number; json: Record<string, unknown> }> => {
    let response: Response;
    try {
      response = await fetchOf(`${base}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      });
    } catch {
      throw new Error(LOST);
    }
    const json = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: response.status, json };
  };
  const signIn = async (): Promise<string> => {
    if (token !== null && token.until > Date.now()) return token.value;
    const r = await raw(
      'POST',
      '/aladdin/api/v1/issue-token',
      {
        client_id: options.clientId,
        client_secret: options.clientSecret,
        username: options.username,
        password: options.password,
        grant_type: 'password',
      },
      null,
    );
    const value = r.json['access_token'];
    if (r.status >= 400 || typeof value !== 'string')
      throw new Error(
        'Pathao refused the sign-in: check its client id, secret, username and password.',
      );
    const seconds = typeof r.json['expires_in'] === 'number' ? r.json['expires_in'] : 3600;
    // Asked again a minute before it lapses.
    token = { value, until: Date.now() + Math.max(60, seconds - 60) * 1000 };
    return value;
  };
  const call = async (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<Record<string, unknown>> => {
    let r = await raw(method, path, body, await signIn());
    if (r.status === 401) {
      token = null; // refused: a new token once
      r = await raw(method, path, body, await signIn());
    }
    if (r.status >= 400) {
      const parts: string[] = [];
      if (typeof r.json['message'] === 'string') parts.push(r.json['message']);
      const errors = r.json['errors'];
      if (errors !== null && typeof errors === 'object')
        for (const [field, value] of Object.entries(errors as Record<string, unknown>))
          for (const m of Array.isArray(value) ? value : [value])
            if (typeof m === 'string') parts.push(`${field}: ${m}`);
      throw new Error(parts.join('; ') || `Pathao refused the request (${r.status}).`);
    }
    return r.json;
  };
  const dataOf = (json: Record<string, unknown>) => (json['data'] ?? {}) as Record<string, unknown>;
  const listOf = (json: Record<string, unknown>): Record<string, unknown>[] => {
    const data = json['data'];
    const items = Array.isArray(data) ? data : (data as { data?: unknown } | undefined)?.data;
    return Array.isArray(items) ? (items as Record<string, unknown>[]) : [];
  };
  return {
    code: 'pathao',
    needsArea: true,
    configured: () =>
      [
        options.clientId,
        options.clientSecret,
        options.username,
        options.password,
        options.storeId,
      ].every((v) => v !== ''),
    areas: async (): Promise<CourierArea[]> => {
      const out: CourierArea[] = [];
      for (const city of listOf(await call('GET', '/aladdin/api/v1/countries/1/city-list'))) {
        const cityId = String(city['city_id'] ?? '');
        const cityName = String(city['city_name'] ?? '');
        if (cityId === '') continue;
        for (const zone of listOf(
          await call('GET', `/aladdin/api/v1/cities/${cityId}/zone-list`),
        )) {
          const zoneId = String(zone['zone_id'] ?? '');
          if (zoneId === '') continue;
          out.push({
            code: `${cityId}/${zoneId}`,
            name: `${cityName} › ${String(zone['zone_name'] ?? zoneId)}`,
            city: cityName,
          });
        }
      }
      return out;
    },
    book: async (parcel: Parcel): Promise<Booked> => {
      const [city, zone] = (parcel.area?.code ?? '').split('/');
      if (city === undefined || zone === undefined || city === '' || zone === '')
        throw new Error('Choose Pathao’s city and zone for this parcel first.');
      let json: Record<string, unknown>;
      try {
        json = await call('POST', '/aladdin/api/v1/orders', {
          store_id: Number(options.storeId),
          merchant_order_id: parcel.reference,
          recipient_name: parcel.recipient.name.slice(0, 100),
          recipient_phone: parcel.recipient.phone.replace(/[^\d+]/g, ''),
          recipient_address: `${parcel.recipient.address}, ${parcel.recipient.city}`.slice(0, 220),
          recipient_city: Number(city),
          recipient_zone: Number(zone),
          delivery_type: 48,
          item_type: 2,
          item_quantity: 1,
          // Pathao's lightest parcel is half a kilogram.
          item_weight: String(Math.max(0.5, Number(parcel.weightKg))),
          amount_to_collect: parcel.cod,
          special_instruction: parcel.note.slice(0, 255),
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message === LOST)
          throw new Error(
            `Pathao did not answer, and it cannot be asked whether ${parcel.reference} was booked: look for it in Pathao’s panel before booking again.`,
          );
        throw error;
      }
      const id = dataOf(json)['consignment_id'];
      if (typeof id !== 'string' && typeof id !== 'number')
        throw new Error('Pathao booked nothing it named.');
      return { trackingRef: String(id) };
    },
    track: async (ref: string): Promise<Tracking> => {
      const data = dataOf(await call('GET', `/aladdin/api/v1/orders/${encodeURIComponent(ref)}`));
      const word = String(data['order_status_slug'] ?? data['order_status'] ?? '');
      if (word === '') throw new Error('Pathao did not say where the parcel is.');
      const status = pathaoStatus(word);
      return {
        status,
        events: [{ at: new Date().toISOString(), status, note: `Pathao: ${word}` }],
        latestOnly: true,
        codCollected: status === 'delivered',
      };
    },
    cancel: async (ref: string) => {
      await call('POST', `/aladdin/api/v1/orders/${encodeURIComponent(ref)}/cancel`, {});
    },
  };
}

/** Pathao from the environment, when its credentials and store are set (`KOSH_PATHAO_SANDBOX=1`: the sandbox). */
export function pathaoFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
): CourierAdapter | null {
  const value = (k: string) => env[`KOSH_PATHAO_${k}`] ?? '';
  const options = {
    clientId: value('CLIENT_ID'),
    clientSecret: value('CLIENT_SECRET'),
    username: value('USERNAME'),
    password: value('PASSWORD'),
    storeId: value('STORE_ID'),
    baseUrl: value('SANDBOX') === '1' ? PATHAO_SANDBOX_URL : PATHAO_URL,
  };
  const adapter = pathaoCourier(options);
  return adapter.configured() ? adapter : null;
}
