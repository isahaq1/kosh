/**
 * Workforce end to end (RFC 0021): HR adds Rahim as an employee; Rahim asks for a week's leave — the form counts the
 * working days by the company's week — and submits it; HR approves it. Rahim does not see the personal details.
 */
import { totp } from '@kosh/server';
import { expect, type Page, test } from '@playwright/test';

const PASSWORD = 'correct horse battery';

async function signIn(page: Page, login: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Login').fill(login);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  if (login === 'admin') {
    await page.getByLabel('Authentication code').fill(totp('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'));
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  await expect(page.getByRole('heading', { name: 'Apps' })).toBeVisible();
}

/** The Sunday at least a week from now and the Saturday after it, as ISO dates. */
/** Bangladesh's public holidays on fixed dates (Working time installs them): a week with one has fewer days. */
const FIXED_HOLIDAYS = ['02-21', '03-17', '03-26', '04-14', '05-01', '08-15', '12-16', '12-25'];

/** A Sunday-to-Saturday week from next week on, without a fixed-date public holiday. */
function nextWeek(): [string, string] {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 7 + ((7 - d.getUTCDay()) % 7));
  const days = (from: Date) =>
    Array.from({ length: 7 }, (_, i) => new Date(from.getTime() + i * 86_400_000));
  while (days(d).some((day) => FIXED_HOLIDAYS.includes(day.toISOString().slice(5, 10))))
    d.setUTCDate(d.getUTCDate() + 7);
  const end = new Date(d.getTime() + 6 * 86_400_000);
  return [d.toISOString().slice(0, 10), end.toISOString().slice(0, 10)];
}

async function pick(page: Page, field: string, option: string): Promise<void> {
  await page.getByRole('combobox', { name: field }).click();
  // The picker lists its first matches: search for the record.
  await page.keyboard.type(option);
  await page.getByRole('option', { name: option }).click();
}

test('an employee asks for leave counted in working days; HR approves it', async ({
  page,
  browser,
}) => {
  await signIn(page, 'dina'); // HR manager
  await page.goto('/workforce/a/workforce.action_employees/new');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Rahim Uddin');
  await pick(page, 'User', 'Rahim Uddin');
  await page.getByRole('textbox', { name: 'National ID' }).fill('1990123456789');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/workforce\.action_employees\/\d+$/);

  const context = await browser.newContext();
  const rahim = await context.newPage();
  await signIn(rahim, 'rahim');
  await rahim.goto(page.url().replace(/^https?:\/\/[^/]+/, ''));
  await expect(rahim.getByRole('heading', { name: 'Rahim Uddin' })).toBeVisible();
  await expect(rahim.getByText('1990123456789')).toHaveCount(0); // personal: HR only

  const [from, to] = nextWeek();
  await rahim.goto('/workforce/a/workforce.action_leaves/new');
  await pick(rahim, 'Employee', 'Rahim Uddin');
  await pick(rahim, 'Type', 'Casual leave');
  const start = rahim.getByRole('textbox', { name: 'From', exact: true });
  await start.fill(from);
  await start.blur();
  const end = rahim.getByRole('textbox', { name: 'To', exact: true });
  await end.fill(to);
  await end.blur();
  await expect(rahim.getByRole('textbox', { name: 'Working days' })).toHaveValue('5'); // Sunday–Thursday
  await rahim.getByRole('button', { name: 'Save' }).click();
  await expect(rahim).toHaveURL(/workforce\.action_leaves\/\d+$/);
  await rahim.getByRole('button', { name: 'Submit' }).click();
  await expect(rahim.getByRole('button', { name: /^State: Waiting/ })).toBeVisible();
  const leave = rahim.url().replace(/^https?:\/\/[^/]+/, '');
  await context.close();

  await page.goto(leave);
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('button', { name: /^State: Approved/ })).toBeVisible();
});

