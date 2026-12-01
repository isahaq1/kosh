/**
 * Attendance › Compute days (RFC 0039): an Attendance manager has the days of a period worked out again — after a
 * roster changed, leave approved late, punches imported — for everybody or for one department. The server decides
 * how: a few thousand days at once, more in the background a job per 500 people, which the page says.
 */
import { Alert, ApiError, Button, Input, Label, type PageProps, Select } from '@kosh/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type FormEvent, type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface Computed {
  readonly written: number;
  readonly queued: number;
  readonly people: number;
  /** A computation in the background: followed to its end. */
  readonly batch?: string;
}
interface Progress {
  readonly jobs: number;
  readonly waiting: number;
  readonly running: number;
  readonly done: number;
  readonly failed: number;
}

/** A day as YYYY-MM-DD in the browser's own calendar. */
const isoDay = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const message = (e: unknown): string => (e instanceof ApiError ? e.message : String(e));

export function Compute({ api }: PageProps): ReactElement {
  const { t } = useTranslation('attendance');
  const yesterday = new Date(Date.now() - 86_400_000);
  const [from, setFrom] = useState(
    isoDay(new Date(yesterday.getFullYear(), yesterday.getMonth(), 1)),
  );
  const [to, setTo] = useState(isoDay(yesterday));
  const [department, setDepartment] = useState('all');
  const departments = useQuery({
    queryKey: ['attendance', 'compute', 'departments'],
    queryFn: () =>
      api.call<{ items: { id: number; name: string }[] }>(
        'GET',
        '/api/v1/models/hr.department?fields=name&limit=500&order=name',
      ),
  });
  const compute = useMutation({
    mutationFn: () =>
      api.call<Computed>('POST', '/api/v1/attendance/days/compute', {
        from,
        to,
        ...(department === 'all' ? {} : { department: Number(department) }),
      }),
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    compute.mutate();
  };
  const done = compute.data;
  // A large period in the background: asked how far it is every two seconds, until every batch has ended.
  const progress = useQuery({
    queryKey: ['attendance', 'compute', 'progress', done?.batch],
    queryFn: () =>
      api.call<Progress>(
        'GET',
        `/api/v1/attendance/days/batches/${encodeURIComponent(done?.batch ?? '')}`,
      ),
    enabled: done?.batch !== undefined,
    refetchInterval: (query) => {
      const p = query.state.data;
      return p !== undefined && p.done + p.failed >= p.jobs ? false : 2_000;
    },
  });
  const ended =
    progress.data !== undefined && progress.data.done + progress.data.failed >= progress.data.jobs;
  return (
    <div className="mx-auto grid max-w-xl gap-6 p-4">
      <header>
        <h1 className="text-xl font-semibold">{t('computeTitle')}</h1>
        <p className="text-sm text-muted-foreground">{t('computeIntro')}</p>
      </header>
      <form className="grid gap-4" onSubmit={submit}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label htmlFor="compute-from">{t('computeFrom')}</Label>
            <Input
              id="compute-from"
              type="date"
              required
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="compute-to">{t('computeTo')}</Label>
            <Input
              id="compute-to"
              type="date"
              required
              value={to}
              min={from}
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="compute-department">{t('computeDepartment')}</Label>
          <Select
            id="compute-department"
            label={t('computeDepartment')}
            value={department}
            onChange={setDepartment}
            options={[
              { value: 'all', label: t('computeEveryone') },
              ...(departments.data?.items ?? []).map((d) => ({
                value: String(d.id),
                label: d.name,
              })),
            ]}
          />
        </div>
        <p className="text-xs text-muted-foreground">{t('computeNote')}</p>
        <div>
          <Button
            type="submit"
            disabled={compute.isPending || from === '' || to === '' || to < from}
          >
            {compute.isPending ? t('computing') : t('computeButton')}
          </Button>
        </div>
      </form>
      {compute.isError ? <Alert tone="danger">{message(compute.error)}</Alert> : null}
      {done === undefined ? null : (
        <Alert tone="info">
          {done.queued > 0
            ? t('computeQueued', { people: done.people, count: done.queued })
            : t('computeWritten', { people: done.people, count: done.written })}
        </Alert>
      )}
      {progress.data === undefined ? null : (
        <div className="grid gap-2" aria-live="polite">
          <progress
            className="h-2 w-full"
            aria-label={t('computeProgress')}
            max={progress.data.jobs}
            value={progress.data.done + progress.data.failed}
          />
          <p className="text-sm">
            {ended
              ? progress.data.failed > 0
                ? t('computeFailed', { count: progress.data.failed, jobs: progress.data.jobs })
                : t('computeEnded', { people: done?.people ?? 0 })
              : t('computeRunning', {
                  done: progress.data.done,
                  jobs: progress.data.jobs,
                })}
          </p>
        </div>
      )}
    </div>
  );
}
