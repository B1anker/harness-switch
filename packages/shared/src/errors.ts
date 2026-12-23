/**
 * Stable machine-readable identifiers for server-reported problems.
 *
 * The web UI translates these into the viewer's language, so the code — not the
 * prose — is the contract. Responses keep a human-readable `message` alongside the
 * code: the CLI prints it, and the browser falls back to it for codes it does not
 * know yet. Renaming a code is a breaking change; add a new one instead.
 */
export const ERROR_CODES = {
  toolModelsFactsInvalid: 'toolModelsFactsInvalid',
  toolModelsInvalid: 'toolModelsInvalid',
  toolModelsDefaultRequired: 'toolModelsDefaultRequired',
  toolModelsConflict: 'toolModelsConflict',
  toolModelsSourceChanged: 'toolModelsSourceChanged',
  favoriteNotFound: 'favoriteNotFound',
  favoriteRevisionRequired: 'favoriteRevisionRequired',
  favoriteRevisionConflict: 'favoriteRevisionConflict',
  favoriteInUse: 'favoriteInUse',
  favoriteConnectionInUse: 'favoriteConnectionInUse',
  favoriteEndpointMissing: 'favoriteEndpointMissing',
  favoriteProtocolUnsupported: 'favoriteProtocolUnsupported',
  favoriteProjectionUnsupported: 'favoriteProjectionUnsupported',
  favoriteProfileDiverged: 'favoriteProfileDiverged',
  favoriteRawOverrideConflict: 'favoriteRawOverrideConflict',
  favoriteActiveUpdateRequiresApply: 'favoriteActiveUpdateRequiresApply',
  favoritePlanStale: 'favoritePlanStale',
  favoritePlanExpired: 'favoritePlanExpired',
  favoriteIdempotencyConflict: 'favoriteIdempotencyConflict',
  favoriteUndoConflict: 'favoriteUndoConflict',
  favoritePreferenceNotRepresented: 'favoritePreferenceNotRepresented',
  favoriteEffortUnverified: 'favoriteEffortUnverified',
  favoriteReasoningLevelsMissing: 'favoriteReasoningLevelsMissing',
  favoriteEffortMapped: 'favoriteEffortMapped',
  favoriteEffortUnset: 'favoriteEffortUnset',
  favoriteStoreInvalid: 'favoriteStoreInvalid',
  favoriteBackupInvalid: 'favoriteBackupInvalid',
  favoriteBackupStale: 'favoriteBackupStale',
  favoriteBackupRecoveryFailed: 'favoriteBackupRecoveryFailed',
  favoriteLimitReached: 'favoriteLimitReached',
  favoriteCredentialConsentRequired: 'favoriteCredentialConsentRequired',

  /* Transport and session */
  requestFailed: 'http.requestFailed',
  invalidRequest: 'http.invalidRequest',
  internalServerError: 'http.internalServerError',
  authenticationRequired: 'http.authenticationRequired',
  crossOriginDenied: 'http.crossOriginDenied',
  invalidPassword: 'auth.invalidPassword',
  passwordChangeRejected: 'auth.passwordChangeRejected',
  passwordTooShort: 'auth.passwordTooShort',
  passwordUnchanged: 'auth.passwordUnchanged',
  tooManyAttempts: 'auth.tooManyAttempts',
  missingArgument: 'cli.missingArgument',
  invalidConflictPolicy: 'sync.invalidConflictPolicy',

  /* Files and harnesses */
  harnessNotFound: 'harness.notFound',
  fileNotRegular: 'file.notRegular',
  fileOutsideManagedDirectory: 'file.outsideManagedDirectory',
  fileOwnershipRequiresRoot: 'file.ownershipRequiresRoot',
  nativeConfigInvalid: 'adapter.nativeConfigInvalid',
  adapterUnknownTarget: 'adapter.unknownTarget',

  /* Profiles and adapter validation */
  profileActiveDeleteForbidden: 'profile.activeDeleteForbidden',
  profileAlreadyExists: 'profile.alreadyExists',
  profileNotFound: 'profile.notFound',
  profileEndpointNotFound: 'profile.endpointNotFound',
  profileApiKeyRequired: 'profile.apiKeyRequired',
  profileNameRequired: 'profile.nameRequired',
  profileNameInvalid: 'profile.nameInvalid',
  profileNameTooLong: 'profile.nameTooLong',
  adapterModelRequired: 'adapter.modelRequired',
  claudeDesktopGatewayOwnerRequired: 'adapter.claudeDesktopGatewayOwnerRequired',
  claudeDesktopModelUnsupported: 'adapter.claudeDesktopModelUnsupported',
  adapterApiKeyRequired: 'adapter.apiKeyRequired',

  /* Activation and drift */
  officialLoginUnsupported: 'activation.officialLoginUnsupported',
  officialLoginMissing: 'activation.officialLoginMissing',
  officialApiKeyMissing: 'activation.officialApiKeyMissing',
  noActiveProfile: 'activation.noActiveProfile',
  runUnsupported: 'activation.runUnsupported',
  officialProfileCannotAdopt: 'activation.officialProfileCannotAdopt',
  adoptUnsupported: 'activation.adoptUnsupported',
  manualOverridesPreventAdopt: 'activation.manualOverridesPreventAdopt',
  officialProfileAlreadyExists: 'activation.officialProfileAlreadyExists',

  /* Provider vault */
  providerInUse: 'provider.inUse',
  providerCredentialUnreadable: 'provider.credentialUnreadable',
  providerNotFound: 'provider.notFound',
  providerNameRequired: 'provider.nameRequired',
  providerApiKeyRequired: 'provider.apiKeyRequired',
  providerEndpointsInvalid: 'provider.endpointsInvalid',
  providerEndpointKeyRequired: 'provider.endpointKeyRequired',
  providerEndpointKeyInvalid: 'provider.endpointKeyInvalid',
  providerEndpointKeyDuplicate: 'provider.endpointKeyDuplicate',
  providerEndpointUrlRequired: 'provider.endpointUrlRequired',

  /* Codex login cache */
  codexCacheTooLarge: 'codex.loginCacheTooLarge',
  codexCacheInvalidJson: 'codex.loginCacheInvalidJson',
  codexConfigDirNotRegular: 'codex.configDirectoryNotRegular',
  codexCacheNotRegular: 'codex.loginCacheNotRegular',

  /* Transfer and cross-user sync */
  transferEnvelopeInvalid: 'transfer.envelopeInvalid',
  transferPassphraseTooShort: 'transfer.passphraseTooShort',
  transferDecryptFailed: 'transfer.decryptFailed',
  transferTooManyProfiles: 'transfer.tooManyProfiles',
  transferProfilesInvalid: 'transfer.profilesInvalid',
  transferProfileNameInvalid: 'transfer.profileNameInvalid',
  transferDuplicateProfile: 'transfer.duplicateProfile',
  transferProvidersInvalid: 'transfer.providersInvalid',
  transferDuplicateProvider: 'transfer.duplicateProvider',
  transferProviderMissing: 'transfer.providerMissing',
  transferActiveInvalid: 'transfer.activeInvalid',
  transferDuplicateActive: 'transfer.duplicateActive',
  transferActiveProfileMissing: 'transfer.activeProfileMissing',
  transferOfficialActiveInvalid: 'transfer.officialActiveInvalid',
  transferCodexCacheInvalid: 'transfer.codexCacheInvalid',
  transferFavoriteVersionConflict: 'transfer.favoriteVersionConflict',
  transferDuplicateFavorite: 'transfer.duplicateFavorite',
  transferFavoriteEndpointMissing: 'transfer.favoriteEndpointMissing',
  transferFavoriteMissing: 'transfer.favoriteMissing',
  transferFavoriteConnectionMissing: 'transfer.favoriteConnectionMissing',
  transferFavoriteBaselineProviderMissing: 'transfer.favoriteBaselineProviderMissing',
  transferFavoriteHarnessMismatch: 'transfer.favoriteHarnessMismatch',
  transferFavoriteProfileProviderMissing: 'transfer.favoriteProfileProviderMissing',
  transferFavoriteProfileProviderUnknown: 'transfer.favoriteProfileProviderUnknown',
  syncSourceCacheMissing: 'sync.sourceCodexLoginCacheMissing',
  syncSourceEqualsTarget: 'sync.sourceEqualsTarget',
  scanApiKeyRequired: 'scan.apiKeyRequired',

  /* Backups and journal */
  backupTargetInvalid: 'backup.targetInvalid',
  backupInvalidId: 'backup.invalidId',
  backupNotFound: 'backup.notFound',
  backupFileNotOwned: 'backup.fileNotOwned',
  backupPayloadMissing: 'backup.payloadMissing',
  backupPayloadNameInvalid: 'backup.payloadNameInvalid',
  operationAlreadyUndone: 'operation.alreadyUndone',
  operationIncomplete: 'operation.incomplete',
  operationBackupMissing: 'operation.backupMissing',
  operationStorageUnknown: 'operation.storageUnknown',
  operationSnapshotMissing: 'operation.snapshotMissing',
  operationInvalidId: 'operation.invalidId',
  operationNotFound: 'operation.notFound',

  /* GitHub sync */
  githubNotConnected: 'github.notConnected',
  githubAuthFailed: 'github.authFailed',
  githubGistNotFound: 'github.gistNotFound',
  githubDeviceCodeExpired: 'github.deviceCodeExpired',
  githubRateLimitExceeded: 'github.rateLimitExceeded',
  githubUnexpectedResponse: 'github.unexpectedResponse',

  /* Local users and persistent storage */
  userNotManageable: 'user.notManageable',
  userNotSwitchable: 'user.notSwitchable',
  storageUnreadable: 'storage.unreadable',
  storageQuarantineFailed: 'storage.quarantineFailed',
  storageCorruptQuarantined: 'storage.corruptQuarantined',
  storageInvalid: 'storage.invalid',
} as const;

