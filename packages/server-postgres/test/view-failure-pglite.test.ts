/**
 * A mistake in the query of a `defineView`. Every view is created in one block,
 * so a boot stopped with `relation "songs" does not exist` and named neither
 * the view nor the file to look in.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { col, defineTable, defineView } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { ensureTables } from "../src/schema/ensure-tables";

const songs = defineTable("songs", { columns: { id: col.integer().primaryKey(), title: col.text() }, rls: "admin-only" });
const view = (name: string, query: string, materialized = false) =>
    defineView(name, { query, columns: { id: col.integer().primaryKey() }, materialized });

describe("a view whose query is wrong", () => {
    let db: PGlite;
    beforeEach(async () => { db = new PGlite(); await db.waitReady; });
    afterEach(async () => { await db.close(); });

    const boot = (...views: ReturnType<typeof view>[]) => ensureTables(
        { query: async <T,>(text: string) => ({ rows: (await db.query<T>(text)).rows }) },
        compileSchema([songs, ...views]), undefined, { databaseExtensions: [] }
    );
    const good = view("song_ids", "SELECT id FROM songs");

    it("is named, with what Postgres said", async () => {
        await expect(boot(good, view("artist_stats", "SELECT id FROM song"))).rejects.toThrow(
            'The view "public.artist_stats" could not be created: relation "song" does not exist. Correct the `query` of its `defineView` in backend/schema.'
        );
    });

    it("is named by its own name when it is materialized, with Postgres's hint", async () => {
        await expect(boot(good, view("artist_stats", "SELECT s.idd AS id FROM songs s", true))).rejects.toThrow(
            /^The view "public\.artist_stats" could not be created: column s\.idd does not exist \(Perhaps you meant .*"s\.id"/
        );
    });
});
