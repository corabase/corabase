/**
 * `@corabase/common/migrate` — the migration from the legacy collection model
 * to tables.
 *
 * - `legacy-model`: the pre-0.31 authoring types, frozen at 0.30 — the input
 *   format of `cora migrate collections-to-tables` (every name `Legacy…`).
 * - the lift: `collectionsToTableDefs` / `collectionToTableDef`, a legacy
 *   collection rewritten as the table definition it is, with a structured note
 *   for every field it does not carry; and the rule-spelling translation.
 * - `defineLegacyCollection`: an identity that types a fixture literal against
 *   the frozen model.
 *
 * A subpath of its own, not the package root: nothing at runtime may import
 * it. The codemod, the migration scripts and tests do.
 *
 * @module
 */
export {
    isLegacyPostgresCollection,
    LEGACY_ADMIN_COLLECTION_KEYS,
    LEGACY_ADMIN_PROPERTY_KEYS
} from "./legacy-model";
export type {
    LegacyAdminCollectionKey,
    LegacyAdminCollectionOptions,
    LegacyAdminPropertyKey,
    LegacyAdminPropertyOptions,
    LegacyAfterDeleteProps,
    LegacyAfterReadProps,
    LegacyAfterSaveErrorProps,
    LegacyAfterSaveProps,
    LegacyAnyCollectionConfig,
    LegacyArrayProperty,
    LegacyArrayPropertyValidationSchema,
    LegacyAuthCollectionConfig,
    LegacyAuthState,
    LegacyBaseCollectionConfig,
    LegacyBaseProperty,
    LegacyBeforeDeleteProps,
    LegacyBeforeQueryProps,
    LegacyBeforeSaveProps,
    LegacyBelongsToRelation,
    LegacyBinaryProperty,
    LegacyBooleanProperty,
    LegacyBrinIndex,
    LegacyBtreeIndex,
    LegacyCollectionCallbacks,
    LegacyCollectionConfig,
    LegacyCollectionIndex,
    LegacyCollectionTenantConfig,
    LegacyCollectionView,
    LegacyColorHue,
    LegacyColorKey,
    LegacyColorScheme,
    LegacyConditionRule,
    LegacyDateProperty,
    LegacyDatePropertyValidationSchema,
    LegacyEntityReferenceValue,
    LegacyEntityRelationValue,
    LegacyEnumValueConditions,
    LegacyEnumValueConfig,
    LegacyEnumValues,
    LegacyFieldAccess,
    LegacyFileType,
    LegacyFirebaseCollectionConfig,
    LegacyFirebaseProperties,
    LegacyFirebaseProperty,
    LegacyGeopointProperty,
    LegacyGeoPointValue,
    LegacyGinIndex,
    LegacyHasManyRelation,
    LegacyHasOneRelation,
    LegacyImageResize,
    LegacyIndexKey,
    LegacyIndexPredicate,
    LegacyJoinCondition,
    LegacyJoinStep,
    LegacyJsonLogicRule,
    LegacyJsonValue,
    LegacyManyToManyRelation,
    LegacyMapProperty,
    LegacyNumberProperty,
    LegacyNumberPropertyValidationSchema,
    LegacyOnAction,
    LegacyPostgresCollectionConfig,
    LegacyPostgresProperties,
    LegacyPostgresProperty,
    LegacyProperties,
    LegacyProperty,
    LegacyPropertyBuilderProps,
    LegacyPropertyCallbacks,
    LegacyPropertyConditions,
    LegacyPropertyValidationSchema,
    LegacyQueryNarrowing,
    LegacyReadOperation,
    LegacyReadQuery,
    LegacyReferenceProperty,
    LegacyRelation,
    LegacyRelationBase,
    LegacyRelationProperty,
    LegacyResolvedBelongsTo,
    LegacyResolvedHasMany,
    LegacyResolvedHasOne,
    LegacyResolvedManyToMany,
    LegacyResolvedRelation,
    LegacyResolvedRelationBase,
    LegacyResolvedVia,
    LegacySqlExpression,
    LegacyStorageConfig,
    LegacyStorageFunction,
    LegacyStringProperty,
    LegacyStringPropertyValidationSchema,
    LegacyUnorderedIndexKey,
    LegacyUploadedFileContext,
    LegacyVectorDistance,
    LegacyVectorIndexConfig,
    LegacyVectorProperty,
    LegacyVectorValue,
    LegacyViaRelation,
    LegacyWithAdminCollectionConfig,
    LegacyWithAdminDynamicProps,
    LegacyWithAdminFirebaseCollectionConfig,
    LegacyWithAdminPostgresCollectionConfig,
    LegacyWithAdminProperties,
    LegacyWithAdminProperty
} from "./legacy-model";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export type {
    LegacyDataType,
    LegacyRelationKind
} from "./legacy-model";
export {
    legacyTableName,
    resolveLegacyCollectionRelations,
    resolveLegacyRelation
} from "./legacy-relations";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export {
    findLegacyRelation,
    legacyFieldKeyForColumn
} from "./legacy-relations";
export {
    collectionsToTableDefs,
    collectionToTableDef
} from "./lift-collection";
export type {
    LiftNote,
    LiftNoteKind,
    LiftOptions,
    LiftResult
} from "./lift-collection";
export {
    liftRuleSpelling,
    liftTenantSourceSpelling
} from "./lift-rule-spelling";
export {
    defineLegacyCollection
} from "./define-legacy-collection";
export type {
    DefinedLegacyCollection
} from "./define-legacy-collection";
