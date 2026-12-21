/**
 * Calls in the chat end to end (RFC 0042 §2, step 1), with Chrome's fake camera and microphone and a real LiveKit
 * (`e2e/server.ts`): Dina video-calls Maria from their conversation; Maria, on another page, gets the ringing card and
 * answers; each sees the other's tile and camera; muting shows on the other side; the window shrinks to a corner and
 * the call goes on; the last one out ends it and both conversations note it. A declined call closes the caller's
 * window and is noted as missed. The call window has no serious accessibility violations. A call on a record (step 2):
 * Dina calls from a purchase order's chatter, Maria who follows it is rung with the order's name and answers, and the
 * order's chatter notes the call.
 */
import AxeBuilder from '@axe-core/playwright';
import { type Browser, expect, type Page, test } from '@playwright/test';
import { signIn } from './support.js';

const CHAT = '/chat/a/messaging.action_chat';
const MEDIA = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];

test.use({ launchOptions: { args: MEDIA }, permissions: ['microphone', 'camera'] });

/** Opens (or starts) Dina's direct conversation with Maria. */
async function conversationWithMaria(page: Page) {
  await page.goto(CHAT);
  await expect(page.getByRole('heading', { name: 'Chat', level: 1 })).toBeVisible();
  const existing = page.getByRole('button', { name: /^Maria Das/ });
  if ((await existing.count()) > 0) await existing.first().click();
  else {
    await page.getByRole('button', { name: 'New conversation' }).click();
    await page.getByRole('menuitem', { name: 'New message' }).click();
    const dialog = page.getByRole('dialog', { name: 'New message' });
    await dialog.getByRole('combobox', { name: 'To…' }).fill('Maria');
    await dialog.getByRole('option', { name: 'Maria Das' }).click();
  }
  const conversation = page.getByRole('region', { name: 'Maria Das' });
  await expect(conversation.getByRole('heading', { name: 'Maria Das' })).toBeVisible();
  return conversation;
}

async function asMaria(browser: Browser): Promise<{ page: Page; close: () => Promise<void> }> {
  const context = await browser.newContext({ permissions: ['microphone', 'camera'] });
  const page = await context.newPage();
  await signIn(page, 'maria');
  return { page, close: () => context.close() };
}

