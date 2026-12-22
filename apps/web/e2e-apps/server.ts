/**
 * The business apps' end-to-end server (RFC 0008 step 7): a real installation of Contacts, Products, Sales,
 * Purchase and Accounting with their bridges (the planner proposes `sale_account` and `purchase_account`), the
 * Bangladesh chart of accounts, a few partners and products, a confirmed sales order and a posted customer
 * invoice. Started by Playwright's `webServer` (project `apps`), on another port than the fixture server.
 *
 * Users (password: `correct horse battery`):
 * - `admin`: administrator with 2FA (the fixture's secret)
 * - `dina`: accounting, sales, purchase and contacts manager; uses the AI assistant (a fake client: no key, no
 *   network) and imports data
 * - `rahim`: salesperson who invoices (sale_account.user) and accountant
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accountAsset } from '@kosh/account_asset';
import { accountBudget } from '@kosh/account_budget';
import { accountCheque } from '@kosh/account_cheque';
import { accountConsolidation } from '@kosh/account_consolidation';
import { accountDeferral, deferralWorker } from '@kosh/account_deferral';
import { accountPortal } from '@kosh/account_portal';
import { accounting } from '@kosh/accounting';
import { appointment, configureAppointments } from '@kosh/appointment';
import { appointmentCrm } from '@kosh/appointment_crm';
import { approvals } from '@kosh/approvals';
import { approvalsPurchase } from '@kosh/approvals_purchase';
import { createAssistant, fakeClient } from '@kosh/assistant';
import { attendance } from '@kosh/attendance';
import { automation } from '@kosh/automation';
import { calendarApp } from '@kosh/calendar';
import { calendarSyncModule, fakeProvider } from '@kosh/calendar_sync';
import { contacts } from '@kosh/contacts';
import { crm, crmWorker } from '@kosh/crm';
import { documents } from '@kosh/documents';
import { elearning, elearningWorker } from '@kosh/elearning';
import { elearningHr } from '@kosh/elearning_hr';
import { event } from '@kosh/event';
import { eventAccount } from '@kosh/event_account';
import { expense } from '@kosh/expense';
import { expenseAccount } from '@kosh/expense_account';
import { fieldService } from '@kosh/field_service';
import { fieldServiceAccount } from '@kosh/field_service_account';
import { fieldServiceStock } from '@kosh/field_service_stock';
import { fleet } from '@kosh/fleet';
import { fleetAccount } from '@kosh/fleet_account';
import { helpdesk } from '@kosh/helpdesk';
import { hr } from '@kosh/hr';
import { hrAccrual } from '@kosh/hr_accrual';
import { hrAppraisal } from '@kosh/hr_appraisal';
import { hrOnboarding } from '@kosh/hr_onboarding';
import { hrReferral, hrReferralWorker } from '@kosh/hr_referral';
import { dataImport } from '@kosh/import';
import { indent } from '@kosh/indent';
import { indentPurchase } from '@kosh/indent_purchase';
import { interCompany } from '@kosh/inter_company';
import { interCompanyStock } from '@kosh/inter_company_stock';
import { knowledge } from '@kosh/knowledge';
import { l10nBd } from '@kosh/l10n_bd';
import { l10nBdPayroll } from '@kosh/l10n_bd_payroll';
import { l10nBdPos } from '@kosh/l10n_bd_pos';
import { l10nIn } from '@kosh/l10n_in';
import { livechat } from '@kosh/livechat';
import { livechatAssistant } from '@kosh/livechat_assistant';
import { livechatCrm } from '@kosh/livechat_crm';
import { livechatHelpdesk } from '@kosh/livechat_helpdesk';
import { loyalty } from '@kosh/loyalty';
import { createMemoryMailer, mailModule } from '@kosh/mail';
import { maintenance } from '@kosh/maintenance';
import { maintenanceStock } from '@kosh/maintenance_stock';
import { configureCampaigns, marketing } from '@kosh/marketing';
import { marketingJourney, runAllJourneys } from '@kosh/marketing_journey';
import { marketingSale } from '@kosh/marketing_sale';
import { marketingSocial, socialWorker } from '@kosh/marketing_social';
import { installActivityTypes, messaging } from '@kosh/messaging';
import { notify } from '@kosh/notify';
import { payroll } from '@kosh/payroll';
import { payrollAccount } from '@kosh/payroll_account';
import { installApprovalPolicies, permissions } from '@kosh/permissions';
import { portal } from '@kosh/portal';
import { pos } from '@kosh/pos';
import { posLoyalty } from '@kosh/pos_loyalty';
import { posPayment } from '@kosh/pos_payment';
import { posRestaurant } from '@kosh/pos_restaurant';
import { posSelfOrder } from '@kosh/pos_self_order';
import { posSelfOrderPayment } from '@kosh/pos_self_order_payment';
import { posStock } from '@kosh/pos_stock';
import { product } from '@kosh/product';
import { production } from '@kosh/production';
import { productionAccount } from '@kosh/production_account';
import { productionFloor } from '@kosh/production_floor';
import { makeSubcontracts, productionSubcontract } from '@kosh/production_subcontract';
import { productionSubcontractAccount } from '@kosh/production_subcontract_account';
import { project } from '@kosh/project';
import { projectAccount } from '@kosh/project_account';
import { projectBilling } from '@kosh/project_billing';
import { projectPurchase } from '@kosh/project_purchase';
import { purchase } from '@kosh/purchase';
import { purchaseAccount } from '@kosh/purchase_account';
import { purchaseStock } from '@kosh/purchase_stock';
import { purchaseStockAccount } from '@kosh/purchase_stock_account';
import { quality } from '@kosh/quality';
import { qualityProduction } from '@kosh/quality_production';
import { qualityStock } from '@kosh/quality_stock';
import { realtime } from '@kosh/realtime';
import { recruitment } from '@kosh/recruitment';
import { recruitmentCalendar } from '@kosh/recruitment_calendar';
import { rental } from '@kosh/rental';
import { rentalAccount } from '@kosh/rental_account';
import { rentalStock } from '@kosh/rental_stock';
import { repair } from '@kosh/repair';
import { repairAccount } from '@kosh/repair_account';
import { repairStock } from '@kosh/repair_stock';
import { installTemplates, reporting } from '@kosh/reporting';
import { saleAccount } from '@kosh/sale_account';
import { saleCommission } from '@kosh/sale_commission';
import { saleCommissionPayroll } from '@kosh/sale_commission_payroll';
import { saleCrm } from '@kosh/sale_crm';
import { salePortal } from '@kosh/sale_portal';
import { saleProject } from '@kosh/sale_project';
import { saleStock } from '@kosh/sale_stock';
import { sales } from '@kosh/sales';
import {
  applyApps,
  base,
  createAppHost,
  installBase,
  installDefaults,
  loadCustomModules,
  prepareApps,
  recordInstalledApps,
  startAppHost,
} from '@kosh/server';
import { orm, pg } from '@kosh/server/orm';
import { settings } from '@kosh/settings';
import { sign } from '@kosh/sign';
import { stock } from '@kosh/stock';
import { stockAccount } from '@kosh/stock_account';
import { stockBarcode } from '@kosh/stock_barcode';
import { stockDelivery } from '@kosh/stock_delivery';
import { subscription } from '@kosh/subscription';
import { survey } from '@kosh/survey';
import { todo } from '@kosh/todo';
import { tradeFinance } from '@kosh/trade_finance';
import { tradeFinanceAccount } from '@kosh/trade_finance_account';
import { tradeFinancePurchase } from '@kosh/trade_finance_purchase';
import { tradeFinanceSale } from '@kosh/trade_finance_sale';
import { voip } from '@kosh/voip';
import { website } from '@kosh/website';
import { websiteCrm } from '@kosh/website_crm';
import { websiteHiring } from '@kosh/website_hiring';
import { websiteSale } from '@kosh/website_sale';
import { websiteSaleLoyalty } from '@kosh/website_sale_loyalty';
import { websiteSaleStock } from '@kosh/website_sale_stock';
import { worktime } from '@kosh/worktime';
import { PostgreSqlContainer } from '@testcontainers/postgresql';

export const ADMIN_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const PASSWORD = 'correct horse battery';
const PORT = Number(process.env['KOSH_E2E_APPS_PORT'] ?? 3101);

process.env['KOSH_STORAGE_DIR'] ??= mkdtempSync(join(tmpdir(), 'kosh-e2e-apps-files-'));
process.env['KOSH_SCHEDULES'] ??= 'off';
const container = await new PostgreSqlContainer('postgres:18').start();
const databaseUrl = container.getConnectionUri();
// The AI assistant with a fake client: "Customer: …" and "Line: <product>; <quantity>; <unit price>" lines of a
// pasted text fill a new sales order and its lines.
const NL = String.fromCharCode(10);
// Calendar sync against the test calendar (RFC 0034 §2.4): no real provider, a key only for this run.
const testCalendar = fakeProvider();
const calendarSync = calendarSyncModule({
  providers: new Map([[testCalendar.code, testCalendar]]),
  secretsKey: 'e2e-only-key-for-calendar-tokens-0123456789',
  apiUrl: 'http://localhost:4174',
  webUrl: 'http://localhost:4174',
  workers: false,
});
const assistant = createAssistant({
  client: fakeClient((request) => {
    // An applicant's CV (RFC 0034 §2.6): what the recruiter is proposed.
    if ('schema' in request && request.system.includes('curriculum vitae'))
      return {
        name: 'Karim Uddin',
        email: '',
        phone: '+880 1811-222333',
        summary: 'Sales officer for six years in Dhaka.',
        skills: ['Selling', 'Excel'],
        experienceYears: '6',
        education: 'BBA',
      };
    // A site's chat (RFC 0034 §2.6): what the pages say is answered, anything else goes to a person.
    if ('schema' in request && request.system.includes('in its live chat'))
      return (request.user.split(NL).findLast((l) => l.startsWith('Visitor:')) ?? '').includes(
        'deliver',
      )
        ? { answer: 'Yes — within two working days.', handover: false }
        : { answer: 'I do not have that. A person of the team will answer here.', handover: true };
    // Ask Knowledge (RFC 0038): answered from the first article it was given, which it names.
    if ('schema' in request && request.system.includes("company's knowledge base")) {
      const first = /## \[(\d+)\]/.exec(request.system)?.[1];
      return first === undefined
        ? { answer: 'The articles do not say.', found: false, sources: [] }
        : {
            answer: 'Fill in the form and your manager approves it.',
            found: true,
            sources: [Number(first)],
          };
    }
    if (!('schema' in request) || !request.system.includes('propose the values'))
      return { clauses: [], combine: 'and', unsupported: '' };
    const text = request.user.split(NL);
    const customer =
      text
        .find((l) => l.startsWith('Customer:'))
        ?.slice('Customer:'.length)
        .trim() ?? '';
    const lines = text
      .filter((l) => l.startsWith('Line:'))
      .map((l) =>
        l
          .slice('Line:'.length)
          .split(';')
          .map((part) => part.trim()),
      )
      .map(([product = '', quantity = '', priceUnit = '']) => ({
        product,
        name: product,
        quantity,
        priceUnit,
      }));
    return { fields: { partner: customer }, lines: { lines }, notes: '' };
  }, 'fake-claude'),
});
// Documents sent from forms are queued with a mailer that keeps them (RFC 0029 §3.3).
const mail = mailModule({ mailer: createMemoryMailer() });
// Campaigns are sent with a mailer that keeps them too (RFC 0038).
configureCampaigns({ mailer: createMemoryMailer(), baseUrl: 'http://127.0.0.1:3101' });
// Appointments' confirmations go to a memory mailer here: nothing leaves the machine.
configureAppointments({ mailer: createMemoryMailer(), baseUrl: 'http://127.0.0.1:3101' });
// The company's own modules in custom_modules/ (docs/custom-modules.md), served and installed when there are any.
const CUSTOM = await loadCustomModules<typeof base>(
  fileURLToPath(new URL('../../../', import.meta.url)),
);
const CATALOGUE = [
  ...CUSTOM,
  base,
  settings,
  realtime,
  notify,
  mail,
  automation,
  permissions,
  reporting,
  messaging,
  contacts,
  product,
  sales,
  purchase,
  accounting,
  project,
  todo,
  calendarApp,
  worktime,
  subscription,
  survey,
  appointment,
  livechat,
  loyalty,
  crm,
  hr,
  recruitment,
  hrAppraisal,
  stock,
  production,
  maintenance,
  quality,
  fleet,
  marketing,
  repair,
  rental,
  fieldService,
  tradeFinance,
  event,
  website,
  pos,
  saleAccount,
  purchaseAccount,
  saleProject,
  projectAccount,
  projectBilling,
  stockBarcode,
  projectPurchase,
  approvalsPurchase,
  indentPurchase,
  saleStock,
  purchaseStock,
  stockAccount,
  purchaseStockAccount,
  productionAccount,
  maintenanceStock,
  qualityStock,
  qualityProduction,
  tradeFinanceAccount,
  tradeFinancePurchase,
  tradeFinanceSale,
  eventAccount,
  websiteCrm,
  livechatHelpdesk,
  livechatCrm,
  appointmentCrm,
  livechatAssistant,
  calendarSync,
  websiteHiring,
  recruitmentCalendar,
  saleCrm,
  marketingSale,
  marketingJourney,
  marketingSocial,
  elearningHr,
  saleCommissionPayroll,
  productionSubcontract,
  productionFloor,
  productionSubcontractAccount,
  repairStock,
  repairAccount,
  rentalAccount,
  rentalStock,
  fieldServiceAccount,
  fieldServiceStock,
  websiteSale,
  websiteSaleStock,
  stockDelivery,
  interCompanyStock,
  websiteSaleLoyalty,
  posStock,
  posLoyalty,
  posPayment,
  posSelfOrderPayment,
  posRestaurant,
  posSelfOrder,
  expense,
  indent,
  expenseAccount,
  fleetAccount,
  attendance,
  payroll,
  payrollAccount,
  hrAccrual,
  hrOnboarding,
  hrReferral,
  helpdesk,
  documents,
  knowledge,
  voip,
  interCompany,
  elearning,
  saleCommission,
  sign,
  approvals,
  accountAsset,
  accountDeferral,
  accountCheque,
  accountConsolidation,
  accountBudget,
  l10nBdPayroll,
  l10nBdPos,
  assistant,
  dataImport,
  l10nBd,
  l10nIn,
  portal,
  salePortal,
  accountPortal,
];
const migrations = mkdtempSync(join(tmpdir(), 'kosh-e2e-apps-migrations-'));
const setup = pg.createDriver({ url: databaseUrl, max: 2, parseNumeric: orm.toDecimal });
await recordInstalledApps(setup, [], [], 'e2e');
await applyApps(
  await prepareApps({
    driver: setup,
    catalogue: CATALOGUE,
    change: {
      install: [
        'settings',
        'realtime',
        'notify',
        'mail',
        'automation',
        'sales',
        'purchase',
        'accounting',
        'project',
        'todo',
        'calendar',
        'worktime',
        'subscription',
        'survey',
        'appointment',
        'livechat',
        'loyalty',
        'crm',
        'hr',
        'recruitment',
        'hr_appraisal',
        'stock',
        'production',
        'maintenance',
        'quality',
        'fleet',
        'marketing',
        'repair',
        'rental',
        'field_service',
        'trade_finance',
        'event',
        'website',
        'pos',
        'pos_restaurant',
        'expense',
        'indent',
        'attendance',
        'payroll',
        'helpdesk',
        'documents',
        'knowledge',
        'voip',
        'inter_company',
        'elearning',
        'sale_commission',
        'sign',
        'approvals',
        'account_asset',
        'account_budget',
        'website_sale',
        'website_sale_stock',
        'stock_delivery',
        'inter_company_stock',
        'assistant',
        'import',
        'l10n_bd',
        'l10n_in',
        'sale_portal',
        'account_portal',
        ...CUSTOM.map((m) => m.name),
      ],
    },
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
// Schedules are off here; Learning's quizzes are scored from Surveys' responses by this subscriber (RFC 0038).
elearningWorker({ shutro: server.shutro }).start();
// Pipeline's deals are given to their team's members by this subscriber (RFC 0041 item 3).
crmWorker({ shutro: server.shutro }).start();
// Referred applicants make their referrals as they are hired by this subscriber (RFC 0041 item 6).
hrReferralWorker({ shutro: server.shutro }).start();
// A posted document's lines with a period get their schedules by this subscriber (RFC 0041 item 8).
deferralWorker({ shutro: server.shutro }).start();
// Journeys move on every two seconds here (the server's minute; schedules are off) (RFC 0041 item 9).
setInterval(
  () => void runAllJourneys({ shutro: server.shutro }).catch(() => undefined),
  2_000,
).unref();
// Social posts are published by this worker, on the test network (RFC 0041 item 9).
socialWorker({ shutro: server.shutro }).start();
const auth = server.auth;
if (auth === undefined) throw new Error('base is installed');
const { company, admin } = await installBase(server.shutro, auth, {
  company: { name: 'Padma Traders', currency: 'BDT' },
  admin: { login: 'admin', name: 'Administrator', password: PASSWORD },
});
await installDefaults(server.shutro, server.registry.loaded.modules, { company });
type Model = {
  create(rows: unknown[]): Promise<{ ids: number[] }>;
  search(q: unknown): Promise<{ write(v: unknown): Promise<void> }>;
};
await server.shutro.bootstrap({ reason: 'e2e seed', company }, async (env) => {
  const model = (name: string) => env.model(name as never) as unknown as Model;
  await installApprovalPolicies(env, server.registry.loaded.modules);
  await installTemplates(env, server.registry.loaded.modules);
  await installActivityTypes(env);
  await model('assistant.config').create([{ company, enabled: true }]);
  await (await model('auth.credential').search({ where: { user: admin } })).write({
    totpSecret: ADMIN_TOTP_SECRET,
    totpEnabled: true,
  });
});
for (const [login, name, groups] of [
  [
    'dina',
    'Dina Rahman',
    [
      'account.manager',
      'sales.manager',
      'purchase.manager',
      'project.manager',
      'todo.user',
      'calendar.manager',
      'worktime.manager',
      'project_billing.manager',
      'stock_barcode.user',
      'production_subcontract.user',
      'hr_accrual.user',
      'website_hiring.user',
      'recruitment_calendar.user',
      'subscription.manager',
      'survey.manager',
      'appointment.manager',
      'livechat.manager',
      'calendar_sync.user',
      'loyalty.manager',
      'crm.manager',
      'hr.manager',
      'hr_appraisal.manager',
      'hiring.manager',
      'stock.manager',
      'stock_account.user',
      'base.developer',
      'production.manager',
      'production_account.user',
      'maintenance.manager',
      'quality.manager',
      'fleet.manager',
      'marketing.manager',
      'repair.manager',
      'rental.manager',
      'field_service.manager',
      'trade_finance.manager',
      'event.manager',
      'website.manager',
      'website_sale.manager',
      'pos.manager',
      'expense.manager',
      'indent.manager',
      'attendance.manager',
      'payroll.manager',
      'helpdesk.manager',
      'documents.manager',
      'knowledge.manager',
      'voip.manager',
      'inter_company.manager',
      'elearning.manager',
      'sale_commission.manager',
      'sign.manager',
      'messaging.user',
      'reporting.user',
      'assistant.user',
      'import.user',
      'contacts.manager',
      'portal.manager',
    ],
  ],
  [
    'nadia',
    'Nadia Islam',
    [
      'expense.user',
      'indent.user',
      'attendance.user',
      'payroll.user',
      'messaging.user',
      'elearning.user',
    ],
  ],
  ['gate', 'Main gate kiosk', ['attendance.kiosk']],
  // A cashier and nothing else: a manager's PIN allows what they may not (RFC 0040 §6).
  ['karim', 'Karim Hasan', ['pos.cashier', 'messaging.user']],
  // A waiter of her own for the self-ordering spec: a cashier has one open session at a time (RFC 0041 item 10).
  ['selma', 'Selma Akter', ['pos.cashier']],
  ['tariq', 'Tariq Hossain', ['pos.cashier']],
  [
    'rahim',
    'Rahim Uddin',
    [
      'sale_account.user',
      'sale_project.user',
      'account.user',
      'messaging.user',
      'reporting.user',
      'todo.user',
      'calendar.user',
      'worktime.user',
      'subscription.user',
      'survey.user',
      'livechat.user',
      'loyalty.user',
      'crm.user',
      'hr.user',
      'hr_appraisal.user',
      'hiring.user',
      'stock.user',
      'production.user',
      'maintenance.user',
      'quality.user',
      'fleet.user',
      'marketing.user',
      'repair.user',
      'voip.user',
      'rental.user',
      'field_service.user',
      'trade_finance.user',
      'event.user',
      'purchase.user',
    ],
  ],
] as const)
  await auth.createUser({
    login,
    name,
    password: PASSWORD,
    company,
    companies: [company],
    groups: [...groups],
  });

// The chart, partners, products, an order and an invoice, as the users would make them (through the API).
const token = async (login: string) => {
  const res = await server.app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    payload: { login, password: PASSWORD },
  });
  return (res.json() as { token: string }).token;
};
const as = async (login: string, method: 'GET' | 'POST', url: string, payload?: unknown) => {
  const res = await server.app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${await token(login)}` },
    ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
  });
  if (res.statusCode >= 400) throw new Error(`${method} ${url}: ${res.statusCode} ${res.body}`);
  return res.json() as Record<string, unknown>;
};
// Nadia's employee, for Spend.
await server.shutro.bootstrap({ reason: 'e2e seed', company }, async (env) => {
  const [nadia] = await env.sql<{ id: number }>`SELECT id FROM res_users WHERE login = 'nadia'`;
  await env.asSuperuser({ reason: 'e2e seed' }, async (su) => {
    type Creates = { create(rows: unknown[]): Promise<{ ids: readonly number[] }> };
    const employee = (
      await (su.model('hr.employee' as never) as unknown as Creates).create([
        { name: 'Nadia Islam', user: nadia?.id },
      ])
    ).ids[0];
    const structure = (
      await (su.model('payroll.structure' as never) as unknown as Creates).create([
        {
          name: 'E2E structure',
          rules: {
            create: [
              {
                sequence: 10,
                code: 'BASIC',
                name: 'Basic',
                category: 'basic',
                formula: 'WAGE * 0.6',
              },
              {
                sequence: 20,
                code: 'HOUSE_RENT',
                name: 'House rent',
                category: 'allowance',
                formula: 'BASIC * 0.5',
              },
            ],
          },
        },
      ])
    ).ids[0];
    const contract = (
      await (su.model('hr.contract' as never) as unknown as Creates).create([
        { name: 'Nadia — employment', employee, dateStart: '2025-01-01', wage: '50000', structure },
      ])
    ).ids;
    await (
      su.model('hr.contract' as never) as unknown as {
        browse(ids: readonly number[]): { start(): Promise<void> };
      }
    )
      .browse(contract)
      .start();
    await su.flush();
  });
});
// The Bangladesh chart, taxes and withholdings came with l10n_bd (its defaults, on install).
const [bdt] = (await server.shutro.bootstrap(
  { reason: 'e2e seed', company },
  async (env) => env.sql<{ id: number }>`SELECT id FROM res_currency WHERE name = 'BDT'`,
)) as { id: number }[];
const vat = (
  await as(
    'dina',
    'GET',
    `/api/v1/models/account.tax?fields=id&filter=${encodeURIComponent(JSON.stringify({ use: 'sale', name: 'VAT 15%' }))}&limit=1`,
  )
)['items'] as { id: number }[];
const partners = (await as('dina', 'POST', '/api/v1/models/res.partner', {
  name: 'Bengal Steel',
  isCompany: true,
  isCustomer: true,
  isVendor: true,
  city: 'Chattogram',
})) as { id: number };
await as('dina', 'POST', '/api/v1/models/res.partner', {
  name: 'Acme Trading',
  isCompany: true,
  isCustomer: true,
  city: 'Dhaka',
});
const beam = (await as('dina', 'POST', '/api/v1/models/product.product', {
  name: 'Steel beam',
  listPrice: '1000',
  standardPrice: '700',
  taxes: { set: vat[0] === undefined ? [] : [vat[0].id] },
})) as { id: number };
// The Scanner (RFC 0041 item 4): a product of its own with a barcode, so that scanning moves nobody else's stock.
const crate = (await as('dina', 'POST', '/api/v1/models/product.product', {
  name: 'Scanner crate',
  barcode: '8901234000011',
  listPrice: '250',
  standardPrice: '180',
})) as { id: number };
// The shop floor (RFC 0043 step 3): a work centre of its own with one confirmed order, and an operator with a badge.
const bench = (await as('dina', 'POST', '/api/v1/models/production.workcenter', {
  name: 'Floor bench',
})) as { id: number };
const stool = (await as('dina', 'POST', '/api/v1/models/product.product', {
  name: 'Floor stool',
})) as { id: number };
const stoolBill = (await as('dina', 'POST', '/api/v1/models/production.bom', {
  product: stool.id,
  operations: { create: [{ name: 'Sand the stool', workcenter: bench.id, minutes: '20' }] },
})) as { id: number };
const stoolOrder = (await as('dina', 'POST', '/api/v1/models/production.order', {
  product: stool.id,
  quantity: '4',
  bom: stoolBill.id,
})) as { id: number };
await as(
  'dina',
  'POST',
  `/api/v1/models/production.order/${stoolOrder.id}/transitions/confirm`,
  {},
);
await as('dina', 'POST', '/api/v1/models/hr.employee', {
  name: 'Floor operator',
  attendanceBadge: 'E2E-FLOOR',
});
// Approvals (RFC 0025): Rahim's order of 140 000 waits for a Purchase manager (Dina) in the Approvals app.
const toApprove = (await as('rahim', 'POST', '/api/v1/models/purchase.order', {
  partner: partners.id,
  currency: bdt?.id,
  lines: {
    create: [{ product: beam.id, name: 'Steel beam', quantity: '200', priceUnit: '700' }],
  },
})) as { id: number };
await as('rahim', 'POST', `/api/v1/models/purchase.order/${toApprove.id}/transitions/submit`, {});

// Replenishment (RFC 0024 §2.6): anchor bolts kept between 100 and 200 in the main warehouse, bought from Bengal Steel.
const bolt = (await as('dina', 'POST', '/api/v1/models/product.product', {
  name: 'Anchor bolt',
  standardPrice: '12',
})) as { id: number };
const [mainWarehouse] = (await as('dina', 'GET', '/api/v1/models/stock.warehouse?fields=id'))[
  'items'
] as { id: number }[];
await as('dina', 'POST', '/api/v1/models/stock.reorder', {
  product: bolt.id,
  warehouse: mainWarehouse?.id,
  vendor: partners.id,
  minimum: '100',
  maximum: '200',
  multiple: '50',
});
// Routes (RFC 0024 §2.6): the Depot delivers in two steps (a pick into Output, then the delivery); 20 bolts in stock.
const depot = (await as('dina', 'POST', '/api/v1/models/stock.warehouse', {
  name: 'Depot',
  code: 'DP',
  deliverySteps: 'two',
})) as { id: number };
const depotStock = (await as('dina', 'POST', '/api/v1/models/stock.location', {
  name: 'Stock',
  usage: 'internal',
  warehouse: depot.id,
})) as { id: number };
const [vendorsAt] = (
  await as(
    'dina',
    'GET',
    `/api/v1/models/stock.location?fields=id&filter=${encodeURIComponent(JSON.stringify({ usage: 'vendor' }))}`,
  )
)['items'] as { id: number }[];
const boltsIn = (await as('dina', 'POST', '/api/v1/models/stock.picking', {
  kind: 'receipt',
  source: vendorsAt?.id,
  destination: depotStock.id,
  moves: { create: [{ product: bolt.id, quantity: '20' }] },
})) as { id: number };
for (const t of ['confirm', 'validate'])
  await as('dina', 'POST', `/api/v1/models/stock.picking/${boltsIn.id}/transitions/${t}`, {});
// Batches (RFC 0041 item 4, part 2): the Pick hall holds ten crates on a shelf; two deliveries of them — two and
// three — wait in a batch that has not started.
const hall = (await as('dina', 'POST', '/api/v1/models/stock.warehouse', {
  name: 'Pick hall',
  code: 'PH',
})) as { id: number };
const shelf = (await as('dina', 'POST', '/api/v1/models/stock.location', {
  name: 'Shelf C-07',
  usage: 'internal',
  warehouse: hall.id,
  barcode: 'LOC-C-07',
  walkOrder: 10,
})) as { id: number };
// Part 3: a second shelf to move crates to, with a count under way on it.
const shelfTo = (await as('dina', 'POST', '/api/v1/models/stock.location', {
  name: 'Shelf C-08',
  usage: 'internal',
  warehouse: hall.id,
  barcode: 'LOC-C-08',
  walkOrder: 20,
})) as { id: number };
const hallCount = (await as('dina', 'POST', '/api/v1/models/stock.count', {
  location: shelfTo.id,
})) as { id: number };
await as('dina', 'POST', `/api/v1/models/stock.count/${hallCount.id}/transitions/start`, {});
const [customersAt] = (
  await as(
    'dina',
    'GET',
    `/api/v1/models/stock.location?fields=id&filter=${encodeURIComponent(JSON.stringify({ usage: 'customer' }))}`,
  )
)['items'] as { id: number }[];
const cratesIn = (await as('dina', 'POST', '/api/v1/models/stock.picking', {
  kind: 'receipt',
  warehouse: hall.id,
  source: vendorsAt?.id,
  destination: shelf.id,
  moves: { create: [{ product: crate.id, quantity: '10' }] },
})) as { id: number };
for (const t of ['confirm', 'validate'])
  await as('dina', 'POST', `/api/v1/models/stock.picking/${cratesIn.id}/transitions/${t}`, {});
const hallBatch = (await as('dina', 'POST', '/api/v1/models/stock.batch', {
  warehouse: hall.id,
  kind: 'delivery',
})) as { id: number };
for (const quantity of ['2', '3']) {
  const out = (await as('dina', 'POST', '/api/v1/models/stock.picking', {
    kind: 'delivery',
    warehouse: hall.id,
    source: shelf.id,
    destination: customersAt?.id,
    batch: hallBatch.id,
    moves: { create: [{ product: crate.id, quantity }] },
  })) as { id: number };
  await as('dina', 'POST', `/api/v1/models/stock.picking/${out.id}/transitions/confirm`, {});
}
const order = (await as('rahim', 'POST', '/api/v1/models/sale.order', {
  partner: partners.id,
  currency: bdt?.id,
  lines: {
    create: [
      {
        product: beam.id,
        name: 'Steel beam',
        quantity: '2',
        priceUnit: '1000',
        taxes: { set: vat[0] === undefined ? [] : [vat[0].id] },
      },
    ],
  },
})) as { id: number };
await as('rahim', 'POST', `/api/v1/models/sale.order/${order.id}/transitions/confirm`);
// Onboarding (RFC 0041 item 6): a joining plan of one step, done by its owner Dina.
const [dinaUser] = (
  await as(
    'dina',
    'GET',
    `/api/v1/models/res.users?fields=id&filter=${encodeURIComponent(JSON.stringify({ login: 'dina' }))}`,
  )
)['items'] as { id: number }[];
await as('dina', 'POST', '/api/v1/models/hr.onboarding.plan', {
  name: 'E2E Joiner',
  kind: 'onboarding',
  owner: dinaUser?.id,
  steps: { create: [{ name: 'E2E Laptop ready', assignTo: 'owner', dueDays: 0 }] },
});
// Subcontracting (RFC 0041 item 5): a board made by Bengal Steel from copper wire we send them; 10 wires at home, and an
// order of two boards confirmed — its subcontract order made as the subscriber would.
const copper = (await as('dina', 'POST', '/api/v1/models/product.product', {
  name: 'E2E Copper wire',
  standardPrice: '15',
})) as { id: number };
const board = (await as('dina', 'POST', '/api/v1/models/product.product', {
  name: 'E2E Board',
  standardPrice: '90',
})) as { id: number };
const [mainStock] = (
  await as(
    'dina',
    'GET',
    `/api/v1/models/stock.location?fields=id&order=id&filter=${encodeURIComponent(JSON.stringify({ warehouse: mainWarehouse?.id, usage: 'internal' }))}`,
  )
)['items'] as { id: number }[];
const copperIn = (await as('dina', 'POST', '/api/v1/models/stock.picking', {
  kind: 'receipt',
  warehouse: mainWarehouse?.id,
  source: vendorsAt?.id,
  destination: mainStock?.id,
  moves: { create: [{ product: copper.id, quantity: '10' }] },
})) as { id: number };
for (const t of ['confirm', 'validate'])
  await as('dina', 'POST', `/api/v1/models/stock.picking/${copperIn.id}/transitions/${t}`, {});
await as('dina', 'POST', '/api/v1/models/production.bom', {
  product: board.id,
  lines: { create: [{ product: copper.id, quantity: '2' }] },
  subcontractors: { set: [partners.id] },
});
const boards = (await as('dina', 'POST', '/api/v1/models/purchase.order', {
  partner: partners.id,
  currency: bdt?.id,
  lines: { create: [{ product: board.id, name: 'E2E Board', quantity: '2', priceUnit: '40' }] },
})) as { id: number };
for (const t of ['submit', 'confirm'])
  await as('dina', 'POST', `/api/v1/models/purchase.order/${boards.id}/transitions/${t}`, {});
await server.shutro.bootstrap({ reason: 'e2e subcontract orders', company }, (env) =>
  (
    env as unknown as {
      asSuperuser: (o: unknown, f: (su: unknown) => Promise<unknown>) => Promise<unknown>;
    }
  ).asSuperuser({ reason: 'e2e subcontract orders' }, (su) =>
    makeSubcontracts(su as never, boards.id),
  ),
);
// A product template with variants (RFC 0030): the variant grid on the order forms has something to offer.
const size = (await as('dina', 'POST', '/api/v1/models/product.attribute', {
  name: 'Size',
  display: 'size',
  values: { create: [{ name: 'S' }, { name: 'M' }, { name: 'L', extraPrice: '50' }] },
})) as { id: number };
const colour = (await as('dina', 'POST', '/api/v1/models/product.attribute', {
  name: 'Colour',
  display: 'swatch',
  values: {
    create: [
      { name: 'Red', color: '#ff0000' },
      { name: 'Blue', color: '#0000ff' },
    ],
  },
})) as { id: number };
const valuesOf = async (attribute: number) =>
  (
    (await as(
      'dina',
      'GET',
      `/api/v1/models/product.attribute.value?filter=${encodeURIComponent(JSON.stringify({ attribute }))}&fields=id`,
    )) as { items: { id: number }[] }
  ).items.map((v) => v.id);
const tshirt = (await as('dina', 'POST', '/api/v1/models/product.template', {
  name: 'T-shirt',
  listPrice: '500',
  standardPrice: '200',
  lines: {
    create: [
      { attribute: size.id, values: { set: await valuesOf(size.id) } },
      { attribute: colour.id, values: { set: await valuesOf(colour.id) } },
    ],
  },
})) as { id: number };
await as('dina', 'POST', `/api/v1/models/product.template/${tshirt.id}/transitions/generate`);
// An open quotation too: the Sales overview's "Biggest open quotations" card lists it with its amount.
await as('rahim', 'POST', '/api/v1/models/sale.order', {
  partner: partners.id,
  currency: bdt?.id,
  lines: { create: [{ product: beam.id, name: 'Steel beam', quantity: '5', priceUnit: '1000' }] },
});
// A posted invoice, unpaid, due in 30 days: Register payment, aging and reconciliation have something to show.
const journals = (await as('dina', 'GET', '/api/v1/models/account.journal?fields=id,code'))[
  'items'
] as {
  id: number;
  code: string;
}[];
const inv = journals.find((j) => j.code === 'INV') as { id: number };
const invoice = (await as('rahim', 'POST', '/api/v1/models/account.move', {
  kind: 'out_invoice',
  journal: inv.id,
  partner: partners.id,
  currency: bdt?.id,
  ref: 'Beams for the bridge',
  lines: {
    create: [
      {
        lineKind: 'product',
        product: beam.id,
        name: 'Steel beam',
        quantity: '5',
        priceUnit: '1000',
        taxes: { set: vat[0] === undefined ? [] : [vat[0].id] },
      },
    ],
  },
})) as { id: number };
await as('rahim', 'POST', `/api/v1/models/account.move/${invoice.id}/transitions/post`);
// A year of support invoiced today: Deferrals has a schedule to show (RFC 0041 item 8).
const supportFrom = new Date();
const supportTo = new Date(
  supportFrom.getFullYear() + 1,
  supportFrom.getMonth(),
  supportFrom.getDate() - 1,
);
const dayOf = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
// A customer of its own: Accounting's tests count Bengal Steel's invoices.
const supported = (await as('dina', 'POST', '/api/v1/models/res.partner', {
  name: 'Jamuna Software',
  isCompany: true,
  isCustomer: true,
})) as { id: number };
const support = (await as('rahim', 'POST', '/api/v1/models/account.move', {
  kind: 'out_invoice',
  journal: inv.id,
  partner: supported.id,
  currency: bdt?.id,
  ref: 'Support for a year',
  lines: {
    create: [
      {
        lineKind: 'product',
        name: 'Support for a year',
        quantity: '1',
        priceUnit: '36500',
        deferFrom: dayOf(supportFrom),
        deferTo: dayOf(supportTo),
      },
    ],
  },
})) as { id: number };
await as('rahim', 'POST', `/api/v1/models/account.move/${support.id}/transitions/post`);
// Paid at once: Accounting's tests expect Bengal Steel's invoice to be the only one open.
await as('rahim', 'POST', '/api/v1/accounting/payments/register', {
  moves: [support.id],
  journal: (journals.find((j) => j.code === 'BNK') as { id: number }).id,
});
// A consolidation of the company on its own, this year: Consolidations has something to compute (RFC 0041 item 8).
const thisYear = new Date().getFullYear();
await as('dina', 'POST', '/api/v1/models/account.consolidation', {
  name: 'E2E group',
  currency: bdt?.id,
  dateFrom: `${thisYear}-01-01`,
  dateTo: `${thisYear}-12-31`,
  members: { create: [{ company, share: '100' }] },
});
// A list with a reader and a welcome journey drafted for it: Journeys has something to start (RFC 0041 item 9).
const readers = (await as('dina', 'POST', '/api/v1/models/marketing.list', {
  name: 'Journey readers',
})) as { id: number };
await as('dina', 'POST', '/api/v1/models/marketing.subscriber', {
  list: readers.id,
  email: 'journey.reader@example.test',
  name: 'Journey Reader',
});
await as('dina', 'POST', '/api/v1/models/marketing.journey', {
  name: 'E2E welcome',
  entry: 'list',
  list: readers.id,
  steps: {
    create: [
      {
        sequence: 10,
        name: 'Welcome',
        kind: 'send',
        channel: 'email',
        subject: 'Welcome',
        body: '<p>Dear {{name}}, welcome.</p>',
      },
      { sequence: 20, name: 'A day', kind: 'wait', waitDays: 1 },
    ],
  },
});
// An account of the test network: Social posts has somewhere to post (RFC 0041 item 9).
await as('dina', 'POST', '/api/v1/models/marketing.social.account', {
  name: 'E2E page',
  network: 'test',
  target: 'e2e-page',
});
// A cheque book of the bank journal: Cheques has leaves to give (RFC 0041 item 8).
const bnk = journals.find((j) => j.code === 'BNK') as { id: number };
await as('dina', 'POST', '/api/v1/models/account.cheque.book', {
  name: 'Current account',
  journal: bnk.id,
  numberFrom: 200101,
  numberTo: 200150,
});

await startAppHost(host, {
  port: PORT,
  host: '127.0.0.1',
  onShutdown: async () => {
    await container.stop();
  },
});
process.stdout.write(`Kosh e2e apps API on http://127.0.0.1:${PORT}\n`);
