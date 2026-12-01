/**
 * @packageDocumentation
 * `@kosh/server`: the Fastify server, module loading, the per-request Shutro environment, health checks, rate
 * limiting, logging and telemetry (RFC 0002). Shutro is reached only through `./orm.ts` (`@kosh/server/orm`).
 */

export { announceChange, CHANGES_CHANNEL, parseChange, type RecordChange } from './api/changes.js';
export { generateClient, typeOf } from './api/client.js';
export {
  IDEMPOTENCY_TABLE,
  idempotencyTableStatements,
  idempotent,
  type Outcome,
} from './api/idempotency.js';
export {
  type ApiField,
  type ApiModel,
  apiModels,
  defaultFields,
  publicApiModels,
  schemaName,
} from './api/metadata.js';
export { type FoundRecord, type MenuNode, moduleVisible, Navigation } from './api/navigation.js';
export { fieldSchema, openApiDocument, openApiOf } from './api/openapi.js';
export { readApiRecord, registerRestApi } from './api/rest.js';
export { type ServedView, type ViewField, ViewRegistry } from './api/views.js';
export { installationSetting } from './app-settings.js';
export {
  APPS_CHANNEL,
  APPS_LOG_TABLE,
  APPS_TABLE,
  type AppLoadContext,
  type ApplyAppsOptions,
  type AppsResult,
  applyApps,
  appsDigest,
  appTableStatements,
  FRAMEWORK_TABLES,
  installDefaults,
  installedApps,
  installedModules,
  type PrepareAppsOptions,
  type PreparedApps,
  prepareApps,
  readInstalledApps,
  recordInstalledApps,
  restoreAppMigrations,
} from './apps.js';
export { type AuditInput, audit } from './audit.js';
export {
  administrators,
  isAdministratorUser,
  keepingAdministrator,
  LAST_ADMINISTRATOR,
} from './auth/admins.js';
export { base, baseShutro } from './auth/base.js';
export {
  digest,
  hashPassword,
  newTotpSecret,
  otpauthUri,
  randomToken,
  totp,
  verifyPassword,
  verifyTotp,
} from './auth/crypto.js';
export { type InstallBaseOptions, installBase } from './auth/install.js';
export { PASSKEYS_PER_PERSON, passkeyParty } from './auth/passkeys.js';
export { registerAuthRoutes } from './auth/routes.js';
export { scimTokenHash, syncScimRoles } from './auth/scim.js';
export {
  type AuthOptions,
  AuthService,
  cookieOf,
  SESSION_COOKIE,
  type SecurityPolicy,
  type SessionInfo,
  timeOf,
  type UserInfo,
} from './auth/service.js';
export {
  discover,
  type IdClaims,
  IdTokenError,
  ssoSecretName,
  verifyIdToken,
} from './auth/sso.js';
export {
  PASSKEY_ALGORITHMS,
  PasskeyError,
  type PasskeyExpectation,
  type PasskeyRegistration,
  verifyPasskeyAssertion,
  verifyPasskeyRegistration,
} from './auth/webauthn.js';
export { customModuleDirs, loadCustomModules } from './custom.js';
export {
  checkData,
  type DataCheckResult,
  type DataHealth,
  type DataHealthSummary,
  dataHealthNotice,
  dataHealthText,
  lastDataHealth,
  runDataHealth,
} from './data-checks.js';
export { DEMO_PASSWORD, type DemoResult, installDemo } from './demo.js';
export { applyEnvironmentNames } from './env-names.js';
export { HttpProblem, type Problem, problemOf, ServerConfigError } from './errors.js';
export { emitting } from './events.js';
export { type AppHost, type AppHostOptions, createAppHost, startAppHost } from './host.js';
export {
  ATTACHMENT_IMAGE,
  decodeEntities,
  HTML_LIMIT,
  htmlToText,
  sanitizeHtml,
} from './html.js';
export {
  type Dictionaries,
  dictionaryFor,
  loadDictionaries,
  translateDetail,
  translateValue,
} from './i18n.js';
export {
  type Authenticator,
  denyAll,
  isSuperuser,
  languageOf,
  type RequestIdentity,
  type RequestRunOptions,
  runOptionsOf,
} from './identity.js';
export { imageVersions, registerImageRoutes } from './images.js';
export {
  type DuplicateGroup,
  findDuplicates,
  listMerges,
  MERGE_UNDO_DAYS,
  type MergeLog,
  type MergeResult,
  mergeRecords,
  undoMerge,
} from './merge.js';
export { migrate, orm, pg } from './orm.js';
export {
  buildKoshRegistry,
  KOSH_VERSION,
  type KoshRegistry,
  PARENT_INDEXES_MODULE,
  parentLinksWithoutIndex,
} from './registry.js';
export {
  type AppsContext,
  createServer,
  type KoshServer,
  type ModuleContext,
  type ServerOptions,
  startServer,
} from './server.js';
export { startTelemetry, type Telemetry, tracer } from './telemetry.js';
