/**
 * `cora doctor` reads one database: the default one. A table routed to
 * `database("analytics")` has no table there, and `cora db push` on the
 * default database never creates one, so reporting it as "Missing Table" with
 * the fix "Run `cora db push`" was an error no command could clear.
 *
 * The database is PGlite behind the `pg.Pool` the doctor opens.
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { ensureTables } from "../src/schema/ensure-tables";
import { checkTablesVsDatabase } from "../src/schema/doctor";

let mockDb: PGlite | undefined;
jest.mock("pg", () => {
    class Pool {
        async query(text: string, values?: unknown[]) {
            if (!mockDb) throw new Error("no database");
            const result = await mockDb.query(text, values);
            return { rows: result.rows };
        }
        async end() { /* the test owns the database */ }
        on() { return this; }
    }
    return { Pool };
});

const columns = () => ({ id: col.uuid().primaryKey().defaultRandom(), title: col.text() });
const posts = defineTable("posts", { columns: columns(), rls: "admin-only" });
const events = defineTable("events", { columns: columns(), rls: "admin-only", database: "analytics" });

describe("doctor and a table of another database", () => {
    beforeEach(async () => {
        mockDb = new PGlite();
        await mockDb.waitReady;
    });
    afterEach(async () => {
        await mockDb?.close();
        mockDb = undefined;
    });

    it("does not call the other database's table missing from this one", async () => {
        const db = mockDb!;
        // What a push on the default database creates: its own tables.
        const outcome = await ensureTables({
            query: async <T = unknown>(sql: string) => ({ rows: (await db.query<T>(sql)).rows })
        }, compileSchema([posts]));
        expect(outcome.failures).toEqual([]);

        const phase = await checkTablesVsDatabase(compileSchema([posts, events]), "postgres://doctor.test/db");
        expect(phase.issues.filter(issue => issue.table === "events")).toEqual([]);
    });

    it("still calls a default-database table missing", async () => {
        const phase = await checkTablesVsDatabase(compileSchema([posts, events]), "postgres://doctor.test/db");
        expect(phase.issues.filter(issue => issue.category === "missing_table").map(issue => issue.table)).toEqual(["posts"]);
    });
});
