/**
 * The data layer of Phone (RFC 0042 §3, step 3). A **line** is a number of the company at a provider — the test
 * line built in, Twilio once certified (step 4) —; a **phone user** says which line a person calls from and which
 * phone of theirs it rings first (click-to-call: the provider rings the person, then the number). A **call** is one
 * conversation, made or received: its numbers, the person, the contact or record, the outcome and the duration.
 *
 * Calls are written only by the server — from the click, then from what the provider reports —, never by hand: a
 * phone user reads their own calls and the calls that came in on their lines, Phone managers read all of them.
 */
import { contactsShutro } from '@kosh/contacts';
import { messagingShutro } from '@kosh/messaging';
import { orm } from '@kosh/server/orm';
import { check, defineModel, defineModule, f } from './.kosh/bindings.js';
import { phoneKey } from './phone.js';

const ALL = ['read', 'write', 'create', 'unlink'] as const;

export const PROVIDERS = { test: 'Test line', twilio: 'Twilio' } as const;

export const CALL_STATES = {
  dialing: 'Dialing',
  ringing: 'Ringing',
  answered: 'In progress',
  ended: 'Ended',
  missed: 'Missed',
  failed: 'Failed',
} as const;
export type CallState = keyof typeof CALL_STATES;
/** States a call is still going in. */
export const LIVE_STATES: readonly CallState[] = ['dialing', 'ringing', 'answered'];

export const VoipLine = defineModel('voip.line', {
  label: 'Phone line',
  recName: 'name',
  order: ['name asc', 'id asc'],
  archivable: true,
  companyScoped: { required: true },
  access: { 'voip.user': ['read'], 'voip.manager': [...ALL, 'export'] },
  fields: {
    name: f.char({ required: true, label: 'Line' }),
    provider: f.selection(PROVIDERS, {
      required: true,
      default: 'test',
      label: 'Provider',
      help: 'Who carries the calls. The test line calls nobody real: for trying Phone before a provider is set up.',
    }),
    number: f.char({
      required: true,
      size: 32,
      label: 'Number',
      help: 'The company’s number on this line, in international form (+8809610000000): shown to the people called, and where calls come in.',
    }),
    countryCode: f.char({
      size: 5,
      label: 'Country code for local numbers',
      help: 'Numbers written without one (01711…) take it in place of their leading zero: +880.',
    }),
    responsible: f.many2one('res.users', {
      ondelete: 'set null',
      label: 'Missed calls go to',
      help: 'Who gets a Call back activity for a call nobody answered. Empty: the line’s first phone user.',
    }),
    agents: f.one2many('voip.agent', 'line', { label: 'Phone users' }),
  },
  constraints: {
    numberForm: {
      ...check('voip.line', ['number', 'countryCode'], async (lines) =>
        [...lines].filter((l) => phoneKey(l.number, l.countryCode) === null).map((l) => l.id),
      ),
      message: 'Write the line’s number in international form: +8809610000000.',
    },
  },
  sqlConstraints: {
    number: { unique: ['company', 'number'], message: 'Another line has this number.' },
  },
});

export const VoipAgent = defineModel('voip.agent', {
  label: 'Phone user',
  recName: 'phone',
  order: ['id asc'],
  archivable: true,
  companyScoped: { required: true },
  access: { 'voip.user': ['read', 'write'], 'voip.manager': [...ALL, 'export'] },
  rules: {
    own: {
      groups: ['voip.user'],
      perms: ['read', 'write'],
      domain: { user: { $env: 'uid' } },
    },
    all: { groups: ['voip.manager'], perms: [...ALL], domain: {} },
  },
  fields: {
    user: f.many2one('res.users', { required: true, ondelete: 'cascade', label: 'Person' }),
    line: f.many2one('voip.line', {
      required: true,
      ondelete: 'restrict',
      label: 'Line',
      help: 'The line they call from, and whose incoming calls they are shown.',
    }),
    phone: f.char({
      required: true,
      size: 32,
      label: 'Their phone',
      help: 'The phone the line rings first when they call someone — a mobile, a desk phone or a softphone —, in international form.',
    }),
  },
  constraints: {
    phoneForm: {
      ...check('voip.agent', ['phone'], async (agents) =>
        [...agents].filter((a) => phoneKey(a.phone) === null).map((a) => a.id),
      ),
      message: 'Write the phone in international form: +8801711000000.',
    },
  },
  sqlConstraints: {
    once: {
      unique: ['company', 'user'],
      message: 'This person already has a phone in this company.',
    },
  },
});

