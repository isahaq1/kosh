/**
 * The Hiring ↔ Agenda bridge on real PostgreSQL (RFC 0021, Hiring step 2): Schedule interview on an applicant, the
 * event titled after them, counted on the application, and the link hidden from people outside Hiring.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { calendarApp } from '@kosh/calendar';
import { recruitment } from '@kosh/recruitment';
import {
  type AppHost,
  applyApps,
  base,
  createAppHost,
  installBase,
  installDefaults,
  prepareApps,
  recordInstalledApps,
} from '@kosh/server';
import { type Driver, orm, pg } from '@kosh/server/orm';
import { type TestDatabase, testDatabase } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { recruitmentCalendar } from '../src/index.js';

const PASSWORD = 'correct horse battery';
const catalogue = [base, recruitment, calendarApp, recruitmentCalendar];

let container: TestDatabase;
let driver: Driver;
let dir: string;
let host: AppHost;
let company: number;
let applicant: number;
const tokens = new Map<string, string>();

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
async function call(
  method: 'GET' | 'POST' | 'PATCH',
  url: string,
  as: string,
  payload?: unknown,
): Promise<{ status: number; json: Json }> {
  let token = tokens.get(as);
  if (token === undefined) {
    const login = await host.server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { login: as, password: PASSWORD },
    });
    token = (login.json() as { token: string }).token;
    tokens.set(as, token);
  }
  const res = await host.server.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return { status: res.statusCode, json: res.body === '' ? null : res.json() };
}

beforeAll(async () => {
  container = await testDatabase();
  driver = pg.createDriver({
    url: container.getConnectionUri(),
    max: 4,
    parseNumeric: orm.toDecimal,
  });
  dir = await mkdtemp(join(tmpdir(), 'kosh-recruitment-calendar-'));
  await recordInstalledApps(driver, [], [], 'test');
  await applyApps(
    await prepareApps({ driver, catalogue, change: { install: ['recruitment', 'calendar'] }, dir }),
    {
      driver,
      dir,
      actor: 'test',
    },
  );
  host = await createAppHost({
    databaseUrl: container.getConnectionUri(),
    catalogue,
    migrationsDir: dir,
    logger: false,
    listen: false,
    auth: { secureCookies: false, cacheMs: 0, loginLimit: 0 },
    rateLimit: { max: 0, timeWindow: '1 minute' },
  });
  const auth = host.server.auth;
  if (auth === undefined) throw new Error('base is installed');
  ({ company } = await installBase(host.server.shutro, auth, {
    company: { name: 'Padma Traders', currency: 'BDT' },
    admin: { login: 'admin', name: 'Administrator', password: PASSWORD },
  }));
  await installDefaults(host.server.shutro, host.server.registry.loaded.modules, { company });
  for (const [login, groups] of [
    ['dina', ['recruitment_calendar.user', 'hiring.manager']],
    ['tania', ['calendar.user']],
  ] as const)
    await auth.createUser({
      login,
      name: login,
      password: PASSWORD,
      company,
      companies: [company],
      groups: [...groups],
    });
  const opening = (
    await call('POST', '/api/v1/models/hiring.opening', 'dina', {
      name: 'Accountant',
      headcount: 1,
    })
  ).json.id as number;
  const made = await call('POST', '/api/v1/models/hiring.applicant', 'dina', {
    name: 'Nusrat Jahan',
    email: 'nusrat@example.test',
    opening,
  });
  expect(made.status, JSON.stringify(made.json)).toBe(201);
  applicant = made.json.id as number;
}, 180_000);

afterAll(async () => {
  await host?.close();
  await driver?.end();
  await container?.stop();
  await rm(dir, { recursive: true, force: true });
});

const E = '/api/v1/models/calendar.event';

test('the applicant form schedules an interview filled from the applicant and counts them', async () => {
  const views = await call('GET', '/api/v1/views/hiring.applicant.form', 'dina');
  expect(views.status, JSON.stringify(views.json)).toBe(200);
  const view = views.json.view ?? views.json;
  const button = view.header.buttons.find((b: { id: string }) => b.id === 'schedule_interview');
  expect(button.open).toMatchObject({
    model: 'calendar.event',
    values: { applicant: { $record: 'id' } },
  });
  const related = view.sheet.find((n: { id: string }) => n.id === 'related');
  expect(related.children.map((c: { id: string }) => c.id)).toContain('applicant_interviews');
});

test('choosing the applicant titles an untitled event, and leaves a typed title alone', async () => {
  const titled = await call('POST', `${E}/onchange`, 'dina', {
    values: { applicant },
    changed: ['applicant'],
  });
  expect(titled.status, JSON.stringify(titled.json)).toBe(200);
  expect(titled.json.values.name).toBe('Interview: Nusrat Jahan');
  const kept = await call('POST', `${E}/onchange`, 'dina', {
    values: { applicant, name: 'Second round' },
    changed: ['applicant'],
  });
  expect(kept.json.values.name ?? 'Second round').toBe('Second round');
});

test('the interview counts on the application; people outside Hiring do not see whom it interviews', async () => {
  const event = await call('POST', E, 'dina', {
    name: 'Interview: Nusrat Jahan',
    start: '2026-12-20T04:00:00.000Z',
    stop: '2026-12-20T05:00:00.000Z',
    applicant,
    privacy: 'public',
  });
  expect(event.status, JSON.stringify(event.json)).toBe(201);
  const read = await call(
    'GET',
    `/api/v1/models/hiring.applicant/${applicant}?fields=interviews`,
    'dina',
  );
  expect(read.json.interviews).toHaveLength(1);

  // An Agenda user outside Hiring sees the public event, not the applicant it is about.
  const seen = await call('GET', `${E}/${event.json.id}`, 'tania');
  expect(seen.status).toBe(200);
  expect(seen.json.name).toBe('Interview: Nusrat Jahan');
  expect(seen.json).not.toHaveProperty('applicant');
  expect((await call('GET', `${E}/${event.json.id}?fields=applicant`, 'tania')).status).toBe(403);

  // A cancelled interview no longer counts on the tile.
  expect((await call('POST', `${E}/${event.json.id}/transitions/cancel`, 'dina')).status).toBe(200);
  const live = await call(
    'GET',
    `${E}?filter=${encodeURIComponent(JSON.stringify({ applicant, state: { ne: 'cancelled' } }))}&count=true`,
    'dina',
  );
  expect(live.json.count).toBe(0);
});
