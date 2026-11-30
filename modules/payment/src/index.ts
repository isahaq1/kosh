/**
 * @packageDocumentation
 * `@kosh/payment`: online payments (RFC 0017 §5.5, step 4). A company's payment providers (Accounting ›
 * Configuration), Pay now on the portal's open invoices, the provider's callbacks through an inbound webhook (logged,
 * idempotent, retried — `@kosh/integrations`), and the payment registered and reconciled in Accounting, once.
 * Routes:
 *
 * - `GET  /api/portal/v1/payments/providers`               the providers a portal user may pay with
 * - `POST /api/portal/v1/payments`                         `{ document, id, provider }`: a transaction; where to go
 * - `GET  /api/portal/v1/payments/:reference`              its state (asking the provider while it is pending)
 * - `GET  /api/v1/payment/fake/checkout/:reference`        the fake provider's checkout page
 * - `POST /api/v1/payment/fake/checkout/:reference?outcome=paid|declined`
 * - `GET|POST /api/v1/payment/return/:reference`             back from the provider: on to the portal
 *
 * The callbacks arrive at `POST /api/v1/hooks/<token>` (the provider's endpoint, made with its first payment).
 * Other apps start payments with `startPayment` (`website_sale`: a shop's checkout) and say what a transaction pays by
 * overriding `payable()` on `payment.transaction`.
 */

import { accountPortal } from '@kosh/account_portal';
import { accounting } from '@kosh/accounting';
import { integrations, receive } from '@kosh/integrations';
import { defineModule, type InboundWebhookSpec, type KoshModule } from '@kosh/modules-sdk';
import { portalDocuments } from '@kosh/portal';
import { HttpProblem, type ModuleContext } from '@kosh/server';
import { type Env as CoreEnv, type Decimal, orm } from '@kosh/server/orm';
import { action, form, list, search } from '@kosh/views';
import type { FastifyInstance } from 'fastify';
import type { Env } from './.kosh/bindings.js';
import { bkashFromEnvironment } from './bkash.js';
import { paymentDemo } from './demo.js';
import { PaymentProvider, PaymentTransaction, paymentShutro } from './module.js';
import {
  ADAPTERS,
  FAKE_SIGNATURE,
  fakeAdapter,
  type InPersonWay,
  type PaymentAdapter,
  type PaymentRequest,
  type PaymentResult,
} from './providers.js';
import { razorpayFromEnvironment } from './razorpay.js';
import { settle } from './settle.js';
import { sslcommerzFromEnvironment } from './sslcommerz.js';
import { stripeFromEnvironment } from './stripe.js';

export { type BkashOptions, bkashAdapter, bkashFromEnvironment } from './bkash.js';
export {
  newReference,
  PaymentProvider,
  PaymentTransaction,
  PROVIDERS,
  paymentShutro,
} from './module.js';
export { decimalsOf, fromSubunits, toSubunits } from './money.js';
export {
  ADAPTERS,
  FAKE_SIGNATURE,
  fakeAdapter,
  type InPersonRequest,
  type InPersonWay,
  type PaymentAdapter,
  type PaymentRequest,
  type PaymentResult,
  type PaymentStatus,
} from './providers.js';
export { type RazorpayOptions, razorpayAdapter, razorpayFromEnvironment } from './razorpay.js';
export { type Settled, settle } from './settle.js';
export {
  type SslcommerzOptions,
  sslcommerzAdapter,
  sslcommerzFromEnvironment,
} from './sslcommerz.js';
export { type StripeOptions, stripeAdapter, stripeFromEnvironment } from './stripe.js';

type Row = Record<string, unknown>;
const typed = (env: CoreEnv): Env => env as unknown as Env;

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** A callback endpoint per adapter: verified by the adapter with the endpoint's secret, settled as the system. */
function callbackHooks(adapters: ReadonlyMap<string, PaymentAdapter>): InboundWebhookSpec[] {
  return [...adapters.values()].map((adapter) => ({
    key: adapter.code,
    label: `Payment callbacks (${adapter.code})`,
    verify: (call, secret) => adapter.verifyCallback(call, secret),
    handle: async (env, call) => {
      const result = adapter.readCallback(call);
      if (result === null) return 'Not a payment event.';
      const settled = await settle(typed(env as CoreEnv), result);
      return settled === null
        ? `No transaction ${result.reference} in this company.`
        : `${settled.reference}: ${settled.state}${settled.changed ? '' : ' (already)'}`;
    },
  }));
}

