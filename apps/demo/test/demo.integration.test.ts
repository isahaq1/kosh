/**
 * The demo data (RFC 0008 §5.8) on real PostgreSQL: every app installed with its bridges, the demo loaded once
 * (a second run adds nothing), made by the demo users so that the API shows it to them: orders at every stage,
 * approvals waiting, posted and paid invoices, draft invoices from the orders, projects with timesheets.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AppHost,
  applyApps,
  createAppHost,
  DEMO_PASSWORD,
  installBase,
  installDefaults,
  installDemo,
  prepareApps,
  recordInstalledApps,
} from '@kosh/server';
import { type Driver, orm, pg } from '@kosh/server/orm';
import { type TestDatabase, testDatabase } from '@kosh/server/testing';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { DEMO_APPS, demoCatalogue } from '../src/catalogue.js';

let container: TestDatabase;
let driver: Driver;
let dir: string;
let host: AppHost;
let company: number;
let loaded: { module: string; summary: string }[];
/** The tables the demo left empty, measured right after it loaded (before the tests sign anyone in). */
const emptyAfterDemo: string[] = [];
const tokens = new Map<string, string>();

// biome-ignore lint/suspicious/noExplicitAny: test assertions read untyped JSON responses
type Json = any;
async function get(url: string, as: string): Promise<Json> {
  let token = tokens.get(as);
  if (token === undefined) {
    const login = await host.server.app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { login: as, password: DEMO_PASSWORD },
    });
    token = (login.json() as { token: string }).token;
    tokens.set(as, token);
  }
  const res = await host.server.app.inject({
    method: 'GET',
    url,
    headers: { authorization: `Bearer ${token}` },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json();
}
const filter = (where: unknown) => `filter=${encodeURIComponent(JSON.stringify(where))}`;

beforeAll(async () => {
  process.env['KOSH_SCHEDULES'] = 'off';
  container = await testDatabase();
  driver = pg.createDriver({
    url: container.getConnectionUri(),
    max: 4,
    parseNumeric: orm.toDecimal,
  });
  dir = await mkdtemp(join(tmpdir(), 'kosh-demo-'));
  // A file store, as the demo app has: seeders attach files (documents, a message's file) when there is one.
  process.env['KOSH_STORAGE_DIR'] = await mkdtemp(join(tmpdir(), 'kosh-demo-files-'));
  const catalogue = demoCatalogue();
  await recordInstalledApps(driver, [], [], 'test');
  await applyApps(
    await prepareApps({ driver, catalogue, change: { install: [...DEMO_APPS] }, dir }),
    { driver, dir, actor: 'test' },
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
    admin: { login: 'admin', name: 'Administrator', password: DEMO_PASSWORD },
  }));
  await installDefaults(host.server.shutro, host.server.registry.loaded.modules, { company });
  loaded = await installDemo({
    shutro: host.server.shutro,
    auth,
    driver: host.server.driver,
    modules: host.server.registry.loaded.modules,
    company,
  });
  for (const { t } of await driver.query<{ t: string }>({
    text: "SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1",
    params: [],
  })) {
    const [row] = await driver.query<{ any: boolean }>({
      text: `SELECT EXISTS (SELECT 1 FROM "${t}") AS any`,
      params: [],
    });
    if (row?.any !== true) emptyAfterDemo.push(t);
  }
}, 300_000);

afterAll(async () => {
  await host?.close();
  await driver?.end();
  await container?.stop();
  await rm(dir, { recursive: true, force: true });
});

