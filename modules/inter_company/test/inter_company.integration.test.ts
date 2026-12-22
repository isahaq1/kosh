/**
 * Inter-company on real PostgreSQL (RFC 0043 §2), with two companies of one installation: a purchase order of
 * Padma Traders to the contact that stands for Meghna Mills, once confirmed, makes Meghna's sales order — once,
 * whatever the outbox does, as the rule's user of Meghna, at Padma's price with Meghna's own taxes, a draft —; the
 * sales order makes nothing back; a source cancelled cancels the draft it made; a confirmed sister order is kept
 * with a note; the reverse rule makes a purchase order; a document to an ordinary contact, or without a rule, makes
 * nothing; a company with no contact known on the other side fails with the reason; a rule user who may not act in
 * the sister company fails without anything made. A posted customer invoice makes the sister's draft vendor bill and
 * a credit note its credit note, at the invoice's prices; a vendor bill makes nothing. Each link shows both sides and
 * whether they agree, and the data check finds a bill posted for another amount. A link not made is retried by an
 * Inter-company manager once, after its cause is fixed; a rule may price at cost plus a margin. Rules are for
 * Inter-company managers only.
 */

import { installChart } from '@kosh/accounting';
import type { Env as AnyEnv } from '@kosh/server/orm';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { interCompany, interCompanyWorkers } from '../src/index.js';
import { interCompanyDataChecks } from '../src/pairs.js';

let erp: TestInstallation;
const ids: Record<string, number> = {};
let workers: ReturnType<typeof interCompanyWorkers>;

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (
  method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
  url: string,
  as: string,
  body?: unknown,
) => {
  // The helper's type leaves PUT out; its request passes any method through.
  const res = await erp.call(method as 'POST', url, as, body);
  return { status: res.status, json: res.json as Json };
};
const sql = async <R>(text: string, params: unknown[] = []): Promise<R[]> =>
  (await erp.host.server.driver.query({ text, params })) as unknown as R[];
/** As the system in a company. */
const inCompany = <T>(company: number, fn: (env: AnyEnv) => Promise<T>) =>
  erp.host.server.shutro.bootstrap({ reason: 'inter-company test', company }, (env) =>
    (env as unknown as AnyEnv).asSuperuser({ reason: 'inter-company test' }, (su) =>
      fn((su as AnyEnv).withFlags({ checkCompany: false }) as AnyEnv),
    ),
  );
/** Serves every waiting event, as the server would. */
const drain = async () => {
  let served = 0;
  for (const w of workers) served += await w.drain();
  return served;
};
const links = () =>
  sql<{
    source_model: string;
    source_id: number;
    target_model: string | null;
    target_id: number | null;
    state: string;
    message: string | null;
  }>(
    'SELECT source_model, source_id, target_model, target_id, state, message FROM inter_company_link ORDER BY id',
  );
const notes = (model: string, id: number) =>
  sql<{ text: string }>(
    'SELECT text FROM mail_message WHERE res_model = $1 AND res_id = $2 ORDER BY id',
    [model, id],
  ).then((r) => r.map((m) => m.text));
