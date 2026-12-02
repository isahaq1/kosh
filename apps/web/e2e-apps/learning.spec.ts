/**
 * Learning end to end (RFC 0038 step 10, part 1): Dina, a Learning manager, writes and publishes a course taken in
 * order; Nadia finds it in the catalogue, enrols, takes its lessons — the second is closed until the first is done
 * —, and it is completed: the server said so, the page shows it. In Bangla the page speaks Bangla.
 */
import { expect, type Page, test } from '@playwright/test';
import { choose } from '../e2e/support.js';

const PASSWORD = 'correct horse battery';
const PAGE = '/elearning/a/elearning.action_learn';

async function signIn(page: Page, login: string): Promise<void> {
  await page.goto('/login');
  await page.getByLabel('Login').fill(login);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Apps' })).toBeVisible();
}

test('a course published by a manager is taken by a learner, in order, to its end', async ({
  page,
  browser,
}) => {
  await signIn(page, 'dina');
  const csrf = await page.evaluate(() => sessionStorage.getItem('kosh.csrf'));
  const headers = { 'x-csrf-token': csrf ?? '' };
  const made = await page.request.post('/api/v1/models/elearning.course', {
    headers,
    data: {
      name: 'E2E Fire safety',
      summary: 'What to do when the alarm sounds.',
      topic: 'Safety',
      sequential: true,
      lessons: {
        create: [
          {
            name: 'Why fires start',
            section: 'Before a fire',
            sequence: 1,
            body: '<p>Most fires start from <strong>electricity</strong>.</p>',
          },
          {
            name: 'When the alarm sounds',
            section: 'During a fire',
            sequence: 2,
            body: '<p>Leave by the nearest exit.</p>',
          },
        ],
      },
    },
  });
  expect(made.status(), await made.text()).toBeLessThan(300);
  const course = (await made.json()) as { id: number };
  expect(
    (
      await page.request.post(`/api/v1/models/elearning.course/${course.id}/transitions/publish`, {
        headers,
      })
    ).status(),
  ).toBe(200);

  const context = await browser.newContext();
  const nadia = await context.newPage();
  await signIn(nadia, 'nadia');
  await nadia.goto(PAGE);
  await expect(nadia.getByRole('heading', { name: 'My learning' })).toBeVisible();
  const catalogue = nadia.getByRole('region', { name: 'Catalogue' });
  await expect(catalogue).toContainText('E2E Fire safety');
  await expect(catalogue).toContainText('2 lessons');
  await catalogue.getByRole('button', { name: 'Open E2E Fire safety' }).click();

  // The plan before enrolling: nothing is open yet.
  await expect(nadia.getByRole('heading', { level: 1 })).toHaveText('E2E Fire safety');
  await expect(nadia.getByText('The lessons of this course are taken in order.')).toBeVisible();
  const lessons = nadia.getByRole('navigation', { name: 'Lessons' });
  await expect(
    lessons.getByRole('button', { name: 'Why fires start, not open yet' }),
  ).toBeDisabled();
  await nadia.getByRole('button', { name: 'Enrol' }).click();

  // Enrolled: the first lesson is shown, the second closed until it is done.
  await expect(nadia.getByRole('heading', { name: 'Why fires start' })).toBeVisible();
  await expect(nadia.getByRole('article')).toContainText('Most fires start from electricity.');
  await expect(
    lessons.getByRole('button', { name: 'When the alarm sounds, not open yet' }),
  ).toBeDisabled();
  await nadia.getByRole('button', { name: 'Done, next' }).click();
  await expect(nadia.getByRole('heading', { name: 'When the alarm sounds' })).toBeVisible();
  await expect(lessons.getByRole('button', { name: 'Why fires start, done' })).toBeEnabled();
  await expect(nadia.getByText('50 % done')).toBeVisible();
  // The lesson is in the address: a reload stays on it.
  await nadia.reload();
  await expect(nadia.getByRole('heading', { name: 'When the alarm sounds' })).toBeVisible();
  await nadia.getByRole('button', { name: 'Done, next' }).click();
  await expect(nadia.getByRole('heading', { name: 'Every lesson is done' })).toBeVisible();
  await expect(
    nadia.getByRole('progressbar', { name: 'E2E Fire safety: 100 % done' }),
  ).toBeVisible();
  // Completed: her certificate, with where anyone checks it (part 3).
  const certificate = nadia.getByRole('note');
  await expect(certificate).toContainText(/Certificate CERT\/\d{4}\/\d{5}/);
  const checkAt = await certificate.getByRole('link', { name: 'Check it' }).getAttribute('href');
  const checked = await nadia.request.get(new URL(String(checkAt), nadia.url()).toString());
  expect(checked.status()).toBe(200);
  expect(await checked.text()).toContain('This certificate is genuine and valid.');

  // Back in the list: among her courses, completed.
  await nadia.getByRole('button', { name: /All courses/ }).click();
  const mine = nadia.getByRole('region', { name: 'My courses' });
  await expect(mine).toContainText('E2E Fire safety');
  await expect(mine).toContainText('Completed');

  // In Bangla.
  await choose(nadia, 'Language', 'বাংলা');
  await expect(nadia.getByRole('heading', { name: 'আমার শেখা' })).toBeVisible();
  await expect(nadia.getByRole('region', { name: 'আমার কোর্স' })).toContainText('সম্পন্ন');
  await context.close();
});

