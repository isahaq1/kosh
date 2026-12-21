/**
 * Calls (RFC 0042 §2) in the browser:
 *
 * - the **call bar** of a conversation, and of a record's chatter: Call and Video, or Join when a call is under way
 *   there;
 * - the **call host**, a header item on every page: the card of a call ringing for the person (Join / Decline),
 *   and the call window of the call they are in — full, or small in a corner while they work elsewhere;
 * - the **note** a call leaves in its conversation, in the reader's language.
 *
 * Media go through LiveKit (`livekit-client`), loaded only when a call opens. The server decides who joins: the
 * window only ever holds the token the API gave for this call's room. Ringing follows the realtime gateway: any
 * change of a call makes the browser ask the API what rings for it.
 */
import {
  Button,
  type HeaderItemProps,
  type KoshApi,
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuSeparator,
  MenuTrigger,
  useKosh,
} from '@kosh/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { Track as LiveTrack, Participant, Room } from 'livekit-client';
import {
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  MonitorUp,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  Settings2,
  Video,
  VideoOff,
} from 'lucide-react';
import {
  type ReactElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { CallItem, CallJoin, RingingCall } from '../calls.js';
import type { ChannelItem } from '../chat.js';

const CALL_MODEL = 'mail.call';

interface Media {
  readonly Track: typeof import('livekit-client').Track;
}

/**
 * The one call this tab is in: the API's answer, the conversation's title, and the LiveKit room. Kept outside
 * React, so moving between pages (whose headers mount their own items) never drops the call.
 */
interface Current {
  readonly join: CallJoin;
  readonly title: string;
  readonly room: Room | null;
  readonly media: Media | null;
  readonly error: string | null;
  readonly devices: { readonly audio: MediaDeviceInfo[]; readonly video: MediaDeviceInfo[] };
  /** Bumped by every event of the room: a new object, so the window renders again. */
  readonly version: number;
}
let current: Current | null = null;
const listeners = new Set<() => void>();
const publish = (next: Current | null): void => {
  current = next;
  for (const listener of listeners) listener();
};
/** Changes the current call, if it is still the one `id` names. */
const patch = (id: number, values: Partial<Current>): void => {
  if (current?.join.call.id === id)
    publish({ ...current, ...values, version: current.version + 1 });
};
const useCurrent = (): Current | null =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => current,
  );

/** Joins the call the API answered with: connects to its room, the microphone on, the camera for a video call. */
function enter(join: CallJoin, title: string): void {
  const id = join.call.id;
  void current?.room?.disconnect();
  publish({
    join,
    title,
    room: null,
    media: null,
    error: null,
    devices: { audio: [], video: [] },
    version: 0,
  });
  void (async () => {
    try {
      const lk = await import('livekit-client');
      const room = new lk.Room({ adaptiveStream: true, dynacast: true });
      const bump = () => patch(id, {});
      for (const event of [
        lk.RoomEvent.ParticipantConnected,
        lk.RoomEvent.ParticipantDisconnected,
        lk.RoomEvent.TrackSubscribed,
        lk.RoomEvent.TrackUnsubscribed,
        lk.RoomEvent.TrackMuted,
        lk.RoomEvent.TrackUnmuted,
        lk.RoomEvent.LocalTrackPublished,
        lk.RoomEvent.LocalTrackUnpublished,
        lk.RoomEvent.ActiveSpeakersChanged,
        lk.RoomEvent.Reconnected,
      ])
        room.on(event, bump);
      await room.connect(join.url, join.token);
      if (current?.join.call.id !== id) {
        await room.disconnect();
        return;
      }
      patch(id, { room, media: { Track: lk.Track } });
      await room.localParticipant.setMicrophoneEnabled(true).catch(() => undefined);
      if (join.call.video)
        await room.localParticipant.setCameraEnabled(true).catch(() => undefined);
      const [audio, video] = await Promise.all([
        lk.Room.getLocalDevices('audioinput').catch(() => []),
        lk.Room.getLocalDevices('videoinput').catch(() => []),
      ]);
      patch(id, { devices: { audio, video } });
    } catch (e) {
      patch(id, { error: e instanceof Error ? e.message : String(e) });
    }
  })();
}

/** Leaves the current call: out of the room, then told to the server (the last one out ends it). */
async function hangUp(api: KoshApi): Promise<void> {
  const was = current;
  if (was === null) return;
  publish(null);
  await was.room?.disconnect();
  await api.call('POST', `/api/v1/calls/${was.join.call.id}/leave`).catch(() => undefined);
}

