/**
 * The Pathao and RedX adapters (RFC 0041 item 11, part 2) against stand-ins shaped like their packages: areas read
 * from the courier, a parcel booked to its area and never without one, Pathao's token asked for once and again when
 * refused, a lost answer said in words (neither can be asked by our reference), statuses in the Shop's words,
 * cancellation through the API while the parcel is not picked up, credentials from the environment only.
 */
import { expect, test } from 'vitest';
import type { Parcel } from '../src/couriers.js';
import { PATHAO_SANDBOX_URL, pathaoCourier, pathaoFromEnv, pathaoStatus } from '../src/pathao.js';
import { REDX_SANDBOX_URL, REDX_URL, redxCourier, redxFromEnv, redxStatus } from '../src/redx.js';
import { pathaoStandIn, redxStandIn } from './area-couriers-stand-in.js';

const parcel = (area?: { code: string; name: string }): Parcel => ({
  reference: 'SHP/2026/00011',
  recipient: {
    name: 'Rina Akter',
    phone: '01711-000111',
    address: 'House 12, Road 5',
    city: 'Dhaka',
  },
  cod: '560.00',
  weightKg: '0.250',
  note: 'Call first',
  ...(area === undefined ? {} : { area }),
});

const pathaoOf = (api: ReturnType<typeof pathaoStandIn>) =>
  pathaoCourier({
    clientId: 'id',
    clientSecret: 'secret',
    username: 'shop@example.com',
    password: 'pass',
    storeId: '77',
    fetch: api.fetch,
  });

test('Pathao: its cities and zones as areas, a parcel booked to one with our reference, its token kept', async () => {
  const api = pathaoStandIn();
  const pathao = pathaoOf(api);
  expect(pathao.needsArea).toBe(true);
  const areas = await pathao.areas?.();
  expect(areas).toContainEqual({ code: '1/54', name: 'Dhaka › Mirpur 10', city: 'Dhaka' });
  expect(areas).toContainEqual({ code: '2/90', name: 'Chattogram › Agrabad', city: 'Chattogram' });
  await expect(pathao.book(parcel())).rejects.toThrow(/city and zone/);
  const booked = await pathao.book(parcel({ code: '1/52', name: 'Dhaka › Dhanmondi' }));
  expect(booked.trackingRef).toMatch(/^DL\d+$/);
  const create = api.seen.find((s) => s.path.endsWith('/orders'));
  expect(create?.body).toMatchObject({
    store_id: 77,
    merchant_order_id: 'SHP/2026/00011',
    recipient_phone: '01711000111',
    recipient_city: 1,
    recipient_zone: 52,
    amount_to_collect: '560.00',
    // The lightest parcel Pathao takes.
    item_weight: '0.5',
  });
  // Signed in once for all of that.
  expect(api.seen.filter((s) => s.path.endsWith('/issue-token'))).toHaveLength(1);
});

test('Pathao: a refused token is asked for again once; wrong credentials are said in words', async () => {
  const api = pathaoStandIn();
  const pathao = pathaoOf(api);
  const { trackingRef } = await pathao.book(parcel({ code: '1/52', name: 'Dhaka › Dhanmondi' }));
  api.expireTokens();
  expect((await pathao.track(trackingRef)).status).toBe('booked');
  expect(api.seen.filter((s) => s.path.endsWith('/issue-token'))).toHaveLength(2);
  const wrong = pathaoCourier({
    clientId: 'id',
    clientSecret: 'secret',
    username: 'shop@example.com',
    password: 'guess',
    storeId: '77',
    fetch: api.fetch,
  });
  await expect(wrong.areas?.()).rejects.toThrow(/refused the sign-in/);
});

test('Pathao: the answer lost — it cannot be asked by our reference, so it says to look before booking again', async () => {
  const api = pathaoStandIn({ loseNextAnswer: true });
  await expect(
    pathaoOf(api).book(parcel({ code: '1/52', name: 'Dhaka › Dhanmondi' })),
  ).rejects.toThrow(/SHP\/2026\/00011.*Pathao’s panel before booking again/);
  // Its own refusals are said with the field.
  const api2 = pathaoStandIn();
  await expect(
    pathaoOf(api2).book({
      ...parcel({ code: '1/52', name: 'D' }),
      recipient: { ...parcel().recipient, phone: '0171' },
    }),
  ).rejects.toThrow(/recipient_phone: The recipient phone must be 11 characters/);
});

