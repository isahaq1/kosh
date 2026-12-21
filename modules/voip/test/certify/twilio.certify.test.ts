/**
 * Twilio Voice's contract (RFC 0042 step 4, RFC 0034 §2.2), against Twilio with `pnpm certify twilio`, replayed from
 * `recordings/twilio.json` by `pnpm test` once recorded: a click-to-call is created as one call to the person's
 * phone from the line, with its TwiML, and gets Twilio's call id; a number Twilio cannot call is refused with
 * Twilio's reason; wrong credentials are refused.
 *
 * Credentials: the account's **test credentials** (Console › Account › API keys & tokens › Test credentials) in
 * `KOSH_TWILIO_TEST_ACCOUNT_SID` / `KOSH_TWILIO_TEST_AUTH_TOKEN`: they create calls with Twilio's magic numbers,
 * ring nobody and cost nothing. Until a recording exists, `pnpm test` skips the contract. The webhooks, which test
 * credentials do not send, are certified with a live number on a real call (docs/modules.md, Phone).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { cassette } from '@kosh/server/testing';
import { afterAll, afterEach, describe, expect, test } from 'vitest';
import { twilioVoice } from '../../src/twilio.js';

const file = join(import.meta.dirname, 'recordings', 'twilio.json');
const live = process.env['KOSH_CERTIFY'] === 'live';
const credentials = {
  accountSid: process.env['KOSH_TWILIO_TEST_ACCOUNT_SID'] ?? '',
  authToken: process.env['KOSH_TWILIO_TEST_AUTH_TOKEN'] ?? '',
};
const runs = live
  ? credentials.accountSid !== '' && credentials.authToken !== ''
  : existsSync(file);

describe.runIf(runs)('Twilio Voice', () => {
  // Replayed, stand-ins take the credentials' place: both are redacted the same way in the recording.
  const accountSid = live ? credentials.accountSid : 'ACreplayed';
  const authToken = live ? credentials.authToken : 'replayed-token';
  // Created only when the contract runs: a skipped suite has no recording to read.
  const tape = runs
    ? cassette(file, { adapter: 'twilio', secrets: [accountSid, authToken] })
    : { fetch, save: () => undefined };
  const adapter = twilioVoice({
    accountSid,
    authToken,
    apiUrl: 'https://erp.example.com',
    fetch: tape.fetch,
  });

  // The recording is kept only when every step of the contract ran and passed.
  let total = 0;
  let passed = 0;
  afterEach((ctx) => {
    if (ctx.task.result?.state === 'pass') passed += 1;
  });
  afterAll(() => {
    if (live) tape.save({ failed: passed !== total });
  });
  const contract = (name: string, fn: () => Promise<void>) => {
    total += 1;
    return test(name, { retry: 0, timeout: 60_000 }, fn);
  };

  // Twilio's magic numbers for test credentials: +15005550006 is a valid caller, +15005550001 an invalid number.
  contract('a click-to-call is one call to the person’s phone, with Twilio’s id', async () => {
    const made = await adapter.dial({
      line: '+15005550006',
      agent: '+14108675310',
      to: '+14155550123',
      reference: 'CALL/2026/0001',
    });
    expect(made.externalId).toMatch(/^CA[0-9a-f]{32}$/);
  });

  contract('a number Twilio cannot call is refused with its reason', async () => {
    await expect(
      adapter.dial({
        line: '+15005550006',
        agent: '+15005550001',
        to: '+14155550123',
        reference: 'CALL/2026/0002',
      }),
    ).rejects.toThrow(/^Twilio: .*not valid/i);
  });

  contract('wrong credentials are refused', async () => {
    const wrong = twilioVoice({
      accountSid,
      authToken: 'not-the-token',
      apiUrl: 'https://erp.example.com',
      fetch: tape.fetch,
    });
    await expect(
      wrong.dial({
        line: '+15005550006',
        agent: '+14108675310',
        to: '+14155550123',
        reference: 'CALL/2026/0003',
      }),
    ).rejects.toThrow(/^Twilio: /);
  });
});
