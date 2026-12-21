/**
 * Twilio Voice behind the phone adapter (RFC 0042 step 4): its REST API over `fetch`, no SDK — the two requests it
 * needs —, and its webhooks verified by `X-Twilio-Signature`.
 *
 * - **Click-to-call**: a call is created to the person's own phone, from the line's number; when they answer, the
 *   call's TwiML dials the number called, showing the line's number. Twilio reports on our webhook, each leg named
 *   by `?leg=`: `agent` (the person's own phone, when it never answered), `number` (the other side ringing and
 *   answering) and `dial` (how the dialled call ended, with its duration). The call's id is the first leg's `CallSid`.
 * - **Incoming calls**: the line's number in Twilio has its voice webhook set to
 *   `{KOSH_API_URL}/api/v1/voip/webhooks/twilio`. The call is announced, and the reply rings every phone of the line
 *   at once; the first to answer takes it (`number`, with the phone that answered), and `dial` says how it ended —
 *   nobody answering is a missed call.
 * - **Signatures**: the base64 HMAC-SHA1 of the address Twilio was given (`KOSH_API_URL` and the path, with its
 *   query) followed by the form's fields sorted by name, each name then its value, keyed by the auth token. Anything
 *   else is refused.
 *
 * Credentials: `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN` (the ones SMS uses, `@kosh/notify`); `KOSH_API_URL` is
 * the address Twilio reaches the API at. Calls are never recorded.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ProviderEvent, VoipAdapter, WebhookReply, WebhookRequest } from './adapters.js';

export interface TwilioVoiceOptions {
  readonly accountSid: string;
  readonly authToken: string;
  /** The API's public address, as Twilio reaches it (`KOSH_API_URL`). */
  readonly apiUrl: string;
  /** Twilio's API (default `https://api.twilio.com`); tests point it elsewhere. */
  readonly baseUrl?: string;
  /** Seconds the other side rings before it counts as not answered (default 25). */
  readonly ringSeconds?: number;
  readonly fetch?: typeof fetch;
}

export const TWILIO_WEBHOOK_PATH = '/api/v1/voip/webhooks/twilio';

/** XML text and attribute values escaped. */
const xml = (value: string): string =>
  value.replace(/[&<>"']/g, (c) =>
    c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&apos;',
  );

/** A number as Twilio takes it: digits with a leading `+`, nothing else. */
const e164 = (value: string): string => {
  const digits = value.replace(/[^\d+]/g, '');
  if (!/^\+\d{6,15}$/.test(digits)) throw new Error(`Not a number in international form: ${value}`);
  return digits;
};

/** The signature Twilio puts on a webhook: over the address it was given and the form's fields sorted by name. */
export function signTwilioWebhook(
  url: string,
  params: Readonly<Record<string, string>>,
  authToken: string,
): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url);
  return createHmac('sha1', authToken).update(data, 'utf8').digest('base64');
}