/** Whether calls are set up on this installation (LiveKit configured). */
function useCallsEnabled(api: KoshApi): boolean {
  const config = useQuery({
    queryKey: ['calls', 'config'],
    queryFn: () => api.call<{ enabled: boolean }>('GET', '/api/v1/calls/config'),
    staleTime: 5 * 60_000,
    retry: false,
  });
  return config.data?.enabled === true;
}

/** Refetches the queries under `key` whenever a call changes. */
function useCallChanges(key: readonly unknown[]): void {
  const { realtime } = useKosh();
  const queryClient = useQueryClient();
  const serialized = JSON.stringify(key);
  useEffect(
    () =>
      realtime?.subscribe(`model:${CALL_MODEL}`, () => {
        void queryClient.invalidateQueries({ queryKey: JSON.parse(serialized) as unknown[] });
      }),
    [realtime, queryClient, serialized],
  );
}

const conversationTitle = (channel: ChannelItem): string =>
  channel.kind === 'channel' ? `#${channel.name}` : channel.name;

/** What a ringing call is about: its conversation, or the record it is on. */
const ringTitle = (ring: RingingCall): string =>
  ring.channel !== null ? conversationTitle(ring.channel) : (ring.record?.name ?? '');

/** Call and Video in a conversation's header, or Join when a call is under way there. */
export function CallBar({
  api,
  channel,
}: {
  readonly api: KoshApi;
  readonly channel: ChannelItem;
}): ReactElement | null {
  return (
    <CallButtons
      api={api}
      url={`/api/v1/chat/channels/${channel.id}/call`}
      title={conversationTitle(channel)}
      queryKey={['calls', 'channel', channel.id]}
      shown={channel.member}
    />
  );
}

/**
 * Call and Video on a record's chatter (RFC 0042 step 2): its followers who read it are rung, and whoever reads it
 * may join; the call's note stays in the chatter.
 */
export function RecordCallBar({
  api,
  model,
  id,
  title,
}: {
  readonly api: KoshApi;
  readonly model: string;
  readonly id: number;
  readonly title: string;
}): ReactElement | null {
  return (
    <CallButtons
      api={api}
      url={`/api/v1/calls/records/${encodeURIComponent(model)}/${id}`}
      title={title}
      queryKey={['calls', 'record', model, id]}
      shown
    />
  );
}

function CallButtons({
  api,
  url,
  title,
  queryKey,
  shown,
}: {
  readonly api: KoshApi;
  /** GET: the call there; POST: start or join it. */
  readonly url: string;
  readonly title: string;
  readonly queryKey: readonly unknown[];
  readonly shown: boolean;
}): ReactElement | null {
  const { t } = useTranslation('messaging');
  const enabled = useCallsEnabled(api);
  const inCall = useCurrent();
  const queryClient = useQueryClient();
  useCallChanges(queryKey);
  const there = useQuery({
    queryKey,
    queryFn: () => api.call<{ call: CallItem | null }>('GET', url),
    enabled: enabled && shown,
    retry: false,
  });
  const start = useMutation({
    mutationFn: (video: boolean) => api.call<CallJoin>('POST', url, { video }),
    onSuccess: (join) => {
      enter(join, title);
      void queryClient.invalidateQueries({ queryKey });
    },
  });
  if (!enabled || !shown || there.isError) return null;
  const call = there.data?.call ?? null;
  const busy = inCall !== null;
  if (call !== null && inCall?.join.call.id !== call.id)
    return (
      <Button
        size="sm"
        variant="secondary"
        data-kosh-call-join
        disabled={busy}
        busy={start.isPending}
        onClick={() => start.mutate(call.video)}
      >
        <Phone aria-hidden /> {t('call.join')}
      </Button>
    );
  return (
    <>
      <Button
        size="icon"
        variant="ghost"
        data-kosh-call-start="voice"
        aria-label={t('call.voice')}
        title={t('call.voice')}
        disabled={busy}
        onClick={() => start.mutate(false)}
      >
        <Phone aria-hidden />
      </Button>
      <Button
        size="icon"
        variant="ghost"
        data-kosh-call-start="video"
        aria-label={t('call.video')}
        title={t('call.video')}
        disabled={busy}
        onClick={() => start.mutate(true)}
      >
        <Video aria-hidden />
      </Button>
    </>
  );
}

