/**
 * Onboarding end to end (RFC 0041 item 6): Dina, in HR, writes a checklist for Nadia from the joining plan and
 * starts it; its step is an activity of Dina's on Nadia's record; she marks it done there, and the checklist says
 * it is done.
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

async function pick(page: Page, field: string, option: RegExp): Promise<void> {
  await page.getByRole('combobox', { name: field }).click();
  await page.keyboard.type(option.source);
  await page.getByRole('option', { name: option }).click();
}

test('a checklist written and started; its step done on the employee’s record, done on the checklist', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/workforce/a/workforce.action_onboardings/new');
  await pick(page, 'Employee', /Nadia Islam/);
  await pick(page, 'Plan', /E2E Joiner/);
  await page.getByRole('textbox', { name: 'Start date' }).fill('2027-01-11');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/workforce\.action_onboardings\/\d+$/);
  const checklist = page.url();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page.getByRole('button', { name: /^State: Started/ })).toBeVisible();
  await expect(page.getByRole('table', { name: 'steps' })).toBeVisible();

  // The step is Dina's activity on the record of the employee the checklist is for (another spec may have made
  // a second Nadia: the checklist says which one).
  const id = Number(checklist.split('/').pop());
  const made = (await (
    await page.request.get(`/api/v1/models/hr.onboarding/${String(id)}?fields=employee`)
  ).json()) as { employee: { id: number } | number };
  const nadia = { id: typeof made.employee === 'number' ? made.employee : made.employee.id };
  await page.goto(`/workforce/a/workforce.action_employees/${String(nadia?.id)}`);
  const activity = page
    .getByRole('complementary')
    .getByText(/E2E Laptop ready/)
    .first();
  await expect(activity).toBeVisible();
  await page.getByRole('button', { name: 'Mark done' }).first().click();
  await page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('button', { name: 'Mark done' })).toHaveCount(0);

  // The checklist it made — by its own id — is done.
  await expect
    .poll(async () => {
      const read = await page.request.get(
        `/api/v1/models/hr.onboarding/${String(id)}?fields=progress,status`,
      );
      const json = (await read.json()) as { progress: number; status: string };
      return [json.progress, json.status];
    })
    .toEqual([100, 'done']);
  await page.goto(checklist);
  await expect(page.getByRole('button', { name: /^State: Started/ })).toBeVisible();
});
