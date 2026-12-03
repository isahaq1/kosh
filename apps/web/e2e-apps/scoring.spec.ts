/**
 * Lead scoring end to end (RFC 0041 item 7): Dina writes a scoring rule on screen — deals that come from an event
 * get 15 points —, makes a deal that came from one, and within seconds its form says the score and why.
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

async function choose(page: Page, field: string, option: string): Promise<void> {
  await page.getByRole('combobox', { name: field, exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test('a scoring rule written on screen; a deal that matches says its score and why', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/pipeline/a/pipeline.action_score_rules/new');
  await page.getByRole('textbox', { name: 'Reason', exact: true }).fill('E2E Met at an event');
  await page.getByRole('textbox', { name: 'Points' }).fill('15');
  await choose(page, 'When', 'Source');
  await choose(page, 'Comparison', 'is');
  await page.getByRole('textbox', { name: 'Value', exact: true }).fill('event');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/pipeline\.action_score_rules\/\d+$/);

  await page.goto('/pipeline/a/pipeline.action_deals/new');
  await page.getByRole('textbox', { name: 'Deal', exact: true }).fill('E2E Stand visitors');
  await choose(page, 'Source', 'Event');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/pipeline\.action_deals\/\d+$/);
  const id = Number(page.url().split('/').pop());

  // The subscriber scores it within seconds: read from the server, then shown on the form.
  await expect
    .poll(
      async () => {
        const read = await page.request.get(
          `/api/v1/models/crm.deal/${String(id)}?fields=score,scoreWhy`,
        );
        const deal = (await read.json()) as { score: number; scoreWhy: string | null };
        return (deal.scoreWhy ?? '').includes('+15 E2E Met at an event') ? deal.score : -1;
      },
      { timeout: 30_000, intervals: [1_000] },
    )
    .toBeGreaterThanOrEqual(15);
  await page.reload();
  await expect(page.getByText('+15 E2E Met at an event').first()).toBeVisible();

  // A comparison that does not fit is refused in words.
  await page.goto('/pipeline/a/pipeline.action_score_rules/new');
  await page.getByRole('textbox', { name: 'Reason', exact: true }).fill('E2E Nonsense');
  await choose(page, 'When', 'Source');
  await choose(page, 'Comparison', 'is at least');
  await page.getByRole('textbox', { name: 'Value', exact: true }).fill('5');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('alert').first()).toContainText('The comparison does not fit');
});
