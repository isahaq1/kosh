/**
 * The register and the device bridge (RFC 0041 item 10, part 3b): the till's printer, drawer and scale reached
 * through `shutro-erp bridge` on the till's own computer. Paired once per browser with the code the bridge shows —
 * the token kept in this browser only —, then receipts print on the roll, the drawer opens for cash and weighed
 * goods are read from the scale. Without a bridge the register prints through the browser and weights are typed.
 */
import { Alert, Button, Dialog, Input, Label } from '@kosh/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactElement, useState } from 'react';
import { useTranslation } from 'react-i18next';

/** Where this browser's bridge listens and the token it gave the register. */
interface BridgeLink {
  readonly url: string;
  readonly token: string;
}

/** The devices the bridge has: their names, or null. */
export interface BridgeDevices {
  readonly printer: string | null;
  readonly drawer: string | null;
  readonly scale: string | null;
}

/** A line of the roll as the server lays it out and the bridge prints it. */
export interface RollLine {
  readonly text: string;
  readonly bold?: boolean;
  readonly center?: boolean;
}

const KEY = 'kosh.counter.bridge';
export const DEFAULT_BRIDGE = 'http://127.0.0.1:8790';

function readLink(): BridgeLink | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw === null) return null;
    const link = JSON.parse(raw) as Partial<BridgeLink>;
    return typeof link.url === 'string' && typeof link.token === 'string'
      ? { url: link.url, token: link.token }
      : null;
  } catch {
    return null;
  }
}

function keepLink(link: BridgeLink | null): void {
  try {
    if (link === null) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, JSON.stringify(link));
  } catch {
    // Storage refused (a private window): paired until the page is left.
  }
}

/** Why the bridge did not do it: not reached, the register not (or no longer) paired, or refused with its reason. */
export class BridgeError extends Error {
  readonly reason: 'unreachable' | 'unpaired' | 'refused';
  constructor(reason: 'unreachable' | 'unpaired' | 'refused', message: string) {
    super(message);
    this.reason = reason;
  }
}

