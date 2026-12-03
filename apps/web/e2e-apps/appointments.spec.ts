/**
 * Appointments end to end (RFC 0041 item 7): Dina publishes an appointment type she hosts; a visitor — nobody
 * signed in — opens its public page, picks a free time, says who they are and books it; with the link they were
 * given they cancel it; the back-office shows the appointment, cancelled.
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

test('a published type booked from its public page by a visitor, then cancelled with their link', async ({
  page,
  browser,
}) => {
  await signIn(page, 'dina');
  const csrf = await page.evaluate(() => sessionStorage.getItem('kosh.csrf'));
  const headers = { 'x-csrf-token': csrf ?? '' };
  const query = encodeURIComponent(JSON.stringify({ login: 'dina' }));
  const [dina] = (
    (await (
      await page.request.get(`/api/v1/models/res.users?fields=id&filter=${query}`)
    ).json()) as {
      items: { id: number }[];
    }
  ).items;
  const made = await page.request.post('/api/v1/models/appointment.type', {
    headers,
    data: {
      name: 'E2E Site visit',
      published: true,
      duration: 30,
      step: 30,
      noticeHours: 0,
      changeHours: 0,
      hosts: { set: [dina?.id] },
      location: 'At our office',
    },
  });
  expect(made.status()).toBe(201);
  const type = (await made.json()) as { id: number };
  const { key } = (await (
    await page.request.get(`/api/v1/models/appointment.type/${String(type.id)}?fields=key`)
  ).json()) as { key: string };
  // The type on screen, with its page's address explained.
  await page.goto(`/appointments/a/appointments.action_types/${String(type.id)}`);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('E2E Site visit');

  // The visitor: another browser, nobody signed in.
  const context = await browser.newContext();
  const visitor = await context.newPage();
  await visitor.goto(`/api/v1/public/appointments/${key}/page`);
  await expect(visitor.getByRole('heading', { level: 1 })).toHaveText('E2E Site visit');
  await expect(visitor.getByText('At our office')).toBeVisible();
  const first = visitor.locator('ul.slots button').first();
  await expect(first).toBeVisible();
  await first.click();
  await visitor.getByLabel('Your name').fill('Visitor Karim');
  await visitor.getByLabel('Your email').fill('visitor.karim@example.test');
  await visitor.getByRole('button', { name: 'Book it' }).click();
  await expect(visitor.getByRole('status')).toContainText('It is booked');
  const link = visitor.getByRole('link');
  await expect(link).toBeVisible();

  // Their link: the appointment, cancelled by them.
  await link.click();
  await expect(visitor.getByRole('heading', { name: 'Your appointment' })).toBeVisible();
  await visitor.getByRole('button', { name: 'Cancel the appointment' }).click();
  await visitor.getByRole('button', { name: 'Yes, cancel it' }).click();
  await expect(visitor.getByRole('status')).toContainText('This appointment is cancelled');
  await context.close();

  // In the back-office: the appointment, cancelled, with who booked it.
  await page.goto('/appointments/a/appointments.action_bookings');
  await expect(page.getByRole('navigation', { name: 'Main menu' })).toBeVisible();
  const read = (await (
    await page.request.get(
      `/api/v1/models/appointment.booking?fields=state,visitorName&filter=${encodeURIComponent(JSON.stringify({ type: type.id }))}`,
    )
  ).json()) as { items: { state: string; visitorName: string }[] };
  expect(read.items).toEqual([
    expect.objectContaining({ state: 'cancelled', visitorName: 'Visitor Karim' }),
  ]);
});

test('the Appointments overview', async ({ page }) => {
  await signIn(page, 'dina');
  await page.goto('/appointments/a/appointment.action_overview');
  await expect(page.getByRole('heading', { name: 'Appointments · Overview' })).toBeVisible();
  for (const title of ['Booked', 'Types published', 'Appointments by host'])
    await expect(page.getByRole('region', { name: title, exact: true })).toBeVisible();
});
