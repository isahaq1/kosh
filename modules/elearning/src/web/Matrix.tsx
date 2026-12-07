/**
 * Learning › Training matrix (RFC 0038 step 10, part 3b): for Learning managers, every person an active assignment
 * names against every mandatory course — valid, due, overdue, lapsed, or not enrolled yet — with the totals and a
 * workbook. The server works it out; this page shows it.
 */
import { Alert, ApiError, Badge, Button, type PageProps, Spinner, useKosh } from '@kosh/ui';
import { useQuery } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { useTranslation } from 'react-i18next';

type Status = 'valid' | 'due' | 'overdue' | 'lapsed' | 'missing';
interface Cell {
  readonly status: Status;
  readonly date: string | null;
  readonly progress: number;
}
interface Matrix {
  readonly courses: readonly { readonly id: number; readonly name: string }[];
  readonly people: readonly {
    readonly id: number;
    readonly name: string;
    readonly cells: Readonly<Record<number, Cell>>;
  }[];
  readonly totals: Readonly<Record<Status, number>>;
}

const TONE: Readonly<Record<Status, 'success' | 'info' | 'danger' | 'warning' | 'neutral'>> = {
  valid: 'success',
  due: 'info',
  overdue: 'danger',
  lapsed: 'warning',
  missing: 'neutral',
};
const ORDER: readonly Status[] = ['valid', 'due', 'overdue', 'lapsed', 'missing'];
const message = (e: unknown): string => (e instanceof ApiError ? e.message : String(e));

export function MatrixPage({ api }: PageProps): ReactElement {
  const { t } = useTranslation('elearning');
  const { format } = useKosh();
  const matrix = useQuery({
    queryKey: ['learning', 'matrix'],
    queryFn: () => api.call<Matrix>('GET', '/api/v1/learning/matrix'),
    retry: false,
  });
  if (matrix.isPending) return <Spinner label={t('loading')} />;
  if (matrix.isError || matrix.data === undefined)
    return (
      <div className="mx-auto max-w-3xl p-4">
        <Alert tone="danger">{message(matrix.error)}</Alert>
      </div>
    );
  const { courses, people, totals } = matrix.data;
  return (
    <div className="mx-auto grid max-w-6xl gap-4 p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{t('matrixTitle')}</h1>
          <p className="text-sm text-muted-foreground">{t('matrixIntro')}</p>
        </div>
        <a
          href="/api/v1/learning/matrix?format=xlsx"
          download
          className="inline-flex h-9 items-center rounded-md border px-3 text-sm font-medium hover:bg-muted"
        >
          {t('matrixExport')}
        </a>
      </header>
      {/* biome-ignore lint/a11y/useSemanticElements: a named group of figures, not a form's fieldset */}
      <div role="group" aria-label={t('matrixTotals')} className="flex flex-wrap gap-2">
        {ORDER.map((status) => (
          <Badge key={status} tone={TONE[status]}>
            {t(`matrix_${status}`)}: {totals[status]}
          </Badge>
        ))}
      </div>
      {people.length === 0 ? (
        <Alert tone="info">{t('matrixEmpty')}</Alert>
      ) : (
        <div className="overflow-auto rounded-lg border">
          <table className="w-full text-sm">
            <caption className="sr-only">{t('matrixTitle')}</caption>
            <thead className="bg-muted text-xs text-muted-foreground">
              <tr>
                <th scope="col" className="sticky start-0 bg-muted px-3 py-2 text-start">
                  {t('matrixPerson')}
                </th>
                {courses.map((c) => (
                  <th key={c.id} scope="col" className="px-3 py-2 text-start">
                    {c.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {people.map((person) => (
                <tr key={person.id} className="border-t">
                  <th
                    scope="row"
                    className="sticky start-0 bg-surface px-3 py-2 text-start font-medium"
                  >
                    {person.name}
                  </th>
                  {courses.map((c) => {
                    const cell = person.cells[c.id];
                    return (
                      <td key={c.id} className="px-3 py-2">
                        {cell === undefined ? (
                          <span className="text-muted-foreground" title={t('matrixNotAsked')}>
                            —
                          </span>
                        ) : (
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            <Badge tone={TONE[cell.status]}>{t(`matrix_${cell.status}`)}</Badge>
                            {cell.date === null ? null : (
                              <span className="tabular-nums text-muted-foreground">
                                {format.date(cell.date)}
                              </span>
                            )}
                            {cell.status === 'due' || cell.status === 'overdue' ? (
                              <span className="tabular-nums text-muted-foreground">
                                {t('progress', { value: cell.progress })}
                              </span>
                            ) : null}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div>
        <Button variant="secondary" onClick={() => void matrix.refetch()} busy={matrix.isFetching}>
          {t('matrixRefresh')}
        </Button>
      </div>
    </div>
  );
}
