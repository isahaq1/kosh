/**
 * Phone end to end (RFC 0042 step 3), on the test line: Dina, a Phone manager, has a line and her own phone; Call
 * beside a contact's number asks what it is about and makes the call — her phone rings first —; the dialog follows
 * what the line reports to the end, and the contact's chatter notes the call. An incoming call from that contact
 * shows its card, with the way to the contact, until nobody answers; it is then noted as missed.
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

test('click-to-call from a contact on the test line, followed to its end; an incoming call’s card', async ({
  page,
}) => {
  await signIn(page, 'dina');
  const csrf = await page.evaluate(() => localStorage.getItem('kosh.csrf'));
  const headers = { 'x-csrf-token': csrf ?? '' };
  const post = async (url: string, data: unknown): Promise<Record<string, unknown>> => {
    const res = await page.request.post(url, { headers, data: data as Record<string, unknown> });
    expect(res.status(), `${url}: ${await res.text()}`).toBeLessThan(300);
    return (await res.json()) as Record<string, unknown>;
  };
  const get = async (url: string): Promise<Record<string, unknown>> =>
    (await (await page.request.get(url)).json()) as Record<string, unknown>;
  const filter = (where: unknown) => encodeURIComponent(JSON.stringify(where));

  // A test line of her own (a number this run only) and her phone on it.
  const [me] = (
    await get(`/api/v1/models/res.users?fields=login&filter=${filter({ login: 'dina' })}`)
  )['items'] as { id: number }[];
  const lineNumber = `+88096${String(Date.now()).slice(-8)}`;
  const line = (await post('/api/v1/models/voip.line', {
    name: `E2E desk ${lineNumber.slice(-4)}`,
    provider: 'test',
    number: lineNumber,
    countryCode: '+880',
  })) as { id: number };
  const [agent] = (
    await get(`/api/v1/models/voip.agent?fields=id&filter=${filter({ user: me?.id })}`)
  )['items'] as { id: number }[];
  if (agent === undefined)
    await post('/api/v1/models/voip.agent', {
      user: me?.id,
      line: line.id,
      phone: '+8801711000555',
    });
  else {
    const res = await page.request.patch(`/api/v1/models/voip.agent/${agent.id}`, {
      headers,
      data: { line: line.id },
    });
    expect(res.status(), await res.text()).toBe(200);
  }
  const contactNumber = `+88018${String(Date.now()).slice(-8)}`;
  const contact = (await post('/api/v1/models/res.partner', {
    name: 'E2E Phone Customer',
    phone: contactNumber,
  })) as { id: number };

  // Call, beside the number on the contact's page: what it is about, then her phone rings first.
  await page.goto(`/contacts/a/contacts.action_partners/${contact.id}`);
  await page.locator('[data-kosh-voip-call]').first().click();
  const dialog = page.getByRole('dialog', { name: `Call ${contactNumber}` });
  await dialog.getByLabel('What is it about? (optional)').fill('The quotation');
  await dialog.getByRole('button', { name: 'Call now' }).click();
  await expect(dialog.getByRole('status')).toHaveText(
    `Your phone is ringing: answer it to call ${contactNumber}.`,
  );

  // The line reports: ringing, answered, ended — the dialog follows.
  const [made] = (
    await get(
      `/api/v1/models/voip.call?fields=externalId&filter=${filter({ partner: contact.id })}`,
    )
  )['items'] as { externalId: string }[];
  const externalId = String(made?.externalId);
  await post('/api/v1/voip/test-line/events', { events: [{ kind: 'ringing', externalId }] });
  await expect(dialog.getByRole('status')).toHaveText(`Ringing ${contactNumber}…`, {
    timeout: 15_000,
  });
  await post('/api/v1/voip/test-line/events', {
    events: [
      { kind: 'answered', externalId },
      { kind: 'ended', externalId, duration: 125 },
    ],
  });
  await expect(dialog.getByRole('status')).toHaveText('The call ended.', { timeout: 15_000 });
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();

  // The contact's chatter notes it, on the contact's page.
  const chatter = page.getByRole('region', { name: 'Chatter' });
  await page.reload();
  await expect(
    chatter.getByText(`Call made · 2 min · ${contactNumber} · The quotation`),
  ).toBeVisible();

  // An incoming call from the contact: the card on any page, with the way to the contact.
  await page.goto('/');
  const incomingId = `in-${Date.now()}`;
  await post('/api/v1/voip/test-line/events', {
    events: [{ kind: 'incoming', externalId: incomingId, from: contactNumber, to: lineNumber }],
  });
  const card = page.getByRole('alertdialog', { name: /^Call on E2E desk/ });
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card.getByText('E2E Phone Customer')).toBeVisible();
  await card.getByRole('button', { name: 'Open the contact' }).click();
  await expect(page).toHaveURL(new RegExp(`/${contact.id}$`));

  // Nobody answers: the card goes, the call is noted as missed on the contact.
  await post('/api/v1/voip/test-line/events', {
    events: [{ kind: 'missed', externalId: incomingId }],
  });
  await expect(card).toBeHidden({ timeout: 20_000 });
  await page.reload();
  await expect(chatter.getByText(`Missed call from ${contactNumber}`)).toBeVisible();
  await expect(chatter.getByText(`Call back ${contactNumber}`)).toBeVisible();
});
