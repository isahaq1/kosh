# Server

```ts
import { createServer, startServer, startTelemetry } from '@kosh/server';
import { contacts } from './modules/contacts/manifest.ts';

const telemetry = startTelemetry({ serviceName: 'kosh' }); // OTLP when OTEL_EXPORTER_OTLP_ENDPOINT is set
const server = await createServer({
  databaseUrl: process.env.DATABASE_URL!,
  valkeyUrl: process.env.VALKEY_URL,       // shared rate limits (and later caches, pub/sub)
  modules: [contacts],                      // dependencies are loaded and checked (docs/modules.md)
  // authenticate: defaults to Shutro ERP sessions (below) when `base` is installed; without base, nobody
});
server.app.get('/api/v1/hello', async (request) => request.env(async (env) => ({ uid: env.uid })));
await startServer(server, { port: 3000, onShutdown: () => telemetry.shutdown() });
```

## Per-request environment

`request.env(fn)` runs `fn` in one Shutro transaction as the request's identity: user, company, allowed companies
and groups from the authenticator, narrowed by headers (`X-Company`, `X-Companies` within the allowed ones,
`Accept-Language` → `bn_BD`, `X-Timezone`). GET and HEAD run read-only. Without an identity it is a 401.

## Authentication

Shutro ERP-native, on Shutro (no external auth service): the framework module `base` (`import { base } from
'@kosh/server'`, a dependency of every app) holds users, companies and currencies, and three **private** models
(`auth.credential`, `auth.session`, `auth.user_group`) that the generated API never serves. Every auth read and write
runs in an audited Shutro system scope.

| Route | |
|---|---|
| `POST /api/v1/auth/login` `{ login, password }` | `{ token, csrfToken, twoFactorRequired }` and the `kosh_session` cookie |
| `POST /api/v1/auth/logout` | revokes the session |
| `GET /api/v1/auth/me` | the signed-in user |
| `GET /api/v1/auth/csrf` with `X-Kosh-Csrf: renew` | `{ csrfToken }`: a new token for a cookie session that lost its own; the old one stops |
| `POST /api/v1/auth/2fa/setup` → `enable { code }` | TOTP enrolment; `enable` returns 10 recovery codes, shown once |
| `POST /api/v1/auth/2fa/verify { code }` | completes a sign-in pending the second factor (TOTP or a recovery code, once) |
| `POST /api/v1/auth/2fa/disable { password, code }` | turns 2FA off |
| `POST /api/v1/auth/password { current, next }` | at least 12 characters; revokes the user's other sessions |

- **Passwords**: scrypt (N=2^15, r=8, p=1), parameters stored with the hash. Unknown logins cost the same time as
  wrong passwords and get the same answer.
- **Sessions**: random 256-bit tokens, stored as SHA-256 digests; 12 h idle timeout, 7-day lifetime (`auth` option).
  Browsers use the httpOnly `SameSite=Lax` cookie and send `X-CSRF-Token` (the `csrfToken`) on unsafe methods; API
  clients send `Authorization: Bearer <token>` (no CSRF). The back-office keeps the token in `localStorage`, shared by
  its tabs; a tab without it (storage cleared, a tab of an earlier version) renews it once and sends the refused
  request again. Lookups are cached for `cacheMs` (5 s), which bounds how
  long a revoked session keeps working on another instance.
- **2FA**: once enabled, a new session reaches only `2fa/verify` and `logout` until verified.
- **Who runs as whom**: the user's companies and per-company groups come from the database (`X-Company` picks the
  company); Shutro's identity loader re-checks each request: archived users and companies or groups the user does
  not have are refused.
- **Sign-in rate limit**: 10 attempts per 15 minutes per IP and login (`auth.loginLimit`).
- **Installation**: `installBase(server.shutro, server.auth, { company: { name, currency }, admin: { login, name,
  password } })` creates the first company and administrator (`base.admin`); `server.auth.createUser(...)` adds users
  with group assignments (all companies, or `{ group, company }`).

