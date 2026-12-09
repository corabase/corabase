/**
 * An index a release before 0.40 created on a table declared `schema: "rebase"`
 * is still the declared index after the schema is renamed to `cora` under it.
 *
 * Index names hash the table's schema, and `schema: "rebase"` compiles to
 * `cora` since 0.40, so every such index (every scaffold's users table, and
 * the foreign-key indexes derived on it) got a new derived name. The old one
 * already carried a Corabase name, so adoption refused it: boot built an
 * identical twin beside it and `db push` dropped and rebuilt it.
 *
 * The name is frozen; the pre-0.40 one is recognised instead: adopted (renamed)
 * when it is the only copy, and dropped as a twin when a 0.40/0.41 boot already
 * built the current one beside it. Either way the next plan is empty.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import { ensureTables } from "../src/schema/ensure-tables";
import { planIndexAdoptions, planLegacyIndexTwins, type ExistingIndexShape } from "../src/schema/index-adoption";
import { pushIndexAdoptions } from "../src/schema/push-index-adoption";
import { deriveIndexName } from "../src/schema/table-index";
import { compileSet, planCollections } from "./helpers/plan-tables";

const members: LegacyCollectionConfig = {
    slug: "members", name: "Members", table: "members", schema: "rebase",
    indexes: [{ on: ["email"], reason: "look a member up by email" }],
    properties: {
        id: { type: "string", name: "Id", isId: "uuid" },
        email: { type: "string", name: "Email" }
    }
};

/** What 0.39 named the index: its fingerprint hashed `s: "rebase"`. Frozen. */
const PRE_040_NAME = "members_email_ix_2275736";

const [spec] = planCollections([members]).tables[0].indexes;

const shape = (index: string, over: Partial<ExistingIndexShape> = {}): ExistingIndexShape => ({
    schema: "cora", table: "members", index, method: "btree", unique: false,
    keys: ["email"], options: [0], include: [], predicate: null,
    defaultOpclassAndCollation: true, constraint: false, valid: true,
    ...over
});

describe("the pre-0.40 name of an index on a table declared schema: \"rebase\"", () => {
    it("is what 0.39 derived, and not the current name", () => {
        expect(spec.schema).toBe("cora");
        expect(deriveIndexName({ ...spec, schema: "rebase" })).toBe(PRE_040_NAME);
        expect(spec.indexName).not.toBe(PRE_040_NAME);
    });

    it("is adopted when it is the only copy", () => {
        expect(planIndexAdoptions([spec], [shape(PRE_040_NAME)])).toEqual([
            { schema: "cora", table: "members", from: PRE_040_NAME, to: spec.indexName }
        ]);
        expect(planLegacyIndexTwins([spec], [shape(PRE_040_NAME)])).toEqual([]);
    });

    it("is dropped as a twin once the current name is there and valid, and kept otherwise", () => {
        const both = [shape(PRE_040_NAME), shape(spec.indexName)];
        expect(planIndexAdoptions([spec], both)).toEqual([]);
        expect(planLegacyIndexTwins([spec], both)).toEqual([{ schema: "cora", table: "members", index: PRE_040_NAME }]);
        // A current index left INVALID by a cancelled build is no replacement.
        expect(planLegacyIndexTwins([spec], [shape(PRE_040_NAME), shape(spec.indexName, { valid: false })])).toEqual([]);
        // An index under the old name that is not the same definition is not a twin.
        expect(planLegacyIndexTwins([spec], [shape(PRE_040_NAME, { unique: true }), shape(spec.indexName)])).toEqual([]);
    });

    it("is not recognised for a table in another schema", () => {
        const publicMembers = planCollections([{ ...members, schema: undefined }]).tables[0].indexes[0];
        const old = deriveIndexName({ ...publicMembers, schema: "rebase" });
        expect(planIndexAdoptions([publicMembers], [shape(old, { schema: "public" })])).toEqual([]);
    });
});

describe("on a database a 0.39 boot left", () => {
    let db: PGlite;
    const queryable = () => ({ query: async <T = unknown>(sql: string) => ({ rows: (await db.query<T>(sql)).rows }) });
    const indexNames = async () =>
        (await db.query<{ indexname: string }>(
            "SELECT indexname FROM pg_indexes WHERE schemaname = 'cora' AND tablename = 'members' AND indexname LIKE 'members\\_email%' ORDER BY 1"
        )).rows.map(row => row.indexname);
    const tables = compileSet([members]);

    beforeEach(async () => {
        db = new PGlite();
        await db.exec("CREATE SCHEMA cora;");
        await ensureTables(queryable(), tables);
        // As the schema rename left a 0.39 database: the index under the name 0.39 derived.
        await db.exec(`ALTER INDEX cora."${spec.indexName}" RENAME TO "${PRE_040_NAME}"`);
    });
    afterEach(async () => { await db.close(); });

    it("boot renames the index instead of building a twin, and the next boot does nothing", async () => {
        const first = await ensureTables(queryable(), tables);
        expect(first.actions.map(action => action.kind)).toEqual(["rename-index"]);
        expect(first.deferredIndexes).toEqual([]);
        expect(await indexNames()).toEqual([spec.indexName]);
        const second = await ensureTables(queryable(), tables);
        expect(second.actions).toEqual([]);
        expect(second.deferredIndexes).toEqual([]);
    });

    it("boot drops the twin a 0.40/0.41 boot built, and the next boot does nothing", async () => {
        await db.exec(`CREATE INDEX "${spec.indexName}" ON cora.members (email)`);
        const first = await ensureTables(queryable(), tables);
        expect(first.actions.map(action => action.kind)).toEqual(["drop-index"]);
        expect(await indexNames()).toEqual([spec.indexName]);
        expect((await ensureTables(queryable(), tables)).actions).toEqual([]);
    });

    it("db push renames it before Atlas plans", async () => {
        expect(await pushIndexAdoptions(queryable(), tables)).toEqual([
            { schema: "cora", table: "members", from: PRE_040_NAME, to: spec.indexName }
        ]);
    });
});
