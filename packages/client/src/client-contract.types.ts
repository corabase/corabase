/**
 * Compile-time assertion that what `createCorabaseClient()` returns is a
 * `CorabaseClient` — the type `<Corabase client={…}>` takes.
 *
 * A plain module under `src`, imported by nothing, for the reason
 * `query-contract.types.ts` gives: `pnpm typecheck` reads `src`, and a type
 * assertion in a jest test is checked by nothing.
 *
 * ## What went wrong that this exists to prevent
 *
 * 0.29.2 added `batch` to `CorabaseSdkData`, and the typed data layer kept
 * picking `collection` alone. A `createCorabaseClient<Database>()` stopped being
 * a `CorabaseClient<Database>`, and every app passing one to `<Corabase>` — the
 * Cloud console among them — stopped compiling. Nothing in this repo passes a
 * typed client anywhere that wants a `CorabaseClient`, so nothing here noticed.
 */
import type { BelongsToDef, CorabaseCallContext, CorabaseClient, CorabaseServerClient, DatabaseOf, TableDef, TableHookProps, TableHooks, ViewDef } from "@corabase/types";
import type { createCorabaseClient, CreateCorabaseClientResult } from "./index";

/**
 * Shaped the way the generator writes one: an `interface` (no implicit index
 * signature, so the typed branch of `TypedDataLayer` is taken) whose entries
 * carry `Row`, `Insert`, `Update` and `Slug`.
 */
interface ContractDatabase {
    orders: {
        Row: { id: string; total: number };
        Insert: { total: number };
        Update: { total?: number };
        Slug: "orders";
    };
    orderItems: {
        Row: { id: string; order_id: string; sku: string };
        Insert: { order_id: string; sku: string };
        Update: { sku?: string };
        Slug: "order_items";
    };
}

declare const typedClient: CreateCorabaseClientResult<ContractDatabase>;
declare const untypedClient: CreateCorabaseClientResult;

export const typedIsACorabaseClient: CorabaseClient<ContractDatabase> = typedClient;
export const untypedIsACorabaseClient: CorabaseClient = untypedClient;

/** `data.batch` takes the accessor names, as `client.batch` does. */
export const typedDataBatch = () => typedClient.data.batch([
    { op: "create", table: "orders", values: { total: 40 }, ref: "order" },
    { op: "create", table: "orderItems", values: { order_id: { $ref: "order.id" }, sku: "A-1" } }
]);

/**
 * `data.table(slug)` is the by-slug accessor, typed from the generated
 * `Database` exactly as the accessor property is: `table("order_items")` is
 * `orderItems`, and a slug the `Database` does not declare falls through to
 * the untyped overload.
 */
export const typedTableBySlug = async () => {
    const { data } = await typedClient.data.table("order_items").find();
    const sku: string = data[0].sku;
    const byAccessor: typeof typedClient.data.orderItems = typedClient.data.table("order_items");
    const untyped = untypedClient.data.table("anything");
    return { sku, byAccessor, untyped };
};

/**
 * The backend's data is addressed as a table: `data.collection(slug)` and the
 * top-level `client.collection(slug)` are gone, with no alias left behind.
 */
export const noCollectionAccessor = () => {
    // @ts-expect-error — `data.collection(slug)` is `data.table(slug)`.
    typedClient.data.collection("orders");
    // @ts-expect-error — the untyped client's `data.collection` is the table named "collection", not a function.
    untypedClient.data.collection("orders");
    // @ts-expect-error — `client.collection(slug)` is `client.table(slug)`.
    typedClient.collection("orders");
};

declare const made: typeof createCorabaseClient;

/** And where the annotation stands on the call itself, which then infers its `DB` from it. */
export const annotatedWhereMade = (): CorabaseClient => made({ baseUrl: "http://localhost" });

/** What 0.43 let a browser client be asked for still compiles; it is deprecated, not gone. */
export function readsTheServerOnlyMembers(client: CreateCorabaseClientResult): unknown[] {
    return [client.sql, client.dataAsAdmin, client.bucket];
}

/** The server's client is a whole one: nothing here needs a `?.` or an `if`. */
export function serverHasEverything(server: CorabaseServerClient): unknown[] {
    return [
        server.functions.invoke, server.rpc, server.call, server.storage.putObject, server.storageRegistry.getOrDefault,
        server.createStorageSource, server.fetchStorageSources, server.admin.listUsers, server.cron.listJobs, server.backups,
        server.schema, server.apiKeys.listKeys, server.personalKeys, server.resolveToken, server.baseUrl.length, server.apiPath.length,
        server.sql, server.dataAsAdmin, server.email.send, server.bucket
    ];
}

/** 0.43 server code that asked for the browser's members compiles too. */
export function readsTheBrowserOnlyMembers(server: CorabaseServerClient): unknown[] {
    return [server.ws, server.setToken?.("t"), server.setAuthTokenGetter?.(async () => null), server.setOnUnauthorized?.(async () => false)];
}

/** The unsubscribe answers whether the callback was still subscribed, as it always did. */
export function unsubscribes(client: CreateCorabaseClientResult): boolean {
    return client.auth.onAuthStateChange(() => undefined)();
}

/** A table hook runs on the server: what the server's client always has needs no `?.`. */
export const inAHook = async ({ context }: TableHookProps): Promise<unknown> => {
    await context.client.functions.invoke("welcome");
    await context.client.email.send({ to: "a@example.com", subject: "s", html: "<p>t</p>" });
    return context.client.storage.getSignedUrl("a.png");
};
export const afterCommitHook: TableHooks["afterCommit"] = async ({ context }) => { await context.client.functions.invoke("welcome"); };
/** A helper of 0.43 takes the hook's context under the older name, and a hook of 0.43 is annotated with it. */
export const handedToAHelper = ({ context }: TableHookProps, helper: (context: CorabaseCallContext) => void): void => helper(context);
export const annotatedHook: TableHooks["afterSave"] = ({ context }: { context: CorabaseCallContext }) => { void context.client.functions?.invoke("welcome"); };

/** A table of the release that writes the `corabase.` brand is a table, and its view is still read-only. */
type Next<D extends { readonly brand: string }, B extends string> = Omit<D, "brand"> & { readonly brand: B };
type Notes = TableDef<"notes", Record<never, never>>;
type Totals = ViewDef<"totals", Record<never, never>>;
export const nextTable = (def: Next<Notes, "corabase.table">): Notes => def;
export const nextView = (def: Next<Totals, "corabase.view">): Totals => def;
export const nextRelation = (def: Next<BelongsToDef, "corabase.relation">): BelongsToDef => def;
export const nextViewTakesNoInsert = (row: DatabaseOf<{ totals: Next<Totals, "corabase.view"> }>["totals"]["Insert"]): never => row;
export const viewTakesNoInsert = (row: DatabaseOf<{ totals: Totals }>["totals"]["Insert"]): never => row;