OAuth/SSO and passkeys come later, on the same models. Roles and the admin UI for them are `@kosh/permissions`.

### API keys and service accounts

Scripts and other systems call the API with a **key** instead of a session (RFC 0017): `X-Api-Key: sk_…` (or
`Authorization: Bearer sk_…`). A key acts as its user — a person, or a **service account** — within its **scopes**:
`*` (everything the user may do), `read:<app>`, `write:<app>` (read and change; per installed app). Scopes only
narrow: the user's roles, field security and record rules still apply, and administrator rights never come through a
key. A route belongs to the app whose module registered it, or whose model it serves; a route of no app needs `*`.
Keys cannot manage credentials (sign-in, 2FA, passwords, keys).

```http
POST /api/v1/auth/api-keys     { "name": "Nightly export", "scopes": ["read:contacts", "write:sales"], "expiresInDays": 90 }
→ 201 { "id": 3, "prefix": "sk_Ab12Cd34", "token": "sk_Ab12Cd34…", "scopes": [...], "expiresAt": "…" }   # token shown once

GET  /api/v1/models/res.partner   X-Api-Key: sk_Ab12Cd34…
```

| Route (with a session) | |
|---|---|
| `GET /api/v1/auth/api-keys` | your keys (administrators also see service accounts'), never their secrets |
| `POST /api/v1/auth/api-keys` `{ name, scopes, expiresInDays?, user? }` | a key; `user`: a service account's (administrators) |
| `POST /api/v1/auth/api-keys/:id/revoke` | at once |
| `POST /api/v1/auth/service-accounts` `{ login, name, groups }` | a user without a password that acts only through keys (administrators, never an administrator itself) |
| `GET /api/v1/auth/scopes` | the scopes keys may have here |

Keys are stored as SHA-256 digests, expire (1–730 days, 365 by default), record their last use, are rate-limited
per key, and their creation and revocation are audited. In the back-office: the user menu › API keys.

## Typed client

`shutro-erp generate client` writes one self-contained TypeScript module (no imports; runs in browsers and Node) from the
module set, without a database or a running server:

```sh
shutro-erp generate client --modules ./src/modules.ts --out src/api/shutro-erp.gen.ts   # or --from openapi.json | URL --token T
shutro-erp generate client --modules ./src/modules.ts --out src/api/shutro-erp.gen.ts --check   # CI: fails when out of date
```

It contains an interface per model (`ResPartner`, `ResPartnerCreate`, `ResPartnerUpdate`), the `Models` map, and
`createClient()`:

```ts
import { createClient, KoshApiError } from './api/kosh.gen.ts';

const api = createClient();                        // browsers: cookie session + CSRF header; { session: 'bearer' } for scripts
await api.auth.login('alice', password);
const partners = api.model('res.partner');
const { items } = await partners.list({ fields: ['name', 'email'], filter: { isCompany: true } }); // { id, name, email }[]
const { record, etag } = await partners.create({ name: 'Acme' });          // name is required at compile time
await partners.update(record.id, { phone: '+880' }, etag === null ? {} : { ifMatch: etag }); // 412 if changed since
await partners.transition(record.id, 'qualify');                          // only declared transitions compile
```

Unknown models (and private ones), fields, transitions and value types are compile errors. Refused requests throw
`KoshApiError` with the RFC 9457 `problem`. The web app's client (`apps/web/src/api/shutro-erp.gen.ts`) is regenerated
with `pnpm --filter @kosh/web api:generate`; CI runs `api:check`. Generated files (`*.gen.ts`) are not linted.

## Navigation, exports and audit

- `GET /api/v1/apps`, `/api/v1/menus[?app=]`, `/api/v1/actions/:id`: filtered per user from the manifests
  (docs/permissions.md); actions the user may not open are `403`.
- `POST /api/v1/models/:model/export { fields?, filter?, order?, format: csv|json, limit? }` needs the `export`
  permission; CSV cells that look like formulas are neutralized. `POST /api/v1/models/:model/import { rows }` needs
  `import` (and `create`), all-or-nothing, with `Idempotency-Key`. Both are audited.
- `audit(env, { kind, summary, ... })` appends to `audit.event` in the caller's transaction: sign-ins (also
  failed), 2FA changes, administrator sessions, permission changes, exports, imports, approvals.