/** The note a call left in its conversation: who took part and how long, or that it was missed. */
export function CallNote({ call }: { readonly call: CallItem }): ReactElement {
  const { t } = useTranslation('messaging');
  const people = call.people
    .filter((p) => p.joinedAt !== null)
    .map((p) => p.user.name)
    .join(', ');
  const missed = call.state === 'missed';
  return (
    <p
      className="inline-flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-1.5 text-sm"
      data-kosh-call-note={call.state}
    >
      {missed ? (
        <PhoneMissed className="size-4 text-danger" aria-hidden />
      ) : (
        <Phone className="size-4 text-muted-foreground" aria-hidden />
      )}
      {missed
        ? t(call.video ? 'call.missedVideo' : 'call.missed')
        : t(call.video ? 'call.endedVideo' : 'call.ended', { count: call.minutes, people })}
    </p>
  );
}

/** Every page: the card of a call ringing for the person, and the window of the call they are in. */
export function CallHost({ api }: HeaderItemProps): ReactElement | null {
  const enabled = useCallsEnabled(api);
  const inCall = useCurrent();
  if (!enabled) return null;
  return (
    <>
      <Ringing api={api} busy={inCall !== null} />
      {inCall === null ? null : <CallWindow api={api} current={inCall} />}
    </>
  );
}