test('every app with demo data loaded it, once', async () => {
  // In dependency order (the registry's): an app after the apps it reads from, a bridge after both of its apps.
  const order = loaded.map((l) => l.module);
  expect([...order].sort()).toEqual([
    'account_asset',
    'account_budget',
    'account_cheque',
    'account_consolidation',
    'account_deferral',
    'accounting',
    'appointment',
    'approvals',
    'attendance',
    'automation',
    'calendar',
    'contacts',
    'crm',
    'documents',
    'elearning',
    'elearning_hr',
    'event',
    'expense',
    'field_service',
    'fleet',
    'helpdesk',
    'hr',
    'hr_accrual',
    'hr_appraisal',
    'hr_onboarding',
    'hr_referral',
    'indent',
    'inter_company',
    'knowledge',
    'l10n_bd',
    'livechat',
    'livechat_crm',
    'livechat_helpdesk',
    'loyalty',
    'maintenance',
    'maintenance_stock',
    'marketing',
    'marketing_journey',
    'marketing_social',
    'messaging',
    'notify',
    'payment',
    'payroll',
    'portal',
    'pos',
    'product',
    'production',
    'production_account',
    'production_floor',
    'production_subcontract',
    'project',
    'project_account',
    'project_billing',
    'project_purchase',
    'purchase',
    'purchase_account',
    'purchase_stock',
    'quality',
    'quality_production',
    'quality_stock',
    'recruitment',
    'rental',
    'repair',
    'reporting',
    'sale_account',
    'sale_commission',
    'sale_project',
    'sale_stock',
    'sales',
    'settings',
    'sign',
    'stock',
    'stock_account',
    'stock_barcode',
    'subscription',
    'survey',
    'todo',
    'trade_finance',
    'trade_finance_account',
    'voip',
    'website',
    'website_sale',
    'worktime',
  ]);
  for (const [app, bridge] of [
    ['sales', 'sale_account'],
    ['purchase', 'purchase_account'],
    ['project', 'sale_project'],
    ['stock', 'sale_stock'],
    ['stock', 'production'],
    ['purchase', 'purchase_stock'],
    ['contacts', 'sales'],
    ['hr', 'expense'],
    ['hr', 'attendance'],
    ['attendance', 'payroll'],
  ])
    expect(order.indexOf(app as string)).toBeLessThan(order.indexOf(bridge as string));
  const auth = host.server.auth;
  if (auth === undefined) throw new Error('base is installed');
  const again = await installDemo({
    shutro: host.server.shutro,
    auth,
    driver: host.server.driver,
    modules: host.server.registry.loaded.modules,
    company,
  });
  expect(again).toEqual([]);
  const marks = await driver.query<{ n: string }>({
    text: 'SELECT count(*)::text AS n FROM kosh_module WHERE demo_at IS NOT NULL',
    params: [],
  });
  expect(Number(marks[0]?.n)).toBe(83);
});

test('the salesperson sees the orders and the invoices made from them; the buyer the approvals', async () => {
  const orders = await get('/api/v1/models/sale.order?fields=state&order=id+asc', 'rahim');
  expect(orders.items.map((o: Json) => o.state)).toEqual([
    'sale',
    'sale',
    'sale',
    'sent',
    'draft',
    // Filled from the quotation template.
    'draft',
    // Commissions' own sale, invoiced and posted.
    'sale',
  ]);
  const invoices = await get(
    `/api/v1/models/account.move?fields=state,paymentState&${filter({ kind: 'out_invoice' })}&order=id+asc`,
    'rahim',
  );
  // Three posted by the accounting demo (one paid, one in part), three drafts from the confirmed orders, a project's
  // billing statement posted, three for the paid places at Event Hub's supplier day, and Commissions' own.
  expect(invoices.items.map((i: Json) => i.state)).toEqual([
    'posted',
    'posted',
    'posted',
    'draft',
    'draft',
    'draft',
    'posted',
    'draft',
    'draft',
    'draft',
    // Commissions' own sale.
    'posted',
  ]);
  expect(invoices.items.map((i: Json) => i.paymentState).slice(0, 3)).toEqual([
    'partial',
    'paid',
    'not_paid',
  ]);
  const purchases = await get('/api/v1/models/purchase.order?fields=state&order=id+asc', 'karim');
  // The buyer's own orders at every stage of the approval policy; then the procurement chain's (requests for
  // quotation, a comparative statement's orders, orders under agreements).
  expect(purchases.items.map((o: Json) => o.state).slice(0, 5)).toEqual([
    'purchase',
    'purchase',
    'purchase',
    'to_approve',
    'draft',
  ]);
  expect(purchases.items.length).toBeGreaterThan(5);
  const bills = await get(
    `/api/v1/models/account.move?fields=state&${filter({ kind: 'in_invoice' })}`,
    'dina',
  );
  // Two posted bills, three drafts from the confirmed orders, three more — a project's costs and two
  // landed-cost vendors —, and the year's insurance of Deferrals.
  expect(bills.items).toHaveLength(2 + 3 + 3 + 1);
  const inbox = await get('/api/v1/approvals/inbox', 'dina');
  const waitingPurchases = (inbox.requests as Json[]).filter(
    (r) => r.targetModel === 'purchase.order',
  );
  expect(waitingPurchases).toHaveLength(1); // the generator waits for the purchase manager
  // Spend's demo: the field-visit report and the cash advance wait for an approver (Dina manages Spend).
  expect(
    (inbox.requests as Json[])
      .filter((r) => r.targetModel.startsWith('expense.'))
      .map((r) => r.targetModel)
      .sort(),
  ).toEqual(['expense.advance', 'expense.sheet']);
});