- `GET /api/v1/meta/:model` needs read access.
- `request.env(fn, { write: true })` runs a GET in a read-write transaction, for reads that open audited system
  scopes (`asSuperuser` writes an audit row).
- Modules add routes with `defineModule({ routes: (context: ModuleContext) => ... })` (`app`, `shutro`, `driver`,
  `registry`, `auth`), called at startup in dependency order.

## Errors

Every refusal is an RFC 9457 problem document (`application/problem+json`) with a stable `type`:
`unauthenticated` 401, `access` 403, `company-not-allowed` 403, `missing-record` 404, `stale-record` 412,
`validation` / `constraint-violation` 422 (a database constraint too: a duplicate code says which value),
`concurrent-update` 409 (also a deadlock: try again), `invalid-identity` 400, `rate-limited` 429; unexpected errors are 500
without internals, logged with the request id.
Every problem carries `requestId`, the id the request is logged and traced under (`X-Request-Id`). The back-office
shows a server failure with its reference (`#` and the id's first eight characters) for the user to quote, and a page
that fails to render shows a translated error page with Try again and Reload instead of the router's own box.

## Generated REST API

Every installed model is served from Shutro's metadata; each request is one Shutro transaction as the caller, so ACL,
record rules, field groups, company scope and constraints apply as in the ORM.

| Request | Does |
| ------- | ---- |
| `GET /api/v1/models/{model}?filter=&order=&fields=&limit=&offset=&count=&archived=` | search; `filter` is a Shutro domain as JSON; archived records are hidden unless `archived=include` (with the rest) or `archived=only` |
| `POST /api/v1/models/{model}` | create → `201`, `Location`, `ETag` |
| `GET /api/v1/models/{model}/{id}?fields=` | read, `ETag` |
| `PATCH /api/v1/models/{model}/{id}` + `If-Match` | update; `412` when someone saved since the ETag was read |
| `DELETE /api/v1/models/{model}/{id}` (+ `If-Match`) | delete |
| `POST /api/v1/models/{model}/aggregate` | grouped totals (Shutro `aggregate`) |
| `POST /api/v1/models/{model}/onchange` | form assistance |
| `POST /api/v1/models/{model}/{id}/transitions/{name}` | a state transition (guards, permissions) |
| `GET /api/v1/meta/{model}` | the caller's view: readable fields, writability, operations, transitions, options |
| `GET /api/v1/openapi.json` | the OpenAPI 3.1 document of the installed modules |

- Default fields are the stored fields the caller may read; asking for a restricted field is a `403`.
- Values: decimals are exact strings in canonical form (`"50000"`, `"12.5"`), money is `{ amount, currency }`,
  dates ISO, many2one an id, x2many id arrays; writes take x2many commands (`create`, `link`, `unlink`, `set`).
- `Idempotency-Key` on POST / PATCH / DELETE / transitions: a retry replays the first response
  (`Idempotent-Replayed: true`); the same key for another request is a `422`; a failed request stores nothing.
  The key and the response are stored in the request's own transaction.

## Operations

- `GET /health/live` (the process answers) and `GET /health/ready` (database and Valkey), public and never rate
  limited; readiness is 503 when a dependency is down.
- Rate limiting per user (or IP when anonymous), shared by every instance through Valkey.
- Pino logs with request ids (`X-Request-Id` honoured or generated, echoed back); authorization headers and cookies
  are redacted.
- OpenTelemetry: a span per request (method, route, status, request id) and a child span per Shutro transaction.
- Graceful shutdown on SIGTERM / SIGINT: new connections are refused, in-flight requests finish (responses ask
  clients to close their connections), then the database pool and Valkey close.

### Doctor and backups

- `shutro-erp doctor` checks a running installation and says what to fix (database, migrations, apps,
  administrators and their second factor, jobs, webhooks, Valkey, mail, storage, HTTPS, backups, telemetry);
  `--json` for monitoring, exit code 1 on a failure.
- `shutro-erp backup [--dir backups]` writes `<database>-<time>.dump` (pg_dump's custom format) and beside it a
  `.dump.json` manifest: the rows of every table, the ledger's debits and credits and the stock on hand, measured in
  the snapshot pg_dump exports, so the manifest describes exactly what the dump holds while people keep working.
- `shutro-erp backup verify [file]` restores the latest backup (or the one named) into a scratch database on the
  same server, compares it with its manifest, checks that the ledger balances, drops the scratch database and records
  the result in `kosh_backup_check`. Doctor's `backups` check fails when the last verification did not match and warns
  when none was recorded or it is older than a week.
- pg_dump and pg_restore must be at least the server's version: the local tools when they are, otherwise the
  `postgres:<major>` image through Docker (localhost becomes `host.docker.internal`).
- A schedule, e.g. nightly: `shutro-erp backup && shutro-erp backup verify`, then copy `backups/` off the server.
  Dumps are the floor; for point-in-time recovery, archive the WAL as well (`archive_mode = on` with
  `archive_command`, or a tool such as pgBackRest or WAL-G) and rehearse a restore to a time the same way.

## Password reset

A person who forgot their password asks for a link on the sign-in page (**Forgot your password?**):

| Route | What it does |
| --- | --- |
| `POST /api/v1/auth/password/forgot` `{ login }` | always `{ ok: true }`; an active account with an address is emailed a link |
| `POST /api/v1/auth/password/reset` `{ token, password }` | sets the password (12 characters at least), once; `410` for a used, replaced or expired link |

The link works once, for 60 minutes, and a newer one replaces it; an account asks at most three times an hour.
Resetting signs every device out and emails the person that their password changed. Both steps are in the audit
log. It needs outgoing mail (`SMTP_URL`); two-factor sign-in is not affected.

## Single sign-on

People can sign in at the company's identity provider — Google, Microsoft, Keycloak, any OpenID Connect provider.

1. At the provider, register an application (a "web" client with the authorization code flow). You get a **client
   id** and a **client secret**.
2. In **Settings › Security › Single sign-on**, add the provider: its name on the button, a key (`google`), its
   issuer (`https://accounts.google.com`) and the client id. The page shows the **redirect address** to register at
   the provider (`…/api/v1/auth/sso/google/callback`) and the **environment variable** the secret is read from.
3. Put the secret in the installation's `.env` and restart:

   ```sh
   KOSH_SSO_GOOGLE_SECRET=<the client secret>
   ```

   The secret is never stored in the database or typed on a page.
4. **Test** reads the provider's configuration. The sign-in page now offers **Sign in with Google**.

What to know:

- **Only people who are already in Settings › People sign in this way.** The first time, a person is found by the
  **verified** email address the provider gives, matched to their login or email, and linked to the provider's
  account; afterwards the link is what counts. Nobody gets an account by having a company address; an unknown or
  deactivated person is refused, and the refusal is in the audit log.
- **Two-factor sign-in still applies**: an account that has it is asked for its code after the provider.
- A provider that does not say `email_verified` (Microsoft) can be trusted for its addresses: the switch is under
  the provider's *Roles from the provider's groups*.
- **Roles from groups**: under each provider, list the groups at the provider and the roles each gives (their
  codes, as in Settings › Roles & permissions: `sales.user, account.user`), and the claim that carries the groups
  (`groups`). At every sign-in the person holds exactly the listed roles their groups give — given and taken, in
  the audit log —; roles you gave by hand outside the list are never touched. An Administrator role is never
  given this way: make Administrators in Settings › People.
- Accepted tokens are signed with RS256, PS256 or ES256 by a key the provider publishes, for this installation's
  client id, unexpired, and belonging to this sign-in; anything else is refused.
- The installation's address must be right (`KOSH_BASE_URL`): the provider sends people back to it.

Verified against a fake provider in the test suite and **certified against Keycloak 26** (`pnpm certify keycloak`,
with a Keycloak in Docker: its own sign-in form, token endpoint, keys and signature, and its groups giving roles).
Google and Microsoft are still to be verified with your own credentials.

## Directory provisioning (SCIM)

Your directory — Microsoft Entra ID, Okta, any SCIM 2.0 client — can add people here when they join, update them and
deactivate them when they leave, and keep its groups' members in step.

1. In **Settings › Security › Directory provisioning**, an Administrator makes a token and names the directory. The
   token is shown **once**; only its digest is kept. Copy it into the directory with the address shown on the page
   (`https://<your address>/api/scim/v2`, the "tenant URL" in Entra ID, the "SCIM connector base URL" in Okta), as
   a bearer token.
2. The directory creates people. Each is an internal user of the token's company **without a password**: they sign
   in through [single sign-on](#single-sign-on), or ask for a reset link on the sign-in page.
3. When the directory deactivates or deletes someone, they are **deactivated** here and signed out everywhere at
   once. Nobody is deleted: their records and the audit log keep their author. The last Administrator cannot be
   deactivated.
4. The directory's groups appear on the same page with their members. Say which **roles** each gives (their codes,
   as in Settings › Roles & permissions: `sales.user, account.user`). Members hold them at once and lose them when
   they leave the group; roles you gave by hand outside the groups' roles are never touched; an Administrator role
   is never given this way.
5. Revoke a token on the page to refuse its directory from then on.

What the directory can and cannot do:

| | |
| --- | --- |
| `GET /Users`, `/Groups` | `filter=userName eq "…"`, `externalId eq "…"`, `displayName eq "…"` (groups); `startIndex`, `count` (at most 200). Any other filter is refused. |
| `POST`, `PUT`, `PATCH` | `userName`, `displayName` / `name`, `emails`, `active`, `externalId`; a group's `displayName` and `members`. |
| `DELETE /Users/:id` | Deactivates. |
| Not supported | Bulk, sort, ETags, passwords (said in `/ServiceProviderConfig`). Portal users and service accounts are not listed and cannot be changed. |

Everything the directory does is in the audit log (`scim.user_created`, `scim.user_deactivated`, `scim.roles`, …)
with the token's name. Tested with the requests Entra ID and Okta send; **not yet certified against a real tenant**
— try it on a test tenant of yours first.

## Passkeys

A person can sign in with their device — a fingerprint, a face, a PIN, a security key — instead of a password and a
code. A passkey answers only for your installation's address, so a look-alike site cannot take it.

- **Adding one**: *Your profile › Passkeys › Add a passkey*, with a name ("My laptop"). The browser asks the device;
  the server keeps the passkey's public key — nothing secret.
- **Signing in**: *Use a passkey* on the sign-in page. No login, no password, no code: the device and what
  unlocked it are two factors, so an Administrator's rights apply at once.
- **The password and the authenticator app stay.** A lost device locks nobody out: sign in with the password, remove
  the passkey in the profile. Where Settings › Security asks for two-factor sign-in, the authenticator app is still
  set up.
- Deactivating a person refuses their passkeys. Adding, removing and every refused sign-in are in the audit log.

**`KOSH_BASE_URL` must be the address people open** (`https://erp.example.com`): the passkey is bound to its host
name, and the browser refuses a page served from anywhere else. Passkeys need https (or `localhost`). Changing the
host name later makes existing passkeys unusable — people add them again.

Verified with Chrome's virtual authenticator in the test suite; try a real device and your other browsers before
relying on it.