test('an employee asks for an official tour; it is refused only with a reason, then approved (RFC 0037)', async ({
  page,
  browser,
}) => {
  // Three weeks from now, Sunday to Tuesday: clear of the leave above. (Rahim is an employee since that test.)
  const [sunday] = nextWeek();
  const from = new Date(Date.parse(sunday) + 14 * 86_400_000).toISOString().slice(0, 10);
  const to = new Date(Date.parse(from) + 2 * 86_400_000).toISOString().slice(0, 10);

  const context = await browser.newContext();
  const rahim = await context.newPage();
  await signIn(rahim, 'rahim');
  await rahim.goto('/workforce/a/workforce.action_tours/new');
  await pick(rahim, 'Employee', 'Rahim Uddin');
  const start = rahim.getByRole('textbox', { name: 'From', exact: true });
  await start.fill(from);
  await start.blur();
  const end = rahim.getByRole('textbox', { name: 'To', exact: true });
  await end.fill(to);
  await end.blur();
  await rahim.getByRole('textbox', { name: 'Where to' }).fill('Bogura depot');
  await rahim.getByRole('textbox', { name: 'Purpose' }).fill('Quarterly stock audit');
  await rahim.getByRole('button', { name: 'Save' }).click();
  await expect(rahim).toHaveURL(/workforce\.action_tours\/\d+$/);
  await expect(rahim.getByRole('heading', { name: /^TOUR\/\d{4}\/\d{4}$/ })).toBeVisible();
  await rahim.getByRole('button', { name: 'Submit' }).click();
  await expect(rahim.getByRole('button', { name: /^State: Waiting/ })).toBeVisible();
  // Not his to approve: the server refuses, and it still waits.
  await rahim.getByRole('button', { name: 'Approve' }).click();
  await expect(rahim.getByRole('button', { name: /^State: Waiting/ })).toBeVisible();
  const tour = rahim.url().replace(/^https?:\/\/[^/]+/, '');
  await context.close();

  await signIn(page, 'dina'); // HR manager
  await page.goto(tour);
  // Refusing without saying why is refused.
  await page.getByRole('button', { name: 'Refuse' }).click();
  await expect(page.getByText('Say why in the note of the decision first.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^State: Waiting/ })).toBeVisible();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('button', { name: /^State: Approved/ })).toBeVisible();
});

test('an employee asks to work from home; someone else approves it (RFC 0039)', async ({
  page,
  browser,
}) => {
  // Five weeks from now, Sunday to Monday: clear of the leave and the tour above.
  const [sunday] = nextWeek();
  const from = new Date(Date.parse(sunday) + 28 * 86_400_000).toISOString().slice(0, 10);
  const to = new Date(Date.parse(from) + 86_400_000).toISOString().slice(0, 10);

  const context = await browser.newContext();
  const rahim = await context.newPage();
  await signIn(rahim, 'rahim');
  await rahim.goto('/workforce/a/workforce.action_remote/new');
  await pick(rahim, 'Employee', 'Rahim Uddin');
  const start = rahim.getByRole('textbox', { name: 'From', exact: true });
  await start.fill(from);
  await start.blur();
  const end = rahim.getByRole('textbox', { name: 'To', exact: true });
  await end.fill(to);
  await end.blur();
  await rahim.getByRole('textbox', { name: 'Why' }).fill('The plumber comes');
  await rahim.getByRole('button', { name: 'Save' }).click();
  await expect(rahim).toHaveURL(/workforce\.action_remote\/\d+$/);
  await expect(rahim.getByRole('heading', { name: /^HO\/\d{4}\/\d{4}$/ })).toBeVisible();
  await rahim.getByRole('button', { name: 'Submit' }).click();
  await expect(rahim.getByRole('button', { name: /^State: Waiting/ })).toBeVisible();
  // Not his to approve: the server refuses, and it still waits.
  await rahim.getByRole('button', { name: 'Approve' }).click();
  await expect(rahim.getByRole('button', { name: /^State: Waiting/ })).toBeVisible();
  const request = rahim.url().replace(/^https?:\/\/[^/]+/, '');
  await context.close();

  await signIn(page, 'dina'); // HR manager
  await page.goto(request);
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('button', { name: /^State: Approved/ })).toBeVisible();
});

test('the Workforce overview (RFC 0022 step 2)', async ({ page }) => {
  await signIn(page, 'dina');
  await page.goto('/workforce/a/hr.action_overview');
  await expect(page.getByRole('heading', { name: 'Workforce · Overview' })).toBeVisible();
  for (const title of ['Employees', 'Leave waiting approval', 'By department'])
    await expect(page.getByRole('region', { name: title, exact: true })).toBeVisible();
});

test('an employee document that expires soon: kept by HR, marked expiring, counted on the employee (RFC 0021)', async ({
  page,
}) => {
  await signIn(page, 'dina'); // HR manager
  await page.goto('/workforce/a/workforce.action_employees/new');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('E2E Papers Person');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/workforce\.action_employees\/\d+$/);
  const employee = page.url().replace(/^https?:\/\/[^/]+/, '');

  await page.goto('/workforce/a/workforce.action_documents/new');
  await pick(page, 'Employee', 'E2E Papers Person');
  await page.getByRole('textbox', { name: 'Number', exact: true }).fill('E2E-V-1');
  const soon = new Date(Date.now() + 20 * 86_400_000).toISOString().slice(0, 10);
  const expires = page.getByRole('textbox', { name: 'Expires on', exact: true });
  await expires.fill(soon);
  await expires.blur();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/workforce\.action_documents\/\d+$/);
  await expect(page.getByText('Expiring').first()).toBeVisible();

  await page.goto(employee);
  await expect(page.locator('[data-kosh-record-link="Documents expiring"]')).toContainText('1');
  await expect(page.getByRole('cell', { name: 'E2E-V-1' })).toBeVisible();
});

test('a leave allocation adds days for one person; the leave form says how many are left (RFC 0021)', async ({
  page,
}) => {
  await signIn(page, 'dina'); // HR manager
  await page.goto('/workforce/a/workforce.action_employees/new');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('E2E Allocation Person');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/workforce\.action_employees\/\d+$/);

  const [from] = nextWeek();
  await page.goto('/workforce/a/workforce.action_allocations/new');
  await pick(page, 'Employee', 'E2E Allocation Person');
  await pick(page, 'Leave type', 'Earned leave');
  await page.getByRole('textbox', { name: 'Year', exact: true }).fill(from.slice(0, 4));
  await page.getByRole('textbox', { name: 'Days', exact: true }).fill('4');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/workforce\.action_allocations\/\d+$/);

  // Twenty days of earned leave a year and the four given: 24 left before a first request.
  await page.goto('/workforce/a/workforce.action_leaves/new');
  await pick(page, 'Employee', 'E2E Allocation Person');
  await pick(page, 'Type', 'Earned leave');
  const start = page.getByRole('textbox', { name: 'From', exact: true });
  await start.fill(from);
  await start.blur();
  // Said while the form is filled, and kept once saved.
  await expect(page.getByRole('form')).toContainText(/Days left\s*24/);
  await expect(page.getByRole('textbox', { name: 'Working days' })).toHaveValue('1');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/workforce\.action_leaves\/\d+$/);
  await expect(page.getByRole('form')).toContainText(/Days left\s*24/);
});
