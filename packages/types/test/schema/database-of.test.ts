import { col, defineTable, defineView, rel } from "../../src/schema";
import type { DatabaseOf, TableAccessorOf } from "../../src/schema";
import type * as specSchema from "./fixtures/spec-posts.schema";
import type { Database as GeneratedSpecDatabase } from "./fixtures/spec-posts.database";

/**
 * `DatabaseOf<typeof import("./schema")>`: the generated `Database`'s shape,
 * typed straight from a schema module with no codegen run.
 *
 * Checked by `tsc` (this directory is in `tsconfig.tests.json`; `pnpm
 * check:ts-expect-error-coverage` holds it there): an `Equal<…>` or a
 * `Mutual<…>` that stops holding, or a `@ts-expect-error` whose line starts
 * compiling, fails the typecheck. Nothing here runs but the one test below.
 */

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
/** Each assignable to the other. */
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
/** `A` assignable to `B`. */
type Assignable<A, B> = [A] extends [B] ? true : false;
/** Compiles only when its argument is `true`. */
function assertType<T extends true>(_proof?: T): void {
    void _proof;
}

// ── The spec's §4.1 schema, against what `cora generate-sdk` writes for it ──

type Spec = DatabaseOf<typeof specSchema>;
type Generated = GeneratedSpecDatabase;

/**
 * The keys of a `posts` block the type system knows exactly: every declared
 * column but `metadata` — a `col.jsonb().$type<T>()` document, whose `T` the
 * descriptor (so the generated file) does not carry: it is typed there as an
 * open record — and none of the relation side.
 */
type ExactPostKeys = Exclude<keyof Generated["posts"]["Update"] & keyof Spec["posts"]["Update"], "metadata" | "authorId" | "author" | "tags"> | "id";
/** Those of a create: `orgId`, the tenant, is optional in the generated file alone. */
type ExactInsertKeys = Exclude<ExactPostKeys, "orgId">;
type Known<Block, Keys extends PropertyKey> = Pick<Block, Extract<keyof Block, Keys>>;
/** The relation side: the derived `authorId`, the `author` link and the `tags` membership. */
type RelationKeys = "authorId" | "author" | "tags";

export function specAgreement(): void {
    // One entry per table, under the same accessors, with the same slugs.
    assertType<Equal<keyof Spec, keyof Generated>>();
    assertType<Equal<Spec["posts"]["Slug"], Generated["posts"]["Slug"]>>();
    assertType<Equal<Spec["users"]["Slug"], "users">>();

    // Row, Insert and Update agree both ways on every column the type knows.
    assertType<Mutual<Known<Spec["posts"]["Row"], ExactPostKeys>, Known<Generated["posts"]["Row"], ExactPostKeys>>>();
    assertType<Mutual<Known<Spec["posts"]["Insert"], ExactInsertKeys>, Known<Generated["posts"]["Insert"], ExactInsertKeys>>>();
    assertType<Mutual<Known<Spec["posts"]["Update"], ExactPostKeys>, Known<Generated["posts"]["Update"], ExactPostKeys>>>();
    // …and on the whole of the tables without relations or documents.
    assertType<Mutual<Spec["tags"]["Row"], Generated["tags"]["Row"]>>();
    assertType<Mutual<Spec["tags"]["Insert"], Generated["tags"]["Insert"]>>();
    assertType<Mutual<Spec["tags"]["Update"], Generated["tags"]["Update"]>>();
    assertType<Mutual<Spec["users"]["Row"], Generated["users"]["Row"]>>();
    assertType<Mutual<Spec["users"]["Insert"], Generated["users"]["Insert"]>>();
    assertType<Mutual<Spec["users"]["Update"], Generated["users"]["Update"]>>();

    // The relation side is looser — a target's key and row are behind an
    // untyped thunk — so everything the generated file accepts, `DatabaseOf`
    // accepts: the generated types are a refinement of it.
    assertType<Assignable<Known<Generated["posts"]["Row"], RelationKeys>, Known<Spec["posts"]["Row"], RelationKeys>>>();
    assertType<Assignable<Generated["posts"]["Insert"] & { orgId: string }, Omit<Spec["posts"]["Insert"], "metadata">>>();
    assertType<Assignable<Omit<Generated["posts"]["Update"], "metadata">, Omit<Spec["posts"]["Update"], "metadata">>>();
    // The same relation names, a required link non-null on Row.
    assertType<Equal<keyof Spec["posts"]["Relations"], keyof Generated["posts"]["Relations"]>>();
    assertType<Equal<Spec["posts"]["Row"]["authorId"], string | number>>();
    // `metadata` is the one column the static type knows better than the descriptor.
    assertType<Equal<Spec["posts"]["Row"]["metadata"], { seoTitle?: string; canonicalUrl?: string } | null | undefined>>();
}

