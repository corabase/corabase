/**
 * A foreign key to a table in another schema is there when it is there. The
 * scaffold's users live in `cora.users`, and doctor reported every key to them
 * as missing: it looked for the referenced table in the referencing one's schema.
 *
 * The database is PGlite behind the `pg.Pool` the doctor opens.
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable, rel } from "@corabase/types";
import { ensureTables } from "../src/schema/ensure-tables";
import { checkTablesVsDatabase } from "../src/schema/doctor";

let mockDb: PGlite | undefined;
jest.mock("pg", () => {
    class Pool {
        async query(text: string, values?: unknown[]) {
            if (!mockDb) throw new Error("no database");
            return { rows: (await mockDb.query(text, values)).rows };
        }
        async end() { /* the test owns the database */ }
        on() { return this; }
    }
    return { Pool };
});

const people = defineTable("people", {
    schema: "staff",
    columns: { id: col.uuid().primaryKey().defaultRandom(), name: col.text() },
    rls: "admin-only"
});
const notes = defineTable("notes", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), authorId: col.uuid("author_id") },
    relations: { author: rel.belongsTo(() => people, { localKey: "author_id" }) },
    rls: "admin-only"
});

describe("doctor and a foreign key to another schema", () => {
    beforeEach(async () => {
        mockDb = new PGlite();
        await mockDb.waitReady;
    });
    afterEach(async () => {
        await mockDb?.close();
        mockDb = undefined;
    });

    const issues = async () => (await checkTablesVsDatabase(compileSchema([people, notes]), "postgres://doctor.test/db"))
        .issues.filter(issue => issue.table === "notes");

    it("finds the constraint, and still reports one that is not there", async () => {
        const db = mockDb!;
        const outcome = await ensureTables({
            query: async <T = unknown>(sql: string) => ({ rows: (await db.query<T>(sql)).rows })
        }, compileSchema([people, notes]));
        expect(outcome.failures).toEqual([]);
        const { rows } = await db.query<{ conname: string }>("SELECT conname FROM pg_constraint WHERE contype = 'f'");
        expect(rows).toHaveLength(1);
        expect(await issues()).toEqual([]);

        await db.exec(`ALTER TABLE public.notes DROP CONSTRAINT "${rows[0].conname}"`);
        expect(await issues()).not.toEqual([]);
    });
});