test('a quiz is answered on its own page: a failed try, then a passed one does the lesson (part 2)', async ({
  page,
  browser,
}) => {
  await signIn(page, 'dina');
  const csrf = await page.evaluate(() => sessionStorage.getItem('kosh.csrf'));
  const headers = { 'x-csrf-token': csrf ?? '' };
  const survey = await page.request.post('/api/v1/models/survey.survey', {
    headers,
    data: {
      name: 'E2E extinguisher quiz',
      audience: 'invited',
      questions: {
        create: [
          {
            sequence: 10,
            title: 'Which extinguisher for an electrical fire?',
            kind: 'choice',
            required: true,
            choices: {
              create: [
                { sequence: 10, label: 'Carbon dioxide', score: '10' },
                { sequence: 20, label: 'Water', score: '0' },
              ],
            },
          },
        ],
      },
    },
  });
  expect(survey.status(), await survey.text()).toBeLessThan(300);
  const quiz = ((await survey.json()) as { id: number }).id;
  expect(
    (
      await page.request.post(`/api/v1/models/survey.survey/${quiz}/transitions/publish`, {
        headers,
      })
    ).status(),
  ).toBe(200);
  const made = await page.request.post('/api/v1/models/elearning.course', {
    headers,
    data: {
      name: 'E2E Extinguishers',
      summary: 'One quiz.',
      lessons: { create: [{ name: 'Check what you know', sequence: 1, kind: 'quiz', quiz }] },
    },
  });
  expect(made.status(), await made.text()).toBeLessThan(300);
  const course = ((await made.json()) as { id: number }).id;
  expect(
    (
      await page.request.post(`/api/v1/models/elearning.course/${course}/transitions/publish`, {
        headers,
      })
    ).status(),
  ).toBe(200);

  const context = await browser.newContext();
  const nadia = await context.newPage();
  await signIn(nadia, 'nadia');
  await nadia.goto(`${PAGE}?course=${course}`);
  await nadia.getByRole('button', { name: 'Enrol' }).click();
  const panel = nadia.getByRole('region', { name: 'Quiz' });
  await expect(panel).toContainText('70 % or more passes');
  // No "Done, next" on a quiz: it is passed, not ticked.
  await expect(nadia.getByRole('button', { name: 'Done, next' })).toHaveCount(0);

  const answerWith = async (start: string, choice: string): Promise<void> => {
    const [form] = await Promise.all([
      context.waitForEvent('page'),
      panel.getByRole('button', { name: start }).click(),
    ]);
    await expect(
      form.getByRole('heading', { name: 'E2E extinguisher quiz', level: 1 }),
    ).toBeVisible();
    await form
      .getByRole('group', { name: /Which extinguisher/ })
      .getByText(choice, { exact: true })
      .click();
    await form.getByRole('button', { name: 'Send' }).click();
    await expect(form.getByRole('status')).toBeVisible();
    await form.close();
  };
  await answerWith('Start the quiz', 'Water');
  // The page follows by itself: scored by the server from the response.
  const tries = panel.getByRole('list', { name: 'Your tries' });
  await expect(tries).toContainText('Did not pass', { timeout: 20_000 });
  await expect(tries).toContainText('0 %');
  await answerWith('Try again', 'Carbon dioxide');
  await expect(tries).toContainText('Passed', { timeout: 20_000 });
  await expect(tries).toContainText('100 %');
  await expect(nadia.getByText('Completed')).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Try again' })).toHaveCount(0);
  await context.close();
});

