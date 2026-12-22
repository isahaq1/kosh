/**
 * Stockroom › Scanner (RFC 0041 item 4): one screen, made for a phone, for every transfer of a warehouse — the
 * transfers to do, then one transfer as large lines with the scan box keeping the focus. A hardware scanner types
 * into the box and sends Enter; `3*` before a code is three of it.
 *
 * Scans wait on the device and are sent in order (`queue.ts`); the server counts each once and answers what it
 * did, or why not. Without the network the screen goes on from what it last loaded, and says how many scans wait.
 */
import { Alert, Button, Dialog, Input, NetworkError, type PageProps, Spinner } from '@kosh/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BatchWalk } from './BatchWalk.js';
import { Camera, CountScreen, MoveScreen } from './Extras.js';
import { parseScan, type QueuedScan, readQueue, writeQueue } from './queue.js';

interface Line {
  readonly id: number;
  readonly product: string;
  readonly barcode: string | null;
  readonly quantity: string;
  readonly done: string;
  readonly unit: string | null;
  readonly tracking?: 'none' | 'lot' | 'serial';
  /** The package it was packed into on this transfer. */
  readonly package?: string | null;
  readonly from: readonly { location: string; lot: string | null; quantity: string }[];
}
interface Transfer {
  readonly id: number;
  readonly name: string;
  readonly kind: 'receipt' | 'delivery' | 'internal';
  readonly partner: string | null;
  readonly origin: string | null;
  readonly scheduled: string;
  readonly ready: boolean;
  readonly lines: readonly Line[];
}
interface Work {
  readonly warehouses: readonly { id: number; name: string }[];
  readonly transfers: readonly Transfer[];
  readonly counts?: readonly { id: number; name: string; location: string }[];
  readonly batches?: readonly {
    id: number;
    name: string;
    kind: Transfer['kind'];
    state: 'draft' | 'progress';
    transfers: number;
    pickedBy: string | null;
  }[];
}
interface Result {
  readonly clientId: string;
  readonly applied: boolean;
  readonly tote?: number | null;
  readonly transfer?: string;
  readonly reason?: string;
  readonly product?: string;
  readonly lot?: string;
  readonly line?: { id: number; done: string; quantity: string };
  readonly packed?: { name: string; lines: number };
}
interface Missing {
  readonly line: number;
  readonly product: string;
  readonly quantity: string;
  readonly done: string;
}
interface Validated {
  readonly state: string;
  readonly missing: readonly Missing[];
  readonly backorder: { id: number; name: string } | null;
}

const WORK_KEY = 'kosh.scanner.work';
/** The warehouse this device scans in: a phone stays in one. */
const WAREHOUSE_KEY = 'kosh.scanner.warehouse';
const keptWarehouse = (): number | null => {
  try {
    const kept = Number(localStorage.getItem(WAREHOUSE_KEY));
    return Number.isSafeInteger(kept) && kept > 0 ? kept : null;
  } catch {
    return null;
  }
};
const keptWork = (): Work | undefined => {
  try {
    const kept = localStorage.getItem(WORK_KEY);
    return kept === null ? undefined : (JSON.parse(kept) as Work);
  } catch {
    return undefined;
  }
};

