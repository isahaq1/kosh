/**
 * Payroll end to end (RFC 0024 §2.3): Dina makes a run for a month, computes it — Nadia's payslip with its lines and
 * their explanations — and approves it; Nadia then reads her own payslip.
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

test('a run computed with explained payslips, approved, and read by the employee', async ({
  page,
  browser,
}) => {
  await signIn(page, 'dina'); // Payroll manager
  await page.goto('/payroll/a/payroll.action_runs/new');
  await page.getByRole('textbox', { name: 'Title' }).fill('E2E month');
  for (const [label, value] of [
    ['From', '2026-09-01'],
    ['To', '2026-09-30'],
  ] as const) {
    const box = page.getByRole('textbox', { name: label, exact: true });
    await box.fill(value);
    await box.blur();
  }
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/payroll\.action_runs\/\d+$/);
  await page.getByRole('button', { name: 'Compute payslips' }).click();
  await expect(page.getByRole('button', { name: /^State: Computed/ })).toBeVisible();
  // The payslips are not listed in the form (a run may have thirty thousand): the tile opens them as a list.
  const run = page.url();
  const related = page.getByRole('region', { name: 'related' });
  await related.getByRole('button', { name: /^Payslips \d+$/ }).click();
  await expect(page).toHaveURL(/payroll\.action_slips\?.*q=/);
  const nadiaSlip = page.getByRole('row', { name: /Nadia Islam/ });
  await expect(nadiaSlip).toHaveCount(1);
  await expect(nadiaSlip).toContainText(/45,?000/); // 30 000 basic + 15 000 house rent
  await page.goto(run);

  await page.getByRole('button', { name: 'Approve' }).click();
  const confirm = page.getByRole('dialog', { name: 'Approve' });
  await expect(confirm).toContainText('Approve and lock this run?');
  await confirm.getByRole('button', { name: 'Yes' }).click();
  await expect(page.getByRole('button', { name: /^State: Approved/ })).toBeVisible();

  const context = await browser.newContext();
  const nadia = await context.newPage();
  await signIn(nadia, 'nadia');
  await nadia.goto('/payroll/a/payroll.action_slips');
  await nadia
    .getByRole('row', { name: /Nadia Islam/ })
    .first()
    .click();
  await expect(nadia.getByRole('table', { name: 'lines' })).toContainText('50000 × 0.6');
  await expect(nadia.getByRole('table', { name: 'lines' })).toContainText('House rent');
  await context.close();
});

test('the Payroll overview', async ({ page }) => {
  await signIn(page, 'dina');
  await page.goto('/payroll/a/payroll.action_overview');
  await expect(page.getByRole('heading', { name: 'Payroll · Overview' })).toBeVisible();
  for (const title of ['Net pay this month', 'Runs to approve', 'Gross by person'])
    await expect(page.getByRole('region', { name: title, exact: true })).toBeVisible();
});

test('the period’s runs drafted at once, one per pay group and one for everybody else (RFC 0039)', async ({
  page,
}) => {
  await signIn(page, 'dina'); // Payroll manager
  await page.goto('/payroll/a/payroll.action_draft');
  await page.getByLabel('For the day').fill('2031-01-15');
  const table = page.getByRole('table', { name: 'Runs of the period' });
  const rest = table.getByRole('row', { name: /Everybody else/ });
  await expect(rest).toContainText('To draft');
  await expect(rest).toContainText('Monthly');
  await page.getByRole('button', { name: /^Draft \d+ runs?$/ }).click();
  await expect(page.getByText(/\d+ runs? drafted\./)).toBeVisible();
  await expect(rest.getByRole('link', { name: /\(drafted\)/ })).toBeVisible();
  // Again: nothing left to draft for the period.
  await expect(page.getByRole('button', { name: 'Nothing to draft' })).toBeDisabled();
  // Put back: the drafted runs are cancelled, so the overview and other tests count as before.
  const csrf = await page.evaluate(() => sessionStorage.getItem('kosh.csrf'));
  const planned = (await (
    await page.request.get('/api/v1/payroll/runs/plan?date=2031-01-15')
  ).json()) as { runs: { existing: { id: number } | null }[] };
  for (const r of planned.runs)
    if (r.existing !== null) {
      const cancelled = await page.request.post(
        `/api/v1/models/payroll.run/${r.existing.id}/transitions/cancel`,
        { headers: { 'x-csrf-token': csrf ?? '' } },
      );
      expect(cancelled.status()).toBeLessThan(300);
    }
});

test('a salary rule shows what its formula may read, searched and copied by name (RFC 0039)', async ({
  page,
}) => {
  await signIn(page, 'dina'); // Payroll manager
  await page.goto('/payroll/a/payroll.action_rules');
  await page.getByRole('row').nth(1).click();
  const picker = page.getByRole('region', { name: 'What the formula may read' });
  await expect(picker.getByRole('button', { name: 'Copy WAGE' })).toBeVisible();
  await picker.getByRole('textbox', { name: 'Search a name' }).fill('overtime');
  await expect(picker.getByRole('button', { name: 'Copy OVERTIME_HOURS' })).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Copy WAGE' })).toHaveCount(0);
  // The structure's own rules, by their codes.
  await picker.getByRole('textbox', { name: 'Search a name' }).fill('');
  await expect(picker.getByText('<RULE CODE>')).toBeVisible();
});
