/**
 * A cursor page starts reading where the last page stopped.
 *
 * "Sorts after the cursor row" was one `OR`, which Postgres can only use as a
 * filter: page 1000 walked the sort column's index from its first entry and
 * threw away every row of the 999 pages before it, so following a cursor
 * through a table cost more on every page. Counted here as the rows the page's
 * own statement reads and drops, on the plan Postgres runs.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { bigint, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { OrderByTuple } from "@corabase/types";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import { cursorToStartAfter, decodeCursor } from "@corabase/common";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { CORABASE_USER_ROLE } from "../src/security/rls-enforcement";
import { RealtimeService } from "../src/services/realtimeService";
import { FixtureTableRegistry } from "./helpers/tables";
import { testUser } from "./helpers/spg-a-driver";

const ROWS = 4000;

const eventsTable = pgTable("events", {
    id: bigint("id", { mode: "number" }).primaryKey(),
    ownerId: text("owner_id"),
    rank: integer("rank"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
});

const events: LegacyCollectionConfig = {
    name: "Events",
    slug: "events",
    table: "events",
    properties: {
        id: { name: "ID", type: "number", isId: "increment" },
        ownerId: { name: "Owner", type: "string", columnName: "owner_id" },
        rank: { name: "Rank", type: "number" },
        createdAt: { name: "Created", type: "date", columnName: "created_at" }
    }
};

let db: PGlite;
let driver: PostgresBackendDriver;
let statements: { query: string; params: unknown[] }[] = [];

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    // Two owners, row by row. `rank` holds ties of four and a NULL every tenth
    // row; `created_at` is shared by pairs, so no key decides a page alone.
    await db.exec(`
        CREATE ROLE ${CORABASE_USER_ROLE} NOLOGIN;
        CREATE TABLE events (id bigint PRIMARY KEY, owner_id text, rank int, created_at timestamptz);
        INSERT INTO events
            SELECT i, CASE WHEN i % 2 = 0 THEN 'ann' ELSE 'bob' END,
                   CASE WHEN i % 10 = 0 THEN NULL ELSE i / 4 END,
                   '2026-01-01T00:00:00Z'::timestamptz + (i / 2) * interval '1.000123 seconds'
            FROM generate_series(1, ${ROWS}) i;
        CREATE INDEX events_rank ON events (rank);
        CREATE INDEX events_created ON events (created_at);
        ALTER TABLE events ENABLE ROW LEVEL SECURITY;
        CREATE POLICY own ON events FOR SELECT TO ${CORABASE_USER_ROLE}
            USING (owner_id = current_setting('app.uid', true));
        GRANT SELECT ON events TO ${CORABASE_USER_ROLE};
        ANALYZE events;
    `);
    const registry = new FixtureTableRegistry();
    registry.registerMultiple([events]);
    registry.registerPgTable(eventsTable, "events");
    const orm = drizzle(db, {
        schema: { events: eventsTable },
        logger: { logQuery: (query, params) => { statements.push({ query, params }); } }
    });
    driver = new PostgresBackendDriver(orm, new RealtimeService(orm, registry), registry);
    driver.rlsUserRole = CORABASE_USER_ROLE;
});

afterAll(async () => {
    await db.close();
});

type Rest = NonNullable<PostgresBackendDriver["restFetchService"]>;

/** The reads of a signed-in user, whom the row rules hold to their own rows. */
async function readsOf(uid: string): Promise<Rest> {
    const authed = await driver.withAuth(testUser(uid, []));
    if (!authed.restFetchService) throw new Error("the driver serves no REST reads");
    return authed.restFetchService;
}

function after(rest: Rest, row: Record<string, unknown>, orderBy: OrderByTuple[]): Record<string, unknown> {
    const cursor = rest.cursorFor?.("events", row, orderBy);
    if (!cursor) throw new Error("no cursor for the row");
    return cursorToStartAfter(decodeCursor(cursor));
}

