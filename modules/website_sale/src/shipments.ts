/**
 * Shipments of shop orders (RFC 0024 §2.7): a draft for each confirmed shop order whose delivery method has a
 * courier — once — with the customer's name, phone and address, the weight of its goods and, paid on delivery, the
 * cash to collect; and tracking: what the courier says of each open shipment becomes its events and moves it along
 * (picked, in transit, delivered — the cash collected — or returned).
 */
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';
import { type CourierArea, courierOf, type ParcelStatus } from './couriers.js';

const zero = orm.toDecimal(0);
const OPEN = ['booked', 'picked', 'in_transit'];
/** The transitions that bring a shipment to what the courier says. */
const TO: Partial<Record<ParcelStatus, readonly string[]>> = {
  picked: ['pick'],
  in_transit: ['transit'],
  delivered: ['deliver'],
  returned: ['bounce'],
};

/** Words of a name, lower case, for matching an area's zone against an address. */
const wordsOf = (text: string): string =>
  ` ${text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()} `;

/**
 * The courier area proposed for a parcel (RFC 0041 item 11): among the courier's active areas of the company in the
 * parcel's city, the one whose zone is named in the address — or the only one there; null when it is not clear,
 * for the team to choose before booking.
 */
export async function proposeArea(
  env: Env,
  courier: string,
  city: string,
  address: string,
): Promise<number | null> {
  if (city.trim() === '' || city === '-') return null;
  const areas = await env.model('delivery.courier.area').search({
    where: { courier, city: { ilike: city.trim() } } as never,
    limit: 500,
  });
  const rows = [...(await areas.load(['name']))];
  if (rows.length === 1) return (rows[0] as { id: number }).id;
  const where = wordsOf(address);
  const named = rows.filter((a) => {
    const zone = wordsOf(String(a.name).split('›').at(-1) ?? '');
    return zone.trim() !== '' && where.includes(zone);
  });
  // The longest zone named wins ("Mirpur 10" over "Mirpur").
  named.sort((a, b) => String(b.name).length - String(a.name).length);
  return named.length > 0 ? (named[0] as { id: number }).id : null;
}

/** Makes the draft shipment of each confirmed shop order of `ids` sent with a courier, once; returns how many. */
export async function draftShipments(env: Env, ids: readonly number[]): Promise<number> {
  let made = 0;
  for (const o of await env
    .model('sale.order')
    .browse(ids as never)
    .load({ carrier: true, partner: true, lines: { product: true }, company: true })) {
    if (o.website === null || o.carrier === null || o.carrier.courier === 'none') continue;
    if (o.state !== 'sale' && o.state !== 'done') continue;
    const existing = await env
      .model('delivery.shipment')
      .search({ where: { order: o.id, state: { ne: 'cancel' } }, limit: 1 });
    if (existing.length > 0) continue;
    const weight = [...o.lines]
      .filter((l) => !l.isDelivery)
      .reduce((s, l) => s.plus((l.product.weight ?? zero).times(l.quantity)), zero);
    const area = await proposeArea(
      env,
      o.carrier.courier,
      o.partner.city ?? '',
      o.partner.street ?? '',
    );
    await env.model('delivery.shipment').create([
      {
        order: o.id,
        area,
        carrier: o.carrier.id,
        courier: o.carrier.courier,
        company: o.company.id,
        recipient: o.partner.name,
        phone: o.partner.phone ?? o.partner.mobile ?? '-',
        address: o.partner.street ?? '-',
        city: o.partner.city ?? '-',
        cod: o.shopPayment === 'cod' ? (o.amountTotal?.amount ?? zero) : zero,
        weight,
        note: o.shopNote,
      },
    ] as never);
    made += 1;
  }
  await env.flush();
  return made;
}

