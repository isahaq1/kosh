/**
 * The shop floor (RFC 0043 §4.1): a tablet at a work centre. The centre is chosen once and kept on the device; its
 * queue lists the work orders still to do — what each waits for and who is on it — in large cards. An action is
 * chosen on a work order, then the operator says who they are: a badge scanned into the box, or a name chosen and a
 * PIN typed on the pad. The server checks them and records the action as theirs.
 */
import { Alert, Button, Dialog, Input, type PageProps, Spinner } from '@kosh/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

type Action = 'start' | 'pause' | 'resume' | 'leave' | 'finish';

interface Operator {
  readonly id: number;
  readonly name: string;
  readonly kind: 'work' | 'pause';
  readonly reason: string | null;
}
interface Item {
  readonly id: number;
  readonly name: string;
  readonly order: string;
  readonly product: string;
  readonly quantity: string;
  readonly state: 'ready' | 'progress';
  readonly plannedStart: string | null;
  readonly plannedMinutes: string;
  readonly waits: readonly ('components' | 'previous')[];
  readonly operators: readonly Operator[];
}
interface Queue {
  readonly workcenter: { id: number; name: string };
  readonly queue: readonly Item[];
  readonly reasons: readonly { id: number; name: string }[];
}

const CENTRE_KEY = 'kosh.floor.workcenter';
const keptCentre = (): number | null => {
  try {
    const kept = Number(localStorage.getItem(CENTRE_KEY));
    return Number.isSafeInteger(kept) && kept > 0 ? kept : null;
  } catch {
    return null;
  }
};
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✓'] as const;