/** Rows the statement read and threw away, on every node of the plan it ran. */
async function rowsDropped({ query, params }: { query: string; params: unknown[] }): Promise<number> {
    const { rows } = await db.query<{ "QUERY PLAN": unknown }>(
        `EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) ${query}`, params);
    const text = JSON.stringify(rows[0]["QUERY PLAN"]);
    return [...text.matchAll(/"Rows Removed by Filter":(\d+)/g)].reduce((sum, match) => sum + Number(match[1]), 0);
}

describe("a page deep into a listing", () => {
    it.each([
        [[["createdAt", "desc"]]],
        [[["rank", "desc"]]],
        [[["rank", "desc"], ["createdAt", "asc"]]],
        [[["id", "desc"]]],
        [[["id", "asc"]]],
        // NULLs sort last: they are read once the rows with a value run out.
        [[["createdAt", "asc"]]],
        [[["rank", "asc"]]],
        [[["createdAt", "asc"], ["rank", "desc"]]]
    ] as [OrderByTuple[]][])("sorted by %j, reads its own rows and not the pages before it", async (orderBy) => {
        const rest = driver.restFetchService!;
        const [middle] = (await rest.fetchCollectionForRest("events", { orderBy, limit: 1, offset: ROWS * 3 / 4 }));
        const startAfter = after(rest, middle, orderBy);

        statements = [];
        const page = await rest.fetchCollectionForRest("events", { orderBy, limit: 10, startAfter });

        expect(page).toHaveLength(10);
        expect(statements).toHaveLength(1);
        expect(await rowsDropped(statements[0])).toBeLessThan(20);
    });
});

describe("the page that reaches the rows with no value", () => {
    it("is read once more, whole, and holds what the offset does", async () => {
        const rest = driver.restFetchService!;
        const orderBy: OrderByTuple[] = [["rank", "asc"]];
        const ranked = ROWS * 9 / 10;
        const [last] = await rest.fetchCollectionForRest("events", { orderBy, limit: 1, offset: ranked - 5 });
        const expected = await rest.fetchCollectionForRest("events", { orderBy, limit: 10, offset: ranked - 4 });
        expect(expected.map(row => row.rank === null)).toEqual([false, false, false, false, true, true, true, true, true, true]);

        statements = [];
        const page = await rest.fetchCollectionForRest("events", { orderBy, limit: 10, startAfter: after(rest, last, orderBy) });
        expect(page).toEqual(expected);
        expect(statements).toHaveLength(2);

        statements = [];
        const among = await rest.fetchCollectionForRest("events", { orderBy, limit: 10, startAfter: after(rest, page[9], orderBy) });
        expect(among).toEqual(await rest.fetchCollectionForRest("events", { orderBy, limit: 10, offset: ranked + 6 }));
        expect(among).toHaveLength(10);
    });
});

describe("following a cursor to the end", () => {
    // Every direction and placement, over ties and NULLs, as two users whose
    // row rules split the table: the pages together are the listing, and hold
    // nobody else's row.
    it.each((["ann", "bob"] as const).flatMap(uid => ([
        [["rank", "desc"]],
        [["rank", "asc"]],
        [["rank", "asc", "first"]],
        [["rank", "desc", "last"]],
        [["createdAt", "desc"]],
        [["createdAt", "asc"]],
        [["rank", "desc"], ["createdAt", "asc"]],
        [["rank", "asc"], ["createdAt", "desc"]],
        [["id", "asc"]],
        [["id", "desc"]]
    ] as OrderByTuple[][]).map(orderBy => [uid, orderBy] as [string, OrderByTuple[]])))("%s, sorted by %j, sees each of their rows once and in order", async (uid, orderBy) => {
        const rest = await readsOf(uid);
        const whole = (await rest.fetchCollectionForRest("events", { orderBy, limit: ROWS })).map(row => row.id);
        expect(whole).toHaveLength(ROWS / 2);

        const seen: unknown[] = [];
        let startAfter: Record<string, unknown> | undefined;
        for (let page = 0; page < 20; page++) {
            const rows = await rest.fetchCollectionForRest("events", { orderBy, limit: 143, startAfter });
            for (const row of rows) {
                expect(row.ownerId).toBe(uid);
                seen.push(row.id);
            }
            if (rows.length < 143) break;
            startAfter = after(rest, rows[rows.length - 1], orderBy);
        }
        expect(seen).toEqual(whole);
    });
});