test('Pathao: tracked in the Shop’s words, cancelled while pending, refused once picked up', async () => {
  const api = pathaoStandIn();
  const pathao = pathaoOf(api);
  const a = await pathao.book(parcel({ code: '1/52', name: 'Dhaka › Dhanmondi' }));
  await pathao.cancel(a.trackingRef);
  expect((await pathao.track(a.trackingRef)).status).toBe('cancelled');
  const b = await pathao.book(parcel({ code: '1/52', name: 'Dhaka › Dhanmondi' }));
  api.setStatus(b.trackingRef, 'Pickup_Successful');
  await expect(pathao.cancel(b.trackingRef)).rejects.toThrow(/no longer be cancelled/);
  api.setStatus(b.trackingRef, 'Delivered');
  const t = await pathao.track(b.trackingRef);
  expect(t).toMatchObject({ status: 'delivered', codCollected: true, latestOnly: true });
  expect(t.events[0]?.note).toBe('Pathao: Delivered');
  expect(pathaoStatus('Pickup Successful')).toBe('picked');
  expect(pathaoStatus('In_Transit')).toBe('in_transit');
  expect(pathaoStatus('At_the_Sorting_HUB')).toBe('in_transit');
  expect(pathaoStatus('Delivery_Failed')).toBe('in_transit');
  expect(pathaoStatus('Partial_Delivery')).toBe('delivered');
  expect(pathaoStatus('Return')).toBe('returned');
  expect(pathaoStatus('Pending')).toBe('booked');
});

test('Pathao from the environment: all five values or nothing; the sandbox by a flag', () => {
  expect(pathaoFromEnv({ KOSH_PATHAO_CLIENT_ID: 'id' })).toBeNull();
  const full = {
    KOSH_PATHAO_CLIENT_ID: 'id',
    KOSH_PATHAO_CLIENT_SECRET: 's',
    KOSH_PATHAO_USERNAME: 'u',
    KOSH_PATHAO_PASSWORD: 'p',
    KOSH_PATHAO_STORE_ID: '1',
  };
  expect(pathaoFromEnv(full)?.code).toBe('pathao');
  expect(pathaoFromEnv({ ...full, KOSH_PATHAO_SANDBOX: '1' })).not.toBeNull();
  expect(PATHAO_SANDBOX_URL).toContain('sandbox');
});

test('RedX: its areas, a parcel booked to an area id in grams, tracked, cancelled while waiting for pick-up', async () => {
  const api = redxStandIn();
  const redx = redxCourier({ token: 'token', fetch: api.fetch });
  expect(await redx.areas?.()).toContainEqual({ code: '2', name: 'Mirpur 10', city: 'Dhaka' });
  await expect(redx.book(parcel())).rejects.toThrow(/RedX’s area/);
  const booked = await redx.book(parcel({ code: '2', name: 'Mirpur 10' }));
  const create = api.seen.find((s) => s.path.endsWith('/parcel'));
  expect(create?.body).toMatchObject({
    delivery_area: 'Mirpur 10',
    delivery_area_id: 2,
    merchant_invoice_id: 'SHP/2026/00011',
    cash_collection_amount: '560.00',
    parcel_weight: 250,
    customer_phone: '01711000111',
  });
  expect((await redx.track(booked.trackingRef)).status).toBe('booked');
  await redx.cancel(booked.trackingRef);
  expect(api.parcels.get(booked.trackingRef)?.status).toBe('cancelled');
  const again = await redx.book(parcel({ code: '2', name: 'Mirpur 10' }));
  api.setStatus(again.trackingRef, 'delivered');
  expect(await redx.track(again.trackingRef)).toMatchObject({
    status: 'delivered',
    codCollected: true,
  });
  expect(redxStatus('agent-hold')).toBe('in_transit');
  expect(redxStatus('agent-returning')).toBe('returned');
  expect(redxStatus('delivery-in-progress')).toBe('in_transit');
});

test('RedX: a lost answer said in words, a wrong token refused, the token from the environment only', async () => {
  const api = redxStandIn({ loseNextAnswer: true });
  await expect(
    redxCourier({ token: 'token', fetch: api.fetch }).book(
      parcel({ code: '2', name: 'Mirpur 10' }),
    ),
  ).rejects.toThrow(/RedX’s panel before booking again/);
  await expect(redxCourier({ token: 'guess', fetch: api.fetch }).areas?.()).rejects.toThrow(
    /refused the access token/,
  );
  expect(redxFromEnv({})).toBeNull();
  expect(redxFromEnv({ KOSH_REDX_TOKEN: 't' })?.code).toBe('redx');
  expect(REDX_SANDBOX_URL).not.toBe(REDX_URL);
});
