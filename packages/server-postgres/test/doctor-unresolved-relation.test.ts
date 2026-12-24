/**
 * `cora doctor` said "All schemas are in sync!" of a project whose server then
 * refused to start: a relation may name a column its target does not declare,
 * and only boot looked for it in the database. The doctor asks boot's own
 * check, and says what it says.
 *
 * The database is PGlite behind the `pg.Pool` the doctor opens.
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable, rel } from "@corabase/types";
import { ensureTables } from "../src/schema/ensure-tables";
import { checkTablesVsDatabase } from "../src/schema/doctor";
import { readCatalogueSchema } from "../src/schema/catalogue-schema";
import { buildTableRegistry } from "../src/model/build-registry";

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

const tasks = defineTable("tasks", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), ownerId: col.uuid("owner_id"), title: col.text() },
    rls: "admin-only"
});
const peopleWith = (foreignKey: string) => defineTable("people", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), name: col.text() },
    relations: { tasks: rel.hasMany(() => tasks, { foreignKey }) },
    rls: "admin-only"
});

describe("doctor and a relation the server refuses to start on", () => {
    beforeEach(async () => {
        mockDb = new PGlite();
        await mockDb.waitReady;
    });
    afterEach(async () => {
        await mockDb?.close();
        mockDb = undefined;
    });

    const push = async (tables: ReturnType<typeof compileSchema>) => {
        const db = mockDb!;
        const outcome = await ensureTables({
            query: async <T = unknown>(sql: string) => ({ rows: (await db.query<T>(sql)).rows })
        }, tables);
        expect(outcome.failures).toEqual([]);
    };
    const relationIssues = async (tables: ReturnType<typeof compileSchema>) =>
        (await checkTablesVsDatabase(tables, "postgres://doctor.test/db")).issues.filter(issue => issue.category === "unresolved_relation");

    it("reports it as an error, in the words boot refuses with", async () => {
        const tables = compileSchema([peopleWith("ownr_id"), tasks]);
        await push(tables);

        const db = mockDb!;
        const catalogue = await readCatalogueSchema({
            client: { query: async (sql: string, params?: unknown[]) => ({ rows: (await db.query<Record<string, unknown>>(sql, params)).rows }) },
            tables: tables.map(table => table.descriptor),
            defaultSchema: "public"
        });
        let refusal = "";
        try {
            buildTableRegistry({ compiledTables: tables, tables: catalogue.tables, relations: catalogue.relations });
        } catch (err) {
            refusal = err instanceof Error ? err.message : String(err);
        }
        expect(refusal).toContain("people.tasks (hasMany)");

        const phase = await checkTablesVsDatabase(tables, "postgres://doctor.test/db");
        expect(phase.passed).toBe(false);
        const [issue, ...others] = phase.issues.filter(found => found.category === "unresolved_relation");
        expect(others).toEqual([]);
        expect(issue.severity).toBe("error");
        expect(issue.message).toContain("The server refuses to start");
        expect(issue.message).toContain("people.tasks (hasMany)");
        const problem = "`foreignKey: \"ownr_id\"` is not a column on the target table `tasks`";
        expect(issue.message).toContain(problem);
        expect(refusal).toContain(problem);
        expect(refusal).toContain(`fix: ${issue.fix}`);
    });

    it("says nothing of a relation that resolves", async () => {
        const tables = compileSchema([peopleWith("owner_id"), tasks]);
        await push(tables);
        expect(await relationIssues(tables)).toEqual([]);
    });

    it("leaves a database never pushed to the missing tables, and still names what a push does not fix", async () => {
        const good = compileSchema([peopleWith("owner_id"), tasks]);
        expect(await relationIssues(good)).toEqual([]);
        // The table is there and its column is not: the push adds the column, boot finds the relation.
        await push(good);
        await mockDb!.exec("ALTER TABLE tasks DROP COLUMN owner_id");
        expect(await relationIssues(good)).toEqual([]);
        expect((await relationIssues(compileSchema([peopleWith("ownr_id"), tasks]))).map(issue => issue.table)).toEqual(["people"]);
    });
});
