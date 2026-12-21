# RFC 0042 — Calls and phone: voice and video in the chat and on records, a phone line behind an adapter

Status: **accepted 2026-12-21** (proposed 2026-12-06; RFC 0041 item 12: "an RFC of its own before any code, since it
adds a service to run")

## 1. Why

Odoo's Discuss has voice and video calls in channels and chats, with screen sharing; its VoIP app lets a salesperson
call a contact from the browser and logs the call. Shutro ERP has channels, direct messages, threads and the chatter,
but people leave it for another app the moment they need to talk. What Odoo does less well, and this RFC aims at:

- **Calls that scale and stay private.** Odoo's calls are peer-to-peer (each person sends their video to every other
  person); past a handful of people they stutter unless an SFU is set up. Here every call goes through an SFU, and
  the server alone decides who may join, as with every other endpoint.
- **A call belongs to something.** A call started from a record (an order, a ticket, a project) is logged on that
  record's chatter with who took part and how long; a call in a channel is a message of the channel.
- **The phone line is an adapter**, like couriers and payment providers: the test line now, a provider's account
  later, without changing the apps.

## 2. Calls (`messaging` + LiveKit)

**LiveKit** (Apache 2.0) is the SFU CLAUDE.md foresees: one Go server (a Docker image), self-hosted or LiveKit
Cloud with the same API, with TURN built in for networks that block UDP.

