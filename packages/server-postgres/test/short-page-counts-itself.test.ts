/**
 * A page that came back short has counted its listing.
 *
 * Every list answers a `total`, and asked Postgres for it with a second
 * statement, whatever the page had returned: 3 rows under a limit of 50 were
 * followed by a `count(*)` over the same rows. Page and count read one
 * snapshot, so the end of the listing is where the short page stopped.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import type { DataDriver, FilterValues, TableHooks } from "@corabase/types";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { CORABASE_USER_ROLE } from "../src/security/rls-enforcement";
import { RealtimeService } from "../src/services/realtimeService";
import { FixtureTableRegistry } from "./helpers/tables";
import { testUser } from "./helpers/spg-a-driver";

const notesTable = pgTable("notes", {
    id: integer("id").primaryKey(),
    ownerId: text("owner_id"),
    title: text("title")
});
const notes: LegacyCollectionConfig = {
    name: "Notes",
    slug: "notes",
    table: "notes",
    properties: {
        id: { name: "ID", type: "number", isId: "increment" },
        ownerId: { name: "Owner", type: "string", columnName: "owner_id" },
        title: { name: "Title", type: "string" }
    }
};

let db: PGlite;
let statements: string[];

function driverWith(hooks?: TableHooks): PostgresBackendDriver {
    const registry = new FixtureTableRegistry();
    registry.registerMultiple([notes]);
    registry.registerPgTable(notesTable, "notes");
    if (hooks) registry.setGlobalHooks(hooks);
    const orm = drizzle(db, { schema: { notes: notesTable }, logger: { logQuery: (query) => { statements.push(query); } } });
    const driver = new PostgresBackendDriver(orm, new RealtimeService(orm, registry), registry);
    driver.rlsUserRole = CORABASE_USER_ROLE;
    return driver;
}

interface Page {
    filter?: FilterValues<string>;
    limit?: number;
    offset?: number;
}

/** A page and its count as `uid`, as the REST list and `find()` read them. */
async function pageAndTotal(uid: string, page: Page, driver = driverWith()) {
    const authed = await driver.withAuth(testUser(uid, []));
    statements = [];
    const answer = await authed.readTogether!(async (reader: DataDriver) => {
        const rows = await reader.restFetchService!.fetchCollectionForRest("notes", page);
        return { rows: rows.length, total: await reader.count!({ path: "notes", filter: page.filter }) };
    });
    return { ...answer, counts: statements.filter(statement => /count\(\*\)/i.test(statement)).length };
}

beforeEach(async () => {
    statements = [];
    db = new PGlite();
    await db.waitReady;
    await db.exec(`
        CREATE ROLE ${CORABASE_USER_ROLE} NOLOGIN;
        CREATE TABLE notes (id int PRIMARY KEY, owner_id text, title text);
        INSERT INTO notes SELECT i, CASE WHEN i <= 7 THEN 'ann' ELSE 'bob' END, 'n' || (i % 2) FROM generate_series(1, 30) i;
        ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
        CREATE POLICY own ON notes FOR SELECT TO ${CORABASE_USER_ROLE} USING (owner_id = current_setting('app.uid', true));
        GRANT SELECT ON notes TO ${CORABASE_USER_ROLE};
    `);
});
afterEach(async () => {
    await db.close();
});

describe("the total beside a page", () => {
    it.each<[string, string, Page, { rows: number; total: number }]>([
        ["a whole short listing", "ann", { limit: 10 }, { rows: 7, total: 7 }],
        ["the last page", "bob", { limit: 10, offset: 20 }, { rows: 3, total: 23 }],
        ["a filtered listing", "ann", { limit: 10, filter: { title: ["==", "n1"] } }, { rows: 4, total: 4 }],
        ["an empty listing", "nobody", { limit: 10 }, { rows: 0, total: 0 }]
    ])("is read off %s, with no statement of its own", async (_name, uid, page, expected) => {
        expect(await pageAndTotal(uid, page)).toEqual({ ...expected, counts: 0 });
    });

    it.each<[string, string, Page, { rows: number; total: number }]>([
        ["a full page", "bob", { limit: 10 }, { rows: 10, total: 23 }],
        ["a page exactly as long as the listing", "ann", { limit: 7 }, { rows: 7, total: 7 }],
        ["a page past the end", "ann", { limit: 10, offset: 50 }, { rows: 0, total: 7 }]
    ])("is counted for %s", async (_name, uid, page, expected) => {
        expect(await pageAndTotal(uid, page)).toEqual({ ...expected, counts: 1 });
    });

    it("is counted when the count asks for other rows than the page held", async () => {
        const authed = await driverWith().withAuth(testUser("ann", []));
        const total = await authed.readTogether!(async (reader: DataDriver) => {
            await reader.restFetchService!.fetchCollectionForRest("notes", { limit: 10, filter: { title: ["==", "n1"] } });
            return reader.count!({ path: "notes" });
        });
        expect(total).toBe(7);
    });

    it("is counted where a `beforeQuery` may narrow a count its own way", async () => {
        const seen: string[] = [];
        const driver = driverWith({
            beforeQuery: ({ operation }) => {
                seen.push(operation);
                return operation === "count" ? { filter: { title: ["==", "n1"] } } : undefined;
            }
        });
        expect(await pageAndTotal("ann", { limit: 10 }, driver)).toEqual({ rows: 7, total: 4, counts: 1 });
        expect(seen).toEqual(["list", "count"]);
    });

    it("is counted outside one snapshot, where rows may arrive between the two", async () => {
        const authed = await driverWith().withAuth(testUser("ann", []));
        await authed.restFetchService!.fetchCollectionForRest("notes", { limit: 10 });
        await db.exec("INSERT INTO notes VALUES (100, 'ann', 'new')");
        expect(await authed.count!({ path: "notes" })).toBe(8);
    });
});