test('training made mandatory shows on the person’s course and in the manager’s matrix (part 3)', async ({
  page,
  browser,
}) => {
  await signIn(page, 'dina');
  const csrf = await page.evaluate(() => sessionStorage.getItem('kosh.csrf'));
  const headers = { 'x-csrf-token': csrf ?? '' };
  const made = await page.request.post('/api/v1/models/elearning.course', {
    headers,
    data: {
      name: 'E2E Manual handling',
      summary: 'Lifting without injury.',
      validMonths: 12,
      lessons: { create: [{ name: 'Lift with your legs', sequence: 1 }] },
    },
  });
  expect(made.status(), await made.text()).toBeLessThan(300);
  const course = ((await made.json()) as { id: number }).id;
  expect(
    (
      await page.request.post(`/api/v1/models/elearning.course/${course}/transitions/publish`, {
        headers,
      })
    ).status(),
  ).toBe(200);
  const people = await page.request.get('/api/v1/models/res.users/names?q=Nadia');
  const nadiaId = ((await people.json()) as { items: { id: number }[] }).items[0]?.id;
  expect(nadiaId).toBeGreaterThan(0);
  const assigned = await page.request.post('/api/v1/models/elearning.assignment', {
    headers,
    data: {
      name: 'E2E manual handling for all',
      course,
      dueDays: 10,
      users: { set: [nadiaId] },
    },
  });
  expect(assigned.status(), await assigned.text()).toBeLessThan(300);
  const assignment = ((await assigned.json()) as { id: number }).id;
  expect(
    (
      await page.request.post(
        `/api/v1/models/elearning.assignment/${assignment}/transitions/activate`,
        { headers },
      )
    ).status(),
  ).toBe(200);

  // The manager's matrix: Nadia is due on it.
  await page.goto('/elearning/a/elearning.action_matrix');
  await expect(page.getByRole('heading', { name: 'Training matrix' })).toBeVisible();
  const row = page.getByRole('row', { name: /Nadia Islam/ });
  await expect(row).toContainText('Due');
  await expect(page.getByRole('columnheader', { name: 'E2E Manual handling' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download as Excel' })).toHaveAttribute(
    'href',
    '/api/v1/learning/matrix?format=xlsx',
  );

  // Nadia sees it among her courses, mandatory, with its date; she completes it.
  const context = await browser.newContext();
  const nadia = await context.newPage();
  await signIn(nadia, 'nadia');
  await nadia.goto(PAGE);
  const mine = nadia.getByRole('region', { name: 'My courses' });
  const card = mine.getByRole('listitem').filter({ hasText: 'E2E Manual handling' });
  await expect(card).toContainText('Mandatory');
  await expect(card).toContainText(/Due /);
  await card.getByRole('button', { name: 'Open E2E Manual handling' }).click();
  await nadia.getByRole('button', { name: 'Done, next' }).click();
  await expect(nadia.getByRole('heading', { name: 'Every lesson is done' })).toBeVisible();
  await context.close();

  // The matrix follows: valid.
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(row).toContainText('Valid');
});
