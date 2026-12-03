/**
 * Appointments ↔ Pipeline (RFC 0041 item 7, part 3) on real PostgreSQL: an appointment booked by somebody new
 * becomes a deal for the team that takes enquiries — given to a member by the team's rule —, once per person and
 * appointment type; somebody already known books without a deal.
 */
import { configureAppointments } from '@kosh/appointment';
import { crmWorker } from '@kosh/crm';
import { type TestInstallation, testInstallation } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { appointmentCrm, appointmentCrmWorker } from '../src/index.js';

let erp: TestInstallation;
let drain: () => Promise<void>;
// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, as: string, payload?: unknown) =>
  (await erp.call(method, url, as, payload)) as { status: number; json: Json };
const visit = async (method: 'GET' | 'POST', url: string, payload?: unknown) => {
  const res = await erp.host.server.app.inject({
    method,
    url,
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  return { status: res.statusCode, json: (res.body === '' ? null : res.json()) as Json };
};
const sql = <T>(text: string, params: unknown[] = []) =>
  erp.host.server.driver.query<T & Record<string, unknown>>({ text, params });
const make = async (model: string, as: string, values: Record<string, unknown>) => {
  const made = await call('POST', `/api/v1/models/${model}`, as, values);
  expect(made.status, `${model}: ${JSON.stringify(made.json)}`).toBe(201);
  return made.json.id as number;
};
const ids: Record<string, number> = {};
let base = '';
const today = new Date().toISOString().slice(0, 10);
const free = async () =>
  (await visit('GET', `${base}/slots?from=${today}&days=14`)).json.slots as string[];
const deals = () =>
  sql<{
    name: string;
    email: string;
    team: number | null;
    salesperson: number | null;
    source: string;
  }>(
    'SELECT name, email, team_id AS team, salesperson_id AS salesperson, source FROM crm_deal WHERE appointment_id IS NOT NULL ORDER BY id',
  );

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  configureAppointments({ mailer: undefined });
  erp = await testInstallation({
    modules: [appointmentCrm],
    users: {
      mona: ['appointment.manager', 'crm.manager'],
      rafi: ['appointment.user', 'crm.user'],
    },
    company: { name: 'Padma Traders', currency: 'BDT' },
  });
  const workers = [
    appointmentCrmWorker({ shutro: erp.host.server.shutro }),
    crmWorker({ shutro: erp.host.server.shutro }),
  ];
  drain = async () => {
    for (let round = 0; round < 3; round += 1) for (const w of workers) await w.drain();
  };
  ids['rafi'] = Number(
    (await sql<{ id: number }>("SELECT id FROM res_users WHERE login = 'rafi'"))[0]?.id,
  );
  ids['team'] = await make('crm.team', 'mona', {
    name: 'Field sales',
    assignment: 'turn',
    intake: true,
    members: { set: [ids['rafi']] },
  });
  ids['type'] = await make('appointment.type', 'mona', {
    name: 'Product demonstration',
    published: true,
    noticeHours: 0,
    hosts: { set: [ids['rafi']] },
  });
  const [t] = await sql<{ key: string }>('SELECT key FROM appointment_type WHERE id = $1', [
    ids['type'],
  ]);
  base = `/api/v1/public/appointments/${t?.key}`;
  // Somebody the company knows already.
  await make('res.partner', 'mona', { name: 'Old Customer', email: 'old@example.com' });
}, 300_000);

afterAll(async () => {
  await erp?.close();
});

test('somebody new books: a deal for the team that takes enquiries, given to its member', async () => {
  const slots = await free();
  const made = await visit('POST', `${base}/book`, {
    start: slots[0],
    name: 'Farhana Akter',
    email: 'farhana@example.com',
    phone: '01711000000',
    note: 'Interested in Stockroom.',
  });
  expect(made.status, JSON.stringify(made.json)).toBe(200);
  await drain();
  expect(await deals()).toEqual([
    {
      name: 'Product demonstration — Farhana Akter',
      email: 'farhana@example.com',
      team: ids['team'],
      salesperson: ids['rafi'],
      source: 'website',
    },
  ]);
  // Drained again: once.
  await drain();
  expect(await deals()).toHaveLength(1);
});

test('the same person and type again: the same enquiry; somebody known: no deal', async () => {
  const slots = await free();
  // Their contact exists now, so the second booking is not somebody new.
  expect(
    (
      await visit('POST', `${base}/book`, {
        start: slots[0],
        name: 'Farhana Akter',
        email: 'farhana@example.com',
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await visit('POST', `${base}/book`, {
        start: slots[1],
        name: 'Old Customer',
        email: 'old@example.com',
      })
    ).status,
  ).toBe(200);
  await drain();
  expect(await deals()).toHaveLength(1);
  // Nobody points a deal at another appointment by hand.
  const [deal] = await sql<{ id: number }>(
    'SELECT id FROM crm_deal WHERE appointment_id IS NOT NULL',
  );
  expect(
    (await call('PATCH', `/api/v1/models/crm.deal/${deal?.id}`, 'mona', { appointment: null }))
      .status,
  ).toBe(403);
});