/**
 * Every code the error contract can carry. Validation codes are part of it: the HTTP
 * boundary promotes a rejected field's reason to the response `code`.
 */
export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES] | ValidationCode;

/**
 * Why one field of a request body was rejected.
 *
 * A validation failure is as user-facing as any other error, so the reason travels as a
 * code rather than as prose. The schemas in `schemas.ts` carry these as their Zod
 * messages, and the HTTP boundary promotes the first one to the response's `code` — which
 * is why they are `ErrorCode`s too, and why they share the `validation.` namespace rather
 * than hanging off `error.`.
 */
export const VALIDATION_CODES = {
  nameRequired: 'validation.nameRequired',
  nameTooLong: 'validation.nameTooLong',
  nameSlash: 'validation.nameSlash',
  passwordRequired: 'validation.passwordRequired',
  endpointKeyRequired: 'validation.endpointKeyRequired',
  endpointKeyTooLong: 'validation.endpointKeyTooLong',
  endpointKeySlash: 'validation.endpointKeySlash',
  endpointKeyDuplicate: 'validation.endpointKeyDuplicate',
  endpointBaseUrlRequired: 'validation.endpointBaseUrlRequired',
  apiKeyRequired: 'validation.apiKeyRequired',
  sourceUserRequired: 'validation.sourceUserRequired',
  providerIdSlash: 'validation.providerIdSlash',
  providerIdReserved: 'validation.providerIdReserved',
  selectionRequired: 'validation.selectionRequired',
  baseUrlRequired: 'validation.baseUrlRequired',
  tokenRequired: 'validation.tokenRequired',
} as const;

