/**
 * The framework's `base` module (CLAUDE.md, Phase 1: users and companies): currencies, companies, users, and the
 * private authentication models (credentials, sessions, per-company group assignments). Every Kosh application
 * depends on it. Administrators (`base.admin`) need no grants (RFC 0003 §5.2).
 */
import { defineModule as defineKoshModule } from '@kosh/modules-sdk';
import type { Env } from '../orm.js';
import { orm } from '../orm.js';
import { LAST_ADMINISTRATOR, lastAdministratorRemoved } from './admins.js';

const { defineGroup, defineModel, defineModule, f } = orm;

const ResCurrency = defineModel('res.currency', {
  access: { 'base.user': ['read'] },
  fields: {
    name: f.char({ required: true, size: 3, index: 'unique' }),
    rounding: f.decimal({ scale: 6, required: true, default: '0.01' }),
    decimalPlaces: f.integer({ default: 2 }),
  },
});

const ResCompany = defineModel('res.company', {
  access: { 'base.user': ['read'] },
  fields: {
    name: f.char({ required: true }),
    currency: f.many2one('res.currency', { required: true }),
    /** How numbers are grouped on screen and in documents (RFC 0016): 1,234,567 or 12,34,567 (lakh and crore). */
    numberGrouping: f.selection(
      { international: 'International (1,234,567)', lakh: 'Lakh and crore (12,34,567)' },
      { required: true, default: 'international', label: 'Number grouping' },
    ),
    /** The company's brand colour (`#4f46e5`), the back-office's accent (RFC 0018); the default when empty. */
    accentColor: f.char({ size: 7, label: 'Brand colour' }),
    /** Its address and how to reach it (RFC 0019 §3.4): on documents, e-invoices and the portal. */
    street: f.char({ label: 'Address' }),
    city: f.char({ label: 'City' }),
    zip: f.char({ size: 12, label: 'Postal code' }),
    email: f.char({ label: 'Email' }),
    phone: f.char({ label: 'Phone' }),
    website: f.char({ label: 'Website' }),
  },
});

type Row = Record<string, unknown>;
const readRows = async (
  env: Env,
  model: string,
  ids: readonly number[],
  keys: string[],
): Promise<Row[]> =>
  env.asSuperuser({ reason: 'check administrators' }, async (su) => {
    const set = (
      su.model(model as never) as unknown as {
        browse(ids: readonly number[]): {
          load(k: string[]): Promise<{ read(k: string[]): Row[] }>;
        };
      }
    ).browse(ids);
    return (await set.load(keys)).read(keys);
  });

const ResUsers = defineModel('res.users', {
  archivable: true, // `active`: deactivated users cannot sign in
  access: { 'base.user': ['read'] },
  constraints: {
    // Archiving the last administrator is refused (users are archived, not deleted: see auth.user_group.user).
    keepAdministrator: {
      depends: ['active'],
      check: (records: never) =>
        lastAdministratorRemoved(
          records as { env: Env; ids: readonly number[] },
          async (env, ids) =>
            (await readRows(env, 'res.users', ids, ['active'])).map((r) => ({
              id: r['id'] as number,
              user: r['id'] as number,
              removed: r['active'] === false,
            })),
        ),
      message: LAST_ADMINISTRATOR,
    },
  },
  fields: {
    login: f.char({ required: true, index: 'unique' }),
    name: f.char({ required: true }),
    email: f.char(),
    /** E.164 (`+8801711000001`): the SMS and WhatsApp channels of the notifications. */
    phone: f.char(),
    company: f.many2one('res.company'),
    companies: f.many2many('res.company'),
    lang: f.char({ default: 'en_US' }),
    tz: f.char({ default: 'UTC' }),
    /** A service account (RFC 0017 §5.1): no password, no sign-in; acts only through API keys, with its roles. */
    isService: f.boolean({ default: false, label: 'Service account' }),
  },
});

/** Password hash and TOTP state of a user. Private: never served by the generated API. */
const AuthCredential = defineModel('auth.credential', {
  fields: {
    user: f.many2one('res.users', { required: true, ondelete: 'cascade', index: 'unique' }),
    passwordHash: f.char(),
    totpSecret: f.char(), // pending or active secret
    totpEnabled: f.boolean({ default: false }),
    recoveryCodes: f.json(), // SHA-256 digests of unused codes
  },
});

