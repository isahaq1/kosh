/**
 * Subcontracting end to end (RFC 0041 item 5): Dina's order of two boards from the vendor who makes them is a
 * subcontract order with its components to send; she opens it from Production › Subcontracting, sends the copper
 * wire from its transfer, and the order says the components are sent — the vendor holds them, still our stock.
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

const query = (filter: object) => encodeURIComponent(JSON.stringify(filter));

test('a subcontract order from a purchase order: components sent from its transfer, then held by the vendor', async ({
  page,
}) => {
  await signIn(page, 'dina');
  await page.goto('/production/a/production.action_subcontracts');
  const row = page.getByRole('row').filter({ hasText: 'E2E Board' });
  await expect(row).toContainText('Components to send');
  await expect(row).toContainText(/SUB\/\d{4}\/\d+/);

  const [sub] = (
    (await (
      await page.request.get(
        `/api/v1/models/production.subcontract?fields=id,name&filter=${query({ status: 'to_send' })}`,
      )
    ).json()) as { items: { id: number; name: string }[] }
  ).items;
  await page.goto(`/production/a/production.action_subcontracts/${String(sub?.id)}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(sub?.name ?? 'SUB/');
  await expect(page.getByRole('table', { name: 'components' })).toBeVisible();
  await expect(page.getByRole('table', { name: 'transfers' })).toBeVisible();

  // The components' transfer: validated from its own form.
  const [send] = (
    (await (
      await page.request.get(
        `/api/v1/models/stock.picking?fields=id&filter=${query({ subcontract: sub?.id, kind: 'internal' })}`,
      )
    ).json()) as { items: { id: number }[] }
  ).items;
  await page.goto(`/stockroom/a/stockroom.action_transfers/${String(send?.id)}`);
  await expect(page.getByRole('button', { name: /^State: Confirmed/ })).toBeVisible();
  await page.getByRole('button', { name: 'Validate' }).click();
  await expect(page.getByRole('button', { name: /^State: Done/ })).toBeVisible();

  // Back on the order: sent, and the vendor holds the four wires.
  await page.goto(`/production/a/production.action_subcontracts/${String(sub?.id)}`);
  await expect(page.getByText('Components sent').first()).toBeVisible();
  const [component] = (
    (await (
      await page.request.get(
        `/api/v1/models/production.subcontract.component?fields=required,held&filter=${query({ subcontract: sub?.id })}`,
      )
    ).json()) as { items: { required: string; held: string }[] }
  ).items;
  expect(Number(component?.required)).toBe(4);
  expect(Number(component?.held)).toBe(4);
});
