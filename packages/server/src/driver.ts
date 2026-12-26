/**
 * `@corabase/server/driver`: what a database driver imports from the server.
 *
 * A driver (`@corabase/server-postgres` is the one Corabase ships) reaches
 * into the server for request validation, access checks, the DDL bootstrapper,
 * errors and logging. This entry names that contract in one place, so a change
 * to it is visible as a change to this file. `test/driver-entry.test.ts` fails
 * when the Postgres driver imports a server name that is not listed here.
 *
 * The root still exports every one of these: a bundle carries its driver,
 * the runtime image supplies the server, and a driver built before this entry
 * existed imports them from the root.
 */
export {
    ApiError,
    BYTES_TAKEN,
    DATABASE_UNAVAILABLE_MESSAGE,
    RUNTIME_DEFAULT_MAX_BODY_SIZE,
    assertFieldOpsValid,
    assertNestedWriteAllowed,
    assertNoFieldOpsOnCreate,
    assertNoUserUpsert,
    assertQueryFieldsReadable,
    assertRelationReadScopes,
    assertRelationWriteScopes,
    assertUserCreationBodyValid,
    assertWriteRequestValid,
    base64Of,
    builtInTableClash,
    builtInTableClashMessage,
    bytesOf,
    clientReadsNewWireShapes,
    compileLoadedSchema,
    createDdlBootstrapper,
    createEmailService,
    createUserThroughAuthTable,
    decideImpersonation,
    declaredErrorAnswer,
    describeMismatch,
    extractUserFromToken,
    getAccessModel,
    isAuthTable,
    isConcurrentDdlRace,
    isDatabaseUnreachable,
    isDuplicateObjectRace,
    leavesUnanswered,
    loadBackendSchema,
    logger,
    rawQueryLoggingEnabled,
    resolveBatchRefs,
    resolveConflictTarget,
    resolveRequireAuth,
    rowETag,
    safeCompare,
    setLogOutput,
    splitFieldOps
} from "./index";
export type {
    AccessTokenPayload,
    AccountAccessState,
    AmbientTransaction,
    AuthRepository,
    CreateUserData,
    DdlBootstrapper,
    EmailConfig,
    EmailService,
    ImpersonationCredential,
    ListGuestsOptions,
    ListUsersOptions,
    MagicLinkTokenInfo,
    MfaChallengeInfo,
    MfaFactor,
    MfaRepository,
    NestedWriteKind,
    PaginatedGuestsResult,
    PaginatedUsersResult,
    ParsedFieldOp,
    PasswordResetTokenInfo,
    PendingEmailChange,
    RefreshTokenInfo,
    RefreshTokenSession,
    ServedTable,
    StorageController,
    TokenRepository,
    UserData,
    UserIdentityData,
    UserRepository
} from "./index";
