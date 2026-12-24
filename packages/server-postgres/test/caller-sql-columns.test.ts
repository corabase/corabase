import { describe, it, expect } from "@jest/globals";
import { col, defineAuthTable, defineTable, rel } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { callerSqlTable, ColumnOrigins, withoutUnreadableColumns, type CallerSqlTable, type ResultField } from "../src/security/caller-sql-columns";
import { buildRuntimeTable } from "../src/model/runtime-table";

/**
 * SQL run as the caller returns rows the SDK never walked, so the columns the
 * caller may not read are taken out of them here — read from the served
 * tables' descriptors: `.private()`, `.access({ read })`, a relation's
 * `access` / `private` (which takes its foreign key with it), and the auth
 * table's secrets, which the compiler marks private.
 */
const bands = defineTable("bands", {
    columns: { id: col.serial().primaryKey(), name: col.text() },
    rls: "admin-only"
});
const staff = defineTable("staff", {
    columns: {
        id: col.serial().primaryKey(),
        name: col.text(),
        salary: col.integer().access({ read: ["hr"] }),
        apiKey: col.text().private(),
        bandId: col.integer()
    },
    relations: { band: rel.belongsTo(() => bands, { localKey: "band_id", access: { read: ["hr"] } }) },
    rls: "admin-only"
});
const users = defineAuthTable("users", {
    columns: {
        id: col.uuid().primaryKey(),
        email: col.text(),
        passwordHash: col.text(),
        emailVerificationToken: col.text()
    },
    rls: "admin-only"
});

const judged = (declared: Parameters<typeof compileSchema>[0]): CallerSqlTable[] =>
    compileSchema(declared).map(table => callerSqlTable(buildRuntimeTable(table, undefined), "public"));
const tables = judged([bands, staff, users]);
const noCatalogue = async (): Promise<Record<string, unknown>[]> => [];

/** A driver that reports no origins (PGlite): result columns are matched by name. */
const byName = (names: string[]): ResultField[] => names.map(name => ({ name }));