/** A signed-in session; the token is stored only as a SHA-256 digest. Private. */
const AuthSession = defineModel('auth.session', {
  fields: {
    tokenHash: f.char({ required: true, index: 'unique' }),
    csrfHash: f.char({ required: true }),
    user: f.many2one('res.users', { required: true, ondelete: 'cascade' }),
    twoFactorVerified: f.boolean({ default: false }),
    /** A second factor was entered in this session (sign-in or enrolment): administrator groups need it. */
    secondFactor: f.boolean({ default: false }),
    expiresAt: f.datetime({ required: true }),
    lastSeenAt: f.datetime({ required: true }),
    revoked: f.boolean({ default: false }),
    ip: f.char(),
    userAgent: f.char(),
  },
});

/**
 * An API key (RFC 0017 §5.1): acts as its user (a person or a service account) within its scopes, until it expires
 * or is revoked. The secret is shown once and stored only as a SHA-256 digest; the prefix identifies it. Private.
 */
const AuthApiKey = defineModel('auth.api_key', {
  fields: {
    name: f.char({ required: true }),
    user: f.many2one('res.users', { required: true, ondelete: 'cascade' }),
    tokenHash: f.char({ required: true, index: 'unique' }),
    /** The secret's start (`sk_ab12cd34`), to tell keys apart. */
    prefix: f.char({ required: true }),
    /** Space-separated: `*`, `read:<app>`, `write:<app>`. */
    scopes: f.text({ required: true }),
    expiresAt: f.datetime({ required: true }),
    lastUsedAt: f.datetime(),
    lastUsedIp: f.char(),
    revoked: f.boolean({ default: false }),
    issuedBy: f.many2one('res.users', { ondelete: 'set null' }),
  },
});

/**
 * A group or role a user holds in one company (or every company when `company` is empty). Private. Users holding
 * any cannot be deleted (`restrict`): they are archived, which the "keep one administrator" guard checks.
 */
const AuthUserGroup = defineModel('auth.user_group', {
  fields: {
    user: f.many2one('res.users', { required: true, ondelete: 'restrict' }),
    company: f.many2one('res.company', { ondelete: 'cascade' }),
    group: f.char({ required: true }),
  },
});

/**
 * A special permission of one user (Shutro `grants`: a feature permission such as `account.backdate`, or
 * `model:perm`), in one company or all, optionally until a date. Private: managed by the admin API.
 */
const AuthUserGrant = defineModel('auth.user_grant', {
  fields: {
    user: f.many2one('res.users', { required: true, ondelete: 'cascade' }),
    company: f.many2one('res.company', { ondelete: 'cascade' }),
    grant: f.char({ required: true }),
    expiresAt: f.datetime(),
    reason: f.char({ required: true }),
  },
});

/**
 * The installation's security policy (RFC 0019 §3.5): one row, read by the auth service, changed in Settings ›
 * Security. Without a row: two-factor sign-in for administrators only, sessions as the server is configured.
 */
const AuthPolicy = defineModel('auth.policy', {
  fields: {
    twoFactor: f.selection(
      { administrators: 'Administrators', everyone: 'Everyone' },
      { required: true, default: 'administrators', label: 'Two-factor sign-in required for' },
    ),
    /** Days a sign-in lasts at most; empty: the server's setting. */
    sessionDays: f.integer({ label: 'Session lifetime (days)' }),
  },
});

/**
 * OAuth 2.0 apps (RFC 0017 §5.2): third-party applications that act for a user who consented, within scopes. The
 * client secret (confidential apps) is stored as a digest; public apps rely on PKCE. Private: managed by the
 * Integrations routes and the OAuth flow.
 */
const OAuthApp = defineModel('oauth.app', {
  fields: {
    name: f.char({ required: true }),
    clientId: f.char({ required: true, index: 'unique' }),
    secretHash: f.char(),
    confidential: f.boolean({ default: true }),
    /** One per line; the redirect must match one exactly. */
    redirectUris: f.text({ required: true }),
    /** The scopes it may ask for, space separated (`*`, `read:<app>`, `write:<app>`). */
    scopes: f.char({ required: true }),
    homepage: f.char(),
    active: f.boolean({ default: true }),
    owner: f.many2one('res.users', { ondelete: 'set null' }),
  },
});

