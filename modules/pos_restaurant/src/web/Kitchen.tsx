/**
 * Counter › Kitchen (RFC 0038 step 9): what the kitchen has to make — each table's lines sent and not ready, by
 * course, with the note and how long they have waited, oldest table first —, live through the realtime gateway. A
 * tap says a line is ready; ready lines stay, faded, until the waiter serves them.
 */
import { Alert, Button, type PageProps, Spinner, useKosh } from '@kosh/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface Ticket {
  readonly tab: number;
  readonly name: string;
  readonly table: string;
  readonly guests: number;
  readonly lines: readonly {
    readonly id: number;
    readonly name: string;
    readonly quantity: string;
    readonly course: number;
    readonly note: string;
    readonly state: 'sent' | 'ready';
    readonly sentAt: string | null;
  }[];
}

export function Kitchen({ api }: PageProps): ReactElement {
  const { t } = useTranslation('pos_restaurant');
  const { format, realtime } = useKosh();
  const queryClient = useQueryClient();
  const shops = useQuery({
    queryKey: ['counter', 'shops'],
    queryFn: () =>
      api
        .call<{ shops: { id: number; name: string }[] }>('GET', '/api/v1/counter/shops')
        .then((r) => r.shops),
  });
  const [shopId, setShopId] = useState<number | null>(null);
  const shop = (shops.data ?? []).find((s) => s.id === shopId) ?? shops.data?.[0];
  const kitchen = useQuery({
    queryKey: ['counter', 'kitchen', shop?.id],
    queryFn: () =>
      api.call<{ tickets: Ticket[]; now: string }>(
        'GET',
        `/api/v1/counter/kitchen?shop=${shop?.id ?? 0}`,
      ),
    enabled: shop !== undefined,
    // Through the gateway changes come at once; this keeps the minutes waited moving.
    refetchInterval: 30_000,
  });
  useEffect(() => {
    if (realtime === undefined || realtime === null) return;
    return realtime.subscribe('model:pos.tab.line', () => {
      void queryClient.invalidateQueries({ queryKey: ['counter', 'kitchen'] });
    });
  }, [realtime, queryClient]);
  const ready = useMutation({
    mutationFn: (line: number) => api.call('POST', `/api/v1/counter/kitchen/lines/${line}/ready`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['counter', 'kitchen'] }),
  });
  if (shops.isPending || kitchen.isPending) return <Spinner label={t('loading')} />;
  if (kitchen.isError) return <Alert>{kitchen.error.message}</Alert>;
  const now = Date.parse(kitchen.data?.now ?? new Date().toISOString());
  const waited = (sentAt: string | null): number =>
    sentAt === null ? 0 : Math.max(0, Math.round((now - Date.parse(sentAt)) / 60_000));
  const tickets = kitchen.data?.tickets ?? [];
  return (
    <div className="grid gap-4 p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-xl font-semibold">{t('kitchenTitle')}</h1>
        {(shops.data ?? []).length > 1 ? (
          <div className="flex gap-1">
            {(shops.data ?? []).map((s) => (
              <Button
                key={s.id}
                size="sm"
                variant={s.id === shop?.id ? 'primary' : 'ghost'}
                aria-pressed={s.id === shop?.id}
                onClick={() => setShopId(s.id)}
              >
                {s.name}
              </Button>
            ))}
          </div>
        ) : null}
      </header>
      {tickets.length === 0 ? <p className="text-muted-foreground">{t('kitchenEmpty')}</p> : null}
      {ready.isError ? <Alert>{ready.error.message}</Alert> : null}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3">
        {tickets.map((ticket) => {
          const longest = Math.max(
            ...ticket.lines.filter((l) => l.state === 'sent').map((l) => waited(l.sentAt)),
            0,
          );
          return (
            <li
              key={ticket.tab}
              aria-label={t('ticket', { table: ticket.table })}
              className={`grid content-start gap-2 rounded-xl border p-3 ${longest >= 20 ? 'border-danger' : ''}`}
            >
              <header className="flex items-baseline justify-between">
                <span className="text-lg font-bold">{ticket.table}</span>
                <span className="text-xs text-muted-foreground">
                  {t('guests', { count: ticket.guests })} · {ticket.name}
                </span>
              </header>
              <ul className="grid gap-1">
                {ticket.lines.map((l) => (
                  <li
                    key={l.id}
                    className={`flex items-center justify-between gap-2 rounded-md border px-2 py-1 ${
                      l.state === 'ready' ? 'opacity-50' : ''
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="font-semibold">
                        {format.decimal(l.quantity)} × {l.name}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {t('course', { n: l.course })} · {t('waited', { count: waited(l.sentAt) })}
                      </span>
                      {l.note === '' ? null : (
                        <span className="block text-sm font-medium text-warning-text">
                          {l.note}
                        </span>
                      )}
                    </span>
                    {l.state === 'sent' ? (
                      <Button
                        size="sm"
                        variant="primary"
                        aria-label={t('readyLine', { name: l.name, table: ticket.table })}
                        disabled={ready.isPending}
                        onClick={() => ready.mutate(l.id)}
                      >
                        {t('ready')}
                      </Button>
                    ) : (
                      <span className="text-xs text-success">{t('state_ready')}</span>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