describe("withoutUnreadableColumns, from the descriptors", () => {
    it("drops a private column for everyone, the admin included", async () => {
        const rows = [{ id: 1, name: "Ann", api_key: "k" }];
        await withoutUnreadableColumns(rows, byName(["id", "name", "api_key"]), { roles: ["admin"] }, tables, new ColumnOrigins(), noCatalogue);
        expect(rows).toEqual([{ id: 1, name: "Ann" }]);
    });

    it("drops a role-restricted column, and the foreign key of a role-restricted relation, for other roles", async () => {
        const rows = [{ id: 1, salary: 100, band_id: 7 }];
        await withoutUnreadableColumns(rows, byName(["id", "salary", "band_id"]), { roles: ["staff"] }, tables, new ColumnOrigins(), noCatalogue);
        expect(rows).toEqual([{ id: 1 }]);
    });

    it("keeps them for a role the rule names", async () => {
        const rows = [{ id: 1, salary: 100, band_id: 7, api_key: "k" }];
        await withoutUnreadableColumns(rows, byName(["id", "salary", "band_id", "api_key"]), { roles: ["hr"] }, tables, new ColumnOrigins(), noCatalogue);
        expect(rows).toEqual([{ id: 1, salary: 100, band_id: 7 }]);
    });

    it("drops the auth table's secrets: the compiler marks them private", async () => {
        const rows = [{ id: "u", email: "a@b.c", password_hash: "$2b$", email_verification_token: "t" }];
        const fields = byName(["id", "email", "password_hash", "email_verification_token"]);
        await withoutUnreadableColumns(rows, fields, { roles: ["admin"] }, tables, new ColumnOrigins(), noCatalogue);
        expect(rows).toEqual([{ id: "u", email: "a@b.c" }]);
    });

    it("drops the password column of an auth table whose field of that name is another column", async () => {
        const [people] = judged([defineAuthTable("users", {
            columns: { id: col.uuid().primaryKey(), password_hash: col.text("legacy_note") },
            rls: "admin-only"
        })]);
        const rows = [{ id: "u", password_hash: "$2b$" }];
        // The physical column is there, so `declared` holds it, as for a table read before auth's columns were told apart.
        const table = { ...people, declared: new Set([...people.declared, "password_hash"]) };
        await withoutUnreadableColumns(rows, byName(["id", "password_hash"]), { roles: ["admin"] }, [table], new ColumnOrigins(), noCatalogue);
        expect(rows).toEqual([{ id: "u" }]);
    });

    it("judges by origin when the driver reports one: an alias does not hide a column, a same-named column of another table is kept", async () => {
        const catalogue = async (): Promise<Record<string, unknown>[]> => [
            { oid: 10, schema: "public", name: "staff", attnum: 3, column: "salary" },
            { oid: 20, schema: "public", name: "bands", attnum: 2, column: "name" }
        ];
        const rows = [{ pay: 100, name: "Band" }];
        const fields: ResultField[] = [{ name: "pay", tableID: 10, columnID: 3 }, { name: "name", tableID: 20, columnID: 2 }];
        await withoutUnreadableColumns(rows, fields, { roles: ["staff"] }, tables, new ColumnOrigins(), catalogue);
        expect(rows).toEqual([{ name: "Band" }]);
    });

    describe("a column its table has and does not declare", () => {
        const undeclared = new Set(["cost", "name", "salary", "total"]);
        const stored = tables.map(table => table.name === "public.bands" ? { ...table, declared: new Set(["id"]), undeclared } : table);
        const kept = async (row: Record<string, unknown>, fields: ResultField[], query: string, catalogue = noCatalogue, roles = ["staff"]) => {
            const [left] = await withoutUnreadableColumns([row], fields, { roles }, stored, new ColumnOrigins(), catalogue, query);
            return left;
        };

        it("without origins, is dropped from a statement that names the table", async () => {
            for (const query of ["SELECT * FROM bands", "select b.* from public.\"Bands\" b", "UPDATE bands SET id = 1 RETURNING *"]) {
                expect(await kept({ id: 1, cost: 4 }, byName(["id", "cost"]), query)).toEqual({ id: 1 });
            }
        });

        it("without origins, is kept when another table declares the name, unless its rules refuse it", async () => {
            const query = "SELECT * FROM staff JOIN bands ON true";
            const row = { id: 1, name: "Ann", salary: 100 };
            expect(await kept({ ...row }, byName(["id", "name", "salary"]), query)).toEqual({ id: 1, name: "Ann" });
            expect(await kept({ ...row }, byName(["id", "name", "salary"]), query, noCatalogue, ["hr"])).toEqual(row);
        });

        it("without origins, is no reason to drop an alias, a view's column or a function's", async () => {
            for (const query of ["SELECT count(*) AS total FROM staff", "SELECT * FROM bands_summary", "SELECT * FROM list_bands($1)"]) {
                expect(await kept({ total: 3 }, byName(["total"]), query)).toEqual({ total: 3 });
            }
        });

        it("with origins, is judged by the column whose value the row holds", async () => {
            const catalogue = async (): Promise<Record<string, unknown>[]> => [
                { oid: 10, schema: "public", name: "staff", attnum: 2, column: "name" },
                { oid: 20, schema: "public", name: "bands", attnum: 2, column: "name" }
            ];
            const [ofStaff, ofBands] = [{ name: "name", tableID: 10, columnID: 2 }, { name: "name", tableID: 20, columnID: 2 }];
            expect(await kept({ name: "Ann" }, [ofBands, ofStaff], "", catalogue)).toEqual({ name: "Ann" });
            expect(await kept({ name: "Band" }, [ofStaff, ofBands], "", catalogue)).toEqual({});
            expect(await kept({ total: 3 }, [{ name: "total", tableID: 0, columnID: 0 }], "", catalogue)).toEqual({ total: 3 });
        });
    });

    it("reads the catalogue again for a column it has not seen, and for every column once its tables changed", async () => {
        const origins = new ColumnOrigins();
        const columns = ["id", "name"];
        let reads = 0;
        const catalogue = async (): Promise<Record<string, unknown>[]> => {
            reads++;
            return columns.map((column, i) => ({ oid: 10, schema: "public", name: "staff", attnum: i + 1, column }));
        };
        const read = async (...numbers: number[]) => {
            const row = Object.fromEntries(numbers.map(n => [`c${n}`, n]));
            await withoutUnreadableColumns([row], numbers.map(n => ({ name: `c${n}`, tableID: 10, columnID: n })), { roles: [] }, tables, origins, catalogue);
            return row;
        };
        expect(await read(1, 2)).toEqual({ c1: 1, c2: 2 });
        expect(await read(1, 2)).toEqual({ c1: 1, c2: 2 });
        expect(reads).toBe(1);
        columns.push("api_key", "band_id", "ssn");
        // A private one, one restricted by role, an undeclared one, and one the catalogue does not have.
        expect(await read(1, 3, 4, 5, 6)).toEqual({ c1: 1 });
        // `ctid`: no column of anybody's.
        reads = 0;
        expect(await read(-1)).toEqual({ "c-1": -1 });
        expect(reads).toBe(0);
        columns.splice(0, 5, "api_key", "id");
        origins.clear();
        expect(await read(1, 2)).toEqual({ c2: 2 });
    });

    it("reads no catalogue for a driver that reports no origins", async () => {
        const plain = judged([bands]);
        const rows = [{ id: 1, name: "x" }];
        await withoutUnreadableColumns(rows, byName(["id", "name"]), { roles: [] }, plain, new ColumnOrigins(), async () => {
            throw new Error("the catalogue is not read");
        });
        expect(rows).toEqual([{ id: 1, name: "x" }]);
    });
});