/** A user's consent to an app, with the scopes granted; revoking it ends every token of it. */
const OAuthGrant = defineModel('oauth.grant', {
  fields: {
    user: f.many2one('res.users', { required: true, ondelete: 'cascade' }),
    app: f.many2one('oauth.app', { required: true, ondelete: 'cascade' }),
    scopes: f.char({ required: true }),
    revoked: f.boolean({ default: false }),
    lastUsedAt: f.datetime(),
  },
});

/** An authorization code: once, for 10 minutes, bound to its redirect and its PKCE challenge. */
const OAuthCode = defineModel('oauth.code', {
  fields: {
    codeHash: f.char({ required: true, index: 'unique' }),
    grant: f.many2one('oauth.grant', { required: true, ondelete: 'cascade' }),
    redirectUri: f.char({ required: true }),
    challenge: f.char(),
    expiresAt: f.datetime({ required: true }),
    used: f.boolean({ default: false }),
  },
});

/** An access token (1 hour) and its refresh token (rotated at each use), both stored as digests. */
const OAuthToken = defineModel('oauth.token', {
  fields: {
    grant: f.many2one('oauth.grant', { required: true, ondelete: 'cascade' }),
    accessHash: f.char({ required: true, index: 'unique' }),
    refreshHash: f.char({ required: true, index: 'unique' }),
    accessExpiresAt: f.datetime({ required: true }),
    refreshExpiresAt: f.datetime({ required: true }),
    /** No longer valid: replaced by a newer pair, or revoked. */
    revoked: f.boolean({ default: false }),
    /** Replaced by a newer pair: its refresh token coming back means someone else holds it. */
    rotated: f.boolean({ default: false }),
  },
});

/** Installation-wide app settings (RFC 0020): one value per key (`sales.something`), JSON. Private: Settings edits it. */
const KoshSetting = defineModel('kosh.setting', {
  fields: {
    key: f.char({ required: true, index: 'unique' }),
    value: f.json(),
  },
});

/**
 * A single sign-on provider (`sso.ts`, RFC 0034 §2.4): an OpenID Connect issuer and this installation's client id
 * there. Its client secret is read from the environment (`KOSH_SSO_<KEY>_SECRET`), never stored. Private.
 */
const AuthSsoProvider = defineModel('auth.sso_provider', {
  fields: {
    /** In addresses and in the secret's name (`google`). */
    key: f.char({ required: true, index: 'unique' }),
    /** On the sign-in button ("Google"). */
    name: f.char({ required: true }),
    issuer: f.char({ required: true }),
    clientId: f.char({ required: true }),
    scopes: f.char({ required: true, default: 'openid email profile' }),
    /** Accept the address without `email_verified` (providers that verify but do not say so). */
    trustEmail: f.boolean({ default: false }),
    enabled: f.boolean({ default: true }),
    /** The claim of the ID token that lists the person's groups at the provider. */
    groupsClaim: f.char({ required: true, default: 'groups' }),
    /**
     * Groups at the provider → roles here (`{ "erp-sales": ["sales.user"] }`). At each sign-in the person holds
     * exactly the mapped roles their groups give; roles outside the map are never touched.
     */
    groupMap: f.json(),
  },
});

/** A person at a provider (its subject), linked to their account at their first sign-in. Private. */
const AuthSsoIdentity = defineModel('auth.sso_identity', {
  fields: {
    provider: f.many2one('auth.sso_provider', { required: true, ondelete: 'cascade' }),
    subject: f.char({ required: true }),
    user: f.many2one('res.users', { required: true, ondelete: 'cascade' }),
    email: f.char(),
  },
  sqlConstraints: {
    onePerSubject: {
      unique: ['provider', 'subject'],
      message: 'This person of the provider is linked to an account already.',
    },
  },
});

/**
 * A sign-on in progress: its `state` with the nonce and the PKCE verifier (ten minutes), then the hand-off code the
 * sign-in page exchanges for the session (a minute). Each is stored hashed and used once. Private.
 */
const AuthSsoState = defineModel('auth.sso_state', {
  fields: {
    kind: f.char({ required: true }),
    codeHash: f.char({ required: true, index: 'unique' }),
    provider: f.many2one('auth.sso_provider', { required: true, ondelete: 'cascade' }),
    nonce: f.char(),
    verifier: f.char(),
    next: f.char(),
    user: f.many2one('res.users', { ondelete: 'cascade' }),
    expiresAt: f.datetime({ required: true }),
    usedAt: f.datetime(),
  },
});

