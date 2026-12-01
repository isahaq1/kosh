/**
 * Payroll › Draft the period's runs (RFC 0039): for a day, one run per pay group by its own calendar — monthly,
 * twice a month, weekly — and one for the people in no group, each with its period and pay day. What would be
 * drafted is shown first; runs already there are left as they are.
 */
import { Alert, ApiError, Button, Input, Label, type PageProps, Spinner, useKosh } from '@kosh/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface Planned {
  readonly group: number | null;
  readonly groupName: string | null;
  readonly frequency: 'monthly' | 'semimonthly' | 'weekly';
  readonly from: string;
  readonly to: string;
  readonly paymentDate: string;
  readonly title: string;
  readonly people: number;
  readonly auto?: boolean;
  readonly existing: { readonly id: number; readonly name: string } | null;
  readonly drafted?: boolean;
}

/** A day as YYYY-MM-DD in the browser's own calendar. */
const isoDay = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

const message = (e: unknown): string => (e instanceof ApiError ? e.message : String(e));

export function DraftRuns({ api }: PageProps): ReactElement {
  const { t } = useTranslation('payroll');
  const { format } = useKosh();
  const queryClient = useQueryClient();
  const [date, setDate] = useState(isoDay(new Date()));
  const plan = useQuery({
    queryKey: ['payroll', 'plan', date],
    queryFn: () => api.call<{ runs: Planned[] }>('GET', `/api/v1/payroll/runs/plan?date=${date}`),
    enabled: /^\d{4}-\d{2}-\d{2}$/.test(date),
  });
  const draft = useMutation({
    mutationFn: () => api.call<{ runs: Planned[] }>('POST', '/api/v1/payroll/runs/draft', { date }),
    onSuccess: (r) => {
      queryClient.setQueryData(['payroll', 'plan', date], r);
      void queryClient.invalidateQueries({ queryKey: ['list', 'payroll.run'] });
    },
  });
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    draft.mutate();
  };
  const runs = draft.data?.runs ?? plan.data?.runs ?? [];
  const toDraft = runs.filter((r) => r.existing === null).length;
  const made = draft.data?.runs.filter((r) => r.drafted === true).length;
  return (
    <div className="mx-auto grid max-w-3xl gap-6 p-4">
      <header>
        <h1 className="text-xl font-semibold">{t('draftTitle')}</h1>
        <p className="text-sm text-muted-foreground">{t('draftIntro')}</p>
      </header>
      <form className="flex flex-wrap items-end gap-4" onSubmit={submit}>
        <div className="grid gap-1">
          <Label htmlFor="draft-date">{t('draftDate')}</Label>
          <Input
            id="draft-date"
            type="date"
            required
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              draft.reset();
            }}
          />
        </div>
        <Button type="submit" disabled={draft.isPending || plan.isPending || toDraft === 0}>
          {t('draftButton', { count: toDraft })}
        </Button>
      </form>
      {plan.isError ? <Alert tone="danger">{message(plan.error)}</Alert> : null}
      {draft.isError ? <Alert tone="danger">{message(draft.error)}</Alert> : null}
      {made === undefined ? null : <Alert tone="info">{t('draftDone', { count: made })}</Alert>}
      {plan.isPending ? (
        <Spinner label={t('loading')} />
      ) : (
        <table aria-label={t('draftTable')} className="w-full text-sm">
          <thead>
            <tr className="text-start text-muted-foreground">
              <th className="px-2 py-1 text-start font-medium">{t('draftGroup')}</th>
              <th className="px-2 py-1 text-start font-medium">{t('draftPaid')}</th>
              <th className="px-2 py-1 text-start font-medium">{t('draftPeriod')}</th>
              <th className="px-2 py-1 text-start font-medium">{t('draftPayDay')}</th>
              <th className="px-2 py-1 text-end font-medium">{t('draftPeople')}</th>
              <th className="px-2 py-1 text-start font-medium">{t('draftRun')}</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.group ?? 'rest'} className="border-t">
                <td className="px-2 py-2">
                  {r.groupName ?? t('draftRest')}
                  {r.auto === true ? (
                    <span className="block text-xs text-muted-foreground">{t('draftAuto')}</span>
                  ) : null}
                </td>
                <td className="px-2 py-2">{t(`frequency_${r.frequency}`)}</td>
                <td className="px-2 py-2 tabular-nums">
                  {format.date(r.from)} – {format.date(r.to)}
                </td>
                <td className="px-2 py-2 tabular-nums">{format.date(r.paymentDate)}</td>
                <td className="px-2 py-2 text-end tabular-nums">{r.people}</td>
                <td className="px-2 py-2">
                  {r.existing === null ? (
                    <span className="text-muted-foreground">{t('draftToDo')}</span>
                  ) : (
                    <a
                      className="text-primary underline-offset-2 hover:underline"
                      href={`/payroll/a/payroll.action_runs/${r.existing.id}`}
                    >
                      {r.drafted === true
                        ? t('draftMade', { name: r.existing.name })
                        : r.existing.name}
                    </a>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
