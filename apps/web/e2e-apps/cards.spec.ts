/**
 * Lists on a phone (RFC 0033 addendum, step 1): below 640 px a list's rows are cards — the record's name, facts,
 * the status and the amount —; a tap opens the record, a long press starts selecting.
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

test('on a phone a list is cards: name, facts, status; a long press selects, a tap deselects, then opens', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, 'rahim');
  await page.goto('/sales/a/sales.action_orders');
  const cards = page.getByRole('list', { name: 'Records as cards' });
  await expect(cards).toBeVisible();
  // No table to scroll sideways.
  await expect(page.getByRole('table')).toHaveCount(0);
  const first = cards.getByRole('listitem').first();
  await expect(first).toHaveAccessibleName(/^SO\//);
  // Facts as labels and values, and the status chip.
  await expect(first.locator('dl dt').first()).toBeVisible();
  await expect(first.locator('dl dd').first()).not.toBeEmpty();
  // A long press selects it: held until the selection bar shows, then a tap adds another card.
  const button = first.getByRole('button').first();
  const box = await button.boundingBox();
  if (box === null) throw new Error('the card is not on screen');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(page.getByRole('toolbar', { name: '1 selected' })).toBeVisible();
  await page.mouse.up();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  // While selecting, a tap takes the card out of the selection instead of opening it.
  await button.click();
  await expect(page.getByRole('toolbar', { name: /selected/ })).toHaveCount(0);
  // Nothing selected, a tap opens the record.
  await button.click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('SO/');
});

test('in Bangla the cards are named in Bangla; wider than a phone the list is the table again', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await signIn(page, 'rahim');
  await page.evaluate(() => localStorage.setItem('kosh.lang', 'bn'));
  await page.goto('/sales/a/sales.action_orders');
  await expect(page.getByRole('list', { name: 'কার্ডে রেকর্ড' })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole('table')).toBeVisible();
  await expect(page.getByRole('list', { name: 'কার্ডে রেকর্ড' })).toHaveCount(0);
});

async function newTodo(page: Page, name: string): Promise<void> {
  await page.goto('/focus/a/focus.action_tasks/new');
  await page.getByRole('textbox', { name: 'To-do', exact: true }).fill(name);
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/focus\.action_tasks\/\d+$/);
}

test('a swipe runs the side’s action through the server; More offers the same, with Undo (RFC 0033 addendum step 2)', async ({
  page,
}) => {
  await signIn(page, 'rahim');
  await newTodo(page, 'Swiped to done');
  await newTodo(page, 'Archived from More');
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/focus/a/focus.action_tasks?view=list');
  const cards = page.getByRole('list', { name: 'Records as cards' });
  const swiped = cards.getByRole('listitem', { name: 'Swiped to done' });
  await expect(swiped).toBeVisible();
  // Dragged toward the end a little: the start side's action shows, and the card springs back when let go early.
  const box = await swiped.getByRole('button').first().boundingBox();
  if (box === null) throw new Error('the card is not on screen');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + 40, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, y, { steps: 5 });
  await expect(swiped).toHaveAttribute('data-swipe', 'complete');
  await page.mouse.up();
  await expect(swiped).not.toHaveAttribute('data-swipe', 'complete');
  await expect(swiped).toBeVisible();
  // Past a third of the width: done — the list shows what is still to do, so it leaves.
  await page.mouse.move(box.x + 40, y);
  await page.mouse.down();
  await page.mouse.move(box.x + 40 + box.width * 0.6, y, { steps: 10 });
  await page.mouse.up();
  await expect(swiped).toHaveCount(0);
  // The same from the More menu, for the keyboard: Archive, then Undo puts it back.
  const archived = cards.getByRole('listitem', { name: 'Archived from More' });
  await archived.getByRole('button', { name: 'More for Archived from More' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  await expect(archived).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(cards.getByRole('listitem', { name: 'Archived from More' })).toBeVisible();
});