export type ValidationCode = (typeof VALIDATION_CODES)[keyof typeof VALIDATION_CODES];

/** Whether a Zod message is one of the codes above rather than Zod's own built-in prose. */
export function isValidationCode(value: string): value is ValidationCode {
  return VALIDATION_CODE_SET.has(value);
}

const VALIDATION_CODE_SET: ReadonlySet<string> = new Set(Object.values(VALIDATION_CODES));

/**
 * Values a localized message interpolates. Deliberately primitive: params travel
 * as JSON and are rendered as data, never parsed as further translation keys.
 */
export type MessageParams = Record<string, string | number | boolean>;

/**
 * Non-fatal problems reported alongside a successful result.
 *
 * The standard message triple: services emit `code` and `data`, and the HTTP boundary
 * resolves `msg` against the caller's `Accept-Language`.
 */
export type LocalizedMessage = {
  code: string;
  data?: MessageParams;
  msg?: string;
  /**
   * Verbatim prefix rendered before the translated text, e.g. `codex/my-profile`.
   * It carries user data (harness id and profile name), so it is never translated —
   * that keeps a nested warning's own `code` usable instead of flattening it to prose.
   */
  scope?: string;
};

/** Codes for problems reported next to an otherwise successful response. */
export const WARNING_CODES = {
  envRebuildFailed: 'warning.activation.envRebuildFailed',
  officialEnvRebuildFailed: 'warning.activation.officialEnvRebuildFailed',
  backfillFailed: 'warning.activation.backfillFailed',
  endpointFallback: 'warning.provider.endpointFallback',
  reapplyFailed: 'warning.provider.reapplyFailed',
  syncReapplyFailed: 'warning.sync.activeReapplyFailed',
  transferActiveRestoreFailed: 'warning.transfer.activeRestoreFailed',
  scanProfileGone: 'warning.scan.profileGone',
  scanProfileExists: 'warning.scan.profileExists',
  scanImportFailed: 'warning.scan.importFailed',
  scanPruneFailed: 'warning.scan.pruneFailed',
} as const;

export type WarningCode = (typeof WARNING_CODES)[keyof typeof WARNING_CODES];

