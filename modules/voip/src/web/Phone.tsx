/**
 * Phone in the browser (RFC 0042 §3):
 *
 * - **Call** beside every phone number shown (a phone action of the UI kit), for people who have a phone on a line:
 *   it asks what the call is about, then the server makes it — the person's own phone rings first —, and the dialog
 *   follows the call to its end, with Hang up;
 * - **the incoming card**, a header item on every page: a call ringing on one of the person's lines, with the
 *   caller's contact and what they have open (orders, unpaid invoices, tickets), and the way to their contact.
 *
 * The server decides everything; the browser follows calls through the realtime gateway (`model:voip.call`), with a
 * check every few seconds in case a change was missed.
 */
import {
  Button,
  Dialog,
  type HeaderItemProps,
  Input,
  Label,
  type PhoneActionProps,
  useKosh,
} from '@kosh/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Phone, PhoneIncoming, PhoneOff } from 'lucide-react';
import { type ReactElement, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { CallItem, IncomingCall } from '../calls.js';

const LIVE = new Set(['dialing', 'ringing', 'answered']);

interface Me {
  readonly enabled: boolean;
}

/** Refetches the queries under `key` whenever a call changes. */
function useCallChanges(key: readonly unknown[]): void {
  const { realtime } = useKosh();
  const queryClient = useQueryClient();
  const serialized = JSON.stringify(key);
  useEffect(
    () =>
      realtime?.subscribe('model:voip.call', () => {
        void queryClient.invalidateQueries({ queryKey: JSON.parse(serialized) as unknown[] });
      }),
    [realtime, queryClient, serialized],
  );
}

const useMe = (api: PhoneActionProps['api']) =>
  useQuery({
    queryKey: ['voip', 'me'],
    queryFn: () => api.call<Me>('GET', '/api/v1/voip/me'),
    staleTime: 60_000,
    retry: false,
  });

/** Call, beside a phone number: for people with a phone on a line. */
export function CallButton({
  api,
  number,
  model,
  id,
  label,
}: PhoneActionProps): ReactElement | null {
  const { t } = useTranslation('voip');
  const me = useMe(api);
  const [open, setOpen] = useState(false);
  if (me.data?.enabled !== true) return null;
  return (
    <>
      <Button
        size="icon"
        variant="ghost"
        className="size-7"
        aria-label={`${t('callNumber', { number })} (${label})`}
        title={t('callNumber', { number })}
        data-kosh-voip-call
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
      >
        <Phone className="size-3.5" aria-hidden />
      </Button>
      {open ? (
        <CallDialog
          api={api}
          number={number}
          {...(model === undefined || id === undefined ? {} : { model, id })}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

function CallDialog({
  api,
  number,
  model,
  id,
  onClose,
}: {
  readonly api: PhoneActionProps['api'];
  readonly number: string;
  readonly model?: string;
  readonly id?: number;
  readonly onClose: () => void;
}): ReactElement {
  const { t } = useTranslation('voip');
  const field = useId();
  const [reason, setReason] = useState('');
  const start = useMutation({
    mutationFn: () =>
      api.call<CallItem>('POST', '/api/v1/voip/calls', {
        number,
        ...(model === undefined ? {} : { model, id }),
        ...(reason.trim() === '' ? {} : { reason: reason.trim() }),
      }),
  });
  const callId = start.data?.id;
  const key = ['voip', 'call', callId];
  useCallChanges(key);
  const followed = useQuery({
    queryKey: key,
    queryFn: () => api.call<CallItem>('GET', `/api/v1/voip/calls/${callId}`),
    enabled: callId !== undefined,
    refetchInterval: (query) => (LIVE.has(query.state.data?.state ?? 'dialing') ? 3_000 : false),
  });
  const hangUp = useMutation({
    mutationFn: () => api.call('POST', `/api/v1/voip/calls/${callId}/hangup`),
  });
  const call = followed.data ?? start.data;
  const live = call !== undefined && LIVE.has(call.state);
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t('callNumber', { number })}
      footer={
        call === undefined ? (
          <>
            <Button variant="secondary" onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button
              variant="primary"
              busy={start.isPending}
              onClick={() => start.mutate()}
              data-kosh-voip-start
            >
              <Phone aria-hidden /> {t('start')}
            </Button>
          </>
        ) : live ? (
          <Button variant="danger" busy={hangUp.isPending} onClick={() => hangUp.mutate()}>
            <PhoneOff aria-hidden /> {t('hangUp')}
          </Button>
        ) : (
          <Button variant="secondary" onClick={onClose}>
            {t('close')}
          </Button>
        )
      }
    >
      {call === undefined ? (
        <div className="grid gap-1">
          <Label htmlFor={field}>{t('reason')}</Label>
          <Input
            id={field}
            value={reason}
            maxLength={200}
            onChange={(e) => setReason(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') start.mutate();
            }}
          />
          {start.error === null ? null : (
            <p role="alert" className="text-sm text-danger">
              {start.error.message}
            </p>
          )}
        </div>
      ) : (
        <p role="status" aria-live="polite" data-kosh-voip-state={call.state} className="text-sm">
          {t(`state_${call.state}`, { number: call.number, error: call.error ?? '' })}
        </p>
      )}
    </Dialog>
  );
}

/** Every page: a call ringing on one of the person's lines, with the caller's card. */
export function IncomingCard({ api }: HeaderItemProps): ReactElement | null {
  const { t } = useTranslation('voip');
  const navigate = useNavigate();
  const me = useMe(api);
  const key = ['voip', 'incoming'];
  useCallChanges(key);
  const incoming = useQuery({
    queryKey: key,
    queryFn: () => api.call<{ calls: IncomingCall[] }>('GET', '/api/v1/voip/incoming'),
    enabled: me.data?.enabled === true,
    retry: false,
    refetchInterval: (query) => ((query.state.data?.calls.length ?? 0) > 0 ? 5_000 : 15_000),
  });
  const routes = useQuery({
    queryKey: ['routes'],
    queryFn: () => api.routes(),
    enabled: (incoming.data?.calls.length ?? 0) > 0,
  });
  const ring = incoming.data?.calls[0];
  if (ring === undefined) return null;
  const contact = ring.contact;
  const route = routes.data?.['res.partner'];
  return (
    <div
      role="alertdialog"
      aria-labelledby="kosh-voip-incoming"
      data-kosh-voip-incoming={ring.call.id}
      className="fixed end-4 bottom-4 z-50 grid w-80 gap-2 rounded-lg border bg-popover p-4 text-popover-foreground shadow-lg motion-safe:animate-in motion-safe:slide-in-from-bottom-4"
    >
      <p id="kosh-voip-incoming" className="flex items-center gap-2 font-medium">
        <PhoneIncoming className="size-5 text-primary motion-safe:animate-pulse" aria-hidden />
        {t('incoming', { line: ring.line })}
      </p>
      <p className="text-lg font-semibold">{contact?.name ?? ring.call.number}</p>
      <p className="text-sm text-muted-foreground">
        {contact === null ? t('unknownCaller') : ring.call.number}
      </p>
      {contact === null ? null : contact.facts.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('noFacts')}</p>
      ) : (
        <ul className="grid gap-0.5 text-sm" aria-label={contact.name}>
          {contact.facts.map((f) => (
            <li key={f.key} className="flex justify-between gap-2">
              <span>{f.label}</span>
              <span className="tabular-nums font-medium">{f.count}</span>
            </li>
          ))}
        </ul>
      )}
      {contact === null || route?.app === undefined ? null : (
        <Button
          variant="secondary"
          size="sm"
          onClick={() =>
            void navigate({
              to: '/$app/a/$action/$id',
              params: { app: route.app, action: route.action, id: String(contact.id) },
            })
          }
        >
          {t('openContact')}
        </Button>
      )}
    </div>
  );
}
