/**
 * The customer display (RFC 0040 §5): a window on the screen facing the customer — a second monitor of the till,
 * or a tablet anywhere — that follows the register. Each item as it is scanned, the savings and the total; while
 * paying, what is due, what was handed over and the change, and the code to pay by; between sales, the shop's
 * message.
 *
 * It hears the register at once on the same device (a `BroadcastChannel`), and from anywhere through the server:
 * the register writes the session's `pos.display` record and the realtime gateway announces each change.
 */
import { type PageProps, Spinner, useKosh } from '@kosh/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { displayChannel, type Shows } from './Register.js';

interface Shown {
  readonly id: number | null;
  readonly shop: string;
  readonly message: string;
  readonly open: boolean;
  readonly shows: Shows | null;
}

const sessionOf = (): number | null => {
  const n = Number(new URLSearchParams(window.location.search).get('session'));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

export function CustomerDisplay({ api }: PageProps): ReactElement {
  const { t } = useTranslation('pos');
  const { format, realtime } = useKosh();
  const queryClient = useQueryClient();
  const [session] = useState(sessionOf);
  const shown = useQuery({
    queryKey: ['counter', 'display', session],
    queryFn: () => api.call<Shown>('GET', `/api/v1/counter/sessions/${session ?? 0}/display`),
    enabled: session !== null,
    // Through the gateway changes arrive at once; this only catches up after a missed one.
    refetchInterval: 10_000,
  });
  // What the register on this device said last; the server's copy wins only when it is newer.
  const [heard, setHeard] = useState<Shows | null>(null);
  useEffect(() => {
    if (session === null) return;
    try {
      const channel = new BroadcastChannel(displayChannel(session));
      channel.onmessage = (e: MessageEvent<Shows | { hello: true }>) => {
        if ('stage' in e.data) setHeard(e.data);
      };
      // Opened after the register last spoke: it is asked to say it again.
      channel.postMessage({ hello: true });
      return () => channel.close();
    } catch {
      return undefined;
    }
  }, [session]);
  const id = shown.data?.id ?? null;
  useEffect(() => {
    if (realtime === undefined || realtime === null || session === null) return;
    // Before the register first wrote, there is no record to follow: the model's changes say when it exists.
    const channel = id === null ? 'model:pos.display' : `record:pos.display:${id}`;
    return realtime.subscribe(channel, () => {
      void queryClient.invalidateQueries({ queryKey: ['counter', 'display', session] });
    });
  }, [realtime, session, id, queryClient]);
  const fromServer = shown.data?.shows ?? null;
  const shows =
    heard !== null && (fromServer === null || heard.at >= fromServer.at) ? heard : fromServer;
  // The newest line in view.
  const list = useRef<HTMLOListElement>(null);
  const lineCount = shows?.lines.length ?? 0;
  useEffect(() => {
    if (lineCount > 0) list.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [lineCount]);

  const frame = (body: ReactElement): ReactElement => (
    <main
      aria-label={t('customerDisplay')}
      className="fixed inset-0 z-50 grid grid-rows-[auto_1fr] bg-background text-foreground"
    >
      <header className="flex items-center justify-between border-b px-6 py-3">
        <span className="text-2xl font-semibold">{shown.data?.shop ?? ''}</span>
      </header>
      {body}
    </main>
  );
  if (session === null) return frame(<p className="m-auto text-xl">{t('displayNoSession')}</p>);
  if (shown.isPending) return frame(<Spinner label={t('loading')} />);
  if (shown.isError || shown.data === undefined)
    return frame(<p className="m-auto text-xl">{t('displayNoSession')}</p>);
  const big = (label: string, value: string, tone = ''): ReactElement => (
    <div className={`grid gap-1 rounded-xl p-4 ${tone === '' ? 'bg-muted' : tone}`}>
      <span className="text-lg opacity-80">{label}</span>
      <span className="text-5xl font-bold tabular-nums">{format.decimal(value)}</span>
    </div>
  );
  if (shows === null || shows.stage === 'idle')
    return frame(
      <p className="m-auto max-w-3xl px-6 text-center text-5xl font-semibold leading-tight">
        {shown.data.message || t('displayWelcome')}
      </p>,
    );
  if (shows.stage === 'done')
    return frame(
      <div className="m-auto grid max-w-xl gap-4 px-6 text-center">
        <p className="text-5xl font-semibold">{t('displayThanks')}</p>
        {Number(shows.change ?? 0) > 0
          ? big(t('change'), shows.change ?? '0', 'bg-success/15 text-success')
          : null}
      </div>,
    );
  return frame(
    <div className="grid min-h-0 gap-4 p-4 md:grid-cols-[1fr_24rem]">
      <ol ref={list} aria-label={t('cart')} className="min-h-0 overflow-y-auto">
        {shows.lines.map((l, i) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: lines in the order scanned, shown as they are
            key={i}
            className="flex items-baseline justify-between gap-4 border-b py-3 text-2xl"
          >
            <span className="min-w-0 truncate">
              {l.name}
              {l.quantity === 1 ? null : (
                <span className="ms-2 text-muted-foreground tabular-nums">
                  × {format.decimal(String(l.quantity))}
                </span>
              )}
            </span>
            <span className="font-semibold tabular-nums">{format.decimal(l.amount)}</span>
          </li>
        ))}
      </ol>
      <aside className="grid content-start gap-3">
        {Number(shows.savings) > 0
          ? big(t('savings'), shows.savings, 'bg-success/15 text-success')
          : null}
        {big(t('total'), shows.total, 'bg-primary text-primary-foreground')}
        {shows.stage !== 'paying' ? null : (
          <>
            {big(t('paid'), shows.paid ?? '0')}
            {Number(shows.change ?? 0) > 0
              ? big(t('change'), shows.change ?? '0', 'bg-success/15 text-success')
              : null}
            {shows.qr === null || shows.qr === undefined ? null : (
              <div className="grid justify-items-center gap-2 rounded-xl bg-white p-4 text-black">
                <span className="text-lg">{t('displayScan')}</span>
                <img src={shows.qr} alt={t('displayScan')} className="w-64" />
              </div>
            )}
          </>
        )}
      </aside>
    </div>,
  );
}
