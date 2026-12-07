/**
 * The journey preview (RFC 0041 item 9): a journey and a past window chosen, what it would have done — who would
 * have entered, who would have been left out and why, how each branch's message went — before it reaches anyone.
 * The server works it out; this page only asks and shows.
 */
import { Alert, Button, Input, type PageProps, Spinner } from '@kosh/ui';
import { useQuery } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface Journey {
  readonly id: number;
  readonly name: string;
  readonly state: string;
}

interface Preview {
  readonly from: string;
  readonly to: string;
  readonly entered: number;
  readonly events: number;
  readonly leftOut: {
    readonly neverEmail: number;
    readonly noAddress: number;
    readonly noContact: number;
  };
  readonly branches: readonly {
    readonly step: string;
    readonly condition: string;
    readonly sent: number;
    readonly did: number;
    readonly share: string | null;
  }[];
}

export function JourneyPreview({ api }: PageProps): ReactElement {
  const { t } = useTranslation('marketing_journey');
  const [journey, setJourney] = useState<number | null>(null);
  const [days, setDays] = useState('30');
  const [asked, setAsked] = useState<{ journey: number; days: number } | null>(null);
  const journeys = useQuery({
    queryKey: ['journeys', 'all'],
    queryFn: async () =>
      (
        await api.call<{ items: Journey[] }>(
          'GET',
          '/api/v1/models/marketing.journey?fields=id,name,state&order=id+desc&limit=200',
        )
      ).items,
  });
  const preview = useQuery({
    queryKey: ['journeys', 'preview', asked?.journey, asked?.days],
    enabled: asked !== null,
    queryFn: async () =>
      api.call<Preview>(
        'GET',
        `/api/v1/marketing/journeys/${String(asked?.journey)}/preview?days=${String(asked?.days)}`,
      ),
  });
  const chosen = journey ?? journeys.data?.[0]?.id ?? null;
  const window = Number(days);
  const valid = chosen !== null && Number.isInteger(window) && window >= 1 && window <= 730;

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-4 p-4">
      <h1 className="text-xl font-semibold">{t('title')}</h1>
      <p className="text-sm text-muted-foreground">{t('intro')}</p>
      {journeys.isError ? <Alert tone="danger">{t('failed')}</Alert> : null}
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) setAsked({ journey: chosen as number, days: window });
        }}
      >
        <label className="grid gap-1 text-sm">
          {t('journey')}
          <select
            className="h-10 min-w-56 rounded-md border bg-background px-3"
            value={chosen ?? ''}
            onChange={(e) => setJourney(Number(e.target.value))}
          >
            {journeys.data?.map((j) => (
              <option key={j.id} value={j.id}>
                {j.name}
              </option>
            ))}
          </select>
        </label>
        <div className="grid gap-1 text-sm">
          <label htmlFor="journey-preview-days">{t('days')}</label>
          <Input
            id="journey-preview-days"
            type="number"
            min={1}
            max={730}
            className="w-28"
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
        </div>
        <Button type="submit" disabled={!valid}>
          {t('preview')}
        </Button>
      </form>
      {preview.isFetching ? <Spinner label={t('working')} /> : null}
      {preview.isError ? (
        <Alert tone="danger">
          {preview.error instanceof Error ? preview.error.message : t('failed')}
        </Alert>
      ) : null}
      {preview.data === undefined ? null : (
        <section aria-label={t('result')} className="grid gap-4">
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Figure label={t('entered')} value={preview.data.entered} />
            <Figure label={t('events')} value={preview.data.events} />
            <Figure label={t('neverEmail')} value={preview.data.leftOut.neverEmail} />
            <Figure label={t('noAddress')} value={preview.data.leftOut.noAddress} />
          </dl>
          {preview.data.leftOut.noContact > 0 ? (
            <Alert tone="warning">
              {t('noContact', { count: preview.data.leftOut.noContact })}
            </Alert>
          ) : null}
          {preview.data.branches.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noBranches')}</p>
          ) : (
            <table className="w-full text-sm">
              <caption className="pb-2 text-left font-medium">{t('branches')}</caption>
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="py-1">{t('step')}</th>
                  <th className="py-1">{t('condition')}</th>
                  <th className="py-1 text-right">{t('sent')}</th>
                  <th className="py-1 text-right">{t('did')}</th>
                  <th className="py-1 text-right">{t('share')}</th>
                </tr>
              </thead>
              <tbody>
                {preview.data.branches.map((b) => (
                  <tr key={b.step} className="border-t">
                    <td className="py-1">{b.step}</td>
                    <td className="py-1">{t(`conditions.${b.condition}`)}</td>
                    <td className="py-1 text-right tabular-nums">{b.sent}</td>
                    <td className="py-1 text-right tabular-nums">{b.did}</td>
                    <td className="py-1 text-right tabular-nums">
                      {b.share === null ? '—' : `${b.share} %`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}
    </div>
  );
}

function Figure({
  label,
  value,
}: {
  readonly label: string;
  readonly value: number;
}): ReactElement {
  return (
    <div className="rounded-md border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
