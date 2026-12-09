/**
 * A view declared `schema: "rebase"` keeps the view a release before 0.40
 * created, after the schema is renamed to `cora` under it.
 *
 * The view's hash covers its qualified name, and `schema: "rebase"` compiles
 * to `cora` since 0.40, so every boot after the upgrade found a comment it did
 * not recognise and dropped and recreated the view (a materialized one rebuilt
 * `WITH DATA`). The comment a 0.39 boot wrote is recognised instead, beside
 * the one 0.40 and 0.41 wrote; nothing else changes.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import { createHash } from "node:crypto";
import { renderViewsDdl } from "../src/schema/plan/render-ddl";
import { deriveIndexName } from "../src/schema/table-index";
import { planCollections } from "./helpers/plan-tables";

const QUERY = "SELECT artist FROM songs GROUP BY artist";

const weekly = (schema: string | undefined, materialized = false): LegacyCollectionConfig => ({
    slug: "weekly", name: "weekly", table: "weekly", ...(schema ? { schema } : {}),
    view: { query: QUERY, materialized },
    properties: { artist: { type: "string", name: "Artist", isId: true } }
});

/** The comment hashes 0.39 (over `rebase.weekly`) and 0.40/0.41 (over `cora.weekly`) wrote. Frozen. */
const HASH_039 = "326d7b6a7c745d9f";
const HASH_040 = "bc6cc80bd0658852";

describe("a view declared schema: \"rebase\"", () => {
    const [view] = planCollections([weekly("rebase")]).views;

    it("hashes as 0.40 did, and recognises the hash 0.39 wrote", () => {
        expect(view.qualified).toBe("cora.weekly");
        expect(view.hash).toBe(HASH_040);
        expect(view.legacyHashes).toEqual([HASH_039]);
    });

    it("recognises a materialized view's 0.39 hash, its indexes named and placed in rebase", () => {
        const ranked: LegacyCollectionConfig = {
            slug: "ranked", name: "ranked", table: "ranked", schema: "rebase",
            view: { query: "SELECT artist, count(*) AS plays FROM songs GROUP BY artist", materialized: true },
            indexes: [{ on: ["plays"], reason: "rank by plays" }],
            properties: { artist: { type: "string", name: "Artist", isId: true }, plays: { type: "number", name: "Plays" } }
        };
        const plan = planCollections([ranked]);
        const [spec] = plan.views;
        const oldName = deriveIndexName({
            schema: "rebase", table: "ranked", method: "btree", unique: false,
            keys: [{ column: "plays", direction: "asc", nulls: "last" }], include: [], predicate: null
        });
        // What 0.39 hashed: `rebase.ranked`, and its index as 0.39 rendered it.
        const hash039 = createHash("sha256").update(JSON.stringify([
            "rebase.ranked", "SELECT artist, count(*) AS plays FROM songs GROUP BY artist", true, ["artist"],
            "gated", ["admin"], [`CREATE INDEX "${oldName}" ON "rebase"."ranked_rebase_rows" ("plays")`]
        ])).digest("hex").slice(0, 16);
        expect(spec.legacyHashes).toEqual([hash039]);
        expect(spec.indexes[0]).not.toContain(oldName);
    });

    it("recognises nothing extra for a view in another schema", () => {
        expect(planCollections([weekly(undefined)]).views[0].legacyHashes).toEqual([]);
    });

    describe("on a database a 0.39 boot left", () => {
        let db: PGlite;
        beforeEach(async () => {
            db = new PGlite();
            await db.exec(`
                CREATE SCHEMA cora;
                CREATE TABLE songs (id serial PRIMARY KEY, artist text);
            `);
        });
        afterEach(async () => { await db.close(); });
        const oid = async () => (await db.query<{ oid: number }>("SELECT 'cora.weekly'::regclass::oid AS oid")).rows[0].oid;

        it.each([[HASH_039], [HASH_040]])("keeps a view commented %s", async (hash) => {
            await db.exec(`
                CREATE VIEW cora.weekly WITH (security_invoker = true) AS ${QUERY};
                COMMENT ON VIEW cora.weekly IS 'rebase:view:${hash}';
            `);
            const before = await oid();
            await db.exec(renderViewsDdl(planCollections([weekly("rebase")])));
            expect(await oid()).toBe(before);
        });

        it("still recreates a view whose query changed", async () => {
            await db.exec(`
                CREATE VIEW cora.weekly WITH (security_invoker = true) AS ${QUERY};
                COMMENT ON VIEW cora.weekly IS 'rebase:view:${HASH_039}';
            `);
            const before = await oid();
            const changed = { ...weekly("rebase"), view: { query: "SELECT lower(artist) AS artist FROM songs GROUP BY 1" } };
            await db.exec(renderViewsDdl(planCollections([changed])));
            expect(await oid()).not.toBe(before);
        });
    });
});