- **New dependencies**, both from LiveKit: `livekit-server-sdk` on the server (to mint access tokens and to verify
  LiveKit's webhooks) and `livekit-client` in the browser (media, devices, screen share). Nothing else does this:
  WebRTC by hand means writing the SFU's signalling and TURN.
- **Configuration from the environment only**: `KOSH_LIVEKIT_URL`, `KOSH_LIVEKIT_API_KEY`,
  `KOSH_LIVEKIT_API_SECRET`. Without them, no call button shows and the routes answer that calls are not set up.
  `shutro-erp doctor` checks that LiveKit answers; the development `compose.yaml` gets a `livekit` service in its
  `--dev` mode.
- **Models.** `mail.call`: a channel or a record (model and id), who started it, ringing / active / ended / missed,
  started and ended at. `mail.call.participant`: the person, when they joined and left. Both company-scoped and read
  by the same rules as the channel or the record: whoever may not read the channel or the record sees nothing of
  its calls.
- **The server is the authority.** `POST /api/v1/calls` (a channel or a record) and `POST /api/v1/calls/:id/join`
  answer with a LiveKit token for that call's room only, minted for the person after their rights are checked, and
  good for a few minutes to join (the room keeps them once they are in). A channel's call is for its members; a
  record's call for those who may read the record. Room names carry the database and the call id, never a name.
- **Ringing** goes through the realtime gateway: the people of a direct chat, or the members of a channel who ask
  for it, see an incoming call with Join and Decline; nobody answering in 45 seconds makes it *missed*, a message in
  the chat.
- **LiveKit's webhooks are nudges**, as couriers' (RFC 0041 item 11): signed by LiveKit with the API secret,
  verified, and then the server asks LiveKit's room service who is in the room. Joins, leaves and the end of a call
  are written from that answer, once.
- **The log.** When a call ends, its channel or record gets one message: "Call · 12 min · Rina, Karim, Sumi".
- **In the browser**: a call bar on the channel and on record pages (Call / Video), the call window with the people
  as tiles, mute, camera, screen share, devices, leave; a small floating window while one browses elsewhere;
  keyboard shortcuts; English and Bangla, light and dark.
- **Not recorded** (decided 2026-12-21): calls are logged, never recorded.

## 3. Phone (`voip`, a new app)

- **`VoipAdapter`**: `configured()`, `dial({ from, to })` — the provider rings the person's own phone
  (or softphone) first, then the number, the usual *click-to-call* —, `hangup`, and a webhook for what happened
  (ringing, answered, ended, missed, the duration). Credentials
  from the environment. The **test line** is built in; real providers come as adapters certified with the kit of
  RFC 0034 §2.5.
- **Click-to-call** on every phone field (contacts, leads, employees, tickets): the call is made by the server for
  the person, with a reason they may leave, logged on the record when it ends.
- **Inbound calls**: the provider's webhook (verified, a nudge again) names the caller's number; the server finds
  the contact by its numbers and shows the person who takes it a card with the contact, their open orders,
  invoices and tickets; the call is logged on the contact's chatter, missed calls become activities.
- **Calls as data**: `voip.call` with the direction, the numbers, the person, the contact or record, the outcome and
  the duration; a list, a pivot (calls by person and day, answered and missed) and a dashboard card.
- **Which providers** is question 2. Candidates: **Twilio Voice** (REST and webhooks, international), and a SIP
  trunk from a local IP telephony provider through **Asterisk's ARI** (a REST and WebSocket API) for local numbers.
  A softphone in the browser (SIP over WebSocket, SIP.js) is heavier and left for later.

## 4. Steps

1. **Calls in the chat**: the models, tokens, ringing and the call window for direct chats and channels; LiveKit in
   the development compose and in the test run (Testcontainers, `--dev`); E2E with two pages and Chrome's fake
   camera and microphone.
2. **Calls on records**: the call bar on record pages, the log on the chatter; LiveKit's webhooks as nudges;
   `doctor`.
3. **Phone, the platform**: `voip` with the adapter, the test line, click-to-call, inbound calls with the contact's
   card, the log, missed calls as activities, the list and pivot.
4. **Phone, real providers**: the adapters chosen in question 2, each certified on a real account.

## 5. Open questions

1. **LiveKit**: self-hosted on the company's server (free, its bandwidth) or LiveKit Cloud (paid by usage)?
   Recommended: self-hosted in development and in the starter's `compose.yaml`, either in production — the code is
   the same.
2. **Phone provider**: Twilio, a local SIP trunk through Asterisk, or another?
3. **Recording**: are calls ever recorded (with a notice to everyone in the call), and where are recordings kept?

## Decisions (2026-12-21)

1. **LiveKit self-hosted**: a `livekit` service in the development compose and the starter's `compose.yaml`; LiveKit
   Cloud stays possible with the same three variables, nothing in the code changes.
2. **Twilio** is the phone provider of step 4 (Twilio Voice: REST and signed webhooks), certified on a real account;
   the test line comes first.
3. **No recording.** Calls are logged — who took part, when, how long —, never recorded; `record` leaves the
   adapter's `dial()` and Egress is not used.

## Implementation notes (2026-12-21): step 1 — calls in the chat

- **LiveKit on Node's crypto** (`packages/messaging/src/livekit.ts`): access tokens are HS256 JWTs and the room
  service is JSON over HTTP, so `livekit-server-sdk` (with protobuf and jose) is not needed; `livekit-client` alone is
  added, in the browser, loaded when a call opens.
- **Models and service** as §2: `mail.call`, `mail.call.participant`, and `call` on `mail.message` for the note a call
  leaves. Writes as the system after the person's checks, each under the call's row lock. `GET /api/v1/calls/:id`
  added so the window follows its call to the end.
- **Ringing** through `model:mail.call` changes, with the page asking again every 20 s (10 s while something rings):
  a change sent while a page was still subscribing is otherwise missed — the E2E test found it.
- **Ending**: the last one out, everyone declining, 45 s unanswered, or a room LiveKit reports empty for a minute
  (the sweep every 15 s, off with `KOSH_SCHEDULES=off`).
- **Development and tests**: a `livekit` service in `docker-compose.yml` (`docker/livekit/livekit.yaml`); the
  integration test runs a real LiveKit, which accepts the tokens (`/rtc/validate`) and answers the sweep; the E2E
  server starts one with its media on a free TCP port announced as 127.0.0.1, and Chrome's fake camera and microphone
  connect through it.
- **Tests**: on PostgreSQL and LiveKit — a token for its room only, refused when forged; the other side rung and nobody
  else; 404 outside the conversation and 403 without Messaging; a second start joining; the last one out ending it
  once with one note, unread for the others; missed by time and by declines; the sweep ending an empty room;
  a public channel's call for its members; not set up without LiveKit. E2E: Dina video-calls Maria, who answers from
  the home page; each sees the other's camera; muting shows on the other side; small in a corner; the note in both
  conversations; a declined call closing the caller's window; axe on the call window.
- **Next**: step 2 — calls on records (the call bar on record pages, the log on the chatter), LiveKit's webhooks as
  nudges, `shutro-erp doctor` checking LiveKit, and the starter's `compose.yaml`.

## Implementation notes (2026-12-21): step 2 — calls on records, webhooks, doctor

- **Calls on records**: `mail.call` has a channel *or* a record (`resModel`, `resId`). Whoever reads the record (and
  has Messaging) starts one or joins it, from Call and Video beside Follow in the chatter; the record's followers who
  still read it — checked as each of them, through the sign-in service — are rung with the record's name; the end
  leaves one note in the record's chatter. Reading the record is checked as the caller first, then the call is read
  past the rules by plain SQL (a GET runs read-only, where the system's audited elevation cannot write its marker);
  the rules add the people asked to a call, so the ringing card reads it as them.
- **LiveKit's webhooks** (`POST /api/v1/calls/livekit`, no session): refused unless the `Authorization` token is
  signed with the API secret and its `sha256` claim is the body's; a person leaving or a room closing then only nudges
  the server to ask LiveKit whether the room is empty, giving a browser 10 s to reconnect — the webhook is never
  believed by itself. Configured in `docker/livekit/livekit.yaml` and the starter's `compose.yaml`.
- **`shutro-erp doctor`** checks LiveKit answers with the configured key and secret; the starter's `compose.yaml` runs
  LiveKit with a secret `shutro-erp init` generates.
- **Tests**: on PostgreSQL, real sign-in and LiveKit — a record's reader starting and joining, its follower who reads
  it rung with its name and one who does not left out, 403 / 404 for others, the note in the chatter, declined calls
  missed; webhooks refused unsigned, with another secret or another body, an empty room ended once after the grace.
  E2E: Dina calls from a purchase order's chatter, Maria who follows it answers, the chatter notes the call.
- **Next**: step 3 — the `voip` app (the adapter, a test line, click-to-call on phone fields, inbound calls).

## Implementation notes (2026-12-21): step 3 — Phone, the platform

- **`@kosh/voip`** (the Phone app, with Contacts and Messaging): lines (`voip.line`: a provider, the number, the
  country code local numbers are read with, the person missed calls go to), each person's phone on a line
  (`voip.agent`, one a person, read by its person), and calls (`voip.call`: numbered `CALL/…`, the direction, the
  number, the contact found by its numbers, the record it was made from, the reason, the provider's id, answered and
  ended times, the duration, the error). *Phone users* see their calls and those ringing on their lines; *Phone
  managers* see every call and keep lines and phones.
- **`VoipAdapter`** (`dial`, `hangup`, `verify`, `configured`) and **the test line**, built in: it dials nothing, a
  number ending in `0000` cannot be reached, and its webhook is signed with `KOSH_VOIP_TEST_SECRET`. A Phone manager
  plays what a line would report through `POST /api/v1/voip/test-line/events` — the same path a provider's
  webhook takes. Providers' webhooks (`POST /api/v1/voip/webhooks/:provider`) are taken only when the adapter
  verifies their signature.
- **Click-to-call**: the UI kit's *phone actions* — a component registered by an app and shown beside every phone
  number, on lists and on forms (also while the number can be edited) — give Call to people with a phone on a line.
  The call is written first, then the provider asked after the commit, so no call exists at the provider without
  its row; a failure is kept with its reason. The dialog follows the call through the realtime gateway to its end.
- **Inbound calls**: a call to a line's number is matched to the line and to the contact by the last nine digits of
  their numbers, once per provider id; the card on every page shows it to the line's people with the contact's open
  quotations and orders, unpaid invoices and open tickets (whichever apps are installed, each counted as the person),
  and opens the contact.
- **The log**: an ended call leaves one note on the record it was made from, else on the contact — "Call made ·
  2 min · number · reason" —; a missed inbound call a note and a *Call back* activity for the line's person; events
  only move a call forward (dialing → ringing → answered → ended), under a row lock, so a late or repeated report
  changes nothing. Named events `voip.call.ended`, `.missed`, `.failed`. The list, the pivot (by person and day,
  by state) and the overview: calls, missed, answered and talk time this month.
- **Tests**: on PostgreSQL — a call made and followed, a number that cannot be reached failing with its reason,
  forward-only and repeated events, an inbound call matched to its contact with the card and its facts, missed calls
  as activities, people without a phone refused, unsigned webhooks refused. E2E: Dina calls a contact from its form,
  the line reports ringing, answered and ended, the chatter notes it; an incoming call's card opens the contact and
  goes away when missed.
- **Next**: step 4 — the Twilio adapter, certified on a real account with the kit of RFC 0034 step 2.

## Implementation notes (2026-12-21): step 4 part 1 — the Twilio adapter

- **`twilio.ts`**: Twilio Voice over `fetch`, no SDK. Click-to-call creates one call to the person's phone from the
  line's number whose inline TwiML dials the number called (the line's number shown, 25 s to ring); hang up
  completes it. Webhooks name their leg with `?leg=`: `number` (the dialled side ringing and answering, against the
  first leg's `CallSid`, with the phone that answered), `dial` (the end with Twilio's `DialCallDuration`; busy, no
  answer and cancelled are missed), `agent` (the person's phone not answering fails the call), none (an incoming
  call, from the number's voice webhook).
- **Replies**: an adapter may answer its webhooks (`reply`, Twilio's TwiML): an incoming call is answered with a
  dial ringing every phone of its line at once, the caller's number shown — the same for Twilio asking again —; a
  line without phones hangs up and the call is missed at once with its Call back.
- **Signatures**: `X-Twilio-Signature`, the base64 HMAC-SHA1 of `KOSH_API_URL` with the path and query, then the
  form's fields sorted by name, keyed by the auth token; proved on Twilio's published example. Credentials:
  `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (shared with SMS), read when asked.
- **Tests**: on PostgreSQL against a stubbed Twilio — the request (address, basic authentication, `To`, `From`,
  the TwiML, the callbacks), each leg moving the call, the duration noted, hang up, a refused number failing with
  Twilio's reason, the person's phone not answering; incoming calls ringing both phones, answered by one, missed;
  a line without phones; unsigned, re-addressed and altered webhooks refused. The contract (`pnpm certify
  twilio`) runs on the account's test credentials and is skipped until recorded.
- **Next**: part 2 — certification on a real account: the contract recorded with test credentials, then one real
  call each way on a live number.
