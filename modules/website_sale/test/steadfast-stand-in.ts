/**
 * A stand-in for Steadfast's merchant API (RFC 0041 item 11) for tests, shaped like its published package: the keys
 * in headers, invoices unique, consignments numbered, statuses set by the test, a lost answer when asked.
 */
interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body: Record<string, unknown> | null;
}

/** A stand-in Steadfast: invoices kept unique, consignments numbered, statuses set by the test. */
export function standIn(options: { loseNextAnswer?: boolean } = {}) {
  const seen: Seen[] = [];
  const byInvoice = new Map<string, { id: number; status: string }>();
  let next = 1000;
  let lose = options.loseNextAnswer === true;
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fetchStub = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname.replace('/api/v1', '');
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    seen.push({ method: init?.method ?? 'GET', path, headers, body });
    if (headers['api-key'] !== 'key' || headers['secret-key'] !== 'secret')
      return json(401, { message: 'Unauthenticated.' });
    if (path === '/create_order') {
      const invoice = String(body?.['invoice']);
      if (byInvoice.has(invoice))
        return json(422, {
          message: 'The given data was invalid.',
          errors: { invoice: ['The invoice has already been taken.'] },
        });
      if (String(body?.['recipient_phone']).length < 11)
        return json(200, { status: 400, errors: { recipient_phone: ['Invalid phone.'] } });
      next += 1;
      byInvoice.set(invoice, { id: next, status: 'in_review' });
      if (lose) {
        lose = false;
        throw new TypeError('fetch failed');
      }
      return json(200, {
        status: 200,
        message: 'Consignment has been created successfully.',
        consignment: {
          consignment_id: next,
          invoice,
          tracking_code: `TRK${next}`,
          status: 'in_review',
        },
      });
    }
    const byCid = /^\/status_by_cid\/(\d+)$/.exec(path);
    if (byCid !== null) {
      const found = [...byInvoice.values()].find((c) => c.id === Number(byCid[1]));
      return found === undefined
        ? json(404, { status: 404, message: 'Consignment not found.' })
        : json(200, { status: 200, delivery_status: found.status });
    }
    const byInv = /^\/status_by_invoice\/(.+)$/.exec(path);
    if (byInv !== null) {
      const found = byInvoice.get(decodeURIComponent(byInv[1] ?? ''));
      return found === undefined
        ? json(404, { status: 404, message: 'Consignment not found.' })
        : json(200, { status: 200, delivery_status: found.status });
    }
    return json(404, { message: 'Not found' });
  }) as typeof fetch;
  return {
    seen,
    fetch: fetchStub,
    setStatus: (invoice: string, status: string) => {
      const c = byInvoice.get(invoice);
      if (c !== undefined) c.status = status;
    },
  };
}
