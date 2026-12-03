/**
 * The three-scan move (RFC 0041 item 4, part 3): the place it is in, the product, the place it goes to — an
 * internal transfer made, confirmed and validated in one step, **as the user**, once by its device reference.
 *
 * Stockroom decides whether the stock is there: a move of more than the place holds is refused and nothing is
 * left behind. Tracked products are moved from Stockroom's own form, where the lot is chosen: a scan cannot say
 * which lot leaves.
 */
import { HttpProblem } from '@kosh/server';
import { orm } from '@kosh/server/orm';
import type { Env } from './.kosh/bindings.js';

/** A move as a device sends it: two locations by their barcode, a product by its barcode. */
export interface MoveIn {
  readonly clientId: string;
  readonly from: string;
  readonly to: string;
  readonly barcode: string;
  readonly quantity?: string;
}

/** The transfer a move made. */
export interface MoveOut {
  readonly clientId: string;
  readonly transfer: { readonly id: number; readonly name: string };
  readonly product: string;
  readonly quantity: string;
  readonly from: string;
  readonly to: string;
  /** True when this reference was handled before: nothing was moved again. */
  readonly replayed?: true;
}

const refuse = (code: string, detail: string): HttpProblem =>
  new HttpProblem(409, code, 'Not moved', detail);

export async function moveByScan(env: Env, move: MoveIn): Promise<MoveOut> {
  const clientId = move.clientId.trim();
  const asked = move.quantity ?? '1';
  if (clientId === '' || clientId.length > 64)
    throw new HttpProblem(400, 'invalid-move', 'Invalid request', 'A move has a reference.');
  if (!/^\d{1,9}(\.\d{1,4})?$/.test(asked) || orm.toDecimal(asked).lte(orm.toDecimal('0')))
    throw new HttpProblem(
      400,
      'invalid-move',
      'Invalid request',
      'A quantity is a positive number.',
    );
  const place = async (barcode: string, which: string) => {
    const [found] = await env
      .model('stock.location')
      .search({ where: { barcode: barcode.trim() }, limit: 1 });
    if (barcode.trim() === '' || found === undefined)
      throw refuse('unknown-location', `No location has the barcode ${barcode.trim()} (${which}).`);
    if (found.usage !== 'internal')
      throw refuse('not-internal', `${found.fullName ?? found.name} does not hold stock.`);
    return found;
  };
  // Handled before: the same transfer again, nothing moved twice.
  const [prior] = await env.asSuperuser(
    { reason: 'a move looked up by its reference' },
    async (su) =>
      (await su.model('stock.scan').search({ where: { clientId }, limit: 1 })).load({
        picking: { source: true, destination: true, moves: { product: true } },
      }),
  );
  if (prior !== undefined) {
    const [line] = [...prior.picking.moves];
    return {
      clientId,
      transfer: { id: prior.picking.id as number, name: prior.picking.name },
      product: line?.product.name ?? '',
      quantity: prior.quantity.toString(),
      from: prior.picking.source.fullName ?? prior.picking.source.name,
      to: prior.picking.destination.fullName ?? prior.picking.destination.name,
      replayed: true,
    };
  }
  const from = await place(move.from, 'from');
  const to = await place(move.to, 'to');
  if (from.id === to.id)
    throw refuse('same-location', 'It is there already: scan another place to move it to.');
  const [product] = await env
    .model('product.product')
    .search({ where: { barcode: move.barcode.trim() }, limit: 1 });
  if (move.barcode.trim() === '' || product === undefined)
    throw refuse('unknown-barcode', `No product has the barcode ${move.barcode.trim()}.`);
  if (product.tracking !== 'none')
    throw refuse(
      'tracked',
      `${product.name} is tracked by lot or serial number: move it from Stockroom’s transfers, where the lot is chosen.`,
    );
  const made = await env.model('stock.picking').create([
    {
      kind: 'internal',
      warehouse: from.warehouse?.id ?? null,
      source: from.id,
      destination: to.id,
      origin: 'Scanner',
      moves: { create: [{ product: product.id, quantity: asked }] },
    } as never,
  ]);
  await env.flush();
  await made.confirm();
  await env.flush();
  const [picking] = await made.load({});
  if (picking === undefined || picking.availability !== 'full')
    // Thrown: the transfer just made is rolled back with the request.
    throw refuse(
      'not-there',
      `${from.fullName ?? from.name} does not hold ${asked} of ${product.name} that is free to move.`,
    );
  await made.validate();
  await env.flush();
  await env.asSuperuser({ reason: 'a move kept' }, async (su) => {
    await su.model('stock.scan').create([
      {
        clientId,
        picking: picking.id,
        barcode: move.barcode.trim(),
        quantity: asked,
        user: env.uid,
        at: new Date(),
        applied: true,
      } as never,
    ]);
    await su
      .model('stock.picking')
      .browse([picking.id])
      .write({ scanned: true } as never);
    await su.flush();
  });
  return {
    clientId,
    transfer: { id: picking.id as number, name: picking.name },
    product: product.name,
    quantity: asked,
    from: from.fullName ?? from.name,
    to: to.fullName ?? to.name,
  };
}
