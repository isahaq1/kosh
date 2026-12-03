/**
 * A batch on the Scanner (RFC 0041 item 4, part 2): the walk — one stop per place and product, in walking order,
 * saying how many go into which tote — with the scan box keeping the focus. A scan is sent for the batch: the
 * server finds the transfer it is for and answers the tote. Finishing shows first what will be validated, what
 * goes to a backorder and what leaves the batch.
 */
import { Button, Dialog, Input, type PageProps, Spinner } from '@kosh/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, type ReactNode, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Camera } from './Extras.js';
import { parseScan } from './queue.js';

interface Walk {
  readonly id: number;
  readonly name: string;
  readonly state: 'draft' | 'progress' | 'done' | 'cancel';
  readonly transfers: readonly {
    id: number;
    name: string;
    tote: number | null;
    state: string;
    partner: string | null;
    lines: readonly { id: number; product: string; quantity: string; done: string }[];
  }[];
  readonly stops: readonly {
    location: string;
    product: string;
    lot: string | null;
    quantity: string;
    unit: string | null;
    totes: readonly { tote: number | null; transfer: string; line: number; quantity: string }[];
  }[];
}
interface Finished {
  readonly state: string;
  readonly validate: readonly { id: number; name: string; short: number }[];
  readonly release: readonly { id: number; name: string }[];
  readonly backorders: readonly string[];
}

interface Props {
  readonly api: PageProps['api'];
  readonly id: number;
  /** What waits on the device, the last answer and any problem: the Scanner's own. */
  readonly status: ReactNode;
  readonly onBack: () => void;
  readonly onScan: (scan: { barcode: string; quantity: string }) => void;
  /** Sends what waits; true when nothing is left on the device. */
  readonly flush: () => Promise<boolean>;
  readonly onDone: (said: string) => void;
  readonly onProblem: (problem: string | null) => void;
}