test('projects, tasks and the timesheets of their authors; the service products create tasks', async () => {
  const projects = await get('/api/v1/models/project.project?fields=name,taskCount,hours', 'sumi');
  expect(projects.items.map((p: Json) => [p.name, p.taskCount])).toEqual([
    ['Bengal Steel expansion programme', 0],
    ['Bengal Steel plant extension', 4],
    ['Meghna warehouse automation', 1],
    ['Customer support', 2],
  ]);
  const mine = await get('/api/v1/models/project.timesheet?fields=hours', 'sumi');
  expect(mine.items).toHaveLength(5);
  const all = await get('/api/v1/models/project.timesheet?fields=hours', 'dina');
  expect(all.items).toHaveLength(7);
  const products = await get(
    `/api/v1/models/product.product?fields=name,serviceTracking&${filter({ kind: 'service', saleOk: true })}&order=name+asc`,
    'dina',
  );
  expect(products.items.map((p: Json) => [p.name, p.serviceTracking])).toEqual([
    ['Consulting day', 'none'],
    // Landed costs' services, bought, not sold as work.
    ['Customs duty', 'none'],
    ['Inland freight', 'none'],
    ['Installation hours', 'task'],
    ['Site audit', 'project'],
    // Subscriptions' services: sold again and again, they make no task.
    ['SMS sent', 'none'],
    ['Software seat', 'none'],
    ['Support plan', 'none'],
  ]);
});

// RFC 0039 §5b: a line's link to its parent is indexed by the server, whatever its module declared. (Approving a
// payroll run of thirty thousand people took 172 seconds for want of one such index.)
/**
 * The tables a demo leaves empty, each with why: what only the running system, a person's own sign-in or an outside
 * service fills. Every other table of every installed app holds demo data — a feature without any is not tried by
 * anyone who opens the demo.
 */
const EMPTY_BY_NATURE: Readonly<Record<string, string>> = {
  marketing_journey_participant: 'a journey takes people once it runs, which needs a mail server',
  marketing_journey_move: 'a journey takes people once it runs, which needs a mail server',
  account_consolidation_pair:
    'inter-company balances need a group of companies; the demo is one company',
  inter_company_rule: 'rules join two companies; the demo is one company',
  inter_company_link: 'sister documents need two companies; the demo is one company',
  inter_company_shipped: 'sister deliveries need two companies; the demo is one company',
  production_floor_attempt: 'wrong PINs typed on a shop floor tablet',
  res_company_known_as:
    'contacts standing for a company in another’s books need two companies; the demo is one',
  consolidation_partner:
    'contacts standing for another company need a group of companies; the demo is one',
  stock_scan: 'a scan is what a device sends from the Scanner',
  account_followup_sent: 'a reminder sent needs email or texts configured',
  account_followup_sent_move_rel: 'a reminder sent needs email or texts configured',
  account_opening: 'opening balances load once into books nothing was posted to',
  account_opening_check: 'opening balances load once into books nothing was posted to',
  account_tax_component: 'tax components split India’s GST; the demo is a Bangladesh company',
  approval_link: 'one-time decision links are emailed to approvers',
  attendance_device_punch: 'punches come from a real attendance machine',
  auth_api_key: 'a secret made by a person for their own integration',
  auth_passkey: 'a person’s own passkey',
  auth_passkey_challenge: 'made during a passkey sign-in',
  auth_policy:
    'one row once an Administrator changes the security policy; its defaults apply until then',
  auth_scim_group: 'filled by a directory (Entra, Okta) provisioning people',
  auth_scim_member: 'filled by a directory provisioning people',
  auth_scim_token: 'a secret for a directory',
  auth_scim_user: 'filled by a directory provisioning people',
  auth_session: 'made when someone signs in',
  auth_sso_identity: 'made by a sign-in through an identity provider',
  auth_sso_provider: 'an identity provider needs the company’s own registration',
  auth_sso_state: 'made during a single sign-on',
  automation_cursor: 'kept by the running automation engine',
  automation_run: 'written when a rule runs on the running server',
  calendar_feed: 'a person’s own secret calendar address',
  calendar_sync_account: 'a person’s Google or Microsoft account',
  calendar_sync_link: 'made by calendar sync with a real account',
  calendar_sync_state: 'made by calendar sync with a real account',
  kosh_app_snapshot: 'made when an app is uninstalled with its data',
  kosh_idempotency: 'made by requests that carry an idempotency key',
  kosh_image: 'thumbnails the browser uploads',
  kosh_merge: 'made when duplicates are merged',
  kosh_setting: 'a changed app setting; their defaults apply until then',
  mail_inbound_message: 'mail received by the server',
  mail_outgoing: 'mail the running server sends',
  mail_outgoing_attachment_rel: 'mail the running server sends',
  notify_delivery: 'deliveries of the running notification pipeline',
  notify_preference: 'a person’s own choices; the defaults apply until then',
  notify_push_subscription: 'a browser that allowed push notifications',
  notify_settings: 'a person’s own choices; the defaults apply until then',
  oauth_code: 'made during an OAuth sign-in',
  oauth_grant: 'made when a person consents to an app',
  oauth_token: 'made when a person consents to an app',
  payment_transaction: 'made when a customer pays online',
  portal_signature: 'a customer signs in the quotation portal, which the demo does not install',
  pos_display: 'written by a register while it sells with a customer display open',
  project_timer: 'a timer exists only while a person has one running',
  report_output: 'made when a scheduled report runs',
  report_output_res_users_rel: 'made when a scheduled report runs',
  shutro_dead_event: 'events the running server could not handle',
  shutro_role_field: 'a field-security override would change who may write a field for everyone',
  shutro_subscription: 'kept by the running event subscribers',
  webhook_delivery: 'deliveries to an outside system',
  webhook_endpoint: 'points at an outside system',
  webhook_inbound: 'calls from an outside system',
  webhook_subscription: 'points at an outside system',
};