export interface PaymentOptions {
  /** The adapters by code (tests; default: the fake). */
  readonly adapters?: ReadonlyMap<string, PaymentAdapter>;
  /** The portal's address: where providers send customers back (`SHUTRO_ERP_PORTAL_URL`). */
  readonly portalUrl?: string;
  /** The API's public address: where providers call back (`SHUTRO_ERP_API_URL`). */
  readonly apiUrl?: string;
}

/** The adapters and addresses of the running server (set when the routes are registered). */
let current: {
  readonly adapters: ReadonlyMap<string, PaymentAdapter>;
  readonly urls: { readonly portal: string; readonly api: string };
} | null = null;

/** The public addresses of the running server, for apps that show a provider's page (a QR at the Counter). */
export function paymentUrls(): { readonly portal: string; readonly api: string } | null {
  return current?.urls ?? null;
}

/**
 * The provider's own word on a payment that is still pending (its callback has not come): what `settle` takes.
 * `null` when the provider does not know it, cannot be asked, or is not installed.
 */
export async function askProvider(tx: {
  readonly code: string;
  readonly mode: 'test' | 'live';
  readonly reference: string;
  readonly providerReference: string | null;
}): Promise<PaymentResult | null> {
  const adapter = current?.adapters.get(tx.code);
  if (adapter === undefined) return null;
  return adapter.status(tx.reference, tx.mode, tx.providerReference).catch(() => null);
}

/** The in-person ways (a phone, a card terminal) the adapter of a provider's code has; none without it. */
export function inPersonWays(code: string): readonly InPersonWay[] {
  return current?.adapters.get(code)?.inPerson?.ways ?? [];
}

const adapterOf = (code: string): PaymentAdapter => {
  const adapter = current?.adapters.get(code);
  if (adapter === undefined)
    throw new HttpProblem(
      409,
      'no-adapter',
      'Provider unavailable',
      `The ${code} adapter is not installed.`,
    );
  return adapter;
};

/** The provider's callback endpoint (made on first use), with its token. */
async function endpointOf(
  su: Env,
  provider: { id: number; name: string; code: string },
): Promise<string> {
  const [p] = await su
    .model('payment.provider')
    .browse([provider.id] as never)
    .load({ endpoint: true });
  if (p?.endpoint !== null && p?.endpoint !== undefined) return p.endpoint.token;
  const made = await su
    .model('webhook.endpoint')
    .create([{ name: `${provider.name} callbacks`, hook: `payment.${provider.code}` }]);
  await su
    .model('payment.provider')
    .browse([provider.id] as never)
    .write({ endpoint: made.ids[0] as never });
  const [e] = await made.load({});
  return e?.token ?? '';
}

export interface StartPayment {
  /** A provider of the company, enabled. */
  readonly provider: number;
  /** The invoice paid; null when another app's document waits for it (its link in `values`). */
  readonly move?: number | null;
  readonly partner: {
    readonly id: number;
    readonly name: string;
    readonly email?: string | null;
    readonly phone?: string | null;
    readonly mobile?: string | null;
    readonly street?: string | null;
    readonly city?: string | null;
    readonly zip?: string | null;
    readonly country?: unknown;
  } | null;
  readonly currency: {
    readonly id: number;
    readonly name: string;
    readonly decimalPlaces?: number | null;
  };
  readonly amount: Decimal;
  readonly company: number;
  readonly description: string;
  /** Where the customer goes back to (the portal's document when absent). */
  readonly returnUrl?: string;
  /** More fields of the transaction (another app's link: `saleOrder`). */
  readonly values?: Readonly<Record<string, unknown>>;
  /**
   * The customer stands at a counter: the provider sends the request to their phone or to a card terminal
   * instead of giving a page to open (`redirectUrl` is then empty). Refused when the provider cannot.
   */
  readonly inPerson?: { readonly way: InPersonWay; readonly to: string };
}

/**
 * Starts a payment as the system: a pending transaction for `amount` with the provider, and where to send the
 * customer. The provider must be enabled, configured on this server, and the fake never live.
 */