export function BatchWalk({
  api,
  id,
  status,
  onBack,
  onScan,
  flush,
  onDone,
  onProblem,
}: Props): ReactElement {
  const { t } = useTranslation('stock_barcode');
  const client = useQueryClient();
  const [typed, setTyped] = useState('');
  const [review, setReview] = useState<Finished | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const walk = useQuery({
    queryKey: ['scanner', 'walk', id],
    queryFn: () => api.call<Walk>('GET', `/api/v1/scanner/batches/${String(id)}/walk`),
    retry: false,
  });
  const batch = walk.data;

  const act = async (run: () => Promise<void>): Promise<void> => {
    try {
      await run();
      onProblem(null);
    } catch (error) {
      setReview(null);
      onProblem(error instanceof Error ? error.message : String(error));
    }
  };
  const start = (): Promise<void> =>
    act(async () => {
      await api.call('POST', `/api/v1/models/stock.batch/${String(id)}/transitions/start`, {});
      await client.invalidateQueries({ queryKey: ['scanner'] });
    });
  const finish = (preview: boolean): Promise<void> =>
    act(async () => {
      if (!(await flush())) {
        onProblem(t('sendFirst'));
        return;
      }
      const answer = await api.call<Finished>(
        'POST',
        `/api/v1/scanner/batches/${String(id)}/done`,
        { preview },
      );
      if (preview) {
        setReview(answer);
        return;
      }
      setReview(null);
      onDone(
        answer.backorders.length === 0
          ? t('batchDone', { name: batch?.name })
          : t('batchDoneRest', { name: batch?.name, backorders: answer.backorders.join(', ') }),
      );
    });
  const scan = (code: string = typed): void => {
    const parsed = parseScan(code);
    setTyped('');
    box.current?.focus();
    if (parsed !== null) onScan(parsed);
  };

  if (batch === undefined)
    return (
      <div className="mx-auto grid w-full max-w-2xl gap-4 p-4">
        <Button type="button" variant="secondary" className="justify-self-start" onClick={onBack}>
          {t('back')}
        </Button>
        {status}
        {walk.isLoading ? <Spinner label={t('loading')} /> : null}
      </div>
    );
  return (
    <div className="mx-auto grid w-full max-w-2xl gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">
          {batch.name}{' '}
          <span className="text-sm font-normal text-muted-foreground">
            {t(`batchState.${batch.state}`)}
          </span>
        </h1>
        <Button type="button" variant="secondary" onClick={onBack}>
          {t('back')}
        </Button>
      </div>
      {batch.state === 'draft' ? (
        <div className="grid gap-2">
          <p className="text-sm text-muted-foreground">{t('startHint')}</p>
          <Button type="button" variant="primary" className="h-12" onClick={() => void start()}>
            {t('start')}
          </Button>
        </div>
      ) : batch.state === 'progress' ? (
        <>
          {/* Not a <form>: Enter in the box scans, as a scanner sends it. */}
          <div className="flex items-end gap-2">
            <label htmlFor="batch-box" className="grid flex-1 gap-1 text-sm">
              {t('scan')}
              <Input
                id="batch-box"
                ref={box}
                autoFocus
                className="h-12 text-lg"
                value={typed}
                autoComplete="off"
                autoCapitalize="off"
                enterKeyHint="done"
                onChange={(e) => setTyped(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter') return;
                  e.preventDefault();
                  scan();
                }}
              />
            </label>
            <Button type="button" variant="primary" className="h-12" onClick={() => scan()}>
              {t('add')}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t('hint')}</p>
          <Camera onCode={scan} />
        </>
      ) : null}
      {status}
      <section className="grid gap-2" aria-label={t('walk')}>
        <h2 className="text-sm font-medium">{t('walk')}</h2>
        {batch.stops.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('walkEmpty')}</p>
        ) : (
          <ol className="grid gap-2">
            {batch.stops.map((s) => (
              <li
                key={`${s.location}:${s.product}:${s.lot ?? ''}`}
                className="grid gap-1 rounded-md border p-3"
              >
                <span className="text-sm font-medium text-muted-foreground">{s.location}</span>
                <span className="flex items-baseline justify-between gap-3">
                  <span className="text-base font-medium">
                    {s.product}
                    {s.lot === null ? '' : ` · ${t('lot', { lot: s.lot })}`}
                  </span>
                  <span className="whitespace-nowrap text-lg font-semibold tabular-nums">
                    {t('stopQuantity', { quantity: s.quantity, unit: s.unit ?? '' }).trim()}
                  </span>
                </span>
                <span className="flex flex-wrap gap-2 text-sm">
                  {s.totes.map((x) => (
                    <span key={x.line} className="rounded-md border px-2 py-0.5 tabular-nums">
                      {t('toteQuantity', { tote: x.tote ?? '–', quantity: x.quantity })}
                    </span>
                  ))}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
      <section className="grid gap-2" aria-label={t('totes')}>
        <h2 className="text-sm font-medium">{t('totes')}</h2>
        <ul className="grid gap-2">
          {batch.transfers.map((p) => (
            <li key={p.id} className="grid gap-1 rounded-md border p-3">
              <span className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-base font-medium">
                  {p.tote === null ? p.name : `${t('tote', { tote: p.tote })} · ${p.name}`}
                </span>
                <span className="text-sm text-muted-foreground">
                  {p.state === 'done' ? t('toteDone') : (p.partner ?? '')}
                </span>
              </span>
              <ul className="grid gap-0.5 text-sm">
                {p.lines.map((l) => (
                  <li key={l.id} className="flex justify-between gap-3">
                    <span>{l.product}</span>
                    <span className="tabular-nums">
                      {t('doneOf', { done: l.done, quantity: l.quantity })}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </section>
      {batch.state !== 'progress' ? null : (
        <Button type="button" variant="primary" className="h-12" onClick={() => void finish(true)}>
          {t('finish')}
        </Button>
      )}
      <Dialog
        open={review !== null}
        onOpenChange={(o) => {
          if (!o) setReview(null);
        }}
        title={t('finishTitle', { name: batch.name })}
      >
        <div className="grid gap-3 text-sm">
          {review === null || review.validate.length === 0 ? (
            <p>{t('finishNothing')}</p>
          ) : (
            <>
              <p>{t('finishValidate')}</p>
              <ul className="grid gap-1">
                {review.validate.map((v) => (
                  <li key={v.id}>
                    {v.short === 0
                      ? t('finishFull', { name: v.name })
                      : t('finishShort', { name: v.name, count: v.short })}
                  </li>
                ))}
              </ul>
            </>
          )}
          {review === null || review.release.length === 0 ? null : (
            <>
              <p>{t('finishRelease')}</p>
              <ul className="grid gap-1">
                {review.release.map((r) => (
                  <li key={r.id}>{r.name}</li>
                ))}
              </ul>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setReview(null)}>
              {t('keepScanning')}
            </Button>
            {review === null || review.validate.length === 0 ? null : (
              <Button type="button" variant="primary" onClick={() => void finish(false)}>
                {t('finish')}
              </Button>
            )}
          </div>
        </div>
      </Dialog>
    </div>
  );
}
