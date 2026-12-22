/**
 * The shop floor end to end (RFC 0043 step 3): on the tablet's page Dina picks the Floor bench; the operator starts
 * the work order with a badge, pauses it with a reason, resumes and finishes it with what was produced and scrapped,
 * and it leaves the queue. An unknown badge is refused in words.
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

/** Opens the action dialog and names the operator by badge. */
async function byBadge(page: Page, action: string, badge = 'E2E-FLOOR'): Promise<void> {
  const actions = page.getByRole('region', { name: 'Sand the stool' });
  await actions.getByRole('button', { name: action, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const box = dialog.getByLabel('Badge');
  await box.fill(badge);
  await box.press('Enter');
}

test('a work order on the shop floor: started by badge, paused with a reason, resumed and finished', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/production/a/production.action_floor');
  await expect(page.getByRole('heading', { name: 'Shop floor', level: 1 })).toBeVisible();
  // The chooser shows once there are two work centres (other tests may add one).
  await expect(page.getByRole('list', { name: /^Work orders at / })).toBeVisible();
  const chooser = page.getByLabel('Work centre');
  if ((await chooser.count()) > 0) await chooser.selectOption({ label: 'Floor bench' });
  const queue = page.getByRole('list', { name: 'Work orders at Floor bench' });
  const card = queue.getByRole('button', { name: /Sand the stool/ });
  await expect(card).toContainText('Ready');
  await card.click();

  // A badge nobody has is refused, and the dialog stays.
  await byBadge(page, 'Start', 'NOBODY');
  await expect(page.getByRole('dialog')).toContainText('This badge belongs to nobody here.');
  await page.keyboard.press('Escape');

  await byBadge(page, 'Start');
  await expect(page.getByRole('status')).toContainText('Floor operator is on Sand the stool.');
  await expect(card).toContainText('In progress');
  await expect(card).toContainText('Floor operator working');

  await page
    .getByRole('region', { name: 'Sand the stool' })
    .getByRole('button', { name: 'Pause' })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Machine problem' }).click();
  const box = page.getByRole('dialog').getByLabel('Badge');
  await box.fill('E2E-FLOOR');
  await box.press('Enter');
  await expect(card).toContainText('Floor operator paused: Machine problem');

  await byBadge(page, 'Resume');
  await expect(card).toContainText('Floor operator working');

  await page
    .getByRole('region', { name: 'Sand the stool' })
    .getByRole('button', { name: 'Finish' })
    .click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Produced').fill('3');
  await dialog.getByLabel('Scrapped', { exact: true }).fill('1');
  await dialog.getByLabel('Why scrapped').fill('Split leg');
  await dialog.getByLabel('Badge').fill('E2E-FLOOR');
  await dialog.getByLabel('Badge').press('Enter');
  await expect(page.getByRole('status')).toContainText('Floor operator finished Sand the stool.');
  await expect(card).toHaveCount(0);
});
