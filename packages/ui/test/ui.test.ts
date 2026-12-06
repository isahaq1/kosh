import { describe, expect, test } from 'vitest';
import {
  ApiError,
  createDefaultRegistry,
  createFormatter,
  createKoshApi,
  directionOf,
  RegistryError,
} from '../src/index.js';

describe('registry', () => {
  test('defaults are registered; replacing needs { replace: true }', () => {
    const registry = createDefaultRegistry();
    expect(registry.view('list')).toBeDefined();
    expect(registry.form()).toBeDefined();
    const Custom = () => null;
    expect(() => registry.registerWidget('badge', Custom)).toThrow(RegistryError);
    registry.registerWidget('badge', Custom, { replace: true });
    expect(
      registry.widget(
        { kind: 'field', id: 'x', field: 'x', widget: 'badge' },
        { key: 'x', kind: 'char', label: 'X', required: false, readonly: false },
      ),
    ).toBe(Custom);
    // Unknown widget names fall back to the field kind, then to plain text.
    const char = registry.widget(
      { kind: 'field', id: 'y', field: 'y', widget: 'nope' },
      { key: 'y', kind: 'weird', label: 'Y', required: false, readonly: false },
    );
    expect(char).toBe(
      registry.widget(
        { kind: 'field', id: 'y', field: 'y' },
        { key: 'y', kind: 'char', label: 'Y', required: false, readonly: false },
      ),
    );
    // Clones are independent.
    const copy = registry.clone();
    copy.registerComponent('approvals.Panel', Custom);
    expect(registry.component('approvals.Panel')).toBeUndefined();
  });

  test('pages (what client actions open) are registered by name', () => {
    const registry = createDefaultRegistry();
    const Page = () => null;
    registry.registerPage('settings.Apps', Page);
    expect(registry.page('settings.Apps')).toBe(Page);
    expect(() => registry.registerPage('settings.Apps', Page)).toThrow(RegistryError);
    expect(registry.clone().page('settings.Apps')).toBe(Page);
  });
});

describe('formatting', () => {
  test('exact decimals grouped per locale, never through floats', () => {
    const en = createFormatter('en_US', 'UTC');
    expect(en.decimal('750000.00')).toBe('750,000');
    expect(en.decimal('12345678901234567890.25')).toBe('12,345,678,901,234,567,890.25');
    expect(en.decimal('-0.10', 2)).toBe('-0.10');
    // South Asian grouping, and Bengali digits on request.
    expect(createFormatter('bn_BD', 'Asia/Dhaka').decimal('750000.5')).toBe('7,50,000.5');
    expect(createFormatter('bn_BD', 'Asia/Dhaka', { nativeDigits: true }).decimal('750000.5')).toBe(
      '৭,৫০,০০০.৫',
    );
  });
  test('dates are calendar dates; datetimes in the user time zone', () => {
    const f = createFormatter('en_US', 'Asia/Dhaka');
    expect(f.date('2026-10-18')).toBe('Oct 18, 2026');
    expect(f.datetime('2026-10-18T20:30:00Z')).toBe('Oct 19, 2026, 2:30 AM');
  });
  test('text direction', () => {
    expect(directionOf('ar')).toBe('rtl');
    expect(directionOf('bn-BD')).toBe('ltr');
    expect(directionOf('ur_PK')).toBe('rtl');
  });
});

