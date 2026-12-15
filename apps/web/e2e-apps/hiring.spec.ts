/**
 * Hiring end to end (RFC 0021): Dina opens a position for one accountant and adds an applicant; Rahim, an
 * interviewer, sees the applicant but no Hire button and no expected salary; Dina hires them — the applicant is
 * hired and the filled opening closes itself.
 */
import { expect, type Page, test } from '@playwright/test';

const PASSWORD = 'correct horse battery';

async function signIn(page: Page, login: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Login').fill(login);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Apps' })).toBeVisible();
}

async function pick(page: Page, field: string, option: string): Promise<void> {
  await page.getByRole('combobox', { name: field }).click();
  // The picker lists its first matches: search for the record.
  await page.keyboard.type(option);
  await page.getByRole('option', { name: option }).click();
}

test('a hiring manager hires an applicant; the filled opening closes', async ({
  page,
  browser,
}) => {
  await signIn(page, 'dina'); // hiring manager
  await page.goto('/hiring/a/hiring.action_openings/new');
  await page.getByRole('textbox', { name: 'Opening', exact: true }).fill('E2E Cashier');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/hiring\.action_openings\/\d+$/);
  const opening = page.url().replace(/^https?:\/\/[^/]+/, '');

  await page.goto('/hiring/a/hiring.action_applicants/new');
  await page.getByRole('textbox', { name: 'Candidate', exact: true }).fill('Shila Akter');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill('shila@example.test');
  await pick(page, 'Opening', 'E2E Cashier');
  await page.getByRole('textbox', { name: 'Expected salary' }).fill('35000');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/hiring\.action_applicants\/\d+$/);
  const applicant = page.url().replace(/^https?:\/\/[^/]+/, '');

  const context = await browser.newContext();
  const rahim = await context.newPage();
  await signIn(rahim, 'rahim'); // interviewer
  await rahim.goto(applicant);
  await expect(rahim.getByRole('heading', { name: 'Shila Akter' })).toBeVisible();
  await expect(rahim.getByRole('button', { name: 'Hire' })).toHaveCount(0);
  await expect(rahim.getByText('35,000')).toHaveCount(0); // salaries: hiring managers only
  await context.close();

  await page.getByRole('button', { name: 'Hire', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('employee in Workforce');
  await dialog.getByRole('button', { name: 'Hire', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Hire', exact: true })).toHaveCount(0);
  await expect(page.getByText('Hired').first()).toBeVisible();

  await page.goto(opening);
  await expect(page.getByRole('button', { name: /^State: Closed/ })).toBeVisible();
});

test('the Hiring overview (RFC 0022 step 2)', async ({ page }) => {
  await signIn(page, 'dina');
  await page.goto('/hiring/a/recruitment.action_overview');
  await expect(page.getByRole('heading', { name: 'Hiring · Overview' })).toBeVisible();
  for (const title of ['Open openings', 'People to hire', 'Applicants by stage'])
    await expect(page.getByRole('region', { name: title, exact: true })).toBeVisible();
});

test('the assistant reads an applicant’s CV: a proposal the recruiter checks and keeps (RFC 0034)', async ({
  page,
}) => {
  await signIn(page, 'dina');
  const csrf = await page.evaluate(() => localStorage.getItem('kosh.csrf'));
  const headers = { 'x-csrf-token': csrf ?? '' };
  const post = async (url: string, data: Record<string, unknown>): Promise<number> => {
    const made = await page.request.post(url, { headers, data });
    expect(made.status(), `${url}: ${await made.text()}`).toBe(201);
    return ((await made.json()) as { id: number }).id;
  };
  const stamp = Date.now();
  const opening = await post('/api/v1/models/hiring.opening', { name: `E2E CV opening ${stamp}` });
  const applicant = await post('/api/v1/models/hiring.applicant', {
    name: 'K. Uddin',
    email: `cv-${stamp}@example.com`,
    opening,
    notes: 'Met at the fair.',
  });
  // Their CV, attached like any file of the applicant.
  const upload = await page.request.post(`/api/v1/attachments/hiring.applicant/${applicant}`, {
    headers: { ...headers, 'content-type': 'text/plain', 'x-filename': 'Karim%20CV.txt' },
    data: Buffer.from('Karim Uddin. Sales officer for six years in Dhaka. BBA.'),
  });
  expect(upload.status(), await upload.text()).toBe(201);

  await page.goto(`/hiring/a/hiring.action_applicants/${applicant}`);
  await page.getByRole('button', { name: 'Read the CV' }).click();
  const dialog = page.getByRole('dialog', { name: 'The CV of K. Uddin' });
  await expect(dialog).toContainText('The AI assistant read Karim CV.txt');
  // What differs from the applicant is offered: the name and the phone; the email is the same one.
  await expect(dialog.getByLabel(/^Candidate/)).toBeChecked();
  await expect(dialog.getByLabel(/^Phone/)).toBeChecked();
  await expect(dialog.getByLabel(/^Add to the notes/)).toBeChecked();
  await expect(dialog).toContainText('Sales officer for six years in Dhaka.');
  // The recruiter keeps the phone and the notes, not the name.
  await dialog.getByLabel(/^Candidate/).uncheck();
  await dialog.getByRole('button', { name: 'Keep what is ticked' }).click();
  await expect(dialog).toBeHidden();
  const kept = (await (
    await page.request.get(`/api/v1/models/hiring.applicant/${applicant}?fields=name,phone,notes`)
  ).json()) as { name: string; phone: string; notes: string };
  expect(kept.name).toBe('K. Uddin');
  expect(kept.phone).toBe('+880 1811-222333');
  expect(kept.notes).toContain('Met at the fair.');
  expect(kept.notes).toContain('From the CV (Karim CV.txt), read by the AI assistant:');
  expect(kept.notes).toContain('Skills: Selling, Excel');
});

test('an interview scheduled from the applicant: titled after them in Agenda, counted on the application (RFC 0021)', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/hiring/a/hiring.action_openings/new');
  await page.getByRole('textbox', { name: 'Opening', exact: true }).fill('E2E Storekeeper');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/hiring\.action_openings\/\d+$/);
  await page.goto('/hiring/a/hiring.action_applicants/new');
  await page.getByRole('textbox', { name: 'Candidate', exact: true }).fill('Rupa Sen');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill('rupa@example.test');
  await pick(page, 'Opening', 'E2E Storekeeper');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/hiring\.action_applicants\/\d+$/);
  const applicant = page.url().replace(/^https?:\/\/[^/]+/, '');

  await page.getByRole('button', { name: 'Schedule interview' }).click();
  await expect(page).toHaveURL(/action_events\/new/);
  // The applicant names the event; the start brings the end by the default length.
  await expect(page.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(
    'Interview: Rupa Sen',
  );
  const d = new Date(Date.now() + 86_400_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const start = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T10:00`;
  await page.getByRole('textbox', { name: 'Start', exact: true }).fill(start);
  await page.getByRole('textbox', { name: 'Start', exact: true }).blur();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/action_events\/\d+$/);
  await expect(page.getByRole('heading', { name: 'Interview: Rupa Sen' })).toBeVisible();

  await page.goto(applicant);
  await expect(page.locator('[data-kosh-record-link="Interviews"]')).toContainText('1');
});

test('an offer made from the applicant, fixed once made, accepted; counted on the application (RFC 0021)', async ({
  page,
}) => {
  const day = (days: number): string =>
    new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  await signIn(page, 'dina'); // hiring manager
  await page.goto('/hiring/a/hiring.action_openings/new');
  await page.getByRole('textbox', { name: 'Opening', exact: true }).fill('E2E Offer Clerk');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/hiring\.action_openings\/\d+$/);

  await page.goto('/hiring/a/hiring.action_applicants/new');
  await page.getByRole('textbox', { name: 'Candidate', exact: true }).fill('Mitu Rahman');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill('mitu@example.test');
  await pick(page, 'Opening', 'E2E Offer Clerk');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/hiring\.action_applicants\/\d+$/);
  const applicant = page.url().replace(/^https?:\/\/[^/]+/, '');

  await page.getByRole('button', { name: 'Make an offer' }).click();
  await expect(page).toHaveURL(/hiring\.action_offers\/new/);
  await expect(page.getByRole('combobox', { name: 'Applicant' })).toContainText('Mitu Rahman');
  await page.getByRole('textbox', { name: 'Monthly gross salary' }).fill('42000');
  for (const [label, value] of [
    ['Joining date', day(30)],
    ['Valid until', day(10)],
  ] as const) {
    const box = page.getByRole('textbox', { name: label, exact: true });
    await box.fill(value);
    await box.blur();
  }
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/hiring\.action_offers\/\d+$/);
  await expect(page.getByRole('heading', { name: /^OFFER\/\d{4}\/\d{4}$/ })).toBeVisible();

  await page.getByRole('button', { name: 'Make the offer' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Yes' }).click();
  await expect(page.getByRole('button', { name: /^State: Offered/ })).toBeVisible();
  await page.getByRole('button', { name: 'Accepted', exact: true }).click();
  await expect(page.getByRole('button', { name: /^State: Accepted/ })).toBeVisible();

  await page.goto(applicant);
  await expect(page.locator('[data-kosh-record-link="Offers"]')).toContainText('1');
});
