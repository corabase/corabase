export {
    AUTH_USERS_TABLE,
    buildCompositeId,
    CALLBACK_REJECTED,
    callbackRefusal,
    chooseRenamedPath,
    compilePolicyExpression,
    compileTableRulePolicies,
    COMPOSITE_ID_SEPARATOR,
    joinCompositeId,
    splitCompositeId,
    CORA_SCHEMA_WITHHELD_TABLES,
    CORABASE_INTERNAL_TABLES,
    CORABASE_USER_ROLE,
    createBatchLoader,
    createConcurrencyLimit,
    createDownloadUrlCache,
    DOWNLOAD_URL_CONCURRENCY,
    evaluatePolicy,
    findAnonymousGrants,
    firstSqlRow,
    getEnumVarName,
    getTableVarName,
    grantExecuteToRequestRolesSql,
    joinDataPath,
    junctionPolicyTable,
    LOAD_REQUEST_ROLES_PLPGSQL,
    normalizeEmail,
    numericKeyPart,
    parseIdValues,
    policyTableFromDescriptor,
    policyTableResolver,
    policyToSecurityRule,
    PROJECT_FILES,
    projectPathCandidates,
    redactSqlLiterals,
    REQUEST_ROLE_CANDIDATES_SQL,
    resetDeprecationWarningsForTests,
    resolveProjectPath,
    resolveTableJunctions,
    resolveUserConfigPath,
    RESUMABLE_UPLOAD_THRESHOLD,
    revokeInternalTableAccess,
    revokeInternalTableSql,
    securityRuleToConditions,
    sortCollectionsBySlug,
    splitDataPath,
    sqlRows,
    tableDefaultPoliciesDisabled,
    tableEffectiveRules,
    tableGeneratedPolicyNames,
    tableInjectedRules,
    tableJunctionRules,
    TENANT_INDEX_REASON,
    tenantSecurityRule,
    toCallbackError,
    untrustedEnvelope,
    uploadResumable,
    USER_CONFIG_DIR,
    warnDeprecated,
    warnOnTableDdl,
    withheldTablesIn
} from "./util";
export type {
    AnonymousGrantRisk,
    BatchLoaderOptions,
    ChosenRenamedPath,
    ClaimCastType,
    CompiledRulePolicy,
    DownloadMetadataBatchEntry,
    DownloadUrlCache,
    DownloadUrlCacheOptions,
    ManyToManyDescriptor,
    PathProbe,
    PolicyColumn,
    PolicyCompileOptions,
    PolicyConditionSite,
    PolicyEvalContext,
    PolicyTable,
    PrimaryKeyInfo,
    ProjectFileKind,
    RenamedFileName,
    ResolvedDownload,
    ResolvePolicyTable,
    ResumableUploadOptions,
    ResumableUploadOutcome,
    ResumableUploadResponse,
    ResumableUploadSend,
    RuleConditions,
    RulePolicyCompileOptions,
    RulePolicySwitches,
    TableJunction,
    TableJunctionEndpoint,
    TableJunctionSide,
    TriState
} from "./util";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    admitsEveryAdminRequest,
    DEFAULT_DOWNLOAD_URL_CACHE_ENTRIES,
    DOWNLOAD_METADATA_BATCH_MAX,
    embedParentExpression,
    findTableDdl,
    junctionRules,
    policyConditionToExpression,
    policyShorthandColumns,
    requiresServerOrAdmin,
    sqlToPolicy,
    tableDdlMessage,
    tenantPolicyName,
    tenantScopeExpression
} from "./util";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export type {
    PolicyJunction,
    PolicyJunctionEndpoint,
    TableDdl
} from "./util";
export {
    ADMIN_ROLE,
    authSecretsMissingExclusion,
    canReadWithAccess,
    canWriteWithAccess,
    DEFAULT_SOFT_DELETE_FIELD,
    unknownAggregateField,
    unknownFilterField,
    unknownIncludeRelation,
    unknownOrderByField,
    unknownProjectionField,
    unknownRelationTargetField,
    unknownVectorProperty
} from "./collections";
export type {
    AuthSecretCandidate,
    FieldViewer,
    UnknownFieldAnswer
} from "./collections";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    AUTH_SECRET_NAMES
} from "./collections";
export {
    buildSdkData
} from "./data/sdk-data";
export type {
    SdkDataOptions
} from "./data/sdk-data";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    aggregateAlias
} from "./data/sdk-data";
export {
    createDriverTableRows
} from "./data/driver-rows";
export type {
    DriverRowPage,
    DriverTableRows,
    DriverTableRowsOptions
} from "./data/driver-rows";
export {
    createCallContext
} from "./data/call-context";
export {
    createAccessorSlugResolver,
    toCamelCase,
    toPascalCase,
    toSafeIdentifier,
    toTableAccessor
} from "./data/table-accessor";
export {
    etagOf,
    withETag
} from "./data/row-etag";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    ETAG_KEY
} from "./data/row-etag";
export {
    buildRoutedSdkData
} from "./data/buildRoutedSdkData";
export type {
    RoutableSdkData,
    RoutedSdkDataParams
} from "./data/buildRoutedSdkData";
export {
    createDataSourceRegistry,
    relationalCollections,
    resolveDataSource
} from "./data/resolveDataSource";
export type {
    DataSourceRegistry,
    DataSourceResolvable
} from "./data/resolveDataSource";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    isRelationalCollection
} from "./data/resolveDataSource";
export {
    and,
    cond,
    not,
    or
} from "./data/query_builder";
export {
    collectAllPages,
    CorabasePaginationError,
    PAGE_WITH_OFFSET_MESSAGE,
    paginateFind,
    resolveFindWindow
} from "./data/paginate";
export type {
    PageFinder,
    PaginationErrorCode
} from "./data/paginate";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    createPaginationHelpers,
    DEFAULT_FIND_ALL_MAX_ROWS,
    DEFAULT_MAX_PAGES,
    DEFAULT_PAGE_SIZE
} from "./data/paginate";
/** Shared by the framework's own packages, so their types need it; not part of the public API. */
export { uncodedConnectionFailure } from "./util/connection-failures";
/** Shared by the framework's own packages, so their types need it; not part of the public API. */
export { tenantBypassRoles } from "./util/tenant";
export {
    CursorError,
    CursorMismatchError,
    cursorToStartAfter,
    decodeCursor,
    encodeCursor,
    reconcileCursorOrder
} from "./data/cursor";
export type {
    DecodedCursor
} from "./data/cursor";
export {
    deserializeInclude,
    IncludeSpecError,
    mergeIncludeSpecs,
    normalizeInclude,
    serializeInclude
} from "./data/include-spec";
export type {
    IncludeNode,
    NormalizedInclude
} from "./data/include-spec";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    denormalizeInclude,
    includePaths,
    topLevelIncludeNames
} from "./data/include-spec";
// Moved to `@corabase/types`, so `@corabase/server/schema` can serve `composeTableHooks`.
export { toFilterTuples, type FilterTuple } from "@corabase/types";
export {
    deserializeFilter,
    deserializeLogicalCondition,
    RESERVED_QUERY_KEYS,
    serializeFilter,
    serializeLogicalCondition,
    UnknownFilterOperatorError
} from "./data/filter-dialect";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    MAX_LOGICAL_NESTING_DEPTH
} from "./data/filter-dialect";
export { toVectorSearchParams } from "./data/vector-search";
export {
    normalizeDriverOrderBy,
    normalizeOrderBy,
    OrderBySpecError,
    parseOrderBySpecStrict,
    serializeOrderBy
} from "./data/sort-dialect";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    deserializeOrderBy,
    deserializeOrderByList,
    primaryOrderBy
} from "./data/sort-dialect";
export {
    CORABASE_INTERNAL_PREFIXES,
    CORABASE_INTERNAL_SCHEMAS,
    detectJunctionTables,
    isCorabaseInternalTable,
    JUNCTION_TABLES_SQL
} from "./table-classification";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    classifyTable
} from "./table-classification";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export type {
    TableCategory
} from "./table-classification";
export {
    compileDescribedTables,
    compiledTable,
    compileSchema,
    compileTable,
    compileTableDescriptors,
    compileTables,
    composeTableHooks,
    customSqlTypeProblem,
    DEFAULT_SCHEMA_SPECIFIER,
    describeProjectCode,
    enumIdentifier,
    isSchemaDefinitionError,
    listProjectCode,
    printColumn,
    printImportLines,
    printIndexModule,
    printRelation,
    printRls,
    printSchemaValue,
    printTableModule,
    printTableSource,
    rollupChildColumn,
    rollupConditionExpression,
    rollupConditionFields,
    SchemaDefinitionError,
    TABLE_KEY_ORDER,
    tableCheckColumnKeys,
    tableDefsFromDescriptors,
    tableIdentifier
} from "./schema";
export type {
    AnySchemaDef,
    CompileSchemaOptions,
    CompileTablesOptions,
    HookTiming,
    PrintableTable,
    PrintColumnOptions,
    PrintedImports,
    PrintedTable,
    PrintedTableImport,
    PrintIndexModuleOptions,
    PrintRelationContext,
    PrintTableOptions,
    PrintTarget,
    PrintTargetResolver,
    ProjectCodeEntry,
    ProjectCodeSources,
    SchemaBuilderName,
    SchemaDefinitionProblem,
    TableDefsFromDescriptorsOptions,
    TableHookName,
    TableSources
} from "./schema";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    checkColumnMask,
    checkRollups,
    COLUMN_MODIFIER_ORDER,
    columnDefOfDescriptor,
    compileTableChecks,
    describeColumn,
    hookTiming,
    joinTransformPath,
    listTransforms,
    printByteSize,
    printIndexes,
    printJsonShape,
    printSqlTemplate,
    rawPlaceholders,
    ROLLUP_BODY_TAG,
    rollupConditionProblems,
    tableDescriptorProblems,
    TablePrintError,
    VIEW_KEY_ORDER
} from "./schema";
export {
    anonymousWriteRefusedBy,
    apiHiddenKeys,
    applyCreateDefaults,
    applyStamps,
    arrayElementType,
    boundKeyColumn,
    canReadColumn,
    canReadRelation,
    canWriteColumn,
    canWriteRelation,
    checkTableOperation,
    columnAccess,
    columnByKey,
    columnBySqlName,
    columnMaps,
    columnNameOf,
    createStampKeys,
    databaseOwnsDefault,
    declaredSchemaOf,
    fieldOperationBounds,
    fieldOperationKind,
    firstDuplicate,
    formatJsonPath,
    hasColumnAccessRules,
    hasColumnMasks,
    hasJoinAccessRules,
    includableRelations,
    isColumnFieldOperation,
    isIlikeSearchable,
    isIntegerFamilyType,
    isJsNumberType,
    isSoftDeleteRestore,
    keyAddressInfoOf,
    keyColumns,
    keyForColumn,
    maskedColumns,
    maskValue,
    normalizeText,
    normalizeWriteValues,
    pivotTable,
    queryableColumnKeys,
    referencesUsers,
    relationJoinColumns,
    relationOf,
    relationsOfKind,
    restCodecOf,
    restrictedKeys,
    softDeleteColumn,
    sortTablesBySlug,
    stampModifier,
    storageAt,
    storagePositions,
    tenantOf,
    textMaxLength,
    UNSERVED_TABLE,
    updateStampKeys,
    userReferencePositions,
    validationPattern,
    valueCodecOf,
    valueCodecOfType,
    vectorColumnKeys,
    viaJoinTableNames
} from "./table";
export type {
    ArrayOperationBounds,
    CheckTableOperationOptions,
    FieldOperationBounds,
    FieldOperationKind,
    KeyIdentity,
    NumberOperationBounds,
    RelatedTables,
    RelationOfKind,
    RestCodec,
    RlsCaller,
    StampContext,
    StoragePosition,
    TableKeyColumn,
    UserReferencePosition,
    ValueCodec
} from "./table";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    belongsToForColumn,
    DEFAULT_MASK_FILL,
    defaultOnCreate,
    isByteaType,
    isDateOnlyType,
    isEnumType,
    isGeopointColumn,
    isInstantType,
    isNativeArrayType,
    isSerialType,
    isTimeOfDayType,
    isVectorType,
    keyAddressInfo,
    keyColumnOf,
    stampOf
} from "./table";
export {
    getColumnName,
    isAddressableId,
    requireCallbackClient,
    resolveTenantWrite
} from "./runtime";
export type {
    TenantWriteDecision,
    TenantWriteInput,
    TenantWriteRefusal
} from "./runtime";
export {
    CLAUDE_CONNECTORS_URL,
    claudeCodeAddArgs,
    claudeCodeAddCommand,
    cursorInstallLink,
    defaultMcpServerName,
    genericMcpConfig,
    isLoopbackUrl,
    MCP_CLIENT_KEYS,
    MCP_METADATA_PATH,
    MCP_REMOTE_ONLY_CLIENTS,
    mcpUrlFromMetadata,
    vscodeInstallLink
} from "./mcp/connect-links";
export type {
    McpClientKey
} from "./mcp/connect-links";