describe('api client', () => {
  test('a server failure shows its reference; a refusal does not; a proxy answer keeps the echoed id', () => {
    const failed = new ApiError({
      type: 'https://kosh.dev/problems/internal',
      title: 'Internal error',
      status: 500,
      detail: 'The server failed.',
      requestId: '3f2a9c1e-77b0-4c1d-9a4e-0b1c2d3e4f50',
    });
    expect(failed.message).toBe('The server failed. (#3f2a9c1e)');
    expect(failed.reference).toBe('3f2a9c1e');
    const refused = new ApiError({
      type: 'https://kosh.dev/problems/validation',
      title: 'Invalid',
      status: 422,
      detail: 'Name is required.',
      requestId: 'abcdef0123',
    });
    expect(refused.message).toBe('Name is required.');
  });

  test('a 502 from a proxy carries the request id the response echoed', async () => {
    const api = createKoshApi({
      storage: { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
      fetch: (async () =>
        new Response('Bad gateway', {
          status: 502,
          headers: { 'x-request-id': 'deadbeef-0000' },
        })) as unknown as typeof fetch,
    });
    const error = await api.list('res.partner', { fields: ['name'] }).catch((e: unknown) => e);
    expect((error as ApiError).message).toBe('Bad gateway (#deadbeef)');
  });

  test('sends the CSRF token after sign-in, the company and language; problems become ApiError', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const store = new Map<string, string>();
    const api = createKoshApi({
      storage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => void store.set(k, v),
        removeItem: (k) => void store.delete(k),
      },
      fetch: (async (url: string, init: RequestInit) => {
        calls.push({ url, init });
        if (url.endsWith('/auth/login'))
          return new Response(
            JSON.stringify({ token: 't', csrfToken: 'csrf-1', twoFactorRequired: false }),
            { status: 200 },
          );
        if (url.includes('/models/res.partner/9'))
          return new Response(
            JSON.stringify({
              type: 'https://kosh.dev/problems/stale-record',
              title: 'Changed',
              status: 412,
              detail: 'Changed since read.',
            }),
            { status: 412 },
          );
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { etag: '"1"' },
        });
      }) as typeof fetch,
    });
    await api.login('rahim', 'pw');
    api.setCompany(2);
    api.setLanguage('bn_BD');
    await api.list('res.partner', { filter: { name: 'x' }, fields: ['name'] });
    const error = await api.update('res.partner', 9, { name: 'y' }, '"5"').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).kind).toBe('stale-record');
    const patch = calls.find((c) => c.init.method === 'PATCH');
    expect(patch?.init.headers).toMatchObject({
      'x-csrf-token': 'csrf-1',
      'x-company': '2',
      'accept-language': 'bn-BD',
      'if-match': '"5"',
    });
    const list = calls.find((c) => c.url.includes('/models/res.partner?'));
    expect(decodeURIComponent(list?.url ?? '')).toContain('filter={"name":"x"}');
    expect(list?.init.headers).not.toHaveProperty('x-csrf-token'); // GET
    expect(store.get('kosh.csrf')).toBe('csrf-1'); // kept for reloads and the other tabs (localStorage)
    // Every request says where the person is: the server's "today" is theirs (not UTC's).
    const here = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(patch?.init.headers).toMatchObject({ 'x-timezone': here });
    expect(list?.init.headers).toMatchObject({ 'x-timezone': here });
  });

  test('a cookie session without its CSRF token (a new tab): renewed once for the requests that need it, then sent again', async () => {
    const store = new Map<string, string>();
    const sent: (string | undefined)[] = [];
    let renewals = 0;
    let valid = 'server-side';
    const api = createKoshApi({
      storage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => void store.set(k, v),
        removeItem: (k) => void store.delete(k),
      },
      fetch: (async (url: string, init: RequestInit) => {
        const headers = (init.headers ?? {}) as Record<string, string>;
        if (url.endsWith('/api/v1/auth/csrf')) {
          if (headers['x-kosh-csrf'] !== 'renew') return new Response('{}', { status: 400 });
          renewals += 1;
          valid = `renewed-${renewals}`;
          await new Promise((r) => setTimeout(r, 5));
          return new Response(JSON.stringify({ csrfToken: valid }), { status: 200 });
        }
        sent.push(headers['x-csrf-token']);
        if (headers['x-csrf-token'] !== valid)
          return new Response(
            JSON.stringify({
              type: 'https://kosh.dev/problems/csrf',
              title: 'CSRF check failed',
              status: 403,
              detail:
                'Cookie-authenticated requests that change data need the X-CSRF-Token header.',
            }),
            { status: 403 },
          );
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }) as typeof fetch,
    });
    // Six overview cards at once, as a dashboard asks: one renewal, each sent again with it.
    const answers = await Promise.all(
      Array.from({ length: 6 }, () => api.call<{ ok: boolean }>('POST', '/api/v1/reporting/x', {})),
    );
    expect(answers.every((a) => a.ok)).toBe(true);
    expect(renewals).toBe(1);
    expect(store.get('kosh.csrf')).toBe('renewed-1');
    expect(sent.filter((t) => t === 'renewed-1')).toHaveLength(6);
    // A token another tab renewed is read from the shared storage and sent as it is.
    valid = 'other';
    store.set('kosh.csrf', 'other');
    expect((await api.call<{ ok: boolean }>('POST', '/api/v1/reporting/x', {})).ok).toBe(true);
  });
});

test('lakh and crore grouping for companies that ask for it (RFC 0016)', () => {
  expect(createFormatter('en_US', 'UTC', { grouping: 'lakh' }).decimal('12345678.50')).toBe(
    '1,23,45,678.5',
  );
  expect(createFormatter('en_US', 'UTC').decimal('12345678.50')).toBe('12,345,678.5');
  // Bangla groups by lakh already.
  expect(createFormatter('bn_BD', 'UTC').decimal('12345678')).toBe('1,23,45,678');
});