test('a video call: rung, answered, both seen, muted, made small, ended with a note', async ({
  page,
  browser,
}) => {
  await signIn(page, 'dina');
  const conversation = await conversationWithMaria(page);
  const maria = await asMaria(browser);

  await conversation.getByRole('button', { name: 'Video call' }).click();
  const mine = page.getByRole('region', { name: 'Call: Maria Das' });
  await expect(mine.getByText('1 person')).toBeVisible({ timeout: 20_000 });

  // Maria is on the home page: the call rings there.
  // Live through the gateway; at worst the page's own check a few seconds later.
  const ring = maria.page.getByRole('alertdialog', { name: 'Dina Rahman is video calling' });
  await expect(ring).toBeVisible({ timeout: 30_000 });
  await ring.getByRole('button', { name: 'Answer' }).click();
  await expect(ring).toHaveCount(0);
  const hers = maria.page.getByRole('region', { name: 'Call: Dina Rahman' });
  await expect(hers.getByText('2 people')).toBeVisible({ timeout: 20_000 });
  await expect(mine.getByText('2 people')).toBeVisible({ timeout: 20_000 });

  // Each sees the other's tile with their camera (the fake device's picture).
  const mariaTile = mine.locator('[data-kosh-call-tile]').filter({ hasText: 'Maria Das' });
  await expect(mariaTile.locator('video')).toBeVisible({ timeout: 20_000 });
  const dinaTile = hers.locator('[data-kosh-call-tile]').filter({ hasText: 'Dina Rahman' });
  await expect(dinaTile.locator('video')).toBeVisible({ timeout: 20_000 });

  // Ctrl+D mutes; Maria sees it on Dina's tile.
  await page.keyboard.press('Control+d');
  await expect(mine.getByRole('button', { name: 'Unmute' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(dinaTile.getByLabel('Muted')).toBeVisible({ timeout: 15_000 });

  const results = await new AxeBuilder({ page }).include('[data-kosh-call-window]').analyze();
  const serious = results.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(serious.map((v) => `${v.id} (${v.nodes.length}) ${v.help}`)).toEqual([]);

  // Small in a corner: the call goes on while Dina works elsewhere.
  await mine.getByRole('button', { name: 'Make it small' }).click();
  await expect(mine.getByRole('button', { name: 'Make it large' })).toBeVisible();
  await expect(hers.getByText('2 people')).toBeVisible();

  // Dina leaves: Maria stays alone; Maria leaves: the call ends, noted in the conversation for both.
  await mine.getByRole('button', { name: 'Leave' }).click();
  await expect(mine).toHaveCount(0);
  await expect(hers.getByText('1 person')).toBeVisible({ timeout: 20_000 });
  await hers.getByRole('button', { name: 'Leave' }).click();
  await expect(hers).toHaveCount(0);
  await expect(conversation.locator('[data-kosh-call-note="ended"]').last()).toContainText(
    /Video call · \d+ min · Dina Rahman, Maria Das/,
    { timeout: 15_000 },
  );
  await maria.page.goto(CHAT);
  await maria.page.getByRole('button', { name: /^Dina Rahman/ }).click();
  await expect(
    maria.page
      .getByRole('region', { name: 'Dina Rahman' })
      .locator('[data-kosh-call-note="ended"]')
      .last(),
  ).toContainText('Video call');
  await maria.close();
});

test("declined: the caller's window closes and the call is noted as missed", async ({
  page,
  browser,
}) => {
  await signIn(page, 'dina');
  const conversation = await conversationWithMaria(page);
  const maria = await asMaria(browser);
  await conversation.getByRole('button', { name: 'Call', exact: true }).click();
  const mine = page.getByRole('region', { name: 'Call: Maria Das' });
  await expect(mine).toBeVisible();
  const ring = maria.page.getByRole('alertdialog', { name: 'Dina Rahman is calling' });
  await expect(ring).toBeVisible({ timeout: 30_000 });
  await ring.getByRole('button', { name: 'Decline' }).click();
  await expect(ring).toHaveCount(0);
  await expect(mine).toHaveCount(0, { timeout: 15_000 });
  await expect(conversation.locator('[data-kosh-call-note="missed"]').last()).toHaveText(
    'Missed call',
    { timeout: 15_000 },
  );
  await maria.close();
});

test("a call on a record: its follower is rung with the record's name, the chatter notes it", async ({
  page,
  browser,
}) => {
  const maria = await asMaria(browser);
  await maria.page.goto('/purchase/a/purchase.action_orders');
  await maria.page.getByRole('row', { name: /PO-R-002/ }).click();
  const herChatter = maria.page.getByRole('region', { name: 'Chatter' });
  const follow = herChatter.getByRole('button', { name: 'Follow', exact: true });
  await expect(follow.or(herChatter.getByRole('button', { name: 'Following' }))).toBeVisible();
  if ((await follow.count()) > 0) await follow.click();
  await expect(herChatter.getByRole('button', { name: 'Following' })).toBeVisible();
  await maria.page.goto('/');

  await signIn(page, 'dina');
  await page.goto('/purchase/a/purchase.action_orders');
  await page.getByRole('row', { name: /PO-R-002/ }).click();
  await expect(page.getByRole('heading', { name: 'PO-R-002' })).toBeVisible();
  const chatter = page.getByRole('region', { name: 'Chatter' });
  await chatter.getByRole('button', { name: 'Call', exact: true }).click();
  const mine = page.getByRole('region', { name: 'Call: PO-R-002' });
  await expect(mine.getByText('1 person')).toBeVisible({ timeout: 20_000 });

  const ring = maria.page.getByRole('alertdialog', { name: 'Dina Rahman is calling' });
  await expect(ring).toBeVisible({ timeout: 30_000 });
  await expect(ring.locator('[data-kosh-call-about]')).toHaveText('PO-R-002');
  await ring.getByRole('button', { name: 'Answer' }).click();
  const hers = maria.page.getByRole('region', { name: 'Call: PO-R-002' });
  await expect(hers.getByText('2 people')).toBeVisible({ timeout: 20_000 });
  await expect(mine.getByText('2 people')).toBeVisible({ timeout: 20_000 });

  await hers.getByRole('button', { name: 'Leave' }).click();
  await expect(mine.getByText('1 person')).toBeVisible({ timeout: 20_000 });
  await mine.getByRole('button', { name: 'Leave' }).click();
  await expect(mine).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole('region', { name: 'Chatter' }).locator('[data-kosh-call-note="ended"]').first(),
  ).toContainText(/Call · \d+ min · Dina Rahman, Maria Das/, { timeout: 15_000 });
  await maria.close();
});
