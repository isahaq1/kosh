/**
 * Projects › My week (RFC 0041 item 2): the week's timesheet as a grid — a row per task, a column per day, typed
 * like a spreadsheet — with what the working calendar expects under each day, and the timer in its header. The
 * server holds the hours, the locks and the timer; this page shows them and sends what is typed, cell by cell.
 */
import { Alert, ApiError, Badge, Button, Input, type PageProps, Spinner, useKosh } from '@kosh/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type KeyboardEvent, type ReactElement, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface Cell {
  readonly hours: string;
  readonly lines: number;
  readonly locked: boolean;
}
interface Row {
  readonly task: { readonly id: number; readonly name: string };
  readonly project: { readonly id: number; readonly name: string };
  readonly cells: Readonly<Record<string, Cell>>;
  readonly total: string;
  readonly proposed: boolean;
}
interface Timer {
  readonly task: { readonly id: number; readonly name: string };
  readonly project: { readonly name: string };
  readonly note: string;
  readonly startedAt: string;
  readonly seconds: number;
}
interface Week {
  readonly from: string;
  readonly to: string;
  readonly today: string;
  readonly days: readonly {
    readonly date: string;
    readonly expected: string;
    readonly logged: string;
  }[];
  readonly rows: readonly Row[];
  readonly total: string;
  readonly expected: string;
  readonly timer: Timer | null;
}

const message = (e: unknown): string => (e instanceof ApiError ? e.message : String(e));
const plusDays = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
/** `1.50` as it is typed: `1.5`; nothing for no hours. */
const shown = (hours: string | undefined): string =>
  hours === undefined || Number(hours) === 0 ? '' : String(Number(hours));
const clock = (seconds: number): string => {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};

/** The running timer: the server said how long it has run; the page counts on from there. */
function Running({ timer }: { readonly timer: Timer }): ReactElement {
  const [now, setNow] = useState(() => Date.now());
  const [since] = useState(() => Date.now() - timer.seconds * 1000);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  return (
    <span className="font-mono text-lg tabular-nums" role="timer">
      {clock(Math.max(0, Math.floor((now - since) / 1000)))}
    </span>
  );
}

