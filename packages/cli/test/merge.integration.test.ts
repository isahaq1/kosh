/**
 * Duplicates and merging (RFC 0036 §2.3) on a served installation with Contacts and Accounting: contacts that share
 * an email are found; merging moves every link — a child contact, a draft invoice, the contacts invited to a
 * repeating Agenda event (many-to-many) — to the contact kept and archives the other; Undo puts each back; a contact with a posted invoice is not merged (posted entries keep their partner)
 * and nothing is left half-done; only an Administrator looks, merges and undoes.
 */
import { accounting, installChart } from '@kosh/accounting';
import { calendarApp } from '@kosh/calendar';
import { base } from '@kosh/server';
import type { Env } from '@kosh/server/orm';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { settings } from '@kosh/settings';
import { afterAll, beforeAll, expect, test } from 'vitest';

let erp: TestInstallation;
let keep = 0;
let duplicate = 0;
let child = 0;
let invoice = 0;
/** Repeating events inviting the duplicate alone, and the duplicate with the contact kept. */
let alone = 0;
let both = 0;

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
type Loose = {
  search(q: unknown): Promise<{ ids: number[] }>;
  create(v: unknown): Promise<{ ids: number[]; post(): Promise<void> }>;
  browse(ids: number[]): { post(): Promise<void> };
};
const model = (env: Env, name: string) => env.model(name as never) as unknown as Loose;
const system = <T>(fn: (env: Env) => Promise<T>) =>
  erp.host.server.shutro.bootstrap({ reason: 'test', company: erp.company }, fn);
/** The partner each record points at, and whether the duplicate is active. */
const links = () =>
  system(async (env) => {
    const [row] = await env.sql<{ parent: number; partner: number; active: boolean }>`
      SELECT (SELECT parent_id FROM res_partner WHERE id = ${child}) AS parent,
             (SELECT partner_id FROM account_move WHERE id = ${invoice}) AS partner,
             (SELECT active FROM res_partner WHERE id = ${duplicate}) AS active`;
    return row;
  });
/** The contacts invited to each repeating event, sorted. */
const invited = () =>
  system(async (env) => {
    const loaded = await (
      env.model('calendar.recurrence' as never) as unknown as {
        browse(ids: number[]): {
          load(spec: {
            contacts: true;
          }): Promise<Iterable<{ id: number; contacts: Iterable<{ id: number }> }>>;
        };
      }
    )
      .browse([alone, both])
      .load({ contacts: true });
    const rows = [...loaded].map((r) => ({ id: r.id, contacts: [...r.contacts].map((c) => c.id) }));
    const of = (id: number) =>
      (rows.find((x) => x.id === id)?.contacts ?? []).sort((x, y) => x - y);
    return { alone: of(alone), both: of(both) };
  });

