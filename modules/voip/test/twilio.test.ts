/**
 * Twilio's webhook signature and what its webhooks say, without a database: the signature of Twilio's own published
 * example (its security documentation and its library's tests), and each leg's statuses read as call events.
 */
import { expect, test } from 'vitest';
import { signTwilioWebhook, twilioEvents } from '../src/twilio.js';

test('the signature of Twilio’s published example', () => {
  const url = 'https://mycompany.com/myapp.php?foo=1&bar=2';
  const params = (caller: string) => ({
    CallSid: 'CA1234567890ABCDE',
    Caller: caller,
    Digits: '1234',
    From: caller,
    To: '+18005551212',
  });
  expect(signTwilioWebhook(url, params('+14158675309'), '12345')).toBe(
    'RSOYDt4T1cUTdK1PDd93/VVr8B8=',
  );
  expect(signTwilioWebhook(url, params('+12349013030'), '12345')).toBe(
    '0/KCTR6DLpKmkAf8muzZqo1nDgQ=',
  );
});

test('each leg read as call events', () => {
  const form = (fields: Record<string, string>) => new URLSearchParams(fields);
  expect(
    twilioEvents(null, form({ CallSid: 'CA1', From: '+1', To: '+2', Direction: 'inbound' })),
  ).toEqual([{ kind: 'incoming', externalId: 'CA1', from: '+1', to: '+2' }]);
  expect(twilioEvents(null, form({ CallSid: 'CA1', Direction: 'outbound-api' }))).toEqual([]);
  expect(twilioEvents('number', form({ ParentCallSid: 'CA1', CallStatus: 'ringing' }))).toEqual([
    { kind: 'ringing', externalId: 'CA1' },
  ]);
  expect(
    twilioEvents('number', form({ ParentCallSid: 'CA1', CallStatus: 'in-progress', To: '+3' })),
  ).toEqual([{ kind: 'answered', externalId: 'CA1', answeredBy: '+3' }]);
  expect(
    twilioEvents(
      'dial',
      form({ CallSid: 'CA1', DialCallStatus: 'completed', DialCallDuration: '7' }),
    ),
  ).toEqual([{ kind: 'ended', externalId: 'CA1', duration: 7 }]);
  for (const status of ['busy', 'no-answer', 'canceled'])
    expect(twilioEvents('dial', form({ CallSid: 'CA1', DialCallStatus: status }))).toEqual([
      { kind: 'missed', externalId: 'CA1' },
    ]);
  expect(twilioEvents('agent', form({ CallSid: 'CA1', CallStatus: 'completed' }))).toEqual([]);
  expect(twilioEvents('agent', form({ CallSid: 'CA1', CallStatus: 'busy' }))).toEqual([
    { kind: 'failed', externalId: 'CA1', error: 'Your phone did not answer.' },
  ]);
  expect(twilioEvents('elsewhere', form({ CallSid: 'CA1' }))).toEqual([]);
});
