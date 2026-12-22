/**
 * `@corabase/server/schema` — what a `backend/schema/*.ts` file imports.
 *
 * The table builders, the policy expression builder, the authoring types, the
 * resource declarations a `backend/resources.ts` file writes (`database`,
 * `bucket`, `queue`, `topic`), `composeTableHooks` and the `StorageAuthorize`
 * types, re-exported from `@corabase/types`, and nothing else: importing this entry
 * evaluates no server module. A schema file must load in `cora db generate`
 * without booting a server, and a frontend must be able to
 * `import type { posts } from "../backend/schema"` with no server runtime in
 * its bundle. `test/schema-subpath-graph.test.ts` holds that line.
 *
 * ```ts
 * import { defineTable, col, rel, policy } from "@corabase/server/schema";
 * ```
 *
 * @module
 */
export { defineTable, defineAuthTable, defineView, col, rel, json, pgEnum, sql, policy, isTableDef, isViewDef, defineRpc } from "@corabase/types";
/** @internal Not part of the public API; kept at runtime for deployed bundles. */
export { isAuthTableDef, isRpcDef } from "@corabase/types";

// What `backend/resources.ts` declares — databases, buckets, queues and
// topics — and the hook combiner a table's `hooks` is built with.
export { database, bucket, queue, topic, composeTableHooks } from "@corabase/types";
export type {
    DatabaseOptions,
    DatabaseHandle,
    BucketOptions,
    BucketHandle,
    QueueOptions,
    QueueHandle,
    TopicOptions,
    TopicHandle,
    // Storage access, as a project's `backend/storage.ts` writes it.
    StorageAuthorize,
    StorageAuthorizeContext,
    StorageAuthorizeUser,
    StorageAuthorizeData,
    StorageOperation
} from "@corabase/types";

export type {
    // Tables and views as authored.
    TableDef,
    TableConfig,
    AuthTableConfig,
    AuthTableOptions,
    ViewDef,
    ViewConfig,
    AnyTableDef,
    AnyViewDef,
    // SQL functions exposed at `/api/rpc/<name>`.
    RpcDef,
    RpcConfig,
    RpcAccess,
    RpcArgs,
    RpcArgsShape,
    RpcRateLimit,
    AnyRpcDef,
    ColumnsShape,
    RelationsShape,
    RlsPosture,
    DefaultRls,
    TableIndex,
    TableIndexKey,
    TableIndexPredicate,
    TableTenant,
    // Hooks.
    TableHooks,
    TableHookContext,
    TableHookProps,
    TableBeforeQueryProps,
    TableAfterReadProps,
    TableBeforeSaveProps,
    TableAfterSaveProps,
    TableAfterSaveErrorProps,
    TableDeleteProps,
    TableRow,
    ColumnTransform,
    // Drizzle-spelled column helpers.
    PgEnum,
    SqlTemplate,
    ColumnBeforeSaveProps,
    ColumnAfterReadProps,
    // `.rollup()`: an aggregate over a hasMany relation, kept by the database.
    RollupOptions,
    RollupAggregate,
    RollupDescriptor,
    // Row types.
    InferRow,
    InferInsert,
    InferUpdate,
    // What the backend compiles a table to, and serves.
    TableDescriptor,
    ColumnDescriptor,
    RelationDescriptor,
    RlsDescriptor,
    // Security rules and the policy expressions they are written in.
    SecurityRule,
    SecurityOperation,
    PolicyExpression,
    PolicyCondition,
    PolicyShorthand,
    PolicyOperand
} from "@corabase/types";
