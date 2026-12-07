/**
 * Counter › Tables (RFC 0038 step 9): the floors of a restaurant shop and their tables — free, or with their tab's
 * guests, total and what is waiting, cooking or ready —; a table's tab with its lines by course, sent to the kitchen
 * a course at a time, served when ready. A line already in the kitchen is changed or taken off with a manager's PIN.
 */
import { Alert, ApiError, Button, Input, Label, type PageProps, Spinner, useKosh } from '@kosh/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

interface Shop {
  readonly id: number;
  readonly name: string;
}
interface TableTab {
  readonly id: number;
  readonly name: string;
  readonly guests: number;
  readonly waiter: string;
  readonly total: string;
  readonly toSend: number;
  readonly cooking: number;
  readonly ready: number;
}
interface Floor {
  readonly id: number;
  readonly name: string;
  readonly tables: readonly {
    readonly id: number;
    readonly name: string;
    readonly seats: number;
    readonly planX: number;
    readonly planY: number;
    readonly tab: TableTab | null;
  }[];
}
interface Line {
  readonly id: number;
  readonly name: string;
  readonly quantity: string;
  readonly course: number;
  readonly note: string;
  readonly state: 'new' | 'sent' | 'ready' | 'served';
  readonly paid: boolean;
}
interface Tab {
  readonly id: number;
  readonly name: string;
  readonly guests: number;
  readonly total: string;
  readonly table: { readonly id: number; readonly name: string };
  readonly lines: readonly Line[];
}
interface Product {
  readonly id: number;
  readonly name: string;
  readonly code: string | null;
  readonly barcode: string | null;
  readonly price: string;
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const needsManager = (e: unknown): boolean =>
  e instanceof ApiError && e.problem.type.endsWith('/approval-needed');

export function Tables({ api }: PageProps): ReactElement {
  const { t } = useTranslation('pos_restaurant');
  const { format, realtime } = useKosh();
  const queryClient = useQueryClient();
  const shops = useQuery({
    queryKey: ['counter', 'shops'],
    queryFn: () => api.call<{ shops: Shop[] }>('GET', '/api/v1/counter/shops').then((r) => r.shops),
  });
  const [shopId, setShopId] = useState<number | null>(null);
  const shop = (shops.data ?? []).find((s) => s.id === shopId) ?? shops.data?.[0];
  const session = useQuery({
    queryKey: ['counter', 'session', shop?.id],
    queryFn: () =>
      api
        .call<{ session: { id: number } | null }>(
          'GET',
          `/api/v1/counter/session?shop=${shop?.id ?? 0}`,
        )
        .then((r) => r.session),
    enabled: shop !== undefined,
  });
  const floors = useQuery({
    queryKey: ['counter', 'floors', shop?.id],
    queryFn: () =>
      api
        .call<{ floors: Floor[] }>('GET', `/api/v1/counter/floors?shop=${shop?.id ?? 0}`)
        .then((r) => r.floors),
    enabled: shop !== undefined,
    refetchInterval: 15_000,
  });
  const [floorId, setFloorId] = useState<number | null>(null);
  const floor = (floors.data ?? []).find((f) => f.id === floorId) ?? floors.data?.[0];
  const [tabId, setTabId] = useState<number | null>(null);
  const tab = useQuery({
    queryKey: ['counter', 'tab', tabId],
    queryFn: () => api.call<Tab>('GET', `/api/v1/counter/tabs/${tabId ?? 0}`),
    enabled: tabId !== null,
  });
  // The floor and the open tab follow the kitchen and the other waiters.
  useEffect(() => {
    if (realtime === undefined || realtime === null) return;
    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: ['counter', 'floors'] });
      void queryClient.invalidateQueries({ queryKey: ['counter', 'tab'] });
    };
    const stops = ['model:pos.tab', 'model:pos.tab.line'].map((c) =>
      realtime.subscribe(c, refresh),
    );
    return () => {
      for (const stop of stops) stop();
    };
  }, [realtime, queryClient]);
  const catalogue = useQuery({
    queryKey: ['counter', 'restaurant-catalogue', shop?.id],
    queryFn: () =>
      api
        .call<{ products: Product[] }>('GET', `/api/v1/counter/catalogue?shop=${shop?.id ?? 0}`)
        .then((r) => r.products),
    enabled: shop !== undefined && tabId !== null,
    staleTime: 60_000,
  });
  const refresh = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['counter', 'floors'] });
    void queryClient.invalidateQueries({ queryKey: ['counter', 'tab', tabId] });
  };
  const [error, setError] = useState<string | null>(null);
  // A manager's PIN, asked when a line in the kitchen is changed or the tab cancelled.
  const [pending, setPending] = useState<{
    run: (approval: number) => Promise<unknown>;
    reason: string;
  } | null>(null);
  const [pin, setPin] = useState('');
  const asManager = async (
    run: (approval?: number) => Promise<unknown>,
    reason: string,
  ): Promise<void> => {
    try {
      await run();
      setError(null);
      refresh();
    } catch (e) {
      if (needsManager(e)) setPending({ run: (a) => run(a), reason });
      else setError(message(e));
    }
  };
  const approve = useMutation({
    mutationFn: async () => {
      if (pending === null || session.data === null || session.data === undefined) return;
      const r = await api.call<{ approval: { id: number } }>('POST', '/api/v1/counter/approvals', {
        session: session.data.id,
        pin,
        action: 'void',
        reason: pending.reason,
      });
      await pending.run(r.approval.id);
    },
    onSuccess: () => {
      setPending(null);
      setPin('');
      setError(null);
      refresh();
    },
    onError: (e) => {
      setPin('');
      setError(message(e));
    },
  });

  const [guests, setGuests] = useState('2');
  const [opening, setOpening] = useState<number | null>(null);
  const open = useMutation({
    mutationFn: (table: number) =>
      api.call<{ tab: { id: number } }>('POST', '/api/v1/counter/tabs', {
        table,
        guests: Number(guests),
      }),
    onSuccess: (r) => {
      setTabId(r.tab.id);
      setOpening(null);
      setError(null);
      refresh();
    },
    onError: (e) => setError(message(e)),
  });
  const [course, setCourse] = useState(1);
  const [query, setQuery] = useState('');
  const [note, setNote] = useState('');
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q === '') return [];
    return (catalogue.data ?? [])
      .filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          (p.code ?? '').toLowerCase() === q ||
          (p.barcode ?? '').toLowerCase() === q,
      )
      .slice(0, 8);
  }, [catalogue.data, query]);
  const add = useMutation({
    mutationFn: (product: number) =>
      api.call('POST', `/api/v1/counter/tabs/${tabId}/lines`, {
        product,
        course,
        ...(note.trim() === '' ? {} : { note: note.trim() }),
      }),
    onSuccess: () => {
      setQuery('');
      setNote('');
      setError(null);
      refresh();
    },
    onError: (e) => setError(message(e)),
  });
  const send = useMutation({
    mutationFn: (only?: number) =>
      api.call<{ sent: number }>(
        'POST',
        `/api/v1/counter/tabs/${tabId}/send`,
        only === undefined ? {} : { course: only },
      ),
    onSuccess: (r) => {
      setError(null);
      setNotice(t('sentNote', { count: r.sent }));
      refresh();
    },
    onError: (e) => setError(message(e)),
  });
  const [notice, setNotice] = useState<string | null>(null);
  // A split bill: the lines picked are paid together at the register; the rest stay on the tab.
  const [picked, setPicked] = useState<number[]>([]);
  const payAt = (lines: readonly number[]): void => {
    window.location.assign(
      `/counter/a/counter.action_register?shop=${shop?.id ?? 0}&tab=${tabId ?? 0}${lines.length === 0 ? '' : `&lines=${lines.join(',')}`}`,
    );
  };
  const [cancelReason, setCancelReason] = useState('');
  // The floor plan (part 3): managers place tables on a grid — pick a table, then a cell, or drag it; arrows
  // move the picked one.
  const pinState = useQuery({
    queryKey: ['counter', 'pin'],
    queryFn: () => api.call<{ manager: boolean }>('GET', '/api/v1/counter/pin'),
  });
  const [editing, setEditing] = useState(false);
  const [placing, setPlacing] = useState<number | null>(null);
  const place = useMutation({
    mutationFn: ({ table, x, y }: { table: number; x: number; y: number }) =>
      api.call('PATCH', `/api/v1/models/pos.table/${table}`, { planX: x, planY: y }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ['counter', 'floors'] }),
    onError: (e) => setError(message(e)),
  });
  const [moveTo, setMoveTo] = useState('');
  const [mergeInto, setMergeInto] = useState('');
  const move = useMutation({
    mutationFn: () =>
      api.call('POST', `/api/v1/counter/tabs/${tabId}/move`, { table: Number(moveTo) }),
    onSuccess: () => {
      setMoveTo('');
      setError(null);
      refresh();
    },
    onError: (e) => setError(message(e)),
  });
  const merge = useMutation({
    mutationFn: () =>
      api.call('POST', `/api/v1/counter/tabs/${tabId}/merge`, { into: Number(mergeInto) }),
    onSuccess: () => {
      setTabId(Number(mergeInto));
      setMergeInto('');
      setError(null);
      refresh();
    },
    onError: (e) => setError(message(e)),
  });

  // The plan is used when the floor's tables have places of their own; otherwise they flow in a grid.
  const tablesHere = floor?.tables ?? [];
  const planned =
    editing ||
    (tablesHere.length > 0 &&
      new Set(tablesHere.map((tb) => `${tb.planX},${tb.planY}`)).size === tablesHere.length);
  const rows = Math.max(3, ...tablesHere.map((tb) => tb.planY + 2));
  const taken = new Set(tablesHere.map((tb) => `${tb.planX},${tb.planY}`));
  const emptyCells: [number, number][] = [];
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < 8; x++) if (!taken.has(`${x},${y}`)) emptyCells.push([x, y]);
  const allTables = (floors.data ?? []).flatMap((f) =>
    f.tables.map((tb) => ({ ...tb, floor: f.name })),
  );

  if (shops.isPending) return <Spinner label={t('loading')} />;
  if (shop === undefined) return <Alert tone="info">{t('noShop')}</Alert>;
  const tabData = tab.data;
  const courses = [...new Set((tabData?.lines ?? []).map((l) => l.course))].sort((a, b) => a - b);
  return (
    <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_26rem]">
      <section aria-label={t('floorPlan')} className="grid content-start gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {(shops.data ?? []).length > 1
            ? (shops.data ?? []).map((s) => (
                <Button
                  key={s.id}
                  size="sm"
                  variant={s.id === shop.id ? 'primary' : 'ghost'}
                  aria-pressed={s.id === shop.id}
                  onClick={() => {
                    setShopId(s.id);
                    setTabId(null);
                  }}
                >
                  {s.name}
                </Button>
              ))
            : null}
          {pinState.data?.manager === true ? (
            <Button
              size="sm"
              variant={editing ? 'primary' : 'ghost'}
              aria-pressed={editing}
              onClick={() => {
                setEditing(!editing);
                setPlacing(null);
              }}
            >
              {t('editPlan')}
            </Button>
          ) : null}
          {/* biome-ignore lint/a11y/useSemanticElements: a named group of floor choices */}
          <div role="group" aria-label={t('floors')} className="flex flex-wrap gap-1">
            {(floors.data ?? []).map((f) => (
              <Button
                key={f.id}
                size="sm"
                variant={f.id === floor?.id ? 'primary' : 'secondary'}
                aria-pressed={f.id === floor?.id}
                onClick={() => setFloorId(f.id)}
              >
                {f.name}
              </Button>
            ))}
          </div>
        </div>
        {session.data === null ? (
          // What to do first, not an error: announced politely.
          <Alert tone="info">
            {t('noSession')}{' '}
            <a className="underline" href="/counter/a/counter.action_register">
              {t('toRegister')}
            </a>
          </Alert>
        ) : null}
        {floors.isPending ? <Spinner label={t('loading')} /> : null}
        {floors.data !== undefined && floors.data.length === 0 ? (
          <Alert tone="info">{t('noFloors')}</Alert>
        ) : null}
        <ul
          aria-label={t('plan')}
          className={
            planned
              ? 'grid grid-cols-[repeat(8,minmax(7rem,1fr))] auto-rows-[7.5rem] gap-3 overflow-x-auto'
              : 'grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3'
          }
        >
          {(floor?.tables ?? []).map((table) => {
            const busy = table.tab !== null;
            return (
              <li
                key={table.id}
                style={
                  planned
                    ? { gridColumnStart: table.planX + 1, gridRowStart: table.planY + 1 }
                    : undefined
                }
              >
                <button
                  draggable={editing}
                  onDragStart={(e) => e.dataTransfer.setData('text/plain', String(table.id))}
                  onKeyDown={(e) => {
                    if (!editing || placing !== table.id) return;
                    const step: Record<string, [number, number]> = {
                      ArrowLeft: [-1, 0],
                      ArrowRight: [1, 0],
                      ArrowUp: [0, -1],
                      ArrowDown: [0, 1],
                    };
                    const d = step[e.key];
                    if (d === undefined) return;
                    e.preventDefault();
                    place.mutate({
                      table: table.id,
                      x: Math.min(7, Math.max(0, table.planX + d[0])),
                      y: Math.max(0, table.planY + d[1]),
                    });
                  }}
                  type="button"
                  aria-label={t(busy ? 'tableBusy' : 'tableFree', {
                    name: table.name,
                    guests: table.tab?.guests ?? 0,
                  })}
                  aria-pressed={table.tab !== null && table.tab.id === tabId}
                  onClick={() => {
                    if (editing) setPlacing(placing === table.id ? null : table.id);
                    else if (table.tab !== null) setTabId(table.tab.id);
                    else setOpening(table.id);
                  }}
                  className={`grid h-28 w-full content-between rounded-xl border p-3 text-start ${
                    editing && placing === table.id ? 'outline outline-2 outline-primary' : ''
                  } ${
                    busy ? 'border-primary bg-primary/10' : 'bg-surface hover:bg-muted'
                  } ${table.tab !== null && table.tab.id === tabId ? 'ring-2 ring-primary' : ''}`}
                >
                  <span className="flex items-baseline justify-between">
                    <span className="text-lg font-semibold">{table.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {t('seats', { count: table.seats })}
                    </span>
                  </span>
                  {table.tab === null ? (
                    <span className="text-sm text-muted-foreground">{t('free')}</span>
                  ) : (
                    <span className="grid gap-0.5 text-sm">
                      <span className="tabular-nums">
                        {t('guests', { count: table.tab.guests })} ·{' '}
                        {format.decimal(table.tab.total)}
                      </span>
                      <span className="flex flex-wrap gap-1 text-xs">
                        {table.tab.toSend > 0 ? (
                          <span className="rounded bg-warning/20 px-1">
                            {t('badgeToSend', { count: table.tab.toSend })}
                          </span>
                        ) : null}
                        {table.tab.cooking > 0 ? (
                          <span className="rounded bg-muted px-1">
                            {t('badgeCooking', { count: table.tab.cooking })}
                          </span>
                        ) : null}
                        {table.tab.ready > 0 ? (
                          <span className="rounded bg-success/20 px-1 text-success">
                            {t('badgeReady', { count: table.tab.ready })}
                          </span>
                        ) : null}
                      </span>
                    </span>
                  )}
                </button>
                {opening !== table.id ? null : (
                  <form
                    className="mt-2 flex items-end gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!open.isPending) open.mutate(table.id);
                    }}
                  >
                    <div className="grid gap-1">
                      <Label htmlFor={`guests-${table.id}`}>{t('guestsLabel')}</Label>
                      <Input
                        id={`guests-${table.id}`}
                        inputMode="numeric"
                        className="w-20"
                        value={guests}
                        onChange={(e) => setGuests(e.target.value.replace(/\D/g, ''))}
                      />
                    </div>
                    <Button type="submit" size="sm" variant="primary" disabled={Number(guests) < 1}>
                      {t('openTab')}
                    </Button>
                  </form>
                )}
              </li>
            );
          })}
          {/* The editor's empty places: a picked or dragged table goes there. */}
          {editing && planned
            ? emptyCells.map(([x, y]) => (
                <li key={`cell-${x}-${y}`} style={{ gridColumnStart: x + 1, gridRowStart: y + 1 }}>
                  <button
                    type="button"
                    aria-label={t('placeHere', { x: x + 1, y: y + 1 })}
                    disabled={placing === null}
                    className="h-full w-full rounded-xl border border-dashed text-xs text-muted-foreground"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      const table = Number(e.dataTransfer.getData('text/plain'));
                      if (Number.isSafeInteger(table) && table > 0) place.mutate({ table, x, y });
                    }}
                    onClick={() => {
                      if (placing !== null) place.mutate({ table: placing, x, y });
                    }}
                  >
                    +
                  </button>
                </li>
              ))
            : null}
        </ul>
      </section>

      <aside aria-label={t('tabTitle')} className="grid content-start gap-3 rounded-xl border p-3">
        {tabData === undefined ? (
          <p className="text-sm text-muted-foreground">{t('chooseTable')}</p>
        ) : (
          <>
            <header className="flex items-baseline justify-between gap-2">
              <h2 className="text-lg font-semibold">
                {t('tabHeading', { table: tabData.table.name, guests: tabData.guests })}
              </h2>
              <span className="text-lg font-bold tabular-nums">
                {format.decimal(tabData.total)}
              </span>
            </header>
            {/* biome-ignore lint/a11y/useSemanticElements: a named group of course choices */}
            <div
              role="group"
              aria-label={t('courseFor')}
              className="flex flex-wrap items-center gap-1"
            >
              <span className="text-xs text-muted-foreground">{t('courseFor')}</span>
              {[1, 2, 3, 4].map((c) => (
                <Button
                  key={c}
                  size="sm"
                  variant={c === course ? 'primary' : 'ghost'}
                  aria-pressed={c === course}
                  onClick={() => setCourse(c)}
                >
                  {t('course', { n: c })}
                </Button>
              ))}
            </div>
            <div className="relative grid gap-2">
              <Input
                aria-label={t('addItem')}
                placeholder={t('addItem')}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && matches[0] !== undefined) {
                    e.preventDefault();
                    add.mutate(matches[0].id);
                  }
                }}
              />
              <Input
                aria-label={t('noteLabel')}
                placeholder={t('noteLabel')}
                value={note}
                maxLength={200}
                onChange={(e) => setNote(e.target.value)}
              />
              {matches.length === 0 ? null : (
                <ul
                  aria-label={t('matches')}
                  className="grid gap-1 rounded-md border bg-surface p-1"
                >
                  {matches.map((p) => (
                    <li key={p.id}>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="w-full justify-between"
                        onClick={() => add.mutate(p.id)}
                      >
                        <span>{p.name}</span>
                        <span className="tabular-nums">{format.decimal(p.price)}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {courses.map((c) => (
              <section key={c} aria-label={t('course', { n: c })} className="grid gap-1">
                <h3 className="flex items-center justify-between text-sm font-semibold">
                  {t('course', { n: c })}
                  {tabData.lines.some((l) => l.course === c && l.state === 'new') ? (
                    <Button size="sm" variant="secondary" onClick={() => send.mutate(c)}>
                      {t('sendCourse', { n: c })}
                    </Button>
                  ) : null}
                </h3>
                <ul className="grid gap-1">
                  {tabData.lines
                    .filter((l) => l.course === c)
                    .map((l) => (
                      <li
                        key={l.id}
                        className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-sm"
                      >
                        <span className="flex min-w-0 items-start gap-2">
                          {l.paid ? null : (
                            <input
                              type="checkbox"
                              className="mt-1"
                              aria-label={t('pickLine', { name: l.name })}
                              checked={picked.includes(l.id)}
                              onChange={(e) =>
                                setPicked(
                                  e.target.checked
                                    ? [...picked, l.id]
                                    : picked.filter((id) => id !== l.id),
                                )
                              }
                            />
                          )}
                          <span className="min-w-0">
                            <span className="font-medium">
                              {format.decimal(l.quantity)} × {l.name}
                            </span>
                            {l.note === '' ? null : (
                              <span className="block text-xs text-muted-foreground">{l.note}</span>
                            )}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1">
                          <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                            {l.paid ? t('paid') : t(`state_${l.state}`)}
                          </span>
                          {l.state === 'ready' ? (
                            <Button
                              size="sm"
                              variant="primary"
                              onClick={() =>
                                void asManager(
                                  () =>
                                    api.call(
                                      'POST',
                                      `/api/v1/counter/tabs/${tabData.id}/lines/${l.id}/served`,
                                    ),
                                  '',
                                )
                              }
                            >
                              {t('served')}
                            </Button>
                          ) : null}
                          {l.state === 'served' || l.paid ? null : (
                            <Button
                              size="sm"
                              variant="ghost"
                              aria-label={t('removeLine', { name: l.name })}
                              onClick={() =>
                                void asManager(
                                  (approval) =>
                                    api.call(
                                      'DELETE',
                                      `/api/v1/counter/tabs/${tabData.id}/lines/${l.id}${approval === undefined ? '' : `?approval=${approval}`}`,
                                    ),
                                  t('removedReason', { name: l.name }),
                                )
                              }
                            >
                              ×
                            </Button>
                          )}
                        </span>
                      </li>
                    ))}
                </ul>
              </section>
            ))}
            <div className="grid grid-cols-[1fr_auto] gap-2">
              <select
                aria-label={t('moveTo')}
                className="h-9 rounded-md border bg-surface px-2 text-sm"
                value={moveTo}
                onChange={(e) => setMoveTo(e.target.value)}
              >
                <option value="">{t('moveTo')}</option>
                {allTables
                  .filter((tb) => tb.tab === null)
                  .map((tb) => (
                    <option key={tb.id} value={tb.id}>
                      {tb.floor} · {tb.name}
                    </option>
                  ))}
              </select>
              <Button
                size="sm"
                variant="secondary"
                disabled={moveTo === '' || move.isPending}
                onClick={() => move.mutate()}
              >
                {t('move')}
              </Button>
              <select
                aria-label={t('mergeInto')}
                className="h-9 rounded-md border bg-surface px-2 text-sm"
                value={mergeInto}
                onChange={(e) => setMergeInto(e.target.value)}
              >
                <option value="">{t('mergeInto')}</option>
                {allTables
                  .filter((tb) => tb.tab !== null && tb.tab.id !== tabData.id)
                  .map((tb) => (
                    <option key={tb.id} value={tb.tab?.id}>
                      {tb.floor} · {tb.name}
                    </option>
                  ))}
              </select>
              <Button
                size="sm"
                variant="secondary"
                disabled={mergeInto === '' || merge.isPending}
                onClick={() => merge.mutate()}
              >
                {t('merge')}
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="secondary"
                disabled={!tabData.lines.some((l) => !l.paid)}
                onClick={() => payAt([])}
              >
                {t('payTab')}
              </Button>
              <Button
                variant="secondary"
                disabled={picked.length === 0}
                onClick={() => payAt(picked)}
              >
                {t('paySelected', { count: picked.length })}
              </Button>
            </div>
            <div className="grid gap-2">
              <Button
                variant="primary"
                disabled={!tabData.lines.some((l) => l.state === 'new') || send.isPending}
                onClick={() => send.mutate(undefined)}
              >
                {t('sendAll', { count: tabData.lines.filter((l) => l.state === 'new').length })}
              </Button>
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (cancelReason.trim() === '') return;
                  void asManager(
                    (approval) =>
                      api
                        .call('POST', `/api/v1/counter/tabs/${tabData.id}/cancel`, {
                          reason: cancelReason.trim(),
                          ...(approval === undefined ? {} : { approval }),
                        })
                        .then(() => {
                          setTabId(null);
                          setCancelReason('');
                        }),
                    cancelReason.trim(),
                  );
                }}
              >
                <Input
                  aria-label={t('cancelReason')}
                  placeholder={t('cancelReason')}
                  value={cancelReason}
                  maxLength={200}
                  onChange={(e) => setCancelReason(e.target.value)}
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="ghost"
                  disabled={cancelReason.trim() === ''}
                >
                  {t('cancelTab')}
                </Button>
              </form>
            </div>
          </>
        )}
        {pending === null ? null : (
          <form
            className="grid gap-2 rounded-md border border-warning p-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!approve.isPending) approve.mutate();
            }}
          >
            <p className="text-sm">{t('managerNeeded')}</p>
            <Input
              aria-label={t('managerPin')}
              placeholder={t('managerPin')}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            />
            <div className="flex gap-2">
              <Button type="submit" size="sm" variant="primary" disabled={pin.length < 4}>
                {t('allow')}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setPending(null)}>
                {t('back')}
              </Button>
            </div>
          </form>
        )}
        {notice === null ? null : (
          <p aria-live="polite" className="text-sm text-muted-foreground">
            {notice}
          </p>
        )}
        {error === null ? null : <Alert tone="danger">{error}</Alert>}
      </aside>
    </div>
  );
}