/** A request to the bridge; its refusal said in its own words. */
async function ask<T>(
  url: string,
  path: string,
  init: { method?: 'GET' | 'POST'; token?: string; body?: unknown } = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${url.replace(/\/+$/, '')}${path}`, {
      method: init.method ?? 'GET',
      headers: {
        ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new BridgeError('unreachable', '');
  }
  const json = (await response.json().catch(() => ({}))) as { error?: string } & T;
  if (!response.ok)
    throw new BridgeError(
      response.status === 401 && init.token !== undefined ? 'unpaired' : 'refused',
      json.error ?? '',
    );
  return json;
}

export interface UseBridge {
  /** Whether this browser is paired with a bridge. */
  readonly paired: boolean;
  readonly url: string | null;
  /** The bridge's devices while it answers; null when not paired or not reached. */
  readonly devices: BridgeDevices | null;
  /** Why the bridge does not answer, when paired. */
  readonly problem: BridgeError | null;
  pair(url: string, code: string): Promise<void>;
  unpair(): Promise<void>;
  print(lines: readonly RollLine[], kick: boolean): Promise<void>;
  openDrawer(): Promise<void>;
  /** A stable weight in kilograms; refused with why there is none (the scale still moving). */
  weigh(): Promise<number>;
}

export function useBridge(): UseBridge {
  const queryClient = useQueryClient();
  const [link, setLink] = useState<BridgeLink | null>(readLink);
  const status = useQuery({
    queryKey: ['counter', 'bridge', link?.url ?? null, link?.token ?? null],
    enabled: link !== null,
    retry: false,
    refetchInterval: 30_000,
    queryFn: () => ask<BridgeDevices>(link?.url ?? '', '/status', { token: link?.token ?? '' }),
  });
  const send = <T,>(path: string, body?: unknown): Promise<T> => {
    if (link === null) return Promise.reject(new BridgeError('unpaired', ''));
    return ask<T>(link.url, path, {
      token: link.token,
      ...(body === undefined ? {} : { method: 'POST' as const, body }),
    });
  };
  return {
    paired: link !== null,
    url: link?.url ?? null,
    devices: status.data ?? null,
    problem: status.error instanceof BridgeError ? status.error : null,
    pair: async (url, code) => {
      const clean = url.trim().replace(/\/+$/, '');
      const { token } = await ask<{ token: string }>(clean, '/pair', {
        method: 'POST',
        body: { code: code.trim() },
      });
      const next = { url: clean, token };
      keepLink(next);
      setLink(next);
    },
    unpair: async () => {
      // Forgotten here whatever the bridge says: a bridge not reached keeps a token nobody holds.
      if (link !== null) await send('/unpair', {}).catch(() => undefined);
      keepLink(null);
      setLink(null);
      queryClient.removeQueries({ queryKey: ['counter', 'bridge'] });
    },
    print: async (lines, kick) => {
      await send('/print', { lines, cut: true, kick });
    },
    openDrawer: async () => {
      await send('/drawer', {});
    },
    weigh: async () => {
      const r = await send<{ kg?: string; unstable?: string }>('/weight');
      if (r.kg === undefined) throw new BridgeError('refused', r.unstable ?? '');
      return Number(r.kg);
    },
  };
}

/** The bridge's problem in the register's words. */
export function bridgeProblem(
  t: ReturnType<typeof useTranslation<'pos'>>['t'],
  e: unknown,
): string {
  if (e instanceof BridgeError) {
    if (e.reason === 'unreachable') return t('bridgeUnreachable');
    if (e.reason === 'unpaired') return t('bridgeUnpaired');
    return t('bridgeRefused', { why: e.message });
  }
  return e instanceof Error ? e.message : String(e);
}

/** Pairing with the bridge, the devices it has, and unpairing. */
export function BridgeDialog({
  open,
  onOpenChange,
  bridge,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly bridge: UseBridge;
}): ReactElement {
  const { t } = useTranslation('pos');
  const [url, setUrl] = useState(bridge.url ?? DEFAULT_BRIDGE);
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const device = (label: string, name: string | null) => (
    <li className="flex justify-between gap-2">
      <span>{label}</span>
      <span className="text-muted-foreground">{name ?? t('bridgeNone')}</span>
    </li>
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('bridgeTitle')}>
      {bridge.paired ? (
        <div className="grid gap-3">
          <p className="text-sm">{t('bridgePairedWith', { url: bridge.url ?? '' })}</p>
          {bridge.devices === null ? (
            bridge.problem === null ? null : (
              <Alert tone="warning">{bridgeProblem(t, bridge.problem)}</Alert>
            )
          ) : (
            <ul aria-label={t('bridgeDevices')} className="grid gap-1 text-sm">
              {device(t('bridgePrinter'), bridge.devices.printer)}
              {device(t('bridgeDrawer'), bridge.devices.drawer)}
              {device(t('bridgeScale'), bridge.devices.scale)}
            </ul>
          )}
          <Button
            variant="secondary"
            onClick={() => {
              void bridge.unpair();
              setCode('');
            }}
          >
            {t('bridgeUnpair')}
          </Button>
        </div>
      ) : (
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (busy) return;
            setBusy(true);
            setProblem(null);
            bridge
              .pair(url, code)
              .then(() => setCode(''))
              .catch((err: unknown) => setProblem(bridgeProblem(t, err)))
              .finally(() => setBusy(false));
          }}
        >
          <p className="text-sm text-muted-foreground">{t('bridgeHelp')}</p>
          <div className="grid gap-1">
            <Label htmlFor="bridge-url">{t('bridgeAddress')}</Label>
            <Input id="bridge-url" value={url} onChange={(e) => setUrl(e.target.value)} />
          </div>
          <div className="grid gap-1">
            <Label htmlFor="bridge-code">{t('bridgeCode')}</Label>
            <Input
              id="bridge-code"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
          </div>
          {problem === null ? null : <Alert tone="danger">{problem}</Alert>}
          <Button type="submit" variant="primary" disabled={code.length !== 6 || busy}>
            {t('bridgePair')}
          </Button>
        </form>
      )}
    </Dialog>
  );
}