/** Asks the couriers about the open shipments (those of `ids`, or all); returns how many moved. */
export async function refreshShipments(env: Env, ids?: readonly number[]): Promise<number> {
  const found = await env.model('delivery.shipment').search({
    where: {
      state: { in: OPEN },
      trackingRef: { isNull: false },
      ...(ids === undefined ? {} : { id: { in: ids } }),
    } as never,
  });
  let moved = 0;
  for (const s of await found.load({ events: true })) {
    const courier = courierOf(s.courier);
    if (courier === null || s.trackingRef === null) continue;
    let tracking: Awaited<ReturnType<typeof courier.track>>;
    try {
      tracking = await courier.track(s.trackingRef);
    } catch {
      continue; // asked again next time
    }
    const known = s.events.length;
    // A courier that says only where the parcel is now: kept when it says something new.
    const last = [...s.events].at(-1);
    const fresh = tracking.latestOnly
      ? tracking.events.filter((e) => e.status !== last?.status || e.note !== last?.note)
      : tracking.events.slice(known);
    if (fresh.length > 0)
      await env.model('delivery.shipment.event').create(
        fresh.map((e) => ({
          shipment: s.id,
          at: new Date(e.at),
          status: e.status,
          note: e.note,
        })),
      );
    const steps = TO[tracking.status];
    if (steps !== undefined && tracking.status !== s.state) {
      const one = env.model('delivery.shipment').browse([s.id]);
      for (const step of steps)
        await (one as unknown as Record<string, () => Promise<void>>)[step]?.();
      moved += 1;
    }
  }
  await env.flush();
  return moved;
}

/**
 * A courier's callback, taken as a nudge (RFC 0041 item 11): the shipment it names — by the courier's consignment
 * id or our reference — is asked about again, and only the courier's answer moves it. Returns a note for the log.
 */
export async function nudgeShipment(
  env: Env,
  courier: string,
  refs: readonly string[],
): Promise<string> {
  const wanted = refs.filter((r) => r !== '');
  if (wanted.length === 0) return 'The call names no parcel.';
  const found = await env.model('delivery.shipment').search({
    where: {
      courier,
      or: [{ trackingRef: { in: wanted } }, { name: { in: wanted } }],
    } as never,
    limit: 1,
  });
  const [id] = found.ids;
  if (id === undefined) return `No shipment ${wanted.join(' / ')} in this company.`;
  const moved = await refreshShipments(env, [id]);
  const [s] = await env.model('delivery.shipment').browse([id]).load([]);
  return `${s?.name ?? id}: ${s?.state ?? '?'}${moved > 0 ? '' : ' (unchanged)'}`;
}

/** A placed order's shipments as its customer may follow them. */
export async function trackingOf(
  env: Env,
  order: number,
): Promise<
  {
    name: string;
    state: string;
    trackingRef: string | null;
    events: { at: string; status: string; note: string | null }[];
  }[]
> {
  const found = await (
    await env
      .model('delivery.shipment')
      .search({ where: { order: order as never, state: { ne: 'cancel' } } })
  ).load({ events: true });
  return [...found].map((s) => ({
    name: s.name,
    state: s.state,
    trackingRef: s.trackingRef,
    events: [...s.events].map((e) => ({
      at: e.at instanceof Date ? e.at.toISOString() : String(e.at),
      status: e.status,
      note: e.note,
    })),
  }));
}

/**
 * Loads a courier's delivery areas into the company's (RFC 0041 item 11): each by the courier's id — added, renamed
 * or brought back — and those the courier no longer names archived, never deleted (shipments keep theirs).
 */
export async function loadAreas(
  env: Env,
  courier: string,
  areas: readonly CourierArea[],
): Promise<{ added: number; updated: number; archived: number }> {
  const all = env.withFlags({ activeTest: false }) as Env;
  const existing = await all
    .model('delivery.courier.area')
    .search({ where: { courier } as never })
    .then((r) => r.load(['code', 'name', 'city', 'active']));
  const byCode = new Map([...existing].map((a) => [a.code, a]));
  const seen = new Set<string>();
  const create: Record<string, unknown>[] = [];
  let updated = 0;
  for (const area of areas) {
    if (seen.has(area.code)) continue;
    seen.add(area.code);
    const known = byCode.get(area.code);
    if (known === undefined) {
      create.push({ courier, code: area.code, name: area.name, city: area.city });
    } else if (known.name !== area.name || (known.city ?? '') !== area.city || !known.active) {
      await known.write({ name: area.name, city: area.city, active: true });
      updated += 1;
    }
  }
  // In batches: Pathao names thousands of zones.
  for (let i = 0; i < create.length; i += 500)
    await all.model('delivery.courier.area').create(create.slice(i, i + 500) as never);
  let archived = 0;
  for (const a of existing)
    if (a.active && !seen.has(a.code)) {
      await a.write({ active: false });
      archived += 1;
    }
  await all.flush();
  return { added: create.length, updated, archived };
}