/**
 * A directory's SCIM token (`scim.ts`, RFC 0034 §2.4): shown once, stored as a digest; it provisions people into
 * one company. Private: made and revoked by Administrators in Settings › Security.
 */
const AuthScimToken = defineModel('auth.scim_token', {
  fields: {
    name: f.char({ required: true }),
    tokenHash: f.char({ required: true, index: 'unique' }),
    /** The token's start, to tell tokens apart. */
    prefix: f.char({ required: true }),
    company: f.many2one('res.company', { required: true, ondelete: 'cascade' }),
    lastUsedAt: f.datetime(),
    revoked: f.boolean({ default: false }),
  },
});

/** A person the directory provisioned or adopted, with the directory's id of them. Private. */
const AuthScimUser = defineModel('auth.scim_user', {
  fields: {
    user: f.many2one('res.users', { required: true, ondelete: 'cascade', index: 'unique' }),
    externalId: f.char({ index: true }),
  },
});

/**
 * A group of the directory. Its roles are set here by an Administrator — never by the directory, never an
 * Administrator's —; its members hold them. Private.
 */
const AuthScimGroup = defineModel('auth.scim_group', {
  fields: {
    displayName: f.char({ required: true, index: 'unique' }),
    externalId: f.char({ index: true }),
    /** Role codes (`["sales.user"]`). */
    roles: f.json(),
  },
});

/** A person in a directory group. Private. */
const AuthScimMember = defineModel('auth.scim_member', {
  fields: {
    group: f.many2one('auth.scim_group', { required: true, ondelete: 'cascade' }),
    user: f.many2one('res.users', { required: true, ondelete: 'cascade' }),
  },
  sqlConstraints: {
    once: { unique: ['group', 'user'], message: 'This person is in the group already.' },
  },
});

/**
 * A passkey (`passkeys.ts`, RFC 0034 §2.4): a WebAuthn credential of a person — its id at the authenticator, the
 * public key its sign-ins are verified with, its counter. Nothing here is a secret. Private.
 */
const AuthPasskey = defineModel('auth.passkey', {
  fields: {
    user: f.many2one('res.users', { required: true, ondelete: 'cascade', index: true }),
    /** What the person calls it ("My laptop"). */
    name: f.char({ required: true }),
    /** base64url. */
    credentialId: f.char({ required: true, index: 'unique' }),
    /** SPKI, base64. */
    publicKey: f.text({ required: true }),
    /** The COSE algorithm (-7 ES256, -8 EdDSA, -257 RS256). */
    alg: f.integer({ required: true }),
    signCount: f.integer({ default: 0 }),
    /** Synced by its provider to the person's other devices. */
    backedUp: f.boolean({ default: false }),
    lastUsedAt: f.datetime(),
  },
});

/** A WebAuthn challenge of ours: stored hashed, good for five minutes, used once. Private. */
const AuthPasskeyChallenge = defineModel('auth.passkey_challenge', {
  fields: {
    kind: f.char({ required: true }),
    challengeHash: f.char({ required: true, index: 'unique' }),
    user: f.many2one('res.users', { ondelete: 'cascade' }),
    expiresAt: f.datetime({ required: true }),
    usedAt: f.datetime(),
  },
});

/**
 * A merge of duplicates (`merge.ts`, RFC 0036 §2.3): what was kept, what was merged into it, and every link that was
 * moved — what an undo puts back. Private: written by the merge and its undo only.
 */
const KoshMerge = defineModel('kosh.merge', {
  fields: {
    resModel: f.char({ required: true, index: true }),
    keep: f.integer({ required: true }),
    merged: f.json({ required: true }),
    moved: f.json({ required: true }),
    user: f.many2one('res.users', { ondelete: 'set null' }),
    undoneAt: f.datetime(),
    undoneBy: f.many2one('res.users', { ondelete: 'set null' }),
  },
});

/** Profile photos and company logos (`images.ts`): small images, their bytes in base64. Private: served by routes. */
const KoshImage = defineModel('kosh.image', {
  fields: {
    ownerModel: f.char({ required: true, index: true }),
    ownerId: f.integer({ required: true, index: true }),
    mime: f.char({ required: true }),
    data: f.text({ required: true }),
    /** The bytes' digest (16 hex): the version in the image's URL. */
    hash: f.char({ required: true }),
  },
});

