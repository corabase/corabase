/**
 * Compile-time assertion that a consumer can name, from `@corabase/client`
 * alone, the types its own calls are written in.
 *
 * A plain module under `src`, imported by nothing, for the reason
 * `query-contract.types.ts` gives: `pnpm typecheck` reads `src`, and a type
 * assertion in a jest test is checked by nothing. A browser app installs this
 * package only, so an argument type missing from the barrel is one it has to
 * spell out by hand or reach into a package it never installed.
 */
import type {
    AggregateMeta,
    AggregateParams,
    AggregateResult,
    AggregateRow,
    AggregateSelect,
    FieldPath,
    FilterCondition,
    FilterConditionFor,
    FilterValues,
    FindParams,
    IncludeOf,
    IncludeOptions,
    IncludeSpec,
    CreateCorabaseClientResult,
    InsertOf,
    LogicalCondition,
    LogicalConditionFor,
    OrderBySpec,
    QueryComputedFields,
    RestoreOptions,
    RowOf,
    StorageSource,
    ClientStorageSource,
    ClientUploadFileProps,
    UploadFileResult,
    TrashClient,
    UpdateOf,
    WhereConditionFor,
    WhereFilterOp,
    WhereFor,
    WhereValueFor,
    WriteOptions
} from "./index";

export type ConsumerCanName = [
    AggregateMeta, AggregateParams, AggregateResult, AggregateRow, AggregateSelect,
    FieldPath, FilterCondition, FilterValues<string>, IncludeOptions, IncludeSpec,
    InsertOf<Record<string, unknown>>, LogicalCondition, OrderBySpec,
    FilterConditionFor<Record<string, unknown>>, LogicalConditionFor<Record<string, unknown>>, QueryComputedFields,
    RowOf<Record<string, unknown>>, StorageSource, ClientStorageSource, ClientUploadFileProps, UploadFileResult, UpdateOf<Record<string, unknown>>,
    WhereConditionFor<string>, WhereFilterOp, WhereFor<Record<string, unknown>>,
    WhereValueFor<"==", string>, WriteOptions,
    RestoreOptions, TrashClient
];

interface Generated {
    posts: {
        Row: { id: string; title: string; tags?: Generated["tags"]["Row"][] };
        Insert: { title: string };
        Update: { title?: string };
        Relations: { tags: "tags" };
    };
    tags: {
        Row: { id: string; label: string };
        Insert: { label: string };
        Update: { label?: string };
        Relations: Record<never, never>;
    };
}
type PostsQuery = FindParams<RowOf<Generated["posts"]>, IncludeOf<Generated["posts"], Generated>>;

/** Parameters held in a variable reach a typed client, their relations still checked. */
export const heldParams = (client: CreateCorabaseClientResult<Generated>, params: PostsQuery) => {
    client.data.posts.listen(params, () => undefined);
    return client.data.posts.find(params);
};
// @ts-expect-error `tag` is not a relation of posts
export const misspelled: PostsQuery = { include: ["tag"] };
