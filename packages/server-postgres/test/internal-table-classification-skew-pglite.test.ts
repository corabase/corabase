import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";

/**
 * The driver comes from the bundle, `@corabase/common` from the runtime
 * image, and the two are released apart. `classifyTable` names the
 * framework's own tables `"rebase-internal"` in every published release; an
 * unreleased build renamed the value to `"corabase-internal"`, and the driver
 * compared the result against its own copy of the string — so a driver and an
 * image that disagreed about it offered Corabase's own tables in "Import an
 * existing table". The driver now asks `isCorabaseInternalTable`, which the
 * image answers with its own value, whichever that is.
 */
let mockImageValue = "rebase-internal";

jest.mock("@corabase/common", () => {
    const actual = jest.requireActual<typeof import("@corabase/common")>("@corabase/common");
    const classifyTable = (name: string, schema: string): string =>
        actual.isCorabaseInternalTable(name, schema) ? mockImageValue : "user";
    return {
        ...actual,
        classifyTable,
        isCorabaseInternalTable: (name: string, schema: string) => classifyTable(name, schema) === mockImageValue
    };
});

import { describeUnmappedTables } from "../src/schema/introspect-tables";

const open: PGlite[] = [];

afterEach(async () => {
    await Promise.all(open.splice(0).map(db => db.close()));
});

describe.each(["rebase-internal", "corabase-internal"])("an image whose classifyTable says %s", (value) => {
    it("keeps Corabase's own tables out of the tables to import", async () => {
        mockImageValue = value;
        const db = new PGlite();
        open.push(db);
        await db.exec(`
            CREATE TABLE public._rebase_logs (id int PRIMARY KEY);
            CREATE TABLE public.drizzle_migrations (id int PRIMARY KEY);
            CREATE TABLE public.tickets (id int PRIMARY KEY, title text);
        `);

        const unmapped = await describeUnmappedTables(
            { query: async <R>(text: string, values?: unknown[]) => ({ rows: (await db.query<R>(text, values)).rows }) },
            "public",
            { mapped: new Set() }
        );

        expect(unmapped.map(table => table.table)).toEqual(["tickets"]);
    });
});