export const VoipCall = defineModel('voip.call', {
  label: 'Phone call',
  recName: 'name',
  order: ['id desc'],
  companyScoped: { required: true },
  tracking: ['state'],
  access: { 'voip.user': ['read'], 'voip.manager': ['read', 'export'] },
  rules: {
    mine: {
      groups: ['voip.user'],
      perms: ['read'],
      domain: {
        or: [
          { user: { $env: 'uid' } },
          { direction: 'inbound', 'line.agents': { any: { user: { $env: 'uid' } } } },
        ],
      },
    },
    all: { groups: ['voip.manager'], perms: ['read'], domain: {} },
  },
  indexes: [
    { fields: ['externalId'] },
    { fields: ['partner'] },
    { fields: ['resModel', 'resId'] },
    { fields: ['state'] },
  ],
  fields: {
    name: f.char({ required: true, sequence: 'voip.call', label: 'Reference' }),
    direction: f.selection(
      { outbound: 'Made', inbound: 'Received' },
      {
        required: true,
        default: 'outbound',
        label: 'Direction',
        help: 'Made by someone here (click-to-call), or received on a line.',
      },
    ),
    state: f.selection(CALL_STATES, {
      required: true,
      default: 'dialing',
      label: 'Status',
      help: 'Dialing: the line rings the person’s own phone. Ringing: the number rings. In progress: answered. Missed: nobody answered. Failed: the provider could not place it. Written from what the provider reports.',
    }),
    line: f.many2one('voip.line', { required: true, ondelete: 'restrict', label: 'Line' }),
    user: f.many2one('res.users', {
      ondelete: 'set null',
      label: 'Person',
      help: 'Who made the call, or who answered it.',
    }),
    number: f.char({
      required: true,
      size: 32,
      label: 'Number',
      help: 'The other side’s number.',
    }),
    partner: f.many2one('res.partner', {
      ondelete: 'set null',
      label: 'Contact',
      help: 'The contact called, or found by the caller’s number.',
    }),
    resModel: f.char({ size: 64, label: 'Model' }),
    resId: f.integer({ label: 'Record' }),
    reason: f.char({ size: 200, label: 'Why', help: 'What the call is about, as its maker said.' }),
    externalId: f.char({ size: 128, label: 'Id at the provider' }),
    answeredAt: f.datetime({ label: 'Answered at' }),
    endedAt: f.datetime({ label: 'Ended at' }),
    duration: f.integer({
      default: 0,
      label: 'Seconds',
      help: 'From the answer to the end, as the provider counted it.',
    }),
    error: f.char({ size: 500, label: 'Why it failed' }),
  },
  sqlConstraints: {
    external: {
      unique: ['line', 'externalId'],
      message: 'The provider’s call is recorded once.',
    },
  },
});

export const voipShutro = defineModule({
  name: 'voip',
  version: '0.1.0',
  depends: [contactsShutro, messagingShutro],
  groups: [
    orm.defineGroup({
      code: 'voip.user',
      label: 'Phone: calls',
      implies: ['contacts.user', 'messaging.user'],
    }),
    orm.defineGroup({ code: 'voip.manager', label: 'Phone manager', implies: ['voip.user'] }),
  ],
  sequences: [
    orm.defineSequence({ code: 'voip.call', prefix: 'CALL/{year}/', padding: 5, reset: 'yearly' }),
  ],
  models: [VoipLine, VoipAgent, VoipCall],
});