export function Week({ api }: PageProps): ReactElement {
  const { t } = useTranslation('project');
  const { format } = useKosh();
  const client = useQueryClient();
  const [date, setDate] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Tasks added to the grid and not logged on yet.
  const [added, setAdded] = useState<readonly Row['task'][]>([]);
  const [search, setSearch] = useState('');
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});

  const week = useQuery({
    queryKey: ['timesheets', 'week', date],
    queryFn: () =>
      api.call<Week>('GET', `/api/v1/timesheets/week${date === null ? '' : `?date=${date}`}`),
  });
  const found = useQuery({
    queryKey: ['timesheets', 'tasks', search],
    queryFn: () =>
      api.call<{ items: { id: number; displayName: string }[] }>(
        'GET',
        `/api/v1/models/project.task/names?q=${encodeURIComponent(search)}`,
      ),
    enabled: search.trim().length >= 2,
  });
  // With Projects billing: what of the week is still to submit (without it the route is not there).
  const toSubmit = useQuery({
    queryKey: ['timesheets', 'week', date, 'submit'],
    queryFn: () =>
      api.call<{ count: number; hours: string }>(
        'GET',
        `/api/v1/timesheets/week/submit${date === null ? '' : `?date=${date}`}`,
      ),
    retry: false,
  });
  const refresh = (): void => {
    void client.invalidateQueries({ queryKey: ['timesheets', 'week'] });
  };
  const submit = useMutation({
    mutationFn: () =>
      api.call<{ submitted: number }>('POST', '/api/v1/timesheets/week/submit', {
        ...(date === null ? {} : { date }),
      }),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (e) => setError(message(e)),
  });
  const set = useMutation({
    mutationFn: (cell: { task: number; date: string; hours: string }) =>
      api.call('PUT', '/api/v1/timesheets/cell', cell),
    onSuccess: (_done, cell) => {
      setError(null);
      setDrafts((d) => {
        const { [`${cell.task}:${cell.date}`]: _sent, ...rest } = d;
        return rest;
      });
      refresh();
    },
    onError: (e) => setError(message(e)),
  });
  const timer = useMutation({
    mutationFn: (step: { kind: 'start'; task: number } | { kind: 'stop' } | { kind: 'discard' }) =>
      step.kind === 'start'
        ? api.call('POST', '/api/v1/timesheets/timer', { task: step.task })
        : api.call('POST', `/api/v1/timesheets/timer/${step.kind}`, {}),
    onSuccess: () => {
      setError(null);
      refresh();
    },
    onError: (e) => setError(message(e)),
  });

  if (week.isPending) return <Spinner label={t('week.loading')} />;
  if (week.isError || week.data === undefined)
    return (
      <div className="mx-auto max-w-3xl p-4">
        <Alert tone="danger">{message(week.error)}</Alert>
      </div>
    );
  const data = week.data;
  const rows: Row[] = [
    ...data.rows,
    ...added
      .filter((task) => !data.rows.some((r) => r.task.id === task.id))
      .map((task) => ({
        task,
        project: { id: 0, name: '' },
        cells: {},
        total: '0.00',
        proposed: true,
      })),
  ];
  const commit = (task: number, day: string, text: string, before: string): void => {
    if (text.trim() === before) return;
    set.mutate({ task, date: day, hours: text });
  };
  // The arrows move between cells, as in a spreadsheet; Enter sends the cell and goes down.
  const onKey = (e: KeyboardEvent<HTMLInputElement>, row: number, col: number): void => {
    const step: Record<string, [number, number]> = {
      ArrowUp: [-1, 0],
      ArrowDown: [1, 0],
      Enter: [1, 0],
    };
    const input = e.currentTarget;
    const atStart = input.selectionStart === 0 && input.selectionEnd === 0;
    const atEnd = input.selectionStart === input.value.length;
    const move =
      step[e.key] ??
      (e.key === 'ArrowLeft' && atStart
        ? [0, -1]
        : e.key === 'ArrowRight' && atEnd
          ? [0, 1]
          : undefined);
    if (move === undefined) return;
    const next = document.querySelector<HTMLInputElement>(
      `input[data-row="${row + move[0]}"][data-col="${col + move[1]}"]`,
    );
    if (next === null) {
      if (e.key === 'Enter') input.blur();
      return;
    }
    e.preventDefault();
    next.focus();
    next.select();
  };

  return (
    <div className="mx-auto grid max-w-6xl gap-4 p-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{t('week.title')}</h1>
          <p className="text-sm text-muted-foreground">
            {t('week.range', { from: format.date(data.from), to: format.date(data.to) })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => setDate(plusDays(data.from, -7))}>
            {t('week.previous')}
          </Button>
          <Button variant="secondary" onClick={() => setDate(null)}>
            {t('week.thisWeek')}
          </Button>
          <Button variant="secondary" onClick={() => setDate(plusDays(data.from, 7))}>
            {t('week.next')}
          </Button>
          {toSubmit.data === undefined ? null : (
            <Button
              variant="primary"
              disabled={toSubmit.data.count === 0}
              busy={submit.isPending}
              onClick={() => submit.mutate()}
            >
              {toSubmit.data.count === 0
                ? t('week.submitted')
                : t('week.submit', { hours: Number(toSubmit.data.hours) })}
            </Button>
          )}
        </div>
      </header>

      <section
        aria-label={t('week.timer')}
        className="flex flex-wrap items-center gap-3 rounded-lg border p-3"
      >
        {data.timer === null ? (
          <p className="text-sm text-muted-foreground">{t('week.noTimer')}</p>
        ) : (
          <>
            <Running key={data.timer.startedAt} timer={data.timer} />
            <span className="min-w-0 flex-1 text-sm">
              <span className="font-medium">{data.timer.task.name}</span>
              <span className="text-muted-foreground"> · {data.timer.project.name}</span>
            </span>
            <Button
              variant="primary"
              busy={timer.isPending}
              onClick={() => timer.mutate({ kind: 'stop' })}
            >
              {t('week.stop')}
            </Button>
            <Button variant="ghost" onClick={() => timer.mutate({ kind: 'discard' })}>
              {t('week.discard')}
            </Button>
          </>
        )}
      </section>
      {error === null ? null : <Alert tone="danger">{error}</Alert>}

      <div className="overflow-auto rounded-lg border">
        <table className="w-full text-sm">
          <caption className="sr-only">{t('week.title')}</caption>
          <thead className="bg-muted text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 text-start">
                {t('week.task')}
              </th>
              {data.days.map((d) => (
                <th
                  key={d.date}
                  scope="col"
                  className={`w-20 px-2 py-2 text-center ${d.date === data.today ? 'text-foreground' : ''}`}
                >
                  {format.date(d.date)}
                </th>
              ))}
              <th scope="col" className="w-20 px-3 py-2 text-end">
                {t('week.total')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={9} className="p-6 text-center text-muted-foreground">
                  {t('week.empty')}
                </td>
              </tr>
            ) : (
              rows.map((row, r) => (
                <tr key={row.task.id} className="border-t">
                  <th scope="row" className="px-3 py-1.5 text-start font-normal">
                    <span className="flex items-center gap-2">
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={t('week.start', { task: row.task.name })}
                        disabled={timer.isPending || data.timer?.task.id === row.task.id}
                        onClick={() => timer.mutate({ kind: 'start', task: row.task.id })}
                      >
                        ▶
                      </Button>
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{row.task.name}</span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {row.project.name}
                        </span>
                      </span>
                    </span>
                  </th>
                  {data.days.map((d, c) => {
                    const cell = row.cells[d.date];
                    const key = `${row.task.id}:${d.date}`;
                    const before = shown(cell?.hours);
                    const label = t('week.cell', {
                      task: row.task.name,
                      date: format.date(d.date),
                    });
                    return (
                      <td key={d.date} className="px-1 py-1 text-center">
                        {cell !== undefined && (cell.locked || cell.lines > 1) ? (
                          <span
                            className="inline-flex items-center gap-1 tabular-nums"
                            title={
                              cell.locked
                                ? t('week.locked')
                                : t('week.several', { count: cell.lines })
                            }
                          >
                            {before}
                            <Badge tone="neutral">
                              {cell.locked ? t('week.lockedShort') : `×${cell.lines}`}
                            </Badge>
                          </span>
                        ) : (
                          <Input
                            aria-label={label}
                            data-row={r}
                            data-col={c}
                            inputMode="decimal"
                            className="h-8 w-16 text-center tabular-nums"
                            value={drafts[key] ?? before}
                            onChange={(e) => setDrafts({ ...drafts, [key]: e.target.value })}
                            onFocus={(e) => e.currentTarget.select()}
                            onBlur={(e) =>
                              commit(row.task.id, d.date, e.currentTarget.value, before)
                            }
                            onKeyDown={(e) => onKey(e, r, c)}
                          />
                        )}
                      </td>
                    );
                  })}
                  <td className="px-3 py-1.5 text-end font-medium tabular-nums">
                    {shown(row.total) === '' ? '—' : shown(row.total)}
                  </td>
                </tr>
              ))
            )}
          </tbody>
          <tfoot className="border-t bg-muted/50 text-xs">
            <tr>
              <th scope="row" className="px-3 py-2 text-start font-medium">
                {t('week.loggedOfExpected')}
              </th>
              {data.days.map((d) => (
                <td
                  key={d.date}
                  className="px-2 py-2 text-center tabular-nums"
                  title={t('week.dayTitle', {
                    logged: Number(d.logged),
                    expected: Number(d.expected),
                  })}
                >
                  <span
                    className={
                      Number(d.expected) > 0 && Number(d.logged) < Number(d.expected)
                        ? 'text-warning-text'
                        : ''
                    }
                  >
                    {Number(d.logged)}
                  </span>
                  <span className="text-muted-foreground"> / {Number(d.expected)}</span>
                </td>
              ))}
              <td className="px-3 py-2 text-end font-semibold tabular-nums">
                {Number(data.total)}
                <span className="font-normal text-muted-foreground">
                  {' '}
                  / {Number(data.expected)}
                </span>
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <section aria-label={t('week.addTask')} className="grid max-w-md gap-2">
        <Input
          aria-label={t('week.addTask')}
          placeholder={t('week.addTaskHint')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {search.trim().length < 2 || found.data === undefined ? null : (
          <ul className="grid gap-1 rounded-md border p-1">
            {found.data.items.length === 0 ? (
              <li className="px-2 py-1 text-sm text-muted-foreground">{t('week.noTask')}</li>
            ) : (
              found.data.items.slice(0, 8).map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    className="w-full rounded px-2 py-1 text-start text-sm hover:bg-muted"
                    onClick={() => {
                      setAdded([
                        ...added.filter((a) => a.id !== task.id),
                        { id: task.id, name: task.displayName },
                      ]);
                      setSearch('');
                    }}
                  >
                    {task.displayName}
                  </button>
                </li>
              ))
            )}
          </ul>
        )}
      </section>
    </div>
  );
}
