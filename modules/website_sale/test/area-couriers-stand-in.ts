/**
 * Stand-ins for Pathao's and RedX's merchant APIs (RFC 0041 item 11, part 2) for tests, shaped like Codeboxr's
 * packages and the community SDKs: Pathao's password grant with expiring tokens, its cities and zones, orders by
 * city and zone; RedX's bearer token, its areas, parcels by area id; statuses set by the test, a lost answer when
 * asked.
 */
interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown> | null;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function read(url: string | URL | Request, init?: RequestInit): Seen {
  const headers = Object.fromEntries(
    Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ]),
  );
  const body =
    typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
  return { method: init?.method ?? 'GET', path: new URL(String(url)).pathname, headers, body };
}

/** A stand-in Pathao: tokens that the test can make lapse, two cities with zones, orders with statuses. */
export function pathaoStandIn(options: { loseNextAnswer?: boolean } = {}) {
  const seen: Seen[] = [];
  const orders = new Map<string, { status: string; body: Record<string, unknown> }>();
  let tokens = 0;
  let valid = new Set<string>();
  let next = 5000;
  let lose = options.loseNextAnswer === true;
  const fetchStub = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = read(url, init);
    seen.push(call);
    const P = '/aladdin/api/v1';
    if (call.path === `${P}/issue-token`) {
      const b = call.body ?? {};
      if (b['client_id'] !== 'id' || b['password'] !== 'pass' || b['grant_type'] !== 'password')
        return json(401, { message: 'Invalid credentials' });
      const token = `t${++tokens}`;
      valid.add(token);
      return json(200, { token_type: 'Bearer', expires_in: 432000, access_token: token });
    }
    if (!valid.has((call.headers['authorization'] ?? '').replace('Bearer ', '')))
      return json(401, { message: 'Unauthenticated.' });
    if (call.path === `${P}/countries/1/city-list`)
      return json(200, {
        code: 200,
        data: {
          data: [
            { city_id: 1, city_name: 'Dhaka' },
            { city_id: 2, city_name: 'Chattogram' },
          ],
        },
      });
    const zones = /^\/aladdin\/api\/v1\/cities\/(\d+)\/zone-list$/.exec(call.path);
    if (zones !== null)
      return json(200, {
        code: 200,
        data: {
          data:
            zones[1] === '1'
              ? [
                  { zone_id: 52, zone_name: 'Dhanmondi' },
                  { zone_id: 53, zone_name: 'Mirpur' },
                  { zone_id: 54, zone_name: 'Mirpur 10' },
                ]
              : [{ zone_id: 90, zone_name: 'Agrabad' }],
        },
      });
    if (call.path === `${P}/orders` && call.method === 'POST') {
      const b = call.body ?? {};
      const errors: Record<string, string[]> = {};
      if (String(b['recipient_phone']).length !== 11)
        errors['recipient_phone'] = ['The recipient phone must be 11 characters.'];
      if (Object.keys(errors).length > 0)
        return json(422, { message: 'Validation failed', errors });
      const id = `DL${++next}`;
      orders.set(id, { status: 'Pending', body: b });
      if (lose) {
        lose = false;
        throw new TypeError('fetch failed');
      }
      return json(200, {
        code: 200,
        message: 'Order Created Successfully',
        data: {
          consignment_id: id,
          merchant_order_id: b['merchant_order_id'],
          order_status: 'Pending',
          delivery_fee: 60,
        },
      });
    }
    const info = /^\/aladdin\/api\/v1\/orders\/([^/]+)$/.exec(call.path);
    if (info !== null) {
      const o = orders.get(decodeURIComponent(info[1] as string));
      if (o === undefined) return json(404, { message: 'Order not found' });
      return json(200, {
        code: 200,
        data: { consignment_id: info[1], order_status: o.status, order_status_slug: o.status },
      });
    }
    const cancel = /^\/aladdin\/api\/v1\/orders\/([^/]+)\/cancel$/.exec(call.path);
    if (cancel !== null) {
      const o = orders.get(decodeURIComponent(cancel[1] as string));
      if (o === undefined || o.status !== 'Pending')
        return json(400, { message: 'The order can no longer be cancelled.' });
      o.status = 'Cancelled';
      return json(200, { code: 200, message: 'Order cancelled' });
    }
    return json(404, { message: 'Not found' });
  }) as typeof fetch;
  return {
    seen,
    fetch: fetchStub,
    orders,
    setStatus: (id: string, status: string) => {
      const o = orders.get(id);
      if (o !== undefined) o.status = status;
    },
    /** Every token issued so far stops working (Pathao's lapse early). */
    expireTokens: () => {
      valid = new Set();
    },
  };
}

/** A stand-in RedX: one token, areas, parcels by area id with statuses. */
export function redxStandIn(options: { loseNextAnswer?: boolean } = {}) {
  const seen: Seen[] = [];
  const parcels = new Map<string, { status: string; body: Record<string, unknown> }>();
  const areas = [
    { id: 1, name: 'Dhanmondi', post_code: 1209, district_name: 'Dhaka', division_name: 'Dhaka' },
    { id: 2, name: 'Mirpur 10', post_code: 1216, district_name: 'Dhaka', division_name: 'Dhaka' },
    {
      id: 7,
      name: 'Agrabad',
      post_code: 4100,
      district_name: 'Chattogram',
      division_name: 'Chattogram',
    },
  ];
  const dropped = new Set<string>();
  let next = 21000;
  let lose = options.loseNextAnswer === true;
  const fetchStub = (async (url: string | URL | Request, init?: RequestInit) => {
    const call = read(url, init);
    seen.push(call);
    if (call.headers['api-access-token'] !== 'Bearer token')
      return json(401, { message: 'Unauthorized' });
    const path = call.path.replace('/v1.0.0-beta', '');
    if (path === '/areas')
      return json(200, { areas: areas.filter((a) => !dropped.has(String(a.id))) });
    if (path === '/parcel' && call.method === 'POST') {
      const b = call.body ?? {};
      if (typeof b['delivery_area_id'] !== 'number')
        return json(400, { validation_errors: { delivery_area_id: ['is required'] } });
      const id = `21A${++next}`;
      parcels.set(id, { status: 'pickup-pending', body: b });
      if (lose) {
        lose = false;
        throw new TypeError('fetch failed');
      }
      return json(200, { tracking_id: id });
    }
    const info = /^\/parcel\/info\/(.+)$/.exec(path);
    if (info !== null) {
      const p = parcels.get(decodeURIComponent(info[1] as string));
      if (p === undefined) return json(404, { message: 'Parcel not found' });
      return json(200, { parcel: { tracking_id: info[1], status: p.status } });
    }
    if (path === '/parcels' && call.method === 'PATCH') {
      const b = call.body ?? {};
      const p = parcels.get(String(b['entity_id']));
      if (p === undefined || p.status !== 'pickup-pending')
        return json(400, { message: 'Parcel cannot be cancelled now' });
      p.status = 'cancelled';
      return json(200, { success: true, message: 'Parcel cancelled' });
    }
    return json(404, { message: 'Not found' });
  }) as typeof fetch;
  return {
    seen,
    fetch: fetchStub,
    parcels,
    setStatus: (id: string, status: string) => {
      const p = parcels.get(id);
      if (p !== undefined) p.status = status;
    },
    /** RedX stops naming an area. */
    dropArea: (id: string) => dropped.add(id),
  };
}