export function Scanner({ api }: PageProps): ReactElement {
  const { t } = useTranslation('stock_barcode');
  const client = useQueryClient();
  const [warehouse, setWarehouse] = useState<number | null>(keptWarehouse);
  const [open, setOpen] = useState<number | null>(null);
  const [batchOpen, setBatchOpen] = useState<number | null>(null);
  const [typed, setTyped] = useState('');
  // The lot or serial number that came in, on a receipt of a tracked product.
  const [lot, setLot] = useState('');
  const [moving, setMoving] = useState(false);
  const [counting, setCounting] = useState<{ id: number; name: string; location: string } | null>(
    null,
  );
  const [waiting, setWaiting] = useState(() => readQueue().length);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  const [refused, setRefused] = useState<readonly string[]>([]);
  // What scans did to lines since the work was loaded: the server's answers, and guesses while they wait.
  const [done, setDone] = useState<Readonly<Record<number, string>>>({});
  const [review, setReview] = useState<Validated | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const sending = useRef(false);

  const work = useQuery({
    queryKey: ['scanner', 'work', warehouse],
    queryFn: async () => {
      const loaded = await api.call<Work>(
        'GET',
        `/api/v1/scanner/work${warehouse === null ? '' : `?warehouse=${String(warehouse)}`}`,
      );
      try {
        localStorage.setItem(WORK_KEY, JSON.stringify(loaded));
      } catch {
        // A full or closed storage: the screen works, only not without the network.
      }
      setDone({});
      return loaded;
    },
    // Without the network: what the device last loaded.
    placeholderData: keptWork,
    retry: false,
    refetchInterval: 60_000,
  });
  const transfers = work.data?.transfers ?? [];
  const transfer = transfers.find((p) => p.id === open) ?? null;

  /** Sends what waits, the oldest first; what the server answered leaves the queue. */
  const send = useCallback(async (): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    try {
      for (;;) {
        const queue = readQueue();
        if (queue.length === 0) break;
        // Scans of one target — a transfer's route, or one batch's — go together, in their order.
        const target = queue[0]?.batch ?? null;
        let count = 0;
        while (count < queue.length && count < 100 && (queue[count]?.batch ?? null) === target)
          count += 1;
        const { results } = await api.call<{ results: Result[] }>(
          'POST',
          target === null
            ? '/api/v1/scanner/scans'
            : `/api/v1/scanner/batches/${String(target)}/scans`,
          { scans: queue.slice(0, count) },
        );
        if (target !== null) void client.invalidateQueries({ queryKey: ['scanner', 'walk'] });
        const answered = new Set(results.map((r) => r.clientId));
        writeQueue(readQueue().filter((s) => !answered.has(s.clientId)));
        setDone((d) => {
          const next = { ...d };
          for (const r of results) if (r.line !== undefined) next[r.line.id] = r.line.done;
          return next;
        });
        const no = results.filter((r) => !r.applied && r.reason !== undefined);
        if (no.length > 0) {
          setRefused((list) => [...no.map((r) => r.reason as string), ...list].slice(0, 20));
          navigator.vibrate?.(200);
        }
        // A package made: the lines show it once the work is read again.
        if (results.some((r) => r.packed !== undefined))
          void client.invalidateQueries({ queryKey: ['scanner', 'work'] });
        const last = results[results.length - 1];
        if (last !== undefined)
          setSaid(
            last.packed !== undefined
              ? {
                  ok: true,
                  text: t('packedInto', { name: last.packed.name, count: last.packed.lines }),
                }
              : last.applied
                ? {
                    ok: true,
                    text: t(last.tote == null ? 'counted' : 'countedTote', {
                      tote: last.tote,
                      product:
                        last.lot === undefined ? last.product : `${last.product} ${last.lot}`,
                      done: last.line?.done,
                      quantity: last.line?.quantity,
                    }),
                  }
                : { ok: false, text: last.reason ?? t('refused') },
          );
        setProblem(null);
      }
    } catch (error) {
      // Away: they wait. Anything else is said, and they still wait.
      if (!(error instanceof NetworkError))
        setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      sending.current = false;
      setWaiting(readQueue().length);
    }
  }, [api, client, t]);

  // What waited when the page opened, when the network is back, and every quarter of a minute.
  useEffect(() => {
    void send();
    const again = (): void => void send();
    window.addEventListener('online', again);
    const timer = setInterval(again, 15_000);
    return () => {
      window.removeEventListener('online', again);
      clearInterval(timer);
    };
  }, [send]);

  /** *Pack*: what was scanned and is not packed yet goes into a package, through the same queue as scans. */
  const packScanned = (): void => {
    if (transfer === null) return;
    const queued: QueuedScan = {
      clientId: crypto.randomUUID(),
      picking: transfer.id,
      barcode: 'PACK',
      quantity: '1',
      at: new Date().toISOString(),
      pack: true,
    };
    if (!writeQueue([...readQueue(), queued])) {
      setProblem(t('noStorage'));
      return;
    }
    setWaiting((n) => n + 1);
    void send();
    box.current?.focus();
  };

  const scan = (code: string = typed): void => {
    const parsed = parseScan(code);
    setTyped('');
    box.current?.focus();
    if (parsed === null || transfer === null) return;
    const queued: QueuedScan = {
      clientId: crypto.randomUUID(),
      picking: transfer.id,
      barcode: parsed.barcode,
      quantity: parsed.quantity,
      at: new Date().toISOString(),
      ...(transfer.kind === 'receipt' && lot.trim() !== '' ? { lot: lot.trim() } : {}),
    };
    if (!writeQueue([...readQueue(), queued])) {
      setProblem(t('noStorage'));
      return;
    }
    setWaiting((n) => n + 1);
    // A serial number is one unit: the next one has its own.
    if (transfer.lines.some((l) => l.tracking === 'serial')) setLot('');
    // Until the server answers: the line this would count on, when it is plain which.
    const line = transfer.lines.find(
      (l) =>
        l.barcode === parsed.barcode &&
        Number(done[l.id] ?? l.done) + Number(parsed.quantity) <= Number(l.quantity),
    );
    if (line !== undefined)
      setDone((d) => ({
        ...d,
        [line.id]: String(Number(d[line.id] ?? line.done) + Number(parsed.quantity)),
      }));
    void send();
  };

  const validate = async (preview: boolean): Promise<void> => {
    if (transfer === null) return;
    try {
      await send();
      if (readQueue().length > 0) {
        setProblem(t('sendFirst'));
        return;
      }
      const answer = await api.call<Validated>(
        'POST',
        `/api/v1/scanner/pickings/${String(transfer.id)}/validate`,
        { preview },
      );
      setProblem(null);
      if (preview) {
        setReview(answer);
        return;
      }
      setReview(null);
      setOpen(null);
      setSaid({
        ok: true,
        text:
          answer.backorder === null
            ? t('validated', { name: transfer.name })
            : t('validatedRest', { name: transfer.name, backorder: answer.backorder.name }),
      });
      await client.invalidateQueries({ queryKey: ['scanner', 'work'] });
    } catch (error) {
      setReview(null);
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };

  const status = (
    <div className="grid gap-2">
      {waiting === 0 ? null : (
        <p className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          {t('waiting', { count: waiting })}
        </p>
      )}
      <p
        aria-live="polite"
        className={
          said === null
            ? 'sr-only'
            : said.ok
              ? 'rounded-md border border-emerald-600/40 bg-emerald-600/10 px-3 py-2 text-sm'
              : 'rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive'
        }
      >
        {said?.text}
      </p>
      {problem === null ? null : <Alert tone="danger">{problem}</Alert>}
    </div>
  );

  if (moving) return <MoveScreen api={api} onBack={() => setMoving(false)} />;
  if (counting !== null)
    return <CountScreen api={api} count={counting} onBack={() => setCounting(null)} />;
  if (batchOpen !== null)
    return (
      <BatchWalk
        api={api}
        id={batchOpen}
        status={status}
        onBack={() => setBatchOpen(null)}
        onScan={(parsed) => {
          const queued: QueuedScan = {
            clientId: crypto.randomUUID(),
            batch: batchOpen,
            barcode: parsed.barcode,
            quantity: parsed.quantity,
            at: new Date().toISOString(),
          };
          if (!writeQueue([...readQueue(), queued])) {
            setProblem(t('noStorage'));
            return;
          }
          setWaiting((n) => n + 1);
          void send();
        }}
        flush={async () => {
          await send();
          return readQueue().length === 0;
        }}
        onDone={(text) => {
          setBatchOpen(null);
          setSaid({ ok: true, text });
          void client.invalidateQueries({ queryKey: ['scanner', 'work'] });
        }}
        onProblem={setProblem}
      />
    );

  if (transfer === null)
    return (
      <div className="mx-auto grid w-full max-w-2xl gap-4 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-xl font-semibold">{t('title')}</h1>
          <Button type="button" variant="secondary" onClick={() => setMoving(true)}>
            {t('move')}
          </Button>
        </div>
        {(work.data?.warehouses.length ?? 0) < 2 ? null : (
          <label className="grid gap-1 text-sm">
            {t('warehouse')}
            <select
              className="h-11 rounded-md border bg-background px-3"
              value={warehouse ?? work.data?.warehouses[0]?.id ?? ''}
              onChange={(e) => {
                setWarehouse(Number(e.target.value));
                try {
                  localStorage.setItem(WAREHOUSE_KEY, e.target.value);
                } catch {
                  // Not kept: chosen again next time.
                }
              }}
            >
              {work.data?.warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {status}
        {(work.data?.batches?.length ?? 0) === 0 ? null : (
          <section className="grid gap-2" aria-label={t('batches')}>
            <h2 className="text-sm font-medium">{t('batches')}</h2>
            <ul className="grid gap-2">
              {work.data?.batches?.map((b) => (
                <li key={b.id}>
                  <button
                    type="button"
                    className="grid w-full gap-1 rounded-md border border-primary/40 p-3 text-left hover:bg-accent focus-visible:outline focus-visible:outline-2"
                    onClick={() => {
                      setBatchOpen(b.id);
                      setSaid(null);
                      setRefused([]);
                    }}
                  >
                    <span className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-base font-medium">{b.name}</span>
                      <span className="text-sm text-muted-foreground">
                        {t(`batchState.${b.state}`)}
                      </span>
                    </span>
                    <span className="text-sm">
                      {t('batchOf', { count: b.transfers, kind: t(`kind.${b.kind}`) })}
                      {b.pickedBy === null ? '' : ` · ${b.pickedBy}`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <h2 className="text-sm font-medium">{t('transfers')}</h2>
          </section>
        )}
        {(work.data?.counts?.length ?? 0) === 0 ? null : (
          <section className="grid gap-2" aria-label={t('counts')}>
            <h2 className="text-sm font-medium">{t('counts')}</h2>
            <ul className="grid gap-2">
              {work.data?.counts?.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    className="grid w-full gap-1 rounded-md border p-3 text-left hover:bg-accent focus-visible:outline focus-visible:outline-2"
                    onClick={() => setCounting(c)}
                  >
                    <span className="text-base font-medium">{c.name}</span>
                    <span className="text-sm text-muted-foreground">{c.location}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {work.isLoading ? (
          <Spinner label={t('loading')} />
        ) : transfers.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('empty')}</p>
        ) : (
          <ul className="grid gap-2">
            {transfers.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="grid w-full gap-1 rounded-md border p-3 text-left hover:bg-accent focus-visible:outline focus-visible:outline-2"
                  onClick={() => {
                    setOpen(p.id);
                    setSaid(null);
                    setRefused([]);
                  }}
                >
                  <span className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-base font-medium">{p.name}</span>
                    <span className="text-sm text-muted-foreground">{t(`kind.${p.kind}`)}</span>
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {[p.partner, p.origin, p.scheduled].filter((v) => v !== null).join(' · ')}
                  </span>
                  <span className="text-sm">
                    {t('lines', { count: p.lines.length })}
                    {p.ready ? '' : ` · ${t('notReady')}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );

  const short = transfer.lines.filter((l) => Number(done[l.id] ?? l.done) < Number(l.quantity));
  return (
    <div className="mx-auto grid w-full max-w-2xl gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">
          {transfer.name}{' '}
          <span className="text-sm font-normal text-muted-foreground">
            {t(`kind.${transfer.kind}`)}
          </span>
        </h1>
        <Button type="button" variant="secondary" onClick={() => setOpen(null)}>
          {t('back')}
        </Button>
      </div>
      {/* Not a <form>: Enter in the box scans, as a scanner sends it. */}
      <div className="flex items-end gap-2">
        <label htmlFor="scanner-box" className="grid flex-1 gap-1 text-sm">
          {t('scan')}
          <Input
            id="scanner-box"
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
      {transfer.kind === 'receipt' &&
      transfer.lines.some((l) => (l.tracking ?? 'none') !== 'none') ? (
        <label htmlFor="scanner-lot" className="grid gap-1 text-sm">
          {t('lotBox')}
          <Input
            id="scanner-lot"
            className="h-11"
            value={lot}
            autoComplete="off"
            autoCapitalize="off"
            onChange={(e) => setLot(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              box.current?.focus();
            }}
          />
          <span className="text-xs text-muted-foreground">{t('lotHint')}</span>
        </label>
      ) : null}
      <Camera onCode={scan} />
      {status}
      <ul className="grid gap-2" aria-label={t('linesOf', { name: transfer.name })}>
        {transfer.lines.map((l) => {
          const now = done[l.id] ?? l.done;
          const full = Number(now) >= Number(l.quantity);
          return (
            <li
              key={l.id}
              className={
                full
                  ? 'grid gap-1 rounded-md border border-emerald-600/40 bg-emerald-600/10 p-3'
                  : 'grid gap-1 rounded-md border p-3'
              }
            >
              <span className="flex items-baseline justify-between gap-3">
                <span className="text-base font-medium">{l.product}</span>
                <span className="whitespace-nowrap text-lg font-semibold tabular-nums">
                  {t('doneOf', { done: now, quantity: l.quantity })}
                  {l.unit === null ? '' : ` ${l.unit}`}
                </span>
              </span>
              {l.from.length === 0 ? null : (
                <span className="text-sm text-muted-foreground">
                  {l.from
                    .map((f) =>
                      f.lot === null
                        ? t('from', { location: f.location, quantity: f.quantity })
                        : t('fromLot', { location: f.location, quantity: f.quantity, lot: f.lot }),
                    )
                    .join(' · ')}
                </span>
              )}
              {l.package == null ? null : (
                <span className="text-sm">{t('inPackage', { name: l.package })}</span>
              )}
              {full ? <span className="text-sm">{t('complete')}</span> : null}
            </li>
          );
        })}
      </ul>
      {refused.length === 0 ? null : (
        <section className="grid gap-1" aria-label={t('notCounted')}>
          <h2 className="text-sm font-medium">{t('notCounted')}</h2>
          <ul className="grid gap-1 text-sm text-destructive">
            {refused.map((r, i) => (
              <li key={`${String(i)}-${r}`}>{r}</li>
            ))}
          </ul>
        </section>
      )}
      <Button type="button" variant="secondary" className="h-12" onClick={packScanned}>
        {t('pack')}
      </Button>
      <Button type="button" variant="primary" className="h-12" onClick={() => void validate(true)}>
        {short.length === 0 ? t('validate') : t('validateShort', { count: short.length })}
      </Button>
      <Dialog
        open={review !== null}
        onOpenChange={(o) => {
          if (!o) setReview(null);
        }}
        title={t('reviewTitle', { name: transfer.name })}
      >
        <div className="grid gap-3">
          {review === null || review.missing.length === 0 ? (
            <p className="text-sm">{t('reviewAll')}</p>
          ) : (
            <>
              <p className="text-sm">{t('reviewMissing')}</p>
              <ul className="grid gap-1 text-sm">
                {review.missing.map((m) => (
                  <li key={m.line} className="flex justify-between gap-3">
                    <span>{m.product}</span>
                    <span className="tabular-nums">
                      {t('doneOf', { done: m.done, quantity: m.quantity })}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setReview(null)}>
              {t('keepScanning')}
            </Button>
            <Button type="button" variant="primary" onClick={() => void validate(false)}>
              {t('confirm')}
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