export function specRequiredLink(insert: (row: Spec["posts"]["Insert"]) => void): void {
    const base = { title: "t", slug: "s", orgId: "o" };
    insert({ ...base, authorId: "u" });
    insert({ ...base, author: "u" });
    // @ts-expect-error — a NOT NULL derived link must be named, by either name
    insert({ ...base });
    // @ts-expect-error — `title` is NOT NULL with no default
    insert({ slug: "s", orgId: "o", author: "u" });
    insert({ ...base, author: "u", tags: ["t1", { id: "t2", _pivot: { sortOrder: 1 } }] });
    // @ts-expect-error — `sortOrder` is an integer
    insert({ ...base, author: "u", tags: [{ id: "t2", _pivot: { sortOrder: "1" } }] });
}

// ── What it reads of a module, and of each table ──────────────────────────────

const authors = defineTable("authors", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        name: col.text().notNull(),
        secret: col.text().private(),
        computed: col.text().readOnly()
    },
    relations: {
        posts: rel.hasMany(() => blogPosts, { foreignKey: "author_id" }),
        profile: rel.hasOne(() => blogPosts)
    },
    rls: "admin-only"
});

const blogPosts = defineTable("blog_posts", {
    slug: "my-posts",
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        // A declared key column, under the key the link derives.
        editorId: col.integer().private()
    },
    relations: {
        author: rel.belongsTo(() => authors),
        editor: rel.belongsTo(() => authors),
        loose: rel.belongsTo(() => authors, { constraint: false, index: false })
    },
    rls: "admin-only"
});

const titles = defineView("post_titles", {
    query: "select id from blog_posts",
    columns: { id: col.uuid().primaryKey() }
});

const reservedTable = defineTable("table", {
    table: "table_rows",
    columns: { id: col.uuid().primaryKey() },
    rls: "admin-only"
});

/** A schema module: tables, a view, and exports that are none of them. */
declare const moduleNamespace: {
    authors: typeof authors;
    blogPosts: typeof blogPosts;
    titles: typeof titles;
    reservedTable: typeof reservedTable;
    defaultRls: "admin-only";
    helper: () => string;
};
type Db = DatabaseOf<typeof moduleNamespace>;

export function moduleShape(): void {
    // Keyed by the accessor of each slug; non-table exports ignored; a
    // reserved accessor renamed as codegen renames it.
    assertType<Equal<keyof Db, "authors" | "myPosts" | "postTitles" | "tableTable">>();
    assertType<Equal<Db["myPosts"]["Slug"], "my-posts">>();
    assertType<Equal<TableAccessorOf<"order_items">, "orderItems">>();
    assertType<Equal<TableAccessorOf<"my-notes">, "myNotes">>();
    assertType<Equal<TableAccessorOf<"PRIVATE_NOTES">, "privateNotes">>();
    assertType<Equal<TableAccessorOf<"then">, "thenTable">>();

    // A view is read, never written.
    assertType<Equal<Db["postTitles"]["Insert"], never>>();
    assertType<Equal<Db["postTitles"]["Update"], never>>();
    assertType<Equal<Db["postTitles"]["Row"], { id: string }>>();

    // Private off every block; read-only off the writes.
    assertType<Equal<"secret" extends keyof Db["authors"]["Row"] ? true : false, false>>();
    assertType<Equal<"computed" extends keyof Db["authors"]["Row"] ? true : false, true>>();
    assertType<Equal<"computed" extends keyof Db["authors"]["Insert"] ? true : false, false>>();
    assertType<Equal<"id" extends keyof Db["authors"]["Update"] ? true : false, false>>();

    // Relations by name and cardinality; the included row is an open record.
    assertType<Equal<Db["authors"]["Row"]["posts"], Record<string, unknown>[] | undefined>>();
    // A to-one is null where there is no row to serve; a to-many is empty.
    assertType<Equal<Db["authors"]["Row"]["profile"], Record<string, unknown> | null | undefined>>();
    assertType<Equal<Db["myPosts"]["Row"]["author"], Record<string, unknown> | null | undefined>>();
    assertType<Equal<keyof Db["authors"]["Relations"], "posts" | "profile">>();

    // A derived link: its key nullable and optional; written by either name.
    assertType<Equal<Db["myPosts"]["Row"]["authorId"], string | number | null | undefined>>();
    assertType<Equal<"author" extends keyof Db["myPosts"]["Insert"] ? true : false, true>>();
    // A link whose key column is private goes with it: not includable, not written by name.
    assertType<Equal<"editor" extends keyof Db["myPosts"]["Relations"] ? true : false, false>>();
    assertType<Equal<"editor" extends keyof Db["myPosts"]["Insert"] ? true : false, false>>();
    // An unconstrained link is written by its key alone.
    assertType<Equal<"loose" extends keyof Db["myPosts"]["Insert"] ? true : false, false>>();
    assertType<Equal<"looseId" extends keyof Db["myPosts"]["Insert"] ? true : false, true>>();
}

