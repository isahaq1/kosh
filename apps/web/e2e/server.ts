/**
 * The API server of the end-to-end tests: PostgreSQL in a container, the e2e module set installed through the App
 * manager (RFC 0008: migrations, installed set) and served by the app host, seed data and users (Playwright
 * `webServer`; `node e2e/server.ts` after `pnpm build`). Stops the container on SIGTERM / SIGINT. The Library app is
 * in the catalogue but not installed: the App manager's test installs it.
 *
 * Users (password `correct horse battery`):
 * - `rahim`: contacts user, purchase requester
 * - `dina`: contacts manager, purchase approver, Studio manager
 * - `maria`: purchase manager (finance director level)
 * - `rahim`, `dina`, `maria` also have Messaging (the chatter)
 * - `bob`: an internal user without any app role
 * - `admin`: administrator with 2FA (secret {@link ADMIN_TOTP_SECRET})
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type AddressInfo, createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistant, fakeClient } from '@kosh/assistant';
import { installActivityTypes } from '@kosh/messaging';
import { installApprovalPolicies } from '@kosh/permissions';
import { installTemplates } from '@kosh/reporting';
import {
  applyApps,
  createAppHost,
  installBase,
  prepareApps,
  recordInstalledApps,
  startAppHost,
} from '@kosh/server';
import { orm, pg } from '@kosh/server/orm';
import { settings } from '@kosh/settings';
import { createStudio } from '@kosh/studio';
import { PostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer, Wait } from 'testcontainers';
import { library, MODULES } from './fixture/modules.ts';

export const ADMIN_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const PASSWORD = 'correct horse battery';
const PORT = Number(process.env['KOSH_E2E_PORT'] ?? 3100);

// Attachments in a temporary directory (production: S3-compatible storage).
process.env['KOSH_STORAGE_DIR'] ??= mkdtempSync(join(tmpdir(), 'kosh-e2e-files-'));
const container = await new PostgreSqlContainer('postgres:18').start();
// Calls (RFC 0042): a LiveKit of this run's own. Browsers reach its media on one TCP port that is the same inside
// and outside the container (a free one, picked here), announced as 127.0.0.1, so WebRTC connects through Docker's
// port mapping; signalling on a port Docker picks.
const LIVEKIT_SECRET = 'e2e-only-livekit-secret-0123456789abcdef';
const LIVEKIT_MEDIA_PORT = await new Promise<number>((resolve, reject) => {
  const probe = createNetServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as AddressInfo;
    probe.close(() => resolve(port));
  });
});
const livekit = await new GenericContainer('livekit/livekit-server:v1.9')
  .withEnvironment({
    LIVEKIT_CONFIG: [
      'port: 7880',
      'rtc:',
      `  tcp_port: ${LIVEKIT_MEDIA_PORT}`,
      '  use_external_ip: false',
      '  node_ip: 127.0.0.1',
      'keys:',
      `  e2e: ${LIVEKIT_SECRET}`,
    ].join('\n'),
  })
  .withExposedPorts(7880, { container: LIVEKIT_MEDIA_PORT, host: LIVEKIT_MEDIA_PORT })
  .withWaitStrategy(Wait.forHttp('/', 7880))
  .start();
process.env['KOSH_LIVEKIT_URL'] = `ws://127.0.0.1:${livekit.getMappedPort(7880)}`;
process.env['KOSH_LIVEKIT_API_KEY'] = 'e2e';
process.env['KOSH_LIVEKIT_API_SECRET'] = LIVEKIT_SECRET;
const databaseUrl = container.getConnectionUri();
// Studio in write mode on a project folder of its own (recreated at every start): its modules import the workspace
// packages, and the e2e Contacts app from the fixture.
const STUDIO_ROOT = join(import.meta.dirname, '.studio-project');
rmSync(STUDIO_ROOT, { recursive: true, force: true });
mkdirSync(join(STUDIO_ROOT, 'src'), { recursive: true });
writeFileSync(join(STUDIO_ROOT, 'src', 'modules.ts'), 'export const modules = [];\n');
const studio = createStudio({
  mode: 'write',
  root: STUDIO_ROOT,
  generate: {
    imports: 'workspace',
    extension: '.ts',
    moduleImport: (name) => (name === 'contacts' ? '../../../../fixture/modules.ts' : undefined),
  },
});
// The AI assistant with a fake client (no API key, no network): "… in <city>" filters contacts on their city.
const assistant = createAssistant({
  client: fakeClient((request) => {
    if ('schema' in request && request.system.includes('propose the values')) {
      // "Name: …", "Email: …", "City: …" lines of the pasted text.
      const line = (label: string) =>
        request.user
          .split(String.fromCharCode(10))
          .find((l) => l.startsWith(`${label}:`))
          ?.slice(label.length + 1)
          .trim() ?? '';
      const fields = Object.fromEntries(
        Object.keys(
          (request.schema as { properties: { fields: { properties: Record<string, unknown> } } })
            .properties.fields.properties,
        ).map((key) => [key, '']),
      );
      return {
        fields: { ...fields, name: line('Name'), email: line('Email'), city: line('City') },
        notes: '',
      };
    }
    if (!('schema' in request))
      return request.system.includes('summarize')
        ? 'The order waits for its approval.'
        : 'Thank you, the order is confirmed for [date].';
    const city = /\bin ([A-Za-z]+)/.exec(request.user)?.[1];
    return city === undefined
      ? { clauses: [], combine: 'and', unsupported: request.user }
      : {
          clauses: [{ field: 'city', operator: 'ilike', value: city, values: [] }],
          combine: 'and',
          unsupported: '',
        };
  }, 'fake-claude'),
});
const CATALOGUE = [...MODULES, settings, studio, assistant, library];
const migrations = mkdtempSync(join(tmpdir(), 'kosh-e2e-migrations-'));
// A fresh installation: the e2e modules and Settings, installed like any app (Library stays available).
const setup = pg.createDriver({ url: databaseUrl, max: 2, parseNumeric: orm.toDecimal });
await recordInstalledApps(setup, [], [], 'e2e');
await applyApps(
  await prepareApps({
    driver: setup,
    catalogue: CATALOGUE,
    change: { install: [...MODULES.map((m) => m.name), 'settings', 'studio', 'assistant'] },
    dir: migrations,
  }),
  { driver: setup, dir: migrations, actor: 'e2e' },
);
await setup.end();
const host = await createAppHost({
  databaseUrl,
  catalogue: CATALOGUE,
  migrationsDir: migrations,
  auth: { secureCookies: false, cacheMs: 0, loginLimit: 0 },
  rateLimit: { max: 0, timeWindow: '1 minute' },
  logger: { level: 'warn' },
});
const server = host.server;
const auth = server.auth;
if (auth === undefined) throw new Error('base is installed');
const { company, admin } = await installBase(server.shutro, auth, {
  company: { name: 'Dhaka Ltd', currency: 'BDT' },
  admin: { login: 'admin', name: 'Administrator', password: PASSWORD },
});
type Model = {
  create(rows: unknown[]): Promise<{ ids: number[] }>;
  search(q: unknown): Promise<{ write(v: unknown): Promise<void> }>;
};
await server.shutro.bootstrap({ reason: 'e2e seed', company }, async (env) => {
  const model = (name: string) => env.model(name as never) as unknown as Model;
  await installApprovalPolicies(env, server.registry.loaded.modules);
  await installTemplates(env, server.registry.loaded.modules);
  await installActivityTypes(env);
  await (await model('auth.credential').search({ where: { user: admin } })).write({
    totpSecret: ADMIN_TOTP_SECRET,
    totpEnabled: true,
  });
  await model('res.partner').create([
    {
      name: 'Acme Trading',
      email: 'sales@acme.test',
      city: 'Dhaka',
      isCompany: true,
      creditLimit: '500000',
      latitude: '23.8103',
      longitude: '90.4125',
      company,
    },
    {
      name: 'Bengal Steel',
      email: 'info@bengalsteel.test',
      city: 'Chattogram',
      isCompany: true,
      creditLimit: '250000',
      latitude: '22.3569',
      longitude: '91.7832',
      company,
    },
    { name: 'Rafiq Ahmed', email: 'rafiq@example.test', city: 'Dhaka', company },
    { name: 'Sumaiya Khan', email: 'sumaiya@example.test', city: 'Sylhet', company },
  ]);
  // Contacts of the companies (hierarchy), and purchase orders this month and last year (reports).
  await model('res.partner').create([
    { name: 'Karim (Acme buyer)', parent: 1, city: 'Dhaka', company },
    { name: 'Nadia (Acme accounts)', parent: 1, city: 'Dhaka', company },
  ]);
  const today = new Date();
  // Days of this month, whatever today is: from the 4th to the 20th, so that three days back is still this month
  // on the 1st (the reports compare this month with the same month last year).
  const day = (offset: number) =>
    new Date(
      Date.UTC(
        today.getFullYear(),
        today.getMonth(),
        Math.max(4, Math.min(today.getDate(), 20)) + offset,
      ),
    )
      .toISOString()
      .slice(0, 10);
  const lastYear = (d: string) => `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`;
  await model('purchase.order').create([
    {
      name: 'PO-R-001',
      vendor: 1,
      amountTotal: '12000',
      dateOrder: day(-3),
      dateDue: day(4),
      received: 50,
      company,
    },
    {
      name: 'PO-R-002',
      vendor: 1,
      amountTotal: '8000',
      dateOrder: day(-1),
      dateDue: day(2),
      received: 100,
      company,
    },
    {
      name: 'PO-R-003',
      vendor: 2,
      amountTotal: '30000',
      dateOrder: day(0),
      dateDue: day(9),
      received: 0,
      company,
    },
    {
      name: 'PO-R-OLD',
      vendor: 1,
      amountTotal: '10000',
      dateOrder: lastYear(day(-2)),
      dateDue: lastYear(day(5)),
      company,
    },
  ]);
});
for (const [login, name, groups] of [
  ['rahim', 'Rahim Uddin', ['contacts.user', 'purchase.user', 'reporting.user', 'messaging.user']],
  [
    'dina',
    'Dina Rahman',
    [
      'contacts.manager',
      'purchase.approver',
      'reporting.designer',
      'messaging.user',
      'automation.manager',
      'integrations.manager',
      'studio.manager',
      'assistant.user',
    ],
  ],
  ['maria', 'Maria Das', ['contacts.user', 'purchase.manager', 'reporting.user', 'messaging.user']],
  ['bob', 'Bob Smith', ['base.user']],
  // Sets up two-factor sign-in when Settings › Security asks it of everyone (settings.spec).
  ['tariq', 'Tariq Hasan', ['contacts.user']],
] as const)
  await auth.createUser({
    login,
    name,
    password: PASSWORD,
    company,
    companies: [company],
    groups: [...groups],
  });

await startAppHost(host, {
  port: PORT,
  host: '127.0.0.1',
  onShutdown: async () => {
    await Promise.all([container.stop(), livekit.stop()]);
  },
});
process.stdout.write(`Kosh e2e API on http://127.0.0.1:${PORT}\n`);