test('every table of every installed app holds demo data, but those only the running system fills', async () => {
  const empty = emptyAfterDemo;
  // A table empty without a reason is a feature nobody can try in the demo: give it demo data.
  expect(empty.filter((t) => !(t in EMPTY_BY_NATURE))).toEqual([]);
  // A reason that no longer holds (the table has data now) is taken out of the list.
  expect(Object.keys(EMPTY_BY_NATURE).filter((t) => !empty.includes(t))).toEqual([]);
});

test('every line is indexed by its parent, in the database', async () => {
  const leading = async (table: string) =>
    (
      await host.server.driver.query<{ col: string }>({
        text: `SELECT a.attname AS col
                 FROM pg_index i
                 JOIN pg_class t ON t.oid = i.indrelid
                 JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = i.indkey[0]
                WHERE t.relname = $1`,
        params: [table],
      })
    ).map((r) => r.col);
  for (const [table, column] of [
    ['sale_order_line', 'order_id'],
    ['purchase_order_line', 'order_id'],
    ['account_move_line', 'move_id'],
    ['payroll_slip_line', 'slip_id'],
    ['hr_contract', 'employee_id'],
    ['hr_leave', 'employee_id'],
  ] as const)
    expect(await leading(table), `${table}.${column}`).toContain(column);
});

// Every app at once, with its demo data: the screens a person opens first must answer. Found by a smoke of an
// installation of the published package (2026-11-21): the Counter's session crashed its next-step guidance, a
// guard reading a field nothing had loaded.
test('every model answers: its list, its description, a record in each state and its next step', async () => {
  const raw = async (url: string) => {
    await get('/api/v1/auth/me', 'dina'); // signs in once
    const res = await host.server.app.inject({
      method: 'GET',
      url,
      headers: { authorization: `Bearer ${tokens.get('dina')}` },
    });
    return { status: res.statusCode, body: res.body, json: () => res.json() as Json };
  };
  const openapi = (await raw('/api/v1/openapi.json')).json();
  const models = Object.keys(openapi.paths)
    .map((path) => /^\/api\/v1\/models\/([\w.]+)$/.exec(path)?.[1])
    .filter((m): m is string => m !== undefined);
  expect(models.length).toBeGreaterThan(250);
  const wrong: string[] = [];
  const seen = (url: string, res: { status: number; body: string }, allowed: number[]) => {
    if (!allowed.includes(res.status)) wrong.push(`${res.status} ${url} ${res.body.slice(0, 160)}`);
  };
  let records = 0;
  let steps = 0;
  for (const model of models) {
    const list = await raw(`/api/v1/models/${model}?limit=60`);
    // 403: not this person's to read — an answer too.
    seen(`list ${model}`, list, [200, 403]);
    seen(`meta ${model}`, await raw(`/api/v1/meta/${model}`), [200, 403]);
    seen(`names ${model}`, await raw(`/api/v1/models/${model}/names?limit=5`), [200, 403]);
    if (list.status !== 200) continue;
    // One record of each state the demo data has (a record without a state: the first one).
    const byState = new Map<string, number>();
    for (const item of list.json().items as Json[])
      if (!byState.has(String(item.state ?? ''))) byState.set(String(item.state ?? ''), item.id);
    for (const id of byState.values()) {
      records += 1;
      seen(`record ${model}/${id}`, await raw(`/api/v1/models/${model}/${id}`), [200]);
      const next = await raw(`/api/v1/models/${model}/${id}/next`);
      // 404: the model has no steps.
      seen(`next ${model}/${id}`, next, [200, 404]);
      if (next.status === 200) steps += 1;
    }
  }
  expect(wrong).toEqual([]);
  expect(records).toBeGreaterThan(150);
  expect(steps).toBeGreaterThan(60);
}, 300_000);
