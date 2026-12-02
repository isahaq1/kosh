/**
 * Projects billing's routes for the week's timesheet (RFC 0041 item 2): a week is sent for approval in one step.
 *
 * - `GET  /api/v1/timesheets/week/submit?date=`  what of that week is still to submit: `{ count, hours }`
 * - `POST /api/v1/timesheets/week/submit`        `{ date }`: submits it, as the person; `{ submitted }`
 *
 * Each line takes the same `submit` step as its button, so what may not be submitted is refused the same way.
 */
import { HttpProblem, type ModuleContext } from '@kosh/server';
import type { Env } from './.kosh/bindings.js';
import { weekToSubmit } from './module.js';

const mondayOf = (date: string): string => {
  const t = Date.parse(`${date}T00:00:00Z`);
  const weekday = (new Date(t).getUTCDay() + 6) % 7;
  return new Date(t - weekday * 86_400_000).toISOString().slice(0, 10);
};
const dateOf = (value: unknown, env: Env): string => {
  if (value === undefined || value === null || value === '') return env.today();
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(Date.parse(`${value}T00:00:00Z`))
  )
    throw new HttpProblem(400, 'invalid-date', 'Invalid request', 'date is a day: YYYY-MM-DD.');
  return value;
};

export function registerBillingRoutes(context: ModuleContext): void {
  const { app } = context;

  app.get('/api/v1/timesheets/week/submit', async (request) =>
    request.env(async (raw) => {
      const env = raw as unknown as Env;
      const lines = await weekToSubmit(
        env,
        mondayOf(dateOf((request.query as { date?: unknown }).date, env)),
      );
      const loaded = lines.length === 0 ? [] : [...(await lines.load(['hours']))];
      return {
        count: loaded.length,
        hours: loaded.reduce((sum, l) => sum + Number(l.hours), 0).toFixed(2),
      };
    }),
  );

  app.post('/api/v1/timesheets/week/submit', async (request) =>
    request.env(
      async (raw) => {
        const env = raw as unknown as Env;
        const lines = await weekToSubmit(
          env,
          mondayOf(dateOf((request.body as { date?: unknown } | null)?.date, env)),
        );
        if (lines.length === 0)
          throw new HttpProblem(
            409,
            'nothing-to-submit',
            'Nothing to submit',
            'Every hour of this week is submitted already, or none is logged.',
          );
        await lines.submit();
        await env.flush();
        return { submitted: lines.length };
      },
      { write: true },
    ),
  );
}