/**
 * Codes for the individual doctor checks.
 *
 * A check reports a fact about the local machine, so it needs the same treatment as an
 * error: the server keeps its prose `label` for the CLI, and the code plus `params` let
 * the web UI render the same fact in the viewer's language.
 */
export const DOCTOR_CODES = {
  installFound: 'doctor.check.installFound',
  installMissing: 'doctor.check.installMissing',
  installNotRequired: 'doctor.check.installNotRequired',
  fileMissing: 'doctor.check.fileMissing',
  fileUnreadable: 'doctor.check.fileUnreadable',
  fileUnwritable: 'doctor.check.fileUnwritable',
  filePermissive: 'doctor.check.filePermissive',
  fileOk: 'doctor.check.fileOk',
  parseOk: 'doctor.check.parseOk',
  parseFailed: 'doctor.check.parseFailed',
  parseUnreadable: 'doctor.check.parseUnreadable',
  driftNoProfile: 'doctor.check.driftNoProfile',
  driftInvalid: 'doctor.check.driftInvalid',
  driftMismatch: 'doctor.check.driftMismatch',
  driftInSync: 'doctor.check.driftInSync',
  officialCredentialMissing: 'doctor.check.officialCredentialMissing',
  probeNoProfile: 'doctor.check.probeNoProfile',
  probeOfficialLogin: 'doctor.check.probeOfficialLogin',
  probeMissingCredential: 'doctor.check.probeMissingCredential',
  probeOk: 'doctor.check.probeOk',
  probeFailed: 'doctor.check.probeFailed',
  /** The active model answered a minimal completion, so the route really works. */
  completionOk: 'doctor.check.completionOk',
  /** The endpoint is reachable but its active model would not complete. */
  completionFailed: 'doctor.check.completionFailed',
  /**
   * The same two outcomes replayed from the per-profile cache rather than sent now.
   * Worth saying out loud: "answers" and "answered hours ago" are different claims.
   */
  completionOkCached: 'doctor.check.completionOkCached',
  completionFailedCached: 'doctor.check.completionFailedCached',
  /** A layer above every profile carries entries the manager writes, so its writes do not reach the tool. */
  homePatchOverride: 'doctor.check.homePatchOverride',
  /** The shell a CLI ran in exports the variable with the value the active profile wrote. */
  shellEnvMatches: 'doctor.check.shellEnvMatches',
  /** The shell exports it with another value, so the tool may never see the switch. */
  shellEnvDiffers: 'doctor.check.shellEnvDiffers',
  /** The shell exports a variable the active configuration does not manage. */
  shellEnvUnmanaged: 'doctor.check.shellEnvUnmanaged',
  /** The active profile takes its credential from a variable this shell does not export. */
  shellEnvMissing: 'doctor.check.shellEnvMissing',
} as const;

export type DoctorCode = (typeof DOCTOR_CODES)[keyof typeof DOCTOR_CODES];

/**
 * Codes for the note explaining why a scanned harness offered nothing to import.
 *
 * Same split as everywhere else: the prose stays in `note` for the CLI, the code lets
 * the web UI say it in the viewer's language.
 */
export const SCAN_NOTE_CODES = {
  unsupported: 'scan.note.unsupported',
  noConfigFiles: 'scan.note.noConfigFiles',
  unparsable: 'scan.note.unparsable',
  noCandidates: 'scan.note.noCandidates',
  allManaged: 'scan.note.allManaged',
} as const;

export type ScanNoteCode = (typeof SCAN_NOTE_CODES)[keyof typeof SCAN_NOTE_CODES];

/**
 * Codes for a connectivity probe result.
 *
 * A probe never throws to the HTTP layer for conditions the endpoint itself caused:
 * the outcome travels as a structured result so the UI can render it next to the
 * button that triggered it, and the code — not the prose — is what translates.
 */
