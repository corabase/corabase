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
import { viewFailure } from "../src/schema/view-failure";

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

    // A materialized view runs its query as it is made. Postgres then sends the
    // statement in the error's context, not beside the message.
    it("is named when it is the data its query fails on", async () => {
        await expect(boot(good, view("artist_stats", "SELECT 1 / (count(*) - count(*))::int AS id FROM songs", true))).rejects.toThrow(
            'The view "public.artist_stats" could not be created: division by zero. Correct the `query`'
        );
    });

    it("is not told to correct its query for a failure that is not the query's", () => {
        const where = 'SQL statement "CREATE MATERIALIZED VIEW "public"."stats_rebase_rows" AS SELECT 1"\nPL/pgSQL function inline_code_block line 9 at EXECUTE';
        const cancelled = Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014", where });
        expect(viewFailure(cancelled).message)
            .toBe('The view "public.stats" could not be created: canceling statement due to statement timeout.');
    });
});
