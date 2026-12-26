/**
 * Which indexes `cora db push` builds before Atlas plans.
 *
 * An index missing on an existing table was left to Atlas, which builds it
 * with a plain `CREATE INDEX` inside the push's transaction — holding the
 * table's writes for the whole build. The push now builds those first,
 * CONCURRENTLY; these pin which ones it picks: a live table missing the index
 * on a column it already has, and nothing else.
 */
import { PGlite } from "@electric-sql/pglite";
import { LegacyCollectionConfig, LegacyPostgresCollectionConfig } from "@corabase/common/migrate";
import { ensureTables, type Queryable } from "../src/schema/ensure-tables";
import { dropInvalidIndex, missingIndexesOfLiveTables, unfinishedIndexesOfLiveTables } from "../src/schema/push-index-prebuild";
import { compileSet } from "./helpers/plan-tables";

const authors: LegacyCollectionConfig = {
    slug: "authors", table: "authors", name: "Authors",
    properties: { id: { type: "number", isId: "increment" }, name: { type: "string" } }
};

const posts: LegacyPostgresCollectionConfig = {
    slug: "posts", table: "posts", name: "Posts",
    properties: {
        id: { type: "number", isId: "increment" },
        title: { type: "string" },
        author: { type: "relation", relation: { kind: "belongsTo", target: () => authors } }
    }
};

async function database(): Promise<{ db: PGlite; queryable: Queryable }> {
    const db = new PGlite();
    const queryable: Queryable = {
        async query<T>(text: string): Promise<{ rows: T[] }> {
            const results = await db.exec(text);
            return { rows: (results[results.length - 1]?.rows ?? []) as T[] };
        }
    };
    return { db, queryable };
}

async function derivedIndexOnPosts(db: PGlite): Promise<string> {
    const { rows } = await db.query<{ name: string }>(
        "SELECT indexname AS name FROM pg_indexes WHERE tablename = 'posts' AND indexname LIKE 'posts_author_id_ix_%'"
    );
    return rows[0]?.name;
}

describe("missingIndexesOfLiveTables", () => {
    it("names the derived index an existing table lacks", async () => {
        const { db, queryable } = await database();
        try {
            await ensureTables(queryable, compileSet([authors, posts]));
            const name = await derivedIndexOnPosts(db);
            expect(name).toBeDefined();
            // A table from before the release that derived it.
            await db.exec(`DROP INDEX "public"."${name}"`);

            const missing = await missingIndexesOfLiveTables(queryable, compileSet([authors, posts]));
            expect(missing.map(m => [m.table, m.indexName])).toEqual([["posts", name]]);
            expect(missing[0].sql).toMatch(/^CREATE INDEX CONCURRENTLY IF NOT EXISTS/);
        } finally {
            await db.close();
        }
    }, 30_000);

    it("names nothing when the index is there", async () => {
        const { db, queryable } = await database();
        try {
            await ensureTables(queryable, compileSet([authors, posts]));
            expect(await missingIndexesOfLiveTables(queryable, compileSet([authors, posts]))).toEqual([]);
        } finally {
            await db.close();
        }
    }, 30_000);

    it("leaves a table the push creates to Atlas, which creates its index with it", async () => {
        const { db, queryable } = await database();
        try {
            await ensureTables(queryable, compileSet([authors]));
            expect(await missingIndexesOfLiveTables(queryable, compileSet([authors, posts]))).toEqual([]);
        } finally {
            await db.close();
        }
    }, 30_000);

    it("leaves a column the push adds to Atlas: there is nothing to build the index over yet", async () => {
        const { db, queryable } = await database();
        try {
            await ensureTables(queryable, compileSet([authors, posts]));
            const name = await derivedIndexOnPosts(db);
            await db.exec(`DROP INDEX "public"."${name}"; ALTER TABLE "public"."posts" DROP COLUMN "author_id";`);
            expect(await missingIndexesOfLiveTables(queryable, compileSet([authors, posts]))).toEqual([]);
        } finally {
            await db.close();
        }
    }, 30_000);

    it("leaves an index whose condition reads a column the push adds", async () => {
        const { db, queryable } = await database();
        try {
            await ensureTables(queryable, compileSet([authors, posts]));
            const partial: LegacyCollectionConfig = {
                ...posts,
                properties: { ...posts.properties, body: { type: "string" } },
                indexes: [{ on: ["title"], where: { and: [{ prop: "body", op: "is not null" }] }, reason: "titles of written posts" }]
            };
            expect(await missingIndexesOfLiveTables(queryable, compileSet([authors, partial]))).toEqual([]);
        } finally {
            await db.close();
        }
    }, 30_000);

    it("names a declared index an existing table lacks, but not a UNIQUE one", async () => {
        const { db, queryable } = await database();
        try {
            const indexed: LegacyCollectionConfig = { ...posts, indexes: [{ on: ["title"], reason: "list by title" }, { on: ["title", "id"], unique: true, reason: "one title" }] };
            await ensureTables(queryable, compileSet([authors, indexed]));
            const { rows } = await db.query<{ name: string }>(
                "SELECT indexname AS name FROM pg_indexes WHERE tablename = 'posts' AND indexname LIKE 'posts_title_%' ORDER BY indexdef LIKE '%UNIQUE%'"
            );
            expect(rows).toHaveLength(2);
            await db.exec(rows.map(({ name }) => `DROP INDEX "public"."${name}"`).join(";"));
            const missing = await missingIndexesOfLiveTables(queryable, compileSet([authors, indexed]));
            expect(missing.map(index => index.indexName)).toEqual([rows[0].name]);
        } finally {
            await db.close();
        }
    }, 30_000);
});

describe("unfinishedIndexesOfLiveTables", () => {
    it("names a UNIQUE index a boot could not build over repeated values, which the push took for built", async () => {
        const { db, queryable } = await database();
        try {
            await ensureTables(queryable, compileSet([authors, posts]));
            await db.exec("INSERT INTO posts (title) VALUES ('a'), ('a')");
            const unique: LegacyCollectionConfig = { ...posts, indexes: [{ on: ["title"], unique: true, reason: "one title" }] };
            await expect(ensureTables(queryable, compileSet([authors, unique]))).rejects.toThrow("could not create unique index");

            const [left, ...more] = await unfinishedIndexesOfLiveTables(queryable, compileSet([authors, unique]));
            expect(more).toEqual([]);
            expect(left).toMatchObject({ table: "posts", unique: true });
            expect(await dropInvalidIndex(queryable, left)).toBe(true);
            expect(await unfinishedIndexesOfLiveTables(queryable, compileSet([authors, unique]))).toEqual([]);
        } finally {
            await db.close();
        }
    }, 30_000);
});

describe("dropInvalidIndex", () => {
    it("drops what a failed build left behind, and no index that works", async () => {
        const { db, queryable } = await database();
        try {
            await db.exec("CREATE TABLE t (a int); INSERT INTO t VALUES (1), (1); CREATE INDEX works ON t (a);");
            await db.query("CREATE UNIQUE INDEX CONCURRENTLY husk ON t (a)").catch(() => undefined);
            const names = async () => (await db.query<{ name: string }>("SELECT indexname AS name FROM pg_indexes WHERE tablename = 't' ORDER BY 1")).rows.map(row => row.name);
            expect(await names()).toEqual(["husk", "works"]);
            for (const indexName of ["husk", "works", "absent"]) {
                await dropInvalidIndex(queryable, { schema: "public", table: "t", indexName, sql: "", invalid: false });
            }
            expect(await names()).toEqual(["works"]);
        } finally {
            await db.close();
        }
    }, 30_000);
});