export async function startPayment(
  su: Env,
  input: StartPayment,
): Promise<{ reference: string; redirectUrl: string }> {
  if (current === null)
    throw new HttpProblem(503, 'no-payments', 'Payments unavailable', 'Payments are not set up.');
  const urls = current.urls;
  const [provider] = await (
    await su.model('payment.provider').search({
      where: {
        id: orm.asId(input.provider, 'payment.provider'),
        state: { in: ['test', 'live'] },
        company: orm.asId(input.company, 'res.company'),
      },
      limit: 1,
    })
  ).load({});
  if (provider === undefined)
    throw new HttpProblem(
      422,
      'invalid-provider',
      'No such provider',
      'Choose one of the providers offered.',
    );
  const adapter = adapterOf(provider.code);
  if (provider.code === 'fake' && provider.state === 'live')
    throw new HttpProblem(
      409,
      'fake-live',
      'Test provider',
      'The test provider moves no money: it cannot be live.',
    );
  if (!adapter.configured(provider.state === 'live' ? 'live' : 'test'))
    throw new HttpProblem(
      409,
      'not-configured',
      'Provider not set up',
      `The ${provider.name} provider has no credentials for ${provider.state} payments on this server.`,
    );
  const push = input.inPerson;
  if (push !== undefined && adapter.inPerson?.ways.includes(push.way) !== true)
    throw new HttpProblem(
      409,
      'way-unsupported',
      'Not with this provider',
      push.way === 'phone'
        ? `${provider.name} cannot send a payment request to a phone.`
        : `${provider.name} has no card terminals.`,
    );
  const token = await endpointOf(su, provider);
  const created = await (
    su.model('payment.transaction' as never) as unknown as {
      create(rows: readonly Record<string, unknown>[]): Promise<{ ids: number[] }>;
    }
  ).create([
    {
      ...input.values,
      provider: provider.id,
      move: input.move ?? null,
      partner: input.partner?.id ?? null,
      currency: input.currency.id,
      amount: input.amount.toFixed(),
      company: input.company,
      returnUrl: input.returnUrl ?? null,
    },
  ]);
  await su.flush(); // company checks run in this superuser scope, not at commit (Shutro request #11)
  const tx = su.model('payment.transaction').browse(created.ids as never);
  const [t] = await tx.load({});
  const reference = t?.reference ?? '';
  const p = input.partner;
  let started: { readonly redirectUrl: string; readonly providerReference?: string };
  try {
    const request: PaymentRequest = {
      reference,
      amount: input.amount.toFixed(input.currency.decimalPlaces ?? 2),
      currency: input.currency.name,
      description: input.description,
      customer: {
        name: p?.name ?? '',
        email: p?.email ?? null,
        phone: p?.phone ?? p?.mobile ?? null,
        street: p?.street ?? null,
        city: p?.city ?? null,
        zip: p?.zip ?? null,
        country: (p?.country ?? null) as never,
      },
      returnUrl: `${urls.api}/api/v1/payment/return/${encodeURIComponent(reference)}`,
      callbackUrl: `${urls.api}/api/v1/hooks/${token}`,
      mode: provider.state === 'live' ? 'live' : 'test',
    };
    started =
      push === undefined || adapter.inPerson === undefined
        ? await adapter.createPayment(request)
        : { redirectUrl: '', ...(await adapter.inPerson.push({ ...request, ...push })) };
  } catch (error) {
    throw new HttpProblem(
      502,
      'provider-error',
      'The payment could not start',
      error instanceof Error ? error.message : String(error),
    );
  }
  if (started.providerReference !== undefined)
    await tx.write({ providerReference: started.providerReference });
  await su.flush();
  return { reference, redirectUrl: started.redirectUrl };
}