export const PROBE_CODES = {
  /** The URL does not parse or its scheme is not http/https. */
  badUrl: 'probe.badUrl',
  /** Nothing to test against: no base URL was supplied or resolvable. */
  missingBaseUrl: 'probe.missingBaseUrl',
  /** No credential was supplied and none could be resolved from the vault or store. */
  missingApiKey: 'probe.missingApiKey',
  /** The request did not answer within the timeout window. */
  timeout: 'probe.timeout',
  /** The request failed before an HTTP response existed (DNS, refused, TLS). */
  networkError: 'probe.networkError',
  /** The endpoint answered 401/403: reachable, but the credential is rejected. */
  unauthorized: 'probe.unauthorized',
  /** The endpoint answered with another non-2xx status. */
  httpError: 'probe.httpError',
  /** A 2xx response arrived but its body is not JSON in any known catalog shape. */
  invalidResponse: 'probe.invalidResponse',
  /** A completion test was asked for but no model id could be resolved to send. */
  missingModel: 'probe.missingModel',
  /** Every candidate completion path answered 404: the endpoint speaks none of them. */
  completionUnsupported: 'probe.completionUnsupported',
  /**
   * The named model refused the completion with a non-2xx status. Distinct from
   * `httpError` because this is the failure the whole test exists to catch: the catalog
   * listed the model and the model itself did not answer, so the prose names it.
   */
  completionHttpError: 'probe.completionHttpError',
  /** A 2xx answer to a completion request whose body is not a completion. */
  completionInvalid: 'probe.completionInvalid',
  /**
   * The endpoint redirected to another origin. The request stops there: the runtime's
   * own redirect handling forwards `x-api-key` to whichever host answers next.
   */
  crossOriginRedirect: 'probe.crossOriginRedirect',
} as const;

export type ProbeCode = (typeof PROBE_CODES)[keyof typeof PROBE_CODES];

/**
 * Upper bound on catalog entries one probe keeps, so a hostile endpoint cannot balloon a
 * response. A catalog reported at exactly this size may have been cut off, so consumers
 * that need the complete list — the template editor prunes selected models against a
 * refreshed catalog — must treat a full page as incomplete rather than authoritative.
 */
export const PROBE_MODEL_LIMIT = 1000;

/**
 * Codes for why the manager cannot take over another local user's configuration.
 *
 * Same split as everywhere else: the server keeps prose in `reason` for the CLI, and
 * the code plus `params` let the web UI explain the block in the viewer's language.
 * These describe the *manager's* authority over an account, not the account itself —
 * running the service as root makes every one of them disappear.
 */
export const USER_BLOCK_CODES = {
  /** The home directory cannot be traversed, so no path inside it can be resolved. */
  homeUnsearchable: 'user.block.homeUnsearchable',
  /** The home directory can be entered but not written, so no store can be created. */
  homeUnwritable: 'user.block.homeUnwritable',
  /** The existing store directory cannot be read or written. */
  storeInaccessible: 'user.block.storeInaccessible',
  /** Files would have to be chowned to another uid, which needs root. */
  ownershipRequiresRoot: 'user.block.ownershipRequiresRoot',
  /** The home directory recorded for the account is gone. */
  homeMissing: 'user.block.homeMissing',
} as const;

export type UserBlockCode = (typeof USER_BLOCK_CODES)[keyof typeof USER_BLOCK_CODES];

/**
 * The catalog path for a message code. Codes live in two shapes: warnings, doctor checks
 * and scan notes already name their catalog namespace, while error codes are bare
 * (`adapter.modelRequired`) and hang off `error.`. The prefixes must stay this specific —
 * `scan.apiKeyRequired` is an error code but `scan.note.unparsable` is not, and a
 * top-level `probe` namespace of UI strings shadows the `probe.*` error codes.
 */
export function catalogKey(code: string): string {
  return DIRECT_NAMESPACES.some((namespace) => code.startsWith(namespace)) ? code : `error.${code}`;
}

export const OPERATION_NOTE_CODES = {
  degradedRollback: 'operations.note.degradedRollback',
  undoneByUser: 'operations.note.undoneByUser',
  recoveredRollback: 'operations.note.recoveredRollback',
  recoveredRollbackFailed: 'operations.note.recoveredRollbackFailed',
} as const;

export type OperationNoteCode = (typeof OPERATION_NOTE_CODES)[keyof typeof OPERATION_NOTE_CODES];

export const FAVORITE_CODES = { result: 'favorite.result' } as const;
const DIRECT_NAMESPACES = [
  'warning.',
  'doctor.check.',
  'scan.note.',
  'operations.note.',
  'favorite.',
  'validation.',
] as const;

/**
 * Whether a string is one of the codes this contract defines.
 *
 * The HTTP boundary walks arbitrary response JSON looking for message nodes to resolve.
 * Membership here is what marks a `code` field as one — a `code` holding anything else
 * (a country, an exit status) is data and must pass through untouched.
 */
export function isMessageCode(value: unknown): value is string {
  return typeof value === 'string' && MESSAGE_CODES.has(value);
}

const MESSAGE_CODES: ReadonlySet<string> = new Set(
  [
    ERROR_CODES,
    FAVORITE_CODES,
    VALIDATION_CODES,
    WARNING_CODES,
    DOCTOR_CODES,
    SCAN_NOTE_CODES,
    OPERATION_NOTE_CODES,
    PROBE_CODES,
    USER_BLOCK_CODES,
  ].flatMap((group) => Object.values(group)),
);
