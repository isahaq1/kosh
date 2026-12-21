/**
 * Phone providers behind one adapter (RFC 0042 §3). An adapter places a click-to-call — it rings the person's own
 * phone first, then the number —, hangs a call up, and reads what its webhooks say happened. Credentials come from
 * the environment only. Calls are never recorded (decided 2026-12-21): no adapter is asked to.
 *
 * The **test line** is built in: it calls nobody real. What happens to its calls is played by a Phone manager (or a
 * test) through `POST /api/v1/voip/test-line/events`, which goes through the very same handling as a provider's
 * webhook. Twilio is an adapter of its own (`twilio.ts`, step 4).
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

/** What a provider says happened to a call. */
export type ProviderEventKind = 'incoming' | 'ringing' | 'answered' | 'ended' | 'missed' | 'failed';

export interface ProviderEvent {
  readonly kind: ProviderEventKind;
  /** The provider's id of the call. */
  readonly externalId: string;
  /** For an incoming call: the caller's number and the line's number called. */
  readonly from?: string;
  readonly to?: string;
  /** For an answer: the phone that took it (a phone user's), when the provider knows. */
  readonly answeredBy?: string;
  /** For an end: the seconds talked, as the provider counted them. */
  readonly duration?: number;
  readonly error?: string;
}

export interface DialInput {
  /** The line's number (shown to the one called). */
  readonly line: string;
  /** The person's own phone, rung first. */
  readonly agent: string;
  /** The number called. */
  readonly to: string;
  /** Our reference of the call, for the provider to send back. */
  readonly reference: string;
}

/** A webhook as it came: its headers and raw body. */
export interface WebhookRequest {
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  readonly body: string;
  readonly url: string;
}

/** An incoming call to ring: the caller's number and the line's phones, all at once. */
export interface Ring {
  readonly callerId: string;
  readonly phones: readonly string[];
}

/** What a webhook is answered with, for providers that read instructions back (Twilio's TwiML). */
export interface WebhookReply {
  readonly contentType: string;
  readonly body: string;
}

export interface VoipAdapter {
  /** The provider key the lines name (`test`, `twilio`). */
  readonly provider: string;
  /** Whether its credentials are in the environment. */
  configured(): boolean;
  /** Places the call; returns the provider's id of it. */
  dial(input: DialInput): Promise<{ readonly externalId: string }>;
  hangup(externalId: string): Promise<void>;
  /** The events of a webhook, or null when it is not the provider's (its signature does not hold). */
  verify(request: WebhookRequest): ProviderEvent[] | null;
  /**
   * The answer to a verified webhook: `ring` when it announced an incoming call that the line's phones should ring
   * for, null otherwise. Without it the webhook is answered 204.
   */
  reply?(ring: Ring | null): WebhookReply;
}

const adapters = new Map<string, VoipAdapter>();

/** Makes an adapter the one for its provider. */
export function registerVoipAdapter(adapter: VoipAdapter): void {
  adapters.set(adapter.provider, adapter);
}

export function voipAdapter(provider: string): VoipAdapter | undefined {
  return adapters.get(provider);
}

/** The test line: what it was asked to dial and hang up. */
export interface TestLine extends VoipAdapter {
  readonly dialed: (DialInput & { readonly externalId: string })[];
  readonly hungUp: string[];
}

/** The secret test-line webhooks are signed with (`KOSH_VOIP_TEST_SECRET`); none: they are refused. */
const testSecret = (): string | undefined => {
  const value = process.env['KOSH_VOIP_TEST_SECRET'];
  return value === undefined || value === '' ? undefined : value;
};

/** Signs a test-line webhook body: the hex HMAC-SHA256 the `x-voip-test-signature` header carries. */
export function signTestWebhook(body: string, secret: string): string {
  return createHmac('sha256', secret).update(body, 'utf8').digest('hex');
}

export function testLine(): TestLine {
  const dialed: (DialInput & { externalId: string })[] = [];
  const hungUp: string[] = [];
  return {
    provider: 'test',
    dialed,
    hungUp,
    configured: () => true,
    async dial(input) {
      // A number ending in 0000 cannot be reached: how a test sees a failure.
      if (input.to.endsWith('0000')) throw new Error('The number cannot be reached.');
      const externalId = `test-${Date.now().toString(36)}-${dialed.length + 1}`;
      dialed.push({ ...input, externalId });
      return { externalId };
    },
    async hangup(externalId) {
      hungUp.push(externalId);
    },
    verify(request) {
      const secret = testSecret();
      const given = request.headers['x-voip-test-signature'];
      if (secret === undefined || typeof given !== 'string') return null;
      const expected = Buffer.from(signTestWebhook(request.body, secret), 'hex');
      const signature = Buffer.from(given, 'hex');
      if (signature.length !== expected.length || !timingSafeEqual(signature, expected))
        return null;
      try {
        const parsed = JSON.parse(request.body) as { events?: unknown };
        return Array.isArray(parsed.events) ? (parsed.events as ProviderEvent[]) : null;
      } catch {
        return null;
      }
    },
  };
}

// The test line is always there: a line set to it calls nobody real.
registerVoipAdapter(testLine());