beforeAll(async () => {
  erp = await testInstallation({
    modules: [base, settings, accounting, calendarApp],
    users: {
      maria: ['account.manager', 'contacts.manager'],
      // A Contacts manager given the Duplicates manager role: merges contacts, not products, runs no checks.
      rumi: ['contacts.manager', 'settings.duplicates'],
    },
  });
  await system(async (env) => {
    await installChart(env as never, 'generic');
    const partners = model(env, 'res.partner');
    [keep] = (
      await partners.create([
        { name: 'Meghna Stores', isCompany: true, email: 'accounts@meghna.example' },
      ])
    ).ids as [number];
    [duplicate] = (
      await partners.create([
        { name: 'Meghna Store', isCompany: true, email: 'Accounts@Meghna.example' },
      ])
    ).ids as [number];
    [child] = (await partners.create([{ name: 'Rina Akter', parent: duplicate }])).ids as [number];
    await partners.create([{ name: 'Somebody Else', email: 'else@example.com' }]);
    const repeating = model(env, 'calendar.recurrence');
    const [{ id: organizer } = { id: 0 }] = await env.sql<{ id: number }>`
      SELECT id FROM res_users WHERE login = 'admin'`;
    const when = {
      count: 4,
      start: new Date('2026-12-07T04:00:00Z'),
      stop: new Date('2026-12-07T05:00:00Z'),
    };
    [alone] = (
      await repeating.create([
        { name: 'Weekly order call', ...when, organizer, contacts: { set: [duplicate] } },
      ])
    ).ids as [number];
    [both] = (
      await repeating.create([
        { name: 'Monthly review', ...when, organizer, contacts: { set: [duplicate, keep] } },
      ])
    ).ids as [number];
    const [journal] = (await model(env, 'account.journal').search({ where: { type: 'sale' } })).ids;
    const [income] = (await model(env, 'account.account').search({ where: { code: '4000' } })).ids;
    const [{ currency_id: currency } = { currency_id: 0 }] = await env.sql<{ currency_id: number }>`
      SELECT currency_id FROM res_company WHERE id = ${erp.company}`;
    [invoice] = (
      await model(env, 'account.move').create([
        {
          kind: 'out_invoice',
          journal,
          partner: duplicate,
          currency,
          date: '2026-11-01',
          lines: {
            create: [
              {
                lineKind: 'product',
                name: 'Rice',
                quantity: '1',
                priceUnit: '500',
                account: income,
              },
            ],
          },
        },
      ])
    ).ids as [number];
    await env.flush();
  });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('contacts that share an email are found, whatever its case; only an Administrator looks', async () => {
  expect((await call('GET', '/api/v1/settings/duplicates', 'maria')).status).toBe(403);
  const found = await call('GET', '/api/v1/settings/duplicates', 'admin');
  expect(found.status, JSON.stringify(found.json)).toBe(200);
  const byEmail = found.json.groups.filter((g: { key: string }) => g.key === 'Email');
  expect(byEmail).toHaveLength(1);
  expect(byEmail[0]).toMatchObject({
    model: 'res.partner',
    label: 'Contact',
    value: 'accounts@meghna.example',
  });
  expect(byEmail[0].records.map((r: { id: number }) => r.id).sort()).toEqual(
    [keep, duplicate].sort(),
  );
  // Their names differ ("Stores" / "Store"): not a duplicate by name.
  expect(found.json.groups.some((g: { key: string }) => g.key === 'Name')).toBe(false);
});

test('a merge moves every link to the contact kept and archives the other; Undo puts each back', {
  retry: 0,
}, async () => {
  expect(await links()).toEqual({ parent: duplicate, partner: duplicate, active: true });
  const refusedFor = await call('POST', '/api/v1/settings/duplicates/merge', 'maria', {
    model: 'res.partner',
    keep,
    merge: [duplicate],
  });
  expect(refusedFor.status).toBe(403);
  const notMerged = await call('POST', '/api/v1/settings/duplicates/merge', 'admin', {
    model: 'account.move',
    keep: 1,
    merge: [2],
  });
  expect(notMerged.status).toBe(400);

  const merged = await call('POST', '/api/v1/settings/duplicates/merge', 'admin', {
    model: 'res.partner',
    keep,
    merge: [duplicate],
  });
  expect(merged.status, JSON.stringify(merged.json)).toBe(200);
  expect(merged.json.moved['res.partner']).toBe(1);
  expect(merged.json.moved['account.move']).toBe(1);
  expect(merged.json.moved['calendar.recurrence']).toBe(2);
  expect(await links()).toEqual({ parent: keep, partner: keep, active: false });
  // The record kept takes the duplicate's place in each set, once.
  expect(await invited()).toEqual({ alone: [keep], both: [keep] });
  // No longer a duplicate.
  const after = await call('GET', '/api/v1/settings/duplicates', 'admin');
  expect(after.json.groups.filter((g: { key: string }) => g.key === 'Email')).toHaveLength(0);

  const log = await call('GET', '/api/v1/settings/merges', 'admin');
  expect(log.status, JSON.stringify(log.json)).toBe(200);
  expect(log.json.merges[0]).toMatchObject({
    id: merged.json.id,
    model: 'res.partner',
    keep,
    merged: [duplicate],
    canUndo: true,
  });
  expect(
    (await call('POST', `/api/v1/settings/merges/${merged.json.id}/undo`, 'maria')).status,
  ).toBe(403);
  const undone = await call('POST', `/api/v1/settings/merges/${merged.json.id}/undo`, 'admin');
  expect(undone.status, JSON.stringify(undone.json)).toBe(200);
  expect(await links()).toEqual({ parent: duplicate, partner: duplicate, active: true });
  // Back as they were: the contact kept stays only where it was invited before.
  expect(await invited()).toEqual({
    alone: [duplicate],
    both: [keep, duplicate].sort((a, b) => a - b),
  });
  const twice = await call('POST', `/api/v1/settings/merges/${merged.json.id}/undo`, 'admin');
  expect(twice.status).toBe(409);
});

test('a Duplicates manager merges the records they may change, and undoes it; not the checks, not products', {
  retry: 0,
}, async () => {
  const page = await call('GET', '/api/v1/settings/data-health', 'rumi');
  expect(page.status, JSON.stringify(page.json)).toBe(200);
  expect(page.json).toEqual({ last: null, checks: false });
  expect((await call('POST', '/api/v1/settings/data-health/run', 'rumi', {})).status).toBe(403);
  const found = await call('GET', '/api/v1/settings/duplicates', 'rumi');
  expect(found.status).toBe(200);
  expect(found.json.groups.some((g: { key: string }) => g.key === 'Email')).toBe(true);
  expect(found.json.groups.every((g: { model: string }) => g.model === 'res.partner')).toBe(true);
  const products = await call('POST', '/api/v1/settings/duplicates/merge', 'rumi', {
    model: 'product.product',
    keep: 1,
    merge: [2],
  });
  expect(products.status).toBe(403);

  const merged = await call('POST', '/api/v1/settings/duplicates/merge', 'rumi', {
    model: 'res.partner',
    keep,
    merge: [duplicate],
  });
  expect(merged.status, JSON.stringify(merged.json)).toBe(200);
  // Links in Accounting moved too, as the system.
  expect(await links()).toEqual({ parent: keep, partner: keep, active: false });
  const log = await call('GET', '/api/v1/settings/merges', 'rumi');
  expect(log.status, JSON.stringify(log.json)).toBe(200);
  expect(log.json.merges[0]).toMatchObject({ id: merged.json.id, canUndo: true });
  expect(
    (await call('POST', `/api/v1/settings/merges/${merged.json.id}/undo`, 'maria')).status,
  ).toBe(403);
  const undone = await call('POST', `/api/v1/settings/merges/${merged.json.id}/undo`, 'rumi');
  expect(undone.status, JSON.stringify(undone.json)).toBe(200);
  expect(await links()).toEqual({ parent: duplicate, partner: duplicate, active: true });
});

test('a contact with a posted invoice is not merged, and nothing is left half-done', {
  retry: 0,
}, async () => {
  await system(async (env) => {
    await model(env, 'account.move').browse([invoice]).post();
    await env.flush();
  });
  const refused = await call('POST', '/api/v1/settings/duplicates/merge', 'admin', {
    model: 'res.partner',
    keep,
    merge: [duplicate],
  });
  expect(refused.status, JSON.stringify(refused.json)).toBe(409);
  expect(refused.json.type).toContain('merge-refused');
  expect(refused.json.detail).toContain('cannot be moved to the record kept');
  // The child contact moved first was rolled back with the rest.
  expect(await links()).toEqual({ parent: duplicate, partner: duplicate, active: true });
});
