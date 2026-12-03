/**
 * Referrals end to end (RFC 0041 item 6): Dina puts a referral bonus on an opening, records that Nadia referred an
 * applicant, and hires them; the referral waits under Workforce › Referrals for the end of the probation.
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
  await page.keyboard.type(option);
  await page.getByRole('option', { name: option }).click();
}

test('a referred applicant hired: the referral waits for the probation, with its bonus', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/hiring/a/hiring.action_openings/new');
  await page.getByRole('textbox', { name: 'Opening', exact: true }).fill('E2E Referral driver');
  await page.getByRole('textbox', { name: 'Referral bonus' }).fill('5000');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/hiring\.action_openings\/\d+$/);

  await page.goto('/hiring/a/hiring.action_applicants/new');
  await page.getByRole('textbox', { name: 'Candidate', exact: true }).fill('Karim Ullah');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill('karim.ullah@example.test');
  await pick(page, 'Opening', 'E2E Referral driver');
  await pick(page, 'Referred by', 'Nadia Islam');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/hiring\.action_applicants\/\d+$/);
  await page.getByRole('button', { name: 'Hire', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Hire', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // The subscriber makes the referral within seconds.
  await expect
    .poll(
      async () => {
        await page.goto('/workforce/a/workforce.action_referrals');
        return page.getByRole('row').filter({ hasText: 'Karim Ullah' }).count();
      },
      { timeout: 30_000, intervals: [2_000] },
    )
    .toBe(1);
  const row = page.getByRole('row').filter({ hasText: 'Karim Ullah' });
  await expect(row).toContainText('Nadia Islam');
  await expect(row).toContainText('Waiting');
  await expect(row).toContainText('5,000');
});