/**
 * The security audit log (CLAUDE.md: logins, permission changes, exports, sensitive actions). Append-only: no one
 * may change or delete events (administrators included: the REST API never serves it, and the admin API only reads).
 */
const AuditEvent = defineModel('audit.event', {
  access: { 'base.user': ['create'] },
  order: ['id desc'],
  fields: {
    kind: f.char({ required: true, index: true }),
    actor: f.many2one('res.users', { ondelete: 'set null' }),
    company: f.many2one('res.company', { ondelete: 'set null' }),
    targetModel: f.char(),
    targetId: f.integer(),
    summary: f.char({ required: true }),
    details: f.json(),
    ip: f.char(),
  },
});

/**
 * Saved searches and favorites (RFC 0004 §5): a search state for a model and view type, private to its owner or
 * shared with every user who can read the model. Governed by record rules, served by the generated API.
 */
const SavedView = defineModel('kosh.saved_view', {
  access: { 'base.user': ['read', 'write', 'create', 'unlink'] },
  rules: {
    visible: {
      groups: ['base.user'],
      perms: ['read'],
      domain: { or: [{ createdBy: { $env: 'uid' } }, { shared: true }] },
    },
    own: {
      groups: ['base.user'],
      perms: ['write', 'unlink'],
      domain: { createdBy: { $env: 'uid' } },
    },
  },
  order: ['name asc'],
  fields: {
    name: f.char({ required: true }),
    targetModel: f.char({ required: true, index: true }),
    viewType: f.char({ required: true, default: 'list' }),
    /** The `@kosh/search` state (facets, filters, group-by, order). */
    state: f.json({ required: true }),
    shared: f.boolean({ default: false }),
    isDefault: f.boolean({ default: false }),
  },
});

/** The Shutro module behind {@link base}. */
export const baseShutro: ReturnType<typeof orm.defineModule> = defineModule({
  name: 'base',
  version: '0.1.0',
  groups: [
    defineGroup({ code: 'base.user', label: 'Internal user' }),
    // Developer mode (RFC 0031 §3.1): the explain popovers of fields, buttons and models.
    defineGroup({ code: 'base.developer', label: 'Developer', implies: ['base.user'] }),
    defineGroup({
      code: 'base.admin',
      label: 'Administrator',
      implies: ['base.user'],
      administrator: true,
    }),
  ],
  models: [
    ResCurrency,
    ResCompany,
    ResUsers,
    AuthCredential,
    AuthSession,
    AuthApiKey,
    AuthUserGroup,
    AuthUserGrant,
    AuthPolicy,
    OAuthApp,
    OAuthGrant,
    OAuthCode,
    OAuthToken,
    KoshImage,
    KoshSetting,
    KoshMerge,
    AuthSsoProvider,
    AuthSsoIdentity,
    AuthSsoState,
    AuthScimToken,
    AuthScimUser,
    AuthScimGroup,
    AuthScimMember,
    AuthPasskey,
    AuthPasskeyChallenge,
    AuditEvent,
    SavedView,
  ],
});

/** The framework's base module: depend on it from every application module. */
export const base: ReturnType<typeof defineKoshModule> = defineKoshModule({
  shutro: baseShutro,
  kosh: '^0.1.0',
  // Bangla for the labels it serves (RFC 0023 §3.1; `pnpm i18n:extract`).
  i18n: { bn: () => import('../i18n/bn.js') },
  accessLevels: {
    user: { label: 'Internal user', groups: ['base.user'] },
    admin: { label: 'Administrator', groups: ['base.admin'], implies: ['user'] },
  },
  privateModels: [
    'auth.credential',
    'auth.session',
    'auth.api_key',
    'auth.user_group',
    'auth.user_grant',
    'auth.policy',
    'oauth.app',
    'oauth.grant',
    'oauth.code',
    'oauth.token',
    'kosh.image',
    'kosh.setting',
    'kosh.merge',
    'auth.sso_provider',
    'auth.sso_identity',
    'auth.sso_state',
    'auth.scim_token',
    'auth.scim_user',
    'auth.scim_group',
    'auth.scim_member',
    'auth.passkey',
    'auth.passkey_challenge',
    'audit.event',
  ],
});
