/**
 * Every menu of every app opens without an error. The page that crashed on the Sales overview ("Something went
 * wrong! value.map is not a function") passed every other test, because none opened it with data; the overview
 * cards that each said "need the X-CSRF-Token header" did too, because the sweep only looked for the error screen.
 * So this sweep opens each menu's action — and, where the view has rows, the first record's form — as a manager of
 * the apps and as a user of many of them, and fails on:
 *
 * - the router's error screen or an uncaught page error;
 * - a server 5xx;
 * - an API answer of 4xx to a request the page made by itself (what a person may not do is not offered, so a
 *   screen that asks for it is wrong), but a 404 for a picture that was never uploaded;
 * - an error shown on the page (`role="alert"` in the main region: a card, a panel, a form's banner);
 * - for the manager, a serious or critical accessibility violation found by axe (WCAG 2.1 A and AA) on any of
 *   those pages — what the five pages of `e2e/a11y.spec.ts` check, on every screen of every app.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

const PASSWORD = 'correct horse battery';

interface MenuNode {
  readonly id: string;
  readonly label: string;
  readonly action?: string;
  readonly children: readonly MenuNode[];
}

async function signIn(page: Page, login: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Login').fill(login);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Apps' })).toBeVisible();
}

const flatten = (nodes: readonly MenuNode[]): MenuNode[] =>
  nodes.flatMap((n) => [n, ...flatten(n.children)]);

/** The apps are dealt into parts, each a test with its own time: one sweep of every app outgrew fifteen minutes. */
const PARTS = 4;
/** A manager of every app, and a user (no manager) of many. */
const PEOPLE = ['dina', 'rahim'] as const;

for (const login of PEOPLE)
  for (let part = 0; part < PARTS; part += 1)
    test(`every menu of every app opens without an error, as ${login} (part ${part + 1} of ${PARTS})`, async ({
      page,
    }) => {
      await sweep(page, login, part);
    });

/** A 4xx a page may meet without anything being wrong. */
const expected = (status: number, url: string): boolean =>
  // A picture or file that was never uploaded.
  (status === 404 && /\/(avatar|image|logo|photo|attachments?)\b/.test(url)) ||
  // Asking whether one is signed in, before being so.
  (status === 401 && url.endsWith('/api/v1/auth/me'));

async function settle(page: Page): Promise<void> {
  await expect(page.getByRole('main')).toBeVisible();
  await page.waitForLoadState('networkidle');
}

async function sweep(page: Page, login: string, part: number): Promise<void> {
  test.setTimeout(900_000);
  await signIn(page, login);
  const problems: string[] = [];
  let where = '';
  page.on('pageerror', (error) => problems.push(`${where}: uncaught ${error.message}`));
  page.on('response', (response) => {
    const status = response.status();
    const url = response.url();
    if (status >= 500) problems.push(`${where}: ${status} ${url}`);
    else if (
      status >= 400 &&
      url.includes('/api/') &&
      response.request().resourceType() !== 'document' &&
      !expected(status, url)
    )
      problems.push(`${where}: ${status} ${response.request().method()} ${url}`);
  });
  const look = async () => {
    if ((await page.getByText(/Something went wrong/i).count()) > 0) {
      const detail = (await page.getByRole('main').innerText()).slice(0, 200).replace(/\s+/g, ' ');
      problems.push(`${where}: error screen — ${detail}`);
    }
    for (const alert of await page.getByRole('main').getByRole('alert').all()) {
      const text = (await alert.innerText()).trim().replace(/\s+/g, ' ');
      if (text !== '') problems.push(`${where}: shown — ${text.slice(0, 200)}`);
    }
  };

  // Accessibility: once per rule and page, the manager's pass only (the user sees the same screens, fewer of them).
  const axe = async () => {
    if (login !== 'dina') return;
    // Embedded frames (a site page's live preview) are pages of their own: one that polls or blocks scripts kept
    // axe waiting for minutes.
    const results = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .exclude('iframe') // (not .options(): it would replace the tags' runOnly)
      .analyze();
    for (const v of results.violations)
      if (v.impact === 'serious' || v.impact === 'critical')
        problems.push(
          `${where}: axe ${v.id} — ${v.help} (${v.nodes
            .slice(0, 3)
            .map((n) => n.target.join(' '))
            .join(', ')})`,
        );
  };

  const apps = (
    (await (await page.request.get('/api/v1/apps')).json()) as { apps: { code: string }[] }
  ).apps;
  expect(apps.length).toBeGreaterThan(5);
  let opened = 0;
  for (const app of apps.filter((_, i) => i % PARTS === part)) {
    const menus = (
      (await (await page.request.get(`/api/v1/menus?app=${app.code}`)).json()) as {
        menus: MenuNode[];
      }
    ).menus;
    for (const menu of flatten(menus)) {
      if (menu.action === undefined) continue;
      where = `${app.code} › ${menu.label} (${menu.action})`;
      await page.goto(`/${app.code}/a/${menu.action}`);
      await settle(page);
      await look();
      await axe();
      opened += 1;
      // The first record of a list, opened as a person would: its form, tiles, next step and rail.
      const row = page.getByRole('main').locator('tbody tr[tabindex="0"]').first();
      if ((await row.count()) > 0) {
        where = `${app.code} › ${menu.label} › first record`;
        await row.click();
        await settle(page);
        await look();
        await axe();
      }
    }
  }
  expect(opened).toBeGreaterThan(5);
  expect(problems, problems.join('\n')).toEqual([]);
}