function Ringing({
  api,
  busy,
}: {
  readonly api: KoshApi;
  readonly busy: boolean;
}): ReactElement | null {
  const { t } = useTranslation('messaging');
  const queryClient = useQueryClient();
  const key = ['calls', 'ringing'];
  useCallChanges(key);
  const ringing = useQuery({
    queryKey: key,
    queryFn: () => api.call<{ calls: RingingCall[] }>('GET', '/api/v1/calls/ringing'),
    retry: false,
    // Changes come live through the gateway; a check now and then catches one missed while the page was
    // (re)connecting, and drops a call that rang out.
    refetchInterval: (query) => ((query.state.data?.calls.length ?? 0) > 0 ? 10_000 : 20_000),
  });
  const answer = useMutation({
    mutationFn: (ring: RingingCall) =>
      api
        .call<CallJoin>('POST', `/api/v1/calls/${ring.call.id}/join`)
        .then((join) => ({ join, title: ringTitle(ring) })),
    onSuccess: (next) => {
      enter(next.join, next.title);
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
  const decline = useMutation({
    mutationFn: (ring: RingingCall) => api.call('POST', `/api/v1/calls/${ring.call.id}/decline`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: key }),
  });
  const ring = ringing.data?.calls[0];
  if (ring === undefined) return null;
  const who = ring.call.startedBy?.name ?? ringTitle(ring);
  return (
    <div
      role="alertdialog"
      aria-labelledby="kosh-call-ringing"
      data-kosh-call-ringing={ring.call.id}
      className="fixed end-4 bottom-4 z-50 grid w-80 gap-3 rounded-lg border bg-popover p-4 text-popover-foreground shadow-lg motion-safe:animate-in motion-safe:slide-in-from-bottom-4"
    >
      <p id="kosh-call-ringing" className="flex items-center gap-2 font-medium">
        <PhoneIncoming className="size-5 text-primary motion-safe:animate-pulse" aria-hidden />
        {t(ring.call.video ? 'call.incomingVideo' : 'call.incoming', { name: who })}
      </p>
      {ring.channel?.kind === 'direct' ? null : (
        <p className="text-sm text-muted-foreground" data-kosh-call-about>
          {ringTitle(ring)}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button
          variant="secondary"
          busy={decline.isPending}
          onClick={() => decline.mutate(ring)}
          data-kosh-call-decline
        >
          <PhoneOff aria-hidden /> {t('call.decline')}
        </Button>
        <Button
          variant="primary"
          disabled={busy}
          busy={answer.isPending}
          onClick={() => answer.mutate(ring)}
          data-kosh-call-answer
        >
          <Phone aria-hidden /> {t('call.answer')}
        </Button>
      </div>
      {answer.error === null ? null : (
        <p role="alert" className="text-sm text-danger">
          {answer.error.message}
        </p>
      )}
    </div>
  );
}

/** A participant's camera (or screen) on a tile, attached while shown. */
function VideoTrack({ track }: { readonly track: LiveTrack }): ReactElement {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  return <video ref={ref} className="size-full object-cover" muted playsInline autoPlay />;
}

/** A remote participant's microphone, played while they are in the call. */
function AudioTrack({ track }: { readonly track: LiveTrack }): ReactElement {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    track.attach(el);
    return () => {
      track.detach(el);
    };
  }, [track]);
  // biome-ignore lint/a11y/useMediaCaption: a live call's voice has no captions
  return <audio ref={ref} autoPlay />;
}

function Tile({
  participant,
  media,
  local,
}: {
  readonly participant: Participant;
  readonly media: Media;
  readonly local: boolean;
}): ReactElement {
  const { t } = useTranslation('messaging');
  const { Track } = media;
  const screen = participant.getTrackPublication(Track.Source.ScreenShare)?.track;
  const camera = participant.getTrackPublication(Track.Source.Camera);
  const video = screen ?? (camera?.isMuted === false ? camera.track : undefined);
  const name = participant.name || participant.identity;
  return (
    <figure
      className={`relative flex aspect-video items-center justify-center overflow-hidden rounded-md bg-muted ${participant.isSpeaking ? 'ring-2 ring-primary' : ''}`}
      data-kosh-call-tile={participant.identity}
    >
      {video === undefined ? (
        <span
          aria-hidden
          className="flex size-14 items-center justify-center rounded-full bg-primary/15 text-xl font-semibold text-primary"
        >
          {name.slice(0, 1).toUpperCase()}
        </span>
      ) : (
        <VideoTrack track={video} />
      )}
      <figcaption className="absolute start-2 bottom-2 inline-flex items-center gap-1 rounded bg-background/80 px-2 py-0.5 text-xs">
        {participant.isMicrophoneEnabled ? null : (
          <MicOff className="size-3" aria-label={t('call.muted')} />
        )}
        {local ? t('call.you', { name }) : name}
      </figcaption>
    </figure>
  );
}

/** The call window: the people as tiles, mute, camera, screen, devices, leave; small in a corner on request. */
function CallWindow({
  api,
  current: me,
}: {
  readonly api: KoshApi;
  readonly current: Current;
}): ReactElement {
  const { t } = useTranslation('messaging');
  const queryClient = useQueryClient();
  const [small, setSmall] = useState(false);
  const { join, room, media, error, devices } = me;

  const leave = useCallback(async () => {
    await hangUp(api);
    void queryClient.invalidateQueries({ queryKey: ['calls'] });
  }, [api, queryClient]);

  // The call ended without us (declined by everyone, or ended by time): the window closes.
  const key = ['calls', 'one', join.call.id];
  useCallChanges(key);
  const followed = useQuery({
    queryKey: key,
    queryFn: () => api.call<CallItem>('GET', `/api/v1/calls/${join.call.id}`),
  });
  const over = followed.data?.state === 'ended' || followed.data?.state === 'missed';
  useEffect(() => {
    if (over) void leave();
  }, [over, leave]);

  const local = room?.localParticipant;
  const toggle = useCallback(
    async (what: 'microphone' | 'camera' | 'screen') => {
      if (local === undefined) return;
      try {
        if (what === 'microphone') await local.setMicrophoneEnabled(!local.isMicrophoneEnabled);
        else if (what === 'camera') await local.setCameraEnabled(!local.isCameraEnabled);
        else await local.setScreenShareEnabled(!local.isScreenShareEnabled);
      } catch (e) {
        patch(join.call.id, { error: e instanceof Error ? e.message : String(e) });
      }
      patch(join.call.id, {});
    },
    [local, join.call.id],
  );

  // Ctrl+D mutes, Ctrl+E turns the camera, as in other meeting tools.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      const key = event.key.toLowerCase();
      if (key === 'd' || key === 'e') {
        event.preventDefault();
        void toggle(key === 'd' ? 'microphone' : 'camera');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);

  const people: Participant[] =
    room === null ? [] : [room.localParticipant, ...room.remoteParticipants.values()];
  const controls = (
    <div className="flex flex-wrap items-center justify-center gap-2">
      <Button
        size="icon"
        variant={local?.isMicrophoneEnabled === false ? 'danger' : 'secondary'}
        aria-label={local?.isMicrophoneEnabled === false ? t('call.unmute') : t('call.mute')}
        aria-pressed={local?.isMicrophoneEnabled === false}
        aria-keyshortcuts="Control+D"
        title={`${t('call.mute')} (Ctrl+D)`}
        disabled={local === undefined}
        onClick={() => void toggle('microphone')}
        data-kosh-call-mute
      >
        {local?.isMicrophoneEnabled === false ? <MicOff aria-hidden /> : <Mic aria-hidden />}
      </Button>
      <Button
        size="icon"
        variant="secondary"
        aria-label={local?.isCameraEnabled ? t('call.cameraOff') : t('call.cameraOn')}
        aria-pressed={local?.isCameraEnabled === true}
        aria-keyshortcuts="Control+E"
        title={`${t('call.cameraOn')} (Ctrl+E)`}
        disabled={local === undefined}
        onClick={() => void toggle('camera')}
      >
        {local?.isCameraEnabled ? <Video aria-hidden /> : <VideoOff aria-hidden />}
      </Button>
      {small ? null : (
        <Button
          size="icon"
          variant="secondary"
          aria-label={local?.isScreenShareEnabled ? t('call.stopShare') : t('call.share')}
          aria-pressed={local?.isScreenShareEnabled === true}
          disabled={local === undefined}
          onClick={() => void toggle('screen')}
        >
          <MonitorUp aria-hidden />
        </Button>
      )}
      {small || room === null ? null : (
        <Menu>
          <MenuTrigger asChild>
            <Button size="icon" variant="secondary" aria-label={t('call.devices')}>
              <Settings2 aria-hidden />
            </Button>
          </MenuTrigger>
          <MenuContent align="center">
            <MenuLabel>{t('call.microphone')}</MenuLabel>
            {devices.audio.map((d) => (
              <MenuItem
                key={d.deviceId}
                onSelect={() => void room.switchActiveDevice('audioinput', d.deviceId)}
              >
                {d.label || t('call.device')}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuLabel>{t('call.camera')}</MenuLabel>
            {devices.video.map((d) => (
              <MenuItem
                key={d.deviceId}
                onSelect={() => void room.switchActiveDevice('videoinput', d.deviceId)}
              >
                {d.label || t('call.device')}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      )}
      <Button
        size="icon"
        variant="ghost"
        aria-label={small ? t('call.expand') : t('call.shrink')}
        onClick={() => setSmall(!small)}
      >
        {small ? <Maximize2 aria-hidden /> : <Minimize2 aria-hidden />}
      </Button>
      <Button variant="danger" onClick={() => void leave()} data-kosh-call-leave>
        <PhoneOff aria-hidden /> {t('call.leave')}
      </Button>
    </div>
  );
  return (
    <section
      aria-label={t('call.window', { title: me.title })}
      data-kosh-call-window={join.call.id}
      className={
        small
          ? 'fixed end-4 bottom-4 z-50 grid w-72 gap-2 rounded-lg border bg-popover p-2 text-popover-foreground shadow-lg'
          : 'fixed inset-0 z-50 grid grid-rows-[auto_1fr_auto] gap-3 bg-background/95 p-4 backdrop-blur md:inset-8 md:rounded-xl md:border md:shadow-2xl'
      }
    >
      <header className="flex items-center gap-2">
        <Phone className="size-4 text-primary" aria-hidden />
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{me.title}</h2>
        <span className="text-xs text-muted-foreground" aria-live="polite">
          {room === null && error === null
            ? t('call.connecting')
            : t('call.peopleCount', { count: people.length })}
        </span>
      </header>
      {error === null ? null : (
        <p role="alert" className="text-sm text-danger">
          {t('call.failed', { error })}
        </p>
      )}
      {media === null ? (
        <div className="min-h-24" />
      ) : (
        <div
          className={
            small
              ? 'grid grid-cols-2 gap-2'
              : 'grid min-h-0 auto-rows-fr gap-3 overflow-auto [grid-template-columns:repeat(auto-fit,minmax(16rem,1fr))]'
          }
        >
          {(small ? people.slice(0, 2) : people).map((p) => (
            <Tile
              key={p.identity}
              participant={p}
              media={media}
              local={p === room?.localParticipant}
            />
          ))}
        </div>
      )}
      {/* Everyone's voice, whether their tile is shown or not. */}
      <div hidden>
        {media === null
          ? null
          : people
              .filter((p) => p !== room?.localParticipant)
              .map((p) => {
                const track = p.getTrackPublication(media.Track.Source.Microphone)?.track;
                return track === undefined ? null : <AudioTrack key={p.identity} track={track} />;
              })}
      </div>
      {controls}
    </section>
  );
}