// A relation's own rules, as the server applies them: `private: true` is off
// the wire, an empty `access.read` refuses every include, an empty
// `access.write` every write through it.
const vaults = defineTable("vaults", {
    columns: { id: col.uuid().primaryKey(), ownerId: col.uuid(), keeperId: col.uuid() },
    rls: "admin-only"
});
const owners = defineTable("owners", {
    columns: { id: col.uuid().primaryKey() },
    relations: {
        hidden: rel.hasMany(() => vaults, { foreignKey: "owner_id", private: true }),
        unreadable: rel.hasOne(() => vaults, { foreignKey: "keeper_id", access: { read: [] } }),
        frozen: rel.hasMany(() => vaults, { foreignKey: "owner_id", access: { write: [] } }),
        guardian: rel.belongsTo(() => vaults, { private: true, notNull: true }),
        open: rel.hasMany(() => vaults, { foreignKey: "owner_id", access: { read: ["admin"], write: ["admin"] } })
    },
    rls: "admin-only"
});
declare const guardedModule: { vaults: typeof vaults; owners: typeof owners };
type Guarded = DatabaseOf<typeof guardedModule>["owners"];

export function relationRules(): void {
    type Has<Block, K extends string> = K extends keyof Block ? true : false;
    // Private: off every block. The derived key column stays, written by its key alone.
    assertType<Equal<Has<Guarded["Row"], "hidden">, false>>();
    assertType<Equal<Has<Guarded["Relations"], "hidden">, false>>();
    assertType<Equal<Has<Guarded["Insert"], "hidden">, false>>();
    assertType<Equal<Has<Guarded["Update"], "hidden">, false>>();
    assertType<Equal<Has<Guarded["Relations"], "guardian">, false>>();
    assertType<Equal<Has<Guarded["Row"], "guardian">, false>>();
    assertType<Equal<Has<Guarded["Update"], "guardian">, false>>();
    assertType<Equal<Has<Guarded["Row"], "guardianId">, true>>();
    assertType<Mutual<Guarded["Insert"], { id: string; guardianId: string | number; open?: Array<string | number | { id: string | number }>; unreadable?: string | number | null }>>();
    // Nobody may read: not includable, still written as its `access.write` says.
    assertType<Equal<Has<Guarded["Row"], "unreadable">, false>>();
    assertType<Equal<Has<Guarded["Relations"], "unreadable">, false>>();
    assertType<Equal<Has<Guarded["Update"], "unreadable">, true>>();
    // Nobody may write: off the writes, still includable.
    assertType<Equal<Has<Guarded["Insert"], "frozen">, false>>();
    assertType<Equal<Has<Guarded["Update"], "frozen">, false>>();
    assertType<Equal<Has<Guarded["Relations"], "frozen">, true>>();
    // Rules naming roles: everywhere.
    assertType<Equal<Has<Guarded["Relations"], "open">, true>>();
    assertType<Equal<Has<Guarded["Insert"], "open">, true>>();
}

// A derived foreign key is typed under the key the server serves it as, or, where
// its singularizing or lower-casing decides that key, not at all.
const linked = defineTable("linked", {
    columns: { id: col.uuid().primaryKey() },
    relations: {
        author_two: rel.belongsTo(() => owners),
        boss: rel.belongsTo(() => owners),
        series: rel.belongsTo(() => owners),
        campus: rel.belongsTo(() => owners),
        URLRef: rel.belongsTo(() => owners),
        children: rel.belongsTo(() => owners),
        socialMedia: rel.belongsTo(() => owners),
        data: rel.belongsTo(() => owners),
        office: rel.belongsTo(() => owners),
        status: rel.belongsTo(() => owners, { localKey: "status_id" })
    },
    rls: "admin-only"
});
declare const linkedModule: { owners: typeof owners; linked: typeof linked };
type LinkedKeys = Extract<keyof DatabaseOf<typeof linkedModule>["linked"]["Update"], `${string}Id`>;

export function derivedForeignKeys(): void {
    assertType<Equal<LinkedKeys, "authorTwoId" | "bossId" | "officeId" | "seriesId" | "statusId">>();
}

describe("DatabaseOf", () => {
    it("is checked by the type checker; the schema it reads builds", () => {
        expect([owners.name, vaults.name, linked.name]).toEqual(["owners", "vaults", "linked"]);
        expect([authors.name, blogPosts.name, titles.name, reservedTable.name]).toEqual(["authors", "blog_posts", "post_titles", "table"]);
    });
});