/** A purchase order of Padma to `partner`, submitted and confirmed by Anna. */
const confirmedPurchase = async (partner: number, quantity = '10', price = '120') => {
  const made = await call('POST', '/api/v1/models/purchase.order', 'anna', {
    partner,
    currency: ids['BDT'],
    lines: {
      create: [{ product: ids['product'], name: 'Cotton yarn', quantity, priceUnit: price }],
    },
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  const id = made.json.id as number;
  for (const step of ['submit', 'confirm']) {
    const res = await call(
      'POST',
      `/api/v1/models/purchase.order/${id}/transitions/${step}`,
      'anna',
    );
    expect(res.status, JSON.stringify(res.json)).toBe(200);
  }
  return id;
};

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off'; // the test drains the subscribers itself
  erp = await testInstallation({
    modules: [settings, interCompany],
    users: {
      anna: ['purchase.manager', 'sales.manager', 'account.manager'],
      boss: ['inter_company.manager'],
      sam: ['sales.user'],
      pia: ['purchase.user'],
      nobody: ['base.user'],
    },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  workers = interCompanyWorkers({ shutro: erp.host.server.shutro });
  await drain(); // each subscriber starts reading the outbox from here
  ids['padma'] = erp.company;
  const [bdt] = await sql<{ id: number }>("SELECT id FROM res_currency WHERE name = 'BDT'");
  ids['BDT'] = Number(bdt?.id);
  const second = await call('POST', '/api/v1/settings/companies', 'admin', {
    name: 'Meghna Mills',
    currency: bdt?.id,
  });
  expect(second.status, JSON.stringify(second.json)).toBe(201);
  ids['meghna'] = Number(second.json.id ?? second.json.company?.id);
  const users = (await call('GET', '/api/v1/models/res.users?fields=login&limit=50', 'admin')).json
    .items as { id: number; login: string }[];
  for (const u of users) ids[u.login] = u.id;
  // Sam sells and Pia buys for Meghna; Boss keeps the rules in both companies.
  for (const [who, group] of [
    ['sam', 'sales.user'],
    ['pia', 'purchase.user'],
    ['boss', 'inter_company.manager'],
  ] as const) {
    const res = await call('PUT', `/api/v1/settings/people/${ids[who]}/roles`, 'admin', {
      assignments: [
        { group, company: ids['padma'] },
        { group, company: ids['meghna'] },
      ],
    });
    expect(res.status, JSON.stringify(res.json)).toBeLessThan(300);
  }
  // Each company as the other knows it (shared contacts), declared once on the companies.
  const [meghnaContact, padmaContact, outsider, product] = await inCompany(
    ids['padma'],
    async (env) => {
      const partners = await env.model('res.partner' as never).create([
        { name: 'Meghna Mills Ltd', isCompany: true, company: null },
        { name: 'Padma Traders Ltd', isCompany: true, company: null },
        { name: 'Bengal Steel', isCompany: true, company: null },
      ] as never);
      const made = await env
        .model('product.product' as never)
        .create([{ name: 'Cotton yarn', listPrice: '150' }] as never);
      await env.flush();
      return [...(partners.ids as unknown as number[]), (made.ids as unknown as number[])[0]];
    },
  );
  ids['meghnaContact'] = Number(meghnaContact);
  ids['padmaContact'] = Number(padmaContact);
  ids['outsider'] = Number(outsider);
  ids['product'] = Number(product);
  await inCompany(ids['padma'], async (env) => {
    const companies = env.model('res.company' as never) as unknown as {
      browse(ids: number[]): { write(v: unknown): Promise<void> };
    };
    await companies.browse([ids['padma'] as number]).write({ knownAs: { set: [padmaContact] } });
    await companies.browse([ids['meghna'] as number]).write({ knownAs: { set: [meghnaContact] } });
    await env.flush();
  });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('rules are kept by Inter-company managers only, never for the company itself', async () => {
  const rule = {
    name: 'Padma buys from Meghna',
    targetCompany: ids['meghna'],
    kind: 'purchase_to_sale',
    user: ids['sam'],
  };
  expect((await call('POST', '/api/v1/models/inter_company.rule', 'anna', rule)).status).toBe(403);
  expect(
    (
      await call('POST', '/api/v1/models/inter_company.rule', 'boss', {
        ...rule,
        targetCompany: ids['padma'],
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  const made = await call('POST', '/api/v1/models/inter_company.rule', 'boss', rule);
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  ids['rule'] = made.json.id;
  expect((await call('GET', '/api/v1/models/inter_company.link', 'anna')).status).toBe(403);
});

test('a purchase order to a sister company makes its sales order once, as the rule’s user, a draft at the agreed price', async () => {
  const po = await confirmedPurchase(ids['meghnaContact'] as number, '10', '120');
  expect(await drain()).toBeGreaterThan(0);
  expect(await drain()).toBe(0); // served once
  const [link] = (await links()).filter((l) => l.source_id === po);
  expect(link).toMatchObject({
    source_model: 'purchase.order',
    target_model: 'sale.order',
    state: 'made',
  });
  const so = Number(link?.target_id);
  const [order] = await sql<{
    company_id: number;
    partner_id: number;
    state: string;
    client_reference: string;
    user_id: number;
  }>(
    'SELECT company_id, partner_id, state, client_reference, user_id FROM sale_order WHERE id = $1',
    [so],
  );
  expect(order).toMatchObject({
    company_id: ids['meghna'],
    partner_id: ids['padmaContact'],
    state: 'draft',
    user_id: ids['sam'],
  });
  const [poName] = await sql<{ name: string }>('SELECT name FROM purchase_order WHERE id = $1', [
    po,
  ]);
  expect(order?.client_reference).toBe(poName?.name);
  const [line] = await sql<{ quantity: string; price_unit: string; product_id: number }>(
    'SELECT quantity::text, price_unit::text, product_id FROM sale_order_line WHERE order_id = $1',
    [so],
  );
  expect(Number(line?.quantity)).toBe(10);
  expect(Number(line?.price_unit)).toBe(120);
  expect(line?.product_id).toBe(ids['product']);
  expect((await notes('purchase.order', po)).some((t) => /made in Meghna Mills/.test(t))).toBe(
    true,
  );
  expect((await notes('sale.order', so)).some((t) => t.startsWith('Made from'))).toBe(true);

  // Meghna confirms the sales order: it makes nothing back in Padma (no rule, and it was made by a rule).
  expect(
    (await call('POST', `/api/v1/models/sale.order/${so}/transitions/confirm`, 'sam')).status,
  ).toBe(200);
  await drain();
  expect((await links()).filter((l) => l.source_model === 'sale.order')).toEqual([]);

  // Padma cancels after Meghna confirmed: Meghna's order is kept, with a note.
  expect(
    (await call('POST', `/api/v1/models/purchase.order/${po}/transitions/cancel`, 'anna')).status,
  ).toBe(200);
  await drain();
  const [kept] = await sql<{ state: string }>('SELECT state FROM sale_order WHERE id = $1', [so]);
  expect(kept?.state).toBe('sale');
  expect(
    (await notes('sale.order', so)).some((t) => /cancelled after this was confirmed/.test(t)),
  ).toBe(true);
});

test('a source cancelled cancels the draft it made; ordinary contacts make nothing', async () => {
  const po = await confirmedPurchase(ids['meghnaContact'] as number, '3', '95');
  await drain();
  const so = Number((await links()).find((l) => l.source_id === po)?.target_id);
  expect(
    (await call('POST', `/api/v1/models/purchase.order/${po}/transitions/cancel`, 'anna')).status,
  ).toBe(200);
  await drain();
  const [cancelled] = await sql<{ state: string }>('SELECT state FROM sale_order WHERE id = $1', [
    so,
  ]);
  expect(cancelled?.state).toBe('cancel');
  expect((await links()).find((l) => l.source_id === po)?.state).toBe('cancelled');

  const before = (await links()).length;
  await confirmedPurchase(ids['outsider'] as number);
  await drain();
  expect((await links()).length).toBe(before);
});

test('the reverse rule makes a purchase order; a company unknown on the other side, or a user who may not act there, fails with the reason', async () => {
  const reverse = await call('POST', '/api/v1/models/inter_company.rule', 'boss', {
    name: 'Padma sells to Meghna',
    targetCompany: ids['meghna'],
    kind: 'sale_to_purchase',
    user: ids['pia'],
  });
  expect(reverse.status, JSON.stringify(reverse.json)).toBe(201);
  const sale = await call('POST', '/api/v1/models/sale.order', 'anna', {
    partner: ids['meghnaContact'],
    currency: ids['BDT'],
    lines: {
      create: [
        {
          product: ids['product'],
          name: 'Cotton yarn',
          quantity: '4',
          priceUnit: '150',
          discount: '10',
        },
      ],
    },
  });
  expect(sale.status, JSON.stringify(sale.json)).toBe(201);
  expect(
    (await call('POST', `/api/v1/models/sale.order/${sale.json.id}/transitions/confirm`, 'anna'))
      .status,
  ).toBe(200);
  await drain();
  const link = (await links()).find(
    (l) => l.source_model === 'sale.order' && l.source_id === sale.json.id,
  );
  expect(link).toMatchObject({ target_model: 'purchase.order', state: 'made' });
  const [po] = await sql<{ company_id: number; partner_id: number; state: string }>(
    'SELECT company_id, partner_id, state FROM purchase_order WHERE id = $1',
    [link?.target_id],
  );
  expect(po).toMatchObject({
    company_id: ids['meghna'],
    partner_id: ids['padmaContact'],
    state: 'draft',
  });
  const [line] = await sql<{ price_unit: string }>(
    'SELECT price_unit::text FROM purchase_order_line WHERE order_id = $1',
    [link?.target_id],
  );
  expect(Number(line?.price_unit)).toBe(135); // the discount taken off

  // Padma no longer says who it is in Meghna's books: the next order fails, with the reason, nothing made.
  await inCompany(ids['padma'] as number, async (env) => {
    await (
      env.model('res.company' as never) as unknown as {
        browse(ids: number[]): { write(v: unknown): Promise<void> };
      }
    )
      .browse([ids['padma'] as number])
      .write({ knownAs: { set: [] } });
    await env.flush();
  });
  const po2 = await confirmedPurchase(ids['meghnaContact'] as number);
  await drain();
  const failed = (await links()).find(
    (l) => l.source_id === po2 && l.source_model === 'purchase.order',
  );
  expect(failed).toMatchObject({ state: 'failed', target_id: null });
  expect(failed?.message).toMatch(/has no contact known in Meghna Mills/);
  expect((await notes('purchase.order', po2)).some((t) => /could not be made/.test(t))).toBe(true);
  await inCompany(ids['padma'] as number, async (env) => {
    await (
      env.model('res.company' as never) as unknown as {
        browse(ids: number[]): { write(v: unknown): Promise<void> };
      }
    )
      .browse([ids['padma'] as number])
      .write({ knownAs: { set: [ids['padmaContact']] } });
    await env.flush();
  });

  // A rule user without Sales in Meghna: refused there, recorded, nothing made.
  await call('PATCH', `/api/v1/models/inter_company.rule/${ids['rule']}`, 'boss', {
    user: ids['nobody'],
  });
  const salesBefore = await sql<{ n: string }>(
    'SELECT count(*)::text AS n FROM sale_order WHERE company_id = $1',
    [ids['meghna']],
  );
  const po3 = await confirmedPurchase(ids['meghnaContact'] as number);
  await drain();
  const refused = (await links()).find(
    (l) => l.source_id === po3 && l.source_model === 'purchase.order',
  );
  expect(refused?.state).toBe('failed');
  const salesAfter = await sql<{ n: string }>(
    'SELECT count(*)::text AS n FROM sale_order WHERE company_id = $1',
    [ids['meghna']],
  );
  expect(salesAfter[0]?.n).toBe(salesBefore[0]?.n);
});

test('a posted customer invoice makes the sister’s draft vendor bill, a credit note its credit note; a bill makes nothing', async () => {
  for (const company of [ids['padma'], ids['meghna']])
    await inCompany(company as number, async (env) => {
      await installChart(env as never, 'generic');
      await env.flush();
    });
  const [inv] = await sql<{ id: number }>(
    "SELECT id FROM account_journal WHERE company_id = $1 AND code = 'INV'",
    [ids['padma']],
  );
  const [bill] = await sql<{ id: number }>(
    "SELECT id FROM account_journal WHERE company_id = $1 AND code = 'BILL'",
    [ids['padma']],
  );
  // Pia buys and keeps the payables in Meghna.
  const roles = await call('PUT', `/api/v1/settings/people/${ids['pia']}/roles`, 'admin', {
    assignments: [
      { group: 'purchase.user', company: ids['padma'] },
      { group: 'purchase.user', company: ids['meghna'] },
      { group: 'account.user', company: ids['meghna'] },
    ],
  });
  expect(roles.status, JSON.stringify(roles.json)).toBeLessThan(300);
  const rule = await call('POST', '/api/v1/models/inter_company.rule', 'boss', {
    name: 'Padma invoices Meghna',
    targetCompany: ids['meghna'],
    kind: 'invoice_to_bill',
    user: ids['pia'],
  });
  expect(rule.status, JSON.stringify(rule.json)).toBe(201);
  const posted = async (kind: string, journal: number, quantity: string) => {
    const made = await call('POST', '/api/v1/models/account.move', 'anna', {
      kind,
      journal,
      partner: ids['meghnaContact'],
      currency: ids['BDT'],
      lines: {
        create: [
          {
            lineKind: 'product',
            product: ids['product'],
            name: 'Cotton yarn',
            quantity,
            priceUnit: '500',
          },
        ],
      },
    });
    expect(made.status, JSON.stringify(made.json)).toBe(201);
    const res = await call(
      'POST',
      `/api/v1/models/account.move/${made.json.id}/transitions/post`,
      'anna',
    );
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    await drain();
    return made.json.id as number;
  };
  const made = async (source: number) => {
    const link = (await links()).find(
      (l) => l.source_model === 'account.move' && l.source_id === source,
    );
    expect(link, JSON.stringify(await links())).toMatchObject({
      target_model: 'account.move',
      state: 'made',
    });
    const [move] = await sql<{
      company_id: number;
      partner_id: number;
      kind: string;
      state: string;
      ref: string;
    }>('SELECT company_id, partner_id, kind, state, ref FROM account_move WHERE id = $1', [
      link?.target_id,
    ]);
    const [line] = await sql<{ quantity: string; price_unit: string }>(
      "SELECT quantity::text, price_unit::text FROM account_move_line WHERE move_id = $1 AND line_kind = 'product'",
      [link?.target_id],
    );
    const [source_] = await sql<{ name: string }>('SELECT name FROM account_move WHERE id = $1', [
      source,
    ]);
    return { move, line, sourceName: source_?.name };
  };

  const invoice = await posted('out_invoice', Number(inv?.id), '2');
  const first = await made(invoice);
  expect(first.move).toMatchObject({
    company_id: ids['meghna'],
    partner_id: ids['padmaContact'],
    kind: 'in_invoice',
    state: 'draft',
    ref: first.sourceName,
  });
  expect(Number(first.line?.quantity)).toBe(2);
  expect(Number(first.line?.price_unit)).toBe(500);
  expect(await drain()).toBe(0); // once
  const linkOf = async (source: number) => {
    const id = (
      await sql<{ id: number }>(
        "SELECT id FROM inter_company_link WHERE source_model = 'account.move' AND source_id = $1",
        [source],
      )
    )[0]?.id;
    const res = await call(
      'GET',
      `/api/v1/models/inter_company.link/${id}?fields=pair,sourceState,sourceAmount,targetState,targetAmount`,
      'boss',
    );
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    return res.json;
  };
  expect(await linkOf(invoice)).toMatchObject({
    pair: 'waiting',
    sourceState: 'posted',
    targetState: 'draft',
  });
  // Meghna changes the price before posting: the two sides differ, and the data check says so.
  const billId = Number(
    (
      await sql<{ target_id: number }>(
        "SELECT target_id FROM inter_company_link WHERE source_model = 'account.move' AND source_id = $1",
        [invoice],
      )
    )[0]?.target_id,
  );
  await inCompany(ids['meghna'] as number, async (env) => {
    const lines = (await (
      env.model('account.move.line' as never) as unknown as {
        search(q: unknown): Promise<{ write(v: unknown): Promise<void> }>;
      }
    ).search({ where: { move: billId, lineKind: 'product' } })) as {
      write(v: unknown): Promise<void>;
    };
    await lines.write({ priceUnit: '450' });
    await (
      env.model('account.move' as never).browse([billId] as never) as unknown as {
        post(): Promise<void>;
      }
    ).post();
    await env.flush();
  });
  const differs = await linkOf(invoice);
  expect(differs).toMatchObject({ pair: 'differs', targetState: 'posted' });
  expect(Number(differs.sourceAmount)).toBe(1000);
  expect(Number(differs.targetAmount)).toBe(900);
  const findings = await inCompany(ids['padma'] as number, (env) =>
    (
      interCompanyDataChecks[0] as unknown as { run(env: never): Promise<{ detail: string }[]> }
    ).run(env as never),
  );
  expect(findings.map((f) => f.detail)).toEqual(['invoiced 1000.00 untaxed, billed 900.00']);

  const refund = await posted('out_refund', Number(inv?.id), '1');
  const second = await made(refund);
  expect(second.move).toMatchObject({ kind: 'in_refund', state: 'draft' });

  // Padma's own vendor bill from Meghna is not a source: nothing made.
  const before = (await links()).length;
  await posted('in_invoice', Number(bill?.id), '1');
  expect((await links()).length).toBe(before);
});

test('a link not made is retried by an Inter-company manager once its cause is fixed, and only once', async () => {
  const [failed] = await sql<{ id: number; source_id: number }>(
    "SELECT id, source_id FROM inter_company_link WHERE state = 'failed' AND message NOT LIKE '%no contact known%' ORDER BY id DESC LIMIT 1",
  );
  expect(failed).toBeDefined();
  const url = `/api/v1/inter_company/links/${failed?.id}/retry`;
  expect((await call('POST', url, 'anna')).status).toBe(403);
  // Still the same cause: tried again, not made again, said again.
  const again = await call('POST', url, 'boss');
  expect(again.status, JSON.stringify(again.json)).toBe(200);
  expect(again.json.link.state).toBe('failed');
  // The cause fixed: a rule user who sells in Meghna.
  await call('PATCH', `/api/v1/models/inter_company.rule/${ids['rule']}`, 'boss', {
    user: ids['sam'],
  });
  const retried = await call(
    'POST',
    `/api/v1/inter_company/links/${again.json.link.id}/retry`,
    'boss',
  );
  expect(retried.status, JSON.stringify(retried.json)).toBe(200);
  expect(retried.json.link.state).toBe('made');
  const made = (await links()).filter(
    (l) => l.source_model === 'purchase.order' && l.source_id === failed?.source_id,
  );
  expect(made).toHaveLength(1);
  expect(made[0]?.target_model).toBe('sale.order');
  // Made: nothing more to retry.
  expect(
    (await call('POST', `/api/v1/inter_company/links/${retried.json.link.id}/retry`, 'boss'))
      .status,
  ).toBe(409);
});

test('cost plus a margin: the sister’s order priced at the product’s cost raised by the rule’s margin', async () => {
  expect(
    (
      await call('PATCH', `/api/v1/models/inter_company.rule/${ids['rule']}`, 'boss', {
        pricing: 'cost_plus',
        markup: '-5',
      })
    ).status,
  ).toBeGreaterThanOrEqual(400);
  const patched = await call('PATCH', `/api/v1/models/inter_company.rule/${ids['rule']}`, 'boss', {
    pricing: 'cost_plus',
    markup: '10',
  });
  expect(patched.status, JSON.stringify(patched.json)).toBe(200);
  await sql('UPDATE product_product SET standard_price = 100 WHERE id = $1', [ids['product']]);
  const po = await confirmedPurchase(ids['meghnaContact'] as number, '5', '120');
  await drain();
  const link = (await links()).find(
    (l) => l.source_model === 'purchase.order' && l.source_id === po,
  );
  expect(link?.state).toBe('made');
  const [line] = await sql<{ price_unit: string }>(
    'SELECT price_unit::text FROM sale_order_line WHERE order_id = $1',
    [link?.target_id],
  );
  expect(Number(line?.price_unit)).toBe(110);
});

test('a rule that confirms: the sister’s sales order is confirmed as the rule’s user, and said so', async () => {
  const patched = await call('PATCH', `/api/v1/models/inter_company.rule/${ids['rule']}`, 'boss', {
    confirm: true,
    pricing: 'source',
  });
  expect(patched.status, JSON.stringify(patched.json)).toBe(200);
  const po = await confirmedPurchase(ids['meghnaContact'] as number, '2', '120');
  await drain();
  const link = (await links()).find(
    (l) => l.source_model === 'purchase.order' && l.source_id === po,
  );
  expect(link?.state).toBe('made');
  const [order] = await sql<{ state: string }>('SELECT state FROM sale_order WHERE id = $1', [
    link?.target_id,
  ]);
  expect(order?.state).toBe('sale');
  const said = await notes('sale.order', Number(link?.target_id));
  expect(said.join(' ')).toContain(', confirmed.');
  expect(said.join(' ')).not.toContain('Left to confirm');
});