const header = (headers: WebhookRequest['headers'], name: string): string | undefined => {
  const value = headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/** What a webhook says, by the leg it reports on (`?leg=`; none: the voice webhook of an incoming call). */
export function twilioEvents(leg: string | null, form: URLSearchParams): ProviderEvent[] {
  const callSid = form.get('CallSid') ?? '';
  const parent = form.get('ParentCallSid') ?? '';
  const status = form.get('CallStatus') ?? '';
  if (leg === null || leg === '' || leg === 'voice') {
    // An incoming call: who calls which line. A call we made has a direction of outbound-api.
    if (callSid === '' || (form.get('Direction') ?? 'inbound') !== 'inbound') return [];
    return [
      {
        kind: 'incoming',
        externalId: callSid,
        from: form.get('From') ?? '',
        to: form.get('To') ?? '',
      },
    ];
  }
  if (leg === 'number') {
    // The dialled side, reported against the first leg.
    if (parent === '') return [];
    if (status === 'ringing') return [{ kind: 'ringing', externalId: parent }];
    if (status === 'in-progress' || status === 'answered')
      return [{ kind: 'answered', externalId: parent, answeredBy: form.get('To') ?? '' }];
    return [];
  }
  if (leg === 'dial') {
    if (callSid === '') return [];
    const dial = form.get('DialCallStatus') ?? '';
    if (dial === 'completed' || dial === 'answered')
      return [
        {
          kind: 'ended',
          externalId: callSid,
          duration: Number(form.get('DialCallDuration') ?? '0') || 0,
        },
      ];
    if (dial === 'busy' || dial === 'no-answer' || dial === 'canceled')
      return [{ kind: 'missed', externalId: callSid }];
    if (dial === 'failed')
      return [{ kind: 'failed', externalId: callSid, error: 'The call could not be connected.' }];
    return [];
  }
  if (leg === 'agent') {
    // The person's own phone: only its never answering matters (the dial reports the rest).
    if (status === 'busy' || status === 'no-answer' || status === 'canceled')
      return [{ kind: 'failed', externalId: callSid, error: 'Your phone did not answer.' }];
    if (status === 'failed')
      return [{ kind: 'failed', externalId: callSid, error: 'Your phone could not be reached.' }];
    return [];
  }
  return [];
}

export function twilioVoice(options: TwilioVoiceOptions): VoipAdapter {
  const http = options.fetch ?? fetch;
  const api = (options.baseUrl ?? 'https://api.twilio.com').replace(/\/$/, '');
  const base = options.apiUrl.replace(/\/$/, '');
  const hook = (leg: string): string => `${base}${TWILIO_WEBHOOK_PATH}?leg=${leg}`;
  const ring = String(options.ringSeconds ?? 25);
  const auth = `Basic ${Buffer.from(`${options.accountSid}:${options.authToken}`).toString('base64')}`;
  const calls = `${api}/2010-04-01/Accounts/${encodeURIComponent(options.accountSid)}/Calls`;

  const post = async (
    url: string,
    form: Record<string, string>,
  ): Promise<Record<string, unknown>> => {
    const res = await http(url, {
      method: 'POST',
      headers: {
        authorization: auth,
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams(form).toString(),
    });
    const text = await res.text();
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      // Not JSON: said below by the status.
    }
    if (!res.ok)
      throw new Error(
        typeof body['message'] === 'string'
          ? `Twilio: ${body['message']}`
          : `Twilio answered ${res.status}.`,
      );
    return body;
  };

  /** The dial of a call: the other side's number, its ringing and answer reported, its end in the action. */
  const dialTwiml = (callerId: string, numbers: readonly string[]): string =>
    `<Response><Dial callerId="${xml(callerId)}" timeout="${ring}" action="${xml(hook('dial'))}">${numbers
      .map(
        (n) =>
          `<Number statusCallbackEvent="ringing answered" statusCallback="${xml(hook('number'))}">${xml(n)}</Number>`,
      )
      .join('')}</Dial></Response>`;

  return {
    provider: 'twilio',
    configured: () => options.accountSid !== '' && options.authToken !== '' && base !== '',
    async dial(input) {
      const line = e164(input.line);
      const created = await post(`${calls}.json`, {
        To: e164(input.agent),
        From: line,
        Twiml: dialTwiml(line, [e164(input.to)]),
        StatusCallback: hook('agent'),
        StatusCallbackEvent: 'completed',
        Timeout: ring,
      });
      const sid = created['sid'];
      if (typeof sid !== 'string' || sid === '') throw new Error('Twilio gave no call id.');
      return { externalId: sid };
    },
    async hangup(externalId) {
      await post(`${calls}/${encodeURIComponent(externalId)}.json`, { Status: 'completed' });
    },
    verify(request) {
      const given = header(request.headers, 'x-twilio-signature');
      if (given === undefined || given === '') return null;
      const form = new URLSearchParams(request.body);
      const params: Record<string, string> = {};
      for (const [key, value] of form) params[key] = value;
      const expected = Buffer.from(
        signTwilioWebhook(`${base}${request.url}`, params, options.authToken),
      );
      const signature = Buffer.from(given);
      if (signature.length !== expected.length || !timingSafeEqual(signature, expected))
        return null;
      const leg = new URL(request.url, 'http://x').searchParams.get('leg');
      return twilioEvents(leg, form);
    },
    reply(ring): WebhookReply {
      // Twilio reads TwiML back from every voice webhook: an incoming call rings the line's phones, anything
      // else has nothing more to do.
      if (ring === null) return { contentType: 'text/xml', body: '<Response/>' };
      const phones = ring.phones.flatMap((p) => {
        try {
          return [e164(p)];
        } catch {
          return [];
        }
      });
      if (phones.length === 0)
        return { contentType: 'text/xml', body: '<Response><Hangup/></Response>' };
      return { contentType: 'text/xml', body: dialTwiml(ring.callerId, phones) };
    },
  };
}

/** Twilio from the environment, read when asked: unconfigured until its variables are there. */
export function twilioFromEnv(): VoipAdapter {
  const current = (): VoipAdapter =>
    twilioVoice({
      accountSid: process.env['TWILIO_ACCOUNT_SID'] ?? '',
      authToken: process.env['TWILIO_AUTH_TOKEN'] ?? '',
      apiUrl: process.env['KOSH_API_URL'] ?? '',
    });
  return {
    provider: 'twilio',
    configured: () => current().configured(),
    dial: (input) => current().dial(input),
    hangup: (id) => current().hangup(id),
    verify: (request) => current().verify(request),
    reply: (ring) => current().reply?.(ring) ?? { contentType: 'text/xml', body: '<Response/>' },
  };
}
