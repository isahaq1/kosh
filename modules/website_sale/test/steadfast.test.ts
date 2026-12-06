/**
 * The Steadfast adapter (RFC 0041 item 11, part 1) against a stand-in for its API shaped like its published package:
 * the keys in headers, the booking with our reference as the invoice, characters Steadfast strips taken out first,
 * a duplicate or a lost answer found by the invoice — never booked twice —, statuses in the Shop's words, no
 * cancellation through the API, refusals said in words.
 */
import { expect, test } from 'vitest';
import type { Parcel } from '../src/couriers.js';
import { steadfastCourier, steadfastFromEnv, steadfastStatus } from '../src/steadfast.js';
import { standIn } from './steadfast-stand-in.js';

const parcel: Parcel = {
  reference: 'SHP/2026/00007',
  recipient: {
    name: 'Rahim <Uddin>',
    phone: '01711000111',
    address: 'House 12; Road 5',
    city: 'Dhaka',
  },
  cod: '1250.00',
  weightKg: '1.500',
  note: 'Call before {coming}',
};

test('a booking: the keys in headers, our reference as the invoice, stripped characters taken out', async () => {
  const api = standIn();
  const courier = steadfastCourier({ apiKey: 'key', secretKey: 'secret', fetch: api.fetch });
  expect(courier.configured()).toBe(true);
  const booked = await courier.book(parcel);
  expect(booked.trackingRef).toBe('1001');
  const [create] = api.seen;
  expect(create?.method).toBe('POST');
  expect(create?.path).toBe('/create_order');
  expect(create?.headers['api-key']).toBe('key');
  expect(create?.body).toEqual({
    invoice: 'SHP/2026/00007',
    recipient_name: 'Rahim Uddin',
    recipient_phone: '01711000111',
    recipient_address: 'House 12 Road 5, Dhaka',
    cod_amount: '1250.00',
    note: 'Call before coming',
  });
});

test('booked again (a retried transaction): refused as a duplicate, found by the invoice, not booked twice', async () => {
  const api = standIn();
  const courier = steadfastCourier({ apiKey: 'key', secretKey: 'secret', fetch: api.fetch });
  await courier.book(parcel);
  const again = await courier.book(parcel);
  expect(again.trackingRef).toBe('invoice:SHP/2026/00007');
  expect(api.seen.filter((s) => s.path === '/create_order')).toHaveLength(2);
  // Tracked by the invoice from then on.
  api.setStatus('SHP/2026/00007', 'delivered');
  expect((await courier.track(again.trackingRef)).status).toBe('delivered');
});

test('the answer lost on the way: the parcel booked all the same is found by the invoice', async () => {
  const api = standIn({ loseNextAnswer: true });
  const courier = steadfastCourier({ apiKey: 'key', secretKey: 'secret', fetch: api.fetch });
  expect((await courier.book(parcel)).trackingRef).toBe('invoice:SHP/2026/00007');
});

test('refusals in words: a field, the keys; nothing is ever cancelled through the API', async () => {
  const api = standIn();
  const courier = steadfastCourier({ apiKey: 'key', secretKey: 'secret', fetch: api.fetch });
  await expect(
    courier.book({ ...parcel, recipient: { ...parcel.recipient, phone: '0171' } }),
  ).rejects.toThrow('recipient_phone: Invalid phone.');
  const wrong = steadfastCourier({ apiKey: 'key', secretKey: 'nope', fetch: api.fetch });
  await expect(wrong.book(parcel)).rejects.toThrow('Steadfast refused the API keys.');
  await expect(courier.cancel('1001')).rejects.toThrow(/return request/);
});

test('statuses in the Shop’s words; the latest only, the cash collected once delivered', async () => {
  const api = standIn();
  const courier = steadfastCourier({ apiKey: 'key', secretKey: 'secret', fetch: api.fetch });
  const { trackingRef } = await courier.book(parcel);
  let tracking = await courier.track(trackingRef);
  expect(tracking).toMatchObject({ status: 'booked', latestOnly: true, codCollected: false });
  expect(tracking.events[0]?.note).toBe('Steadfast: in_review');
  api.setStatus('SHP/2026/00007', 'partial_delivered');
  tracking = await courier.track(trackingRef);
  expect(tracking).toMatchObject({ status: 'delivered', codCollected: true });
  expect(steadfastStatus('pending')).toBe('in_transit');
  expect(steadfastStatus('hold')).toBe('in_transit');
  expect(steadfastStatus('cancelled')).toBe('returned');
  expect(steadfastStatus('partial_delivered_return_proccessing')).toBe('returned');
  expect(steadfastStatus('unknown')).toBe('booked');
});

test('from the environment only when both keys are set', () => {
  expect(steadfastFromEnv({})).toBeNull();
  expect(steadfastFromEnv({ KOSH_STEADFAST_API_KEY: 'key' })).toBeNull();
  expect(
    steadfastFromEnv({ KOSH_STEADFAST_API_KEY: 'key', KOSH_STEADFAST_SECRET_KEY: 'secret' })?.code,
  ).toBe('steadfast');
});