function registerPaymentRoutes(
  context: ModuleContext,
  adapters: ReadonlyMap<string, PaymentAdapter>,
  urls: { readonly portal: string; readonly api: string },
): void {
  const { app } = context;
  const documents = portalDocuments(context.registry);

  const portalOnly = (env: CoreEnv) => {
    if (!env.groups.has('portal.user') || env.groups.has('base.user'))
      throw new HttpProblem(403, 'portal-only', 'Portal users only', 'This is the portal’s API.');
  };
  current = { adapters, urls };

  app.get('/api/portal/v1/payments/providers', async (request) =>
    request.env(
      (env) => {
        portalOnly(env);
        return env.asSuperuser({ reason: 'portal: payment providers' }, async (su) => {
          const found = await typed(su)
            .model('payment.provider')
            .search({
              where: {
                state: { in: ['test', 'live'] },
                company: orm.asId(env.companyId, 'res.company'),
              },
            });
          return {
            providers: [...(await found.load({}))]
              .filter(
                (p) =>
                  adapters.get(p.code)?.configured(p.state === 'live' ? 'live' : 'test') === true,
              )
              .map((p) => ({ id: p.id, name: p.name, test: p.state === 'test' })),
          };
        });
      },
      { write: true },
    ),
  );

  app.post('/api/portal/v1/payments', async (request, reply) => {
    const body = (request.body ?? {}) as Row;
    const key = String(body['document'] ?? '');
    const id = Number(body['id']);
    const providerId = Number(body['provider']);
    const d = documents.get(key);
    if (d === undefined || d.spec.payment === undefined || d.model.name !== 'account.move')
      throw new HttpProblem(
        404,
        'not-found',
        'Not payable',
        `Documents '${key}' are not paid online.`,
      );
    const company = await request.env(
      async (env) => {
        portalOnly(env);
        // Theirs (the record rule) and payable now (the declaration), searched as the portal user.
        const theirs = await env.model(d.model.name as never).search({
          where: { and: [d.spec.domain ?? {}, { id }, d.spec.payment?.when ?? {}] },
          limit: 1,
        } as never);
        if (theirs.length === 0)
          throw new HttpProblem(
            409,
            'not-payable',
            'Nothing to pay',
            'This document is not open for payment.',
          );
        return env.companyId;
      },
      { write: true },
    );
    // Started by the system once the document is known to be the customer's (as the portal's own actions are).
    const started = await context.shutro.bootstrap(
      { reason: 'portal: start a payment', company },
      async (raw) => {
        const su = typed(raw);
        const [provider] = await (
          await su.model('payment.provider').search({
            where: {
              id: orm.asId(providerId, 'payment.provider'),
              state: { in: ['test', 'live'] },
              company: orm.asId(company, 'res.company'),
            },
            limit: 1,
          })
        ).load({});
        if (provider === undefined)
          throw new HttpProblem(
            422,
            'invalid-provider',
            'No such provider',
            'Choose one of the providers offered.',
          );
        const [move] = await su
          .model('account.move')
          .browse([id] as never)
          .load({ partner: true, currency: true });
        if (move === undefined)
          throw new HttpProblem(404, 'not-found', 'No such document', 'No such document.');
        const due = move.amountResidual?.amount;
        if (due === undefined || !due.gt(0))
          throw new HttpProblem(
            409,
            'not-payable',
            'Nothing to pay',
            'Nothing is due on this document.',
          );
        return startPayment(su, {
          provider: provider.id,
          move: move.id,
          partner: move.partner,
          currency: move.currency,
          amount: due,
          company,
          description: `${d.spec.label} ${move.name}`,
        });
      },
    );
    return reply.status(201).send(started);
  });

  app.get('/api/portal/v1/payments/:reference', async (request) => {
    const reference = String((request.params as Row)['reference'] ?? '');
    const found = await request.env(
      async (env) => {
        portalOnly(env);
        const tx = await env.asSuperuser({ reason: 'portal: a payment' }, async (raw) => {
          const [t] = await (
            await typed(raw)
              .model('payment.transaction')
              .search({
                where: { reference, company: orm.asId(env.companyId, 'res.company') },
                limit: 1,
              })
          ).load({ provider: true, currency: true });
          return t === undefined
            ? null
            : {
                move: t.move?.id ?? 0,
                state: t.state,
                amount: t.amount.amount.toFixed(t.currency.decimalPlaces ?? 2),
                currency: t.currency.name,
                code: t.provider.code,
                mode: t.provider.state === 'live' ? ('live' as const) : ('test' as const),
                providerReference: t.providerReference,
                error: t.error,
              };
        });
        // Theirs: the invoice is one they may read.
        if (
          tx === null ||
          (
            await env
              .model('account.move' as never)
              .search({ where: { id: tx.move }, limit: 1 } as never)
          ).length === 0
        )
          throw new HttpProblem(404, 'not-found', 'No such payment', `No payment ${reference}.`);
        return { ...tx, company: orm.asId(env.companyId, 'res.company') };
      },
      { write: true },
    );
    let state: string = found.state;
    let error = found.error;
    // Back before the callback: the provider's word settles it now (once; the callback then finds it settled).
    if (state === 'pending') {
      const result = await adapters
        .get(found.code)
        ?.status(reference, found.mode, found.providerReference)
        .catch(() => null);
      if (result !== null && result !== undefined && result.status !== 'pending') {
        const settled = await context.shutro.bootstrap(
          { reason: `payment ${reference}: the customer returned`, company: found.company },
          (env) => settle(typed(env), result),
        );
        state = settled?.state ?? state;
        error =
          settled?.state === 'failed'
            ? (result.error ?? 'The provider refused the payment.')
            : error;
      }
    }
    return { reference, state, amount: found.amount, currency: found.currency, error };
  });

  // The fake provider's checkout: no sign-in (the customer is on the provider's page), test transactions only.
  const fakeTx = (reference: string) =>
    context.shutro.bootstrap({ reason: 'fake payment checkout' }, (raw) =>
      raw.asSuperuser({ reason: 'fake payment checkout' }, async (su) => {
        const [t] = await (
          await typed(su.withFlags({ checkCompany: false }))
            .model('payment.transaction')
            .search({ where: { reference, state: 'pending' }, limit: 1 })
        ).load({ provider: { endpoint: true } });
        return t === undefined || t.provider.code !== 'fake' || t.provider.endpoint === null
          ? null
          : { token: t.provider.endpoint.token, secret: t.provider.endpoint.secret };
      }),
    );
  app.get(
    '/api/v1/payment/fake/checkout/:reference',
    { config: { auth: false } },
    async (request, reply) => {
      const reference = String((request.params as Row)['reference'] ?? '');
      const pending = fakeAdapter.pending(reference);
      if (pending === null || (await fakeTx(reference)) === null)
        throw new HttpProblem(404, 'not-found', 'No such payment', 'This payment is not waiting.');
      const action = (outcome: string) =>
        `/api/v1/payment/fake/checkout/${encodeURIComponent(reference)}?outcome=${outcome}`;
      return reply
        .type('text/html; charset=utf-8')
        .header(
          'content-security-policy',
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'",
        )
        .send(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Test payment</title><style>body{font:16px system-ui,sans-serif;max-width:28rem;margin:3rem auto;padding:0 1rem;color:#111;background:#fff}
@media (prefers-color-scheme:dark){body{color:#eee;background:#111}}button{font:inherit;padding:.6rem 1rem;margin:.25rem .5rem 0 0;border-radius:.5rem;border:1px solid #888;cursor:pointer}
.pay{background:#16a34a;color:#fff;border-color:#16a34a}.note{font-size:.85rem;opacity:.75}</style></head>
<body><h1>Test payment</h1><p class="note">Test provider: no money moves.</p>
<p>${escapeHtml(pending.description)}</p><p><strong>${escapeHtml(pending.amount)} ${escapeHtml(pending.currency)}</strong></p>
<form method="post" action="${escapeHtml(action('paid'))}"><button class="pay" type="submit">Pay</button></form>
<form method="post" action="${escapeHtml(action('declined'))}"><button type="submit">Decline</button></form></body></html>`);
    },
  );
  // Browsers come back from providers (and the fake checkout's forms) with form posts: any body is accepted and
  // ignored — the provider's word comes from its callback or its API, never from the customer's browser.
  app.register(async (scope: FastifyInstance) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      '*',
      { parseAs: 'string', bodyLimit: 64 * 1024 },
      (_req, _body, done) => done(null, null),
    );
    // Back from the provider (GET or POST): on to the document in the portal, which shows the payment's state.
    const payable =
      [...documents.values()].find(
        (d) => d.model.name === 'account.move' && d.spec.payment !== undefined,
      )?.spec.key ?? 'invoices';
    scope.route({
      method: ['GET', 'POST'],
      url: '/api/v1/payment/return/:reference',
      config: { auth: false },
      handler: async (request, reply) => {
        const reference = String((request.params as Row)['reference'] ?? '');
        const tx = await context.shutro.bootstrap({ reason: 'payment return' }, (raw) =>
          raw.asSuperuser({ reason: 'payment return: which invoice' }, async (su) => {
            const [t] = await (
              await typed(su.withFlags({ checkCompany: false }))
                .model('payment.transaction')
                .search({ where: { reference }, limit: 1 })
            ).load({ provider: true });
            return t === undefined
              ? null
              : {
                  move: t.move?.id ?? null,
                  returnUrl: t.returnUrl,
                  company: t.company.id,
                  state: t.state,
                  code: t.provider.code,
                  mode: t.provider.state === 'live' ? ('live' as const) : ('test' as const),
                  providerReference: t.providerReference,
                };
          }),
        );
        // Providers that complete a payment on the merchant's request (bKash) do it now; the adapter asks the
        // provider itself — what the browser brings is only a hint.
        const adapter = tx === null ? undefined : adapters.get(tx.code);
        if (tx !== null && tx.state !== 'done' && adapter?.returned !== undefined) {
          const query = Object.fromEntries(
            Object.entries((request.query ?? {}) as Row).map(([k, v]) => [k, String(v)]),
          );
          try {
            const result = await adapter.returned({
              reference,
              providerReference: tx.providerReference,
              mode: tx.mode,
              query,
            });
            if (result !== null)
              await context.shutro.bootstrap(
                { reason: `payment ${reference}: the customer returned`, company: tx.company },
                (env) => settle(typed(env), result),
              );
          } catch (error) {
            request.log.warn(
              { err: error, reference },
              'payment return: the provider did not answer',
            );
          }
        }
        const move = tx?.move ?? null;
        if (tx?.returnUrl !== null && tx?.returnUrl !== undefined && tx.returnUrl !== '')
          return reply.redirect(
            `${tx.returnUrl}${tx.returnUrl.includes('?') ? '&' : '?'}payment=${encodeURIComponent(reference)}`,
            303,
          );
        return reply.redirect(
          move === null
            ? `${urls.portal}/`
            : `${urls.portal}/d/${encodeURIComponent(payable)}/${move}?payment=${encodeURIComponent(reference)}`,
          303,
        );
      },
    });
    scope.post(
      '/api/v1/payment/fake/checkout/:reference',
      { config: { auth: false } },
      async (request, reply) => {
        const reference = String((request.params as Row)['reference'] ?? '');
        const paid = (request.query as Row)['outcome'] === 'paid';
        const pending = fakeAdapter.pending(reference);
        const tx = await fakeTx(reference);
        if (pending === null || tx === null)
          throw new HttpProblem(
            404,
            'not-found',
            'No such payment',
            'This payment is not waiting.',
          );
        const callback = fakeAdapter.complete(reference, paid, tx.secret);
        if (callback !== null)
          // The provider calls back (in process: the fake has no network of its own).
          await receive(context, tx.token, {
            headers: { 'content-type': 'application/json', [FAKE_SIGNATURE]: callback.signature },
            query: {},
            body: callback.body,
            json: JSON.parse(callback.body),
          });
        return reply.redirect(pending.returnUrl, 303);
      },
    );
  });
}

/** Online payments with explicit options (tests, installations wiring their own adapters). */
export function paymentModule(options: PaymentOptions = {}): KoshModule {
  const adapters =
    options.adapters ??
    new Map([
      ...ADAPTERS,
      ['sslcommerz', sslcommerzFromEnvironment()],
      ['bkash', bkashFromEnvironment()],
      ['razorpay', razorpayFromEnvironment()],
      ['stripe', stripeFromEnvironment()],
    ]);
  return defineModule({
    shutro: paymentShutro,
    kosh: '^0.1.0',
    depends: [accounting, accountPortal, integrations],
    documents: [
      {
        key: 'payment_provider',
        name: 'Payment provider',
        model: 'payment.provider',
        layout: {
          paper: 'A4',
          header: '{{company.name}}',
          footer: 'Page {{page}} of {{pages}}',
          blocks: [
            { kind: 'heading', id: 'title', text: '{{name}}', level: 1 },
            {
              kind: 'fields',
              id: 'provider',
              items: [
                { label: 'Provider', bind: 'code' },
                { label: 'Mode', bind: 'state' },
                { label: 'Journal', bind: 'journal.name' },
              ],
            },
          ],
        },
      },
      {
        key: 'payment_receipt',
        name: 'Payment receipt',
        model: 'payment.transaction',
        layout: {
          paper: 'A4',
          header: '{{company.name}}',
          footer: 'Page {{page}} of {{pages}}',
          blocks: [
            { kind: 'heading', id: 'title', text: 'Payment {{reference}}', level: 1 },
            {
              kind: 'fields',
              id: 'payment',
              items: [
                { label: 'Provider', bind: 'provider.name' },
                { label: 'From', bind: 'partner.name' },
                { label: 'Amount', bind: 'amount' },
                { label: 'Currency', bind: 'currency.name' },
                { label: 'Provider reference', bind: 'providerReference' },
                { label: 'Paid on', bind: 'doneAt' },
                { label: 'Status', bind: 'state' },
              ],
            },
          ],
        },
      },
    ],
    standard: {
      waive: [
        {
          rule: 'E1',
          model: 'payment.provider',
          reason:
            'A provider is configuration (test or live, on or off), not a document with a life of its own.',
        },
        {
          rule: 'I1',
          model: 'payment.transaction',
          reason: 'Made by payment providers, never typed in.',
        },
      ],
    },
    importTemplates: [
      {
        key: 'payment_provider',
        model: 'payment.provider',
        label: 'Payment provider',
        columns: [
          { header: 'Name', field: 'name' },
          { header: 'Provider', field: 'code' },
          { header: 'Journal', field: 'journal' },
        ],
      },
    ],
    events: [
      {
        topic: 'payment.transaction.done',
        model: 'payment.transaction',
        label: 'Online payment done',
      },
    ],
    // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
    i18n: { bn: () => import('./i18n/bn.js') },
    accessLevels: {
      manager: { label: 'Payment providers', groups: ['account.manager'] },
    },
    hooks: { demo: paymentDemo },
    inboundWebhooks: callbackHooks(adapters),
    actions: {
      'payment.action_providers': action(PaymentProvider, {
        label: 'Payment providers',
        views: ['list', 'form'],
      }),
      'payment.action_transactions': action(PaymentTransaction, {
        label: 'Online payments',
        views: ['list', 'form'],
      }),
    },
    menus: [
      {
        id: 'payment.transactions',
        parent: 'accounting.root',
        label: 'Online payments',
        action: 'payment.action_transactions',
        sequence: 3.5,
      },
      {
        id: 'payment.providers',
        parent: 'accounting.configuration',
        label: 'Payment providers',
        action: 'payment.action_providers',
        sequence: 3.7,
      },
    ],
    search: {
      'payment.provider': search(PaymentProvider, {
        fields: ['name'],
        groupBy: ['code', 'state'],
      }),
      'payment.transaction': search(PaymentTransaction, {
        fields: ['reference', 'providerReference', 'partner.name'],
        filters: {
          done: { label: 'Done', domain: { state: 'done' }, group: 'state' },
          pending: { label: 'Pending', domain: { state: 'pending' }, group: 'state' },
          failed: { label: 'Failed', domain: { state: 'failed' }, group: 'state' },
        },
        groupBy: ['provider', 'state', 'doneAt:month'],
      }),
    },
    views: {
      'payment.provider.list': list(PaymentProvider, {
        columns: ['name', 'code', 'state', 'journal'],
      }),
      'payment.provider.form': form(PaymentProvider, (k) => ({
        chatter: true,
        sheet: [
          k.group('main', ['name', 'code', 'state']),
          k.group('accounting', ['journal', 'sequence', 'endpoint']),
        ],
      })),
      'payment.transaction.list': list(PaymentTransaction, {
        columns: ['reference', 'move', 'partner', 'provider', 'amount', 'state', 'doneAt'],
      }),
      'payment.transaction.form': form(PaymentTransaction, (k) => ({
        chatter: true,
        sheet: [
          k.group('main', ['reference', 'move', 'partner', 'provider']),
          k.group('outcome', [
            'amount',
            'state',
            'providerReference',
            'payment',
            'doneAt',
            'error',
          ]),
        ],
        readonlyWhen: { id: { ne: 0 } },
      })),
    },
    routes: (context: ModuleContext) =>
      registerPaymentRoutes(context, adapters, {
        portal: (
          options.portalUrl ??
          process.env['KOSH_PORTAL_URL'] ??
          'http://localhost:5174'
        ).replace(/\/$/, ''),
        api: (options.apiUrl ?? process.env['KOSH_API_URL'] ?? 'http://localhost:3000').replace(
          /\/$/,
          '',
        ),
      }),
  });
}

/** Online payments (the fake adapter; addresses from the environment). */
export const payment: KoshModule = paymentModule();