export function Floor({ api }: PageProps): ReactElement {
  const { t, i18n } = useTranslation('production_floor');
  const client = useQueryClient();
  const [centre, setCentre] = useState<number | null>(keptCentre);
  const centres = useQuery({
    queryKey: ['floor', 'centres'],
    queryFn: () =>
      api
        .call<{ workcenters: { id: number; name: string }[] }>('GET', '/api/v1/floor/workcenters')
        .then((r) => r.workcenters),
  });
  const chosen = centre ?? centres.data?.[0]?.id ?? null;
  const queue = useQuery({
    queryKey: ['floor', 'queue', chosen],
    enabled: chosen !== null,
    refetchInterval: 15_000,
    queryFn: () => api.call<Queue>('GET', `/api/v1/floor/workcenters/${String(chosen)}/queue`),
  });
  const people = useQuery({
    queryKey: ['floor', 'people'],
    queryFn: () =>
      api
        .call<{ people: { id: number; name: string }[] }>('GET', '/api/v1/floor/people')
        .then((r) => r.people),
  });

  const [open, setOpen] = useState<number | null>(null);
  const [asked, setAsked] = useState<Action | null>(null);
  const [reason, setReason] = useState<number | null>(null);
  const [produced, setProduced] = useState('');
  const [scrapped, setScrapped] = useState('');
  const [why, setWhy] = useState('');
  const [badge, setBadge] = useState('');
  const [person, setPerson] = useState<{ id: number; name: string } | null>(null);
  const [pin, setPin] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);

  const item = queue.data?.queue.find((w) => w.id === open) ?? null;
  const reset = () => {
    setAsked(null);
    setBadge('');
    setPin('');
    setPerson(null);
    setReason(null);
    setProduced('');
    setScrapped('');
    setWhy('');
  };
  const run = useMutation({
    mutationFn: (operator: Record<string, unknown>) =>
      api.call<{ operator: { name: string }; state: string }>(
        'POST',
        `/api/v1/floor/workorders/${String(open)}/${String(asked)}`,
        {
          operator,
          ...(asked === 'pause' && reason !== null ? { reason } : {}),
          ...(asked === 'finish'
            ? {
                ...(produced.trim() === '' ? {} : { produced: produced.trim() }),
                ...(scrapped.trim() === '' ? {} : { scrapped: scrapped.trim() }),
                ...(why.trim() === '' ? {} : { scrapReason: why.trim() }),
              }
            : {}),
        },
      ),
    onSuccess: (out) => {
      setSaid(t(`did.${String(asked)}`, { name: out.operator.name, order: item?.name ?? '' }));
      if (out.state === 'done') setOpen(null);
      reset();
      void client.invalidateQueries({ queryKey: ['floor', 'queue'] });
    },
    onSettled: () => {
      setPin('');
      setBadge('');
    },
  });
  // What was done is said for a few seconds.
  useEffect(() => {
    if (said === null) return;
    const timer = window.setTimeout(() => setSaid(null), 5000);
    return () => window.clearTimeout(timer);
  }, [said]);

  const ask = (a: Action) => {
    run.reset();
    setAsked(a);
    window.setTimeout(() => box.current?.focus(), 50);
  };
  const ready = asked !== 'pause' || reason !== null;
  const press = (key: (typeof KEYS)[number]) => {
    if (key === '⌫') setPin((p) => p.slice(0, -1));
    else if (key === '✓') {
      if (person !== null && pin.length >= 4 && ready) run.mutate({ employee: person.id, pin });
    } else if (pin.length < 8) setPin((p) => p + key);
  };
  const time = (iso: string | null) =>
    iso === null
      ? '—'
      : new Date(iso).toLocaleString(i18n.language, {
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
        });

  return (
    <div className="mx-auto grid max-w-5xl gap-4 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        {(centres.data?.length ?? 0) < 2 ? null : (
          <label className="grid gap-1 text-sm">
            {t('workcenter')}
            <select
              className="h-11 rounded-md border bg-background px-3 text-base"
              value={chosen ?? ''}
              onChange={(e) => {
                setCentre(Number(e.target.value));
                setOpen(null);
                try {
                  localStorage.setItem(CENTRE_KEY, e.target.value);
                } catch {
                  // Not kept: chosen again next time.
                }
              }}
            >
              {centres.data?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {said === null ? null : (
        <p role="status" className="rounded-lg bg-success/10 p-4 text-center text-lg font-semibold">
          {said}
        </p>
      )}
      {queue.error === null ? null : <Alert tone="danger">{queue.error.message}</Alert>}
      {centres.isLoading || queue.isLoading ? <Spinner label={t('loading')} /> : null}
      {queue.data !== undefined && queue.data.queue.length === 0 ? (
        <p className="text-muted-foreground">{t('empty', { name: queue.data.workcenter.name })}</p>
      ) : null}
      <ul
        className="grid gap-3 md:grid-cols-2"
        aria-label={t('queueOf', { name: queue.data?.workcenter.name ?? '' })}
      >
        {(queue.data?.queue ?? []).map((w) => (
          <li key={w.id}>
            <button
              type="button"
              aria-pressed={open === w.id}
              onClick={() => setOpen(open === w.id ? null : w.id)}
              className={`grid w-full gap-1 rounded-lg border p-4 text-start ${
                open === w.id ? 'border-primary bg-accent/40' : 'hover:bg-muted'
              } ${w.state === 'progress' ? 'border-s-4 border-s-success' : ''}`}
            >
              <span className="flex items-baseline justify-between gap-3">
                <span className="text-lg font-semibold">{w.name}</span>
                <span className="text-sm">{t(`state.${w.state}`)}</span>
              </span>
              <span>
                {w.order} · {w.product} × {w.quantity}
              </span>
              <span className="text-sm text-muted-foreground">
                {t('planned', { at: time(w.plannedStart), minutes: w.plannedMinutes })}
              </span>
              {w.waits.length === 0 ? null : (
                <span className="text-sm text-warning-foreground">
                  {w.waits.map((x) => t(`waits.${x}`)).join(' · ')}
                </span>
              )}
              {w.operators.length === 0 ? null : (
                <span className="text-sm">
                  {w.operators
                    .map((o) =>
                      o.kind === 'work'
                        ? t('working', { name: o.name })
                        : t('paused', { name: o.name, reason: o.reason ?? '' }),
                    )
                    .join(' · ')}
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
      {item === null ? null : (
        <section
          className="grid gap-2 rounded-lg border p-4"
          aria-label={t('actionsOf', { name: item.name })}
        >
          <h2 className="text-lg font-semibold">{t('actionsOf', { name: item.name })}</h2>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
            <Button className="h-14 text-base" variant="primary" onClick={() => ask('start')}>
              {item.state === 'ready' ? t('start') : t('join')}
            </Button>
            <Button
              className="h-14 text-base"
              variant="secondary"
              disabled={item.state !== 'progress'}
              onClick={() => ask('pause')}
            >
              {t('pause')}
            </Button>
            <Button
              className="h-14 text-base"
              variant="secondary"
              disabled={!item.operators.some((o) => o.kind === 'pause')}
              onClick={() => ask('resume')}
            >
              {t('resume')}
            </Button>
            <Button
              className="h-14 text-base"
              variant="secondary"
              disabled={item.operators.length === 0}
              onClick={() => ask('leave')}
            >
              {t('leave')}
            </Button>
            <Button
              className="h-14 text-base"
              variant="primary"
              disabled={item.state !== 'progress'}
              onClick={() => ask('finish')}
            >
              {t('finish')}
            </Button>
          </div>
        </section>
      )}
      <Dialog
        open={asked !== null}
        onOpenChange={(o) => {
          if (!o) reset();
        }}
        title={asked === null ? '' : t(`ask.${asked}`, { name: item?.name ?? '' })}
      >
        <div className="grid gap-4">
          {asked === 'pause' ? (
            <fieldset className="grid gap-2">
              <legend className="mb-1 text-sm font-medium">{t('why')}</legend>
              <div className="grid grid-cols-2 gap-2">
                {(queue.data?.reasons ?? []).map((r) => (
                  <Button
                    key={r.id}
                    type="button"
                    className="h-12"
                    variant={reason === r.id ? 'primary' : 'secondary'}
                    aria-pressed={reason === r.id}
                    onClick={() => setReason(r.id)}
                  >
                    {r.name}
                  </Button>
                ))}
              </div>
            </fieldset>
          ) : null}
          {asked === 'finish' ? (
            <div className="grid gap-2 md:grid-cols-3">
              <label className="grid gap-1 text-sm" htmlFor="floor-produced">
                {t('produced')}
                <Input
                  id="floor-produced"
                  inputMode="decimal"
                  value={produced}
                  onChange={(e) => setProduced(e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm" htmlFor="floor-scrapped">
                {t('scrapped')}
                <Input
                  id="floor-scrapped"
                  inputMode="decimal"
                  value={scrapped}
                  onChange={(e) => setScrapped(e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-sm" htmlFor="floor-why">
                {t('scrapReason')}
                <Input id="floor-why" value={why} onChange={(e) => setWhy(e.target.value)} />
              </label>
            </div>
          ) : null}
          {run.error === null ? null : <Alert tone="danger">{run.error.message}</Alert>}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (badge.trim() !== '' && ready) run.mutate({ badge: badge.trim() });
            }}
          >
            <Input
              ref={box}
              aria-label={t('badge')}
              placeholder={t('badgeHint')}
              value={badge}
              onChange={(e) => setBadge(e.target.value)}
              className="h-12 text-center text-lg"
            />
          </form>
          <div className="grid gap-4 md:grid-cols-2">
            <nav aria-label={t('people')} className="max-h-64 overflow-y-auto rounded-lg border">
              <ul>
                {(people.data ?? []).map((p) => (
                  <li key={p.id}>
                    <button
                      type="button"
                      aria-pressed={person?.id === p.id}
                      onClick={() => {
                        setPerson(p);
                        setPin('');
                      }}
                      className={`w-full px-3 py-2 text-start hover:bg-muted ${
                        person?.id === p.id ? 'bg-accent text-accent-foreground' : ''
                      }`}
                    >
                      {p.name}
                    </button>
                  </li>
                ))}
              </ul>
            </nav>
            <div className="grid gap-2">
              <p aria-live="polite" className="text-center text-sm text-muted-foreground">
                {person === null ? t('choose') : t('pinFor', { name: person.name })}
              </p>
              <output aria-label={t('pin')} className="h-10 text-center text-2xl tracking-[0.5em]">
                {'•'.repeat(pin.length)}
              </output>
              <div className="grid grid-cols-3 gap-2">
                {KEYS.map((k) => (
                  <Button
                    key={k}
                    type="button"
                    variant={k === '✓' ? 'primary' : 'secondary'}
                    className="h-12 text-xl"
                    aria-label={k === '⌫' ? t('erase') : k === '✓' ? t('enter') : k}
                    disabled={person === null || run.isPending}
                    onClick={() => press(k)}
                  >
                    {k}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
