/**
 * `cora doctor` looks for a many-to-many's junction table where the planner
 * puts it.
 *
 * Junctions live in `public` whatever schema the declaring collection is in —
 * `resolveTableJunctions` says so, and boot and `db push` create them there. The
 * doctor looked in the collection's own schema instead, so a correctly
 * provisioned `crm.contacts` with a `tags` many-to-many reported
 * `crm.contacts_tags` as missing and failed CI.
 *
 * The database is PGlite, provisioned by the boot ensure itself, behind the
 * `pg.Pool` the doctor opens.
 */
import { PGlite } from "@electric-sql/pglite";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import { ensureTables } from "../src/schema/ensure-tables";
import { checkTablesVsDatabase } from "../src/schema/doctor";
import { compileSet } from "./helpers/plan-tables";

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

const tags: LegacyCollectionConfig = {
    slug: "tags",
    table: "tags",
    name: "Tags",
    properties: {
        id: { type: "string", isId: "uuid" },
        name: { type: "string" }
    }
};

const contacts: LegacyCollectionConfig = {
    slug: "contacts",
    table: "contacts",
    name: "Contacts",
    schema: "crm",
    properties: {
        id: { type: "string", isId: "uuid" },
        tags: { type: "relation", relation: { kind: "manyToMany", target: () => tags } }
    }
};

describe("the doctor on a collection outside public with a many-to-many", () => {
    beforeEach(async () => {
        mockDb = new PGlite();
        await mockDb.waitReady;
        await mockDb.exec('CREATE SCHEMA IF NOT EXISTS "cora";');
    });

    afterEach(async () => {
        await mockDb?.close();
        mockDb = undefined;
    });

    it("finds the junction boot created, in public", async () => {
        const db = mockDb!;
        const outcome = await ensureTables({
            query: async <T = unknown>(sql: string) => ({ rows: (await db.query<T>(sql)).rows })
        }, compileSet([contacts, tags]));
        expect(outcome.failures).toEqual([]);
        const junction = await db.query<{ schema: string }>(
            "SELECT table_schema AS schema FROM information_schema.tables WHERE table_name = 'contacts_tags'"
        );
        expect(junction.rows).toEqual([{ schema: "public" }]);

        const phase = await checkTablesVsDatabase(compileSet([contacts, tags]), "postgres://doctor.test/db");
        const missing = phase.issues.filter(issue => issue.category === "missing_table");
        expect(missing).toEqual([]);
    });

    it("still reports the junction when it is absent", async () => {
        const db = mockDb!;
        await ensureTables({
            query: async <T = unknown>(sql: string) => ({ rows: (await db.query<T>(sql)).rows })
        }, compileSet([contacts, tags]));
        await db.exec('DROP TABLE "public"."contacts_tags";');

        const phase = await checkTablesVsDatabase(compileSet([contacts, tags]), "postgres://doctor.test/db");
        const missing = phase.issues.filter(issue => issue.category === "missing_table").map(issue => issue.table);
        expect(missing).toEqual(["contacts_tags"]);
    });

    it("takes a join table with an id of its own, or no key at all, when a unique index holds the pair", async () => {
        const db = mockDb!;
        const outcome = await ensureTables({
            query: async <T = unknown>(sql: string) => ({ rows: (await db.query<T>(sql)).rows })
        }, compileSet([contacts, tags]));
        expect(outcome.failures).toEqual([]);
        const keyIssues = async (): Promise<string[]> =>
            (await checkTablesVsDatabase(compileSet([contacts, tags]), "postgres://doctor.test/db")).issues
                .filter(issue => issue.table === "contacts_tags").map(issue => issue.category);
        const { rows: [key] } = await db.query<{ name: string; columns: string }>(
            `SELECT conname AS name, pg_get_constraintdef(oid) AS columns FROM pg_constraint WHERE conrelid = 'public.contacts_tags'::regclass AND contype = 'p'`);

        await db.exec(`ALTER TABLE public.contacts_tags DROP CONSTRAINT "${key.name}"`);
        expect(await keyIssues()).toEqual(["primary_key_mismatch"]);
        // Prisma's.
        await db.exec(`CREATE UNIQUE INDEX pair ON public.contacts_tags ${key.columns.replace("PRIMARY KEY ", "")}`);
        expect(await keyIssues()).toEqual([]);
        // Django's.
        await db.exec("ALTER TABLE public.contacts_tags ADD COLUMN id bigserial PRIMARY KEY");
        expect(await keyIssues()).toEqual([]);
    });
});
