import { describe, expect, it } from "@jest/globals";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as ts from "typescript";
import { canReadColumn, canReadRelation, canWriteColumn, compileTables, maskedColumns } from "@corabase/common";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { generateTypedefs } from "../src/generate-types";
import { block, keysOf } from "./helpers/tables";

/**
 * The generated types say what the server does: a write it accepts compiles, a
 * write it refuses does not, and a row names the columns it serves. The access
 * cases are checked against the functions the server itself asks
 * (`canReadColumn`, `canWriteColumn`, `canReadRelation`), not a list of names.
 */

const people: AnyTableDef = defineTable("people", {
    columns: { id: col.uuid().primaryKey().defaultRandom() },
    relations: {
        ghosts: rel.hasMany(() => notes, { foreignKey: "ghost_id" }),
        handled: rel.hasMany(() => notes, { foreignKey: "handler_id" }),
        open: rel.hasMany(() => notes, { foreignKey: "open_id" })
    },
    rls: "admin-only"
});
const notes: AnyTableDef = defineTable("notes", {
    columns: {
        id: col.uuid().primaryKey().defaultRandom(),
        ghostId: col.uuid().private(),
        handlerId: col.uuid().access({ read: [] }),
        openId: col.uuid(),
        writeOnly: col.text().notNull().access({ read: [] }),
        masked: col.text().notNull().access({ read: [], mask: { kind: "last", keep: 4 } }),
        served: col.text().notNull().access({ read: [], write: [], mask: { kind: "last", keep: 4 } })
    },
    relations: { handler: rel.belongsTo(() => people, { localKey: "handler_id" }) },
    rls: "admin-only"
});
const profiles = defineTable("profiles", {
    columns: { userId: col.uuid().primaryKey(), bio: col.text() },
    relations: { user: rel.belongsTo(() => people, { localKey: "user_id" }) },
    rls: "admin-only"
});
const lines = defineTable("lines", {
    columns: {
        orderId: col.uuid().primaryKey(),
        sku: col.text().primaryKey(),
        buyerId: col.uuid().notNull().describe("Who bought it"),
        plainId: col.uuid().notNull()
    },
    relations: {
        order: rel.belongsTo(() => people, { localKey: "order_id" }),
        buyer: rel.belongsTo(() => people, { localKey: "buyer_id" }),
        plain: rel.belongsTo(() => people, { localKey: "plain_id" })
    },
    rls: "admin-only"
});

const tables = compileTables([people, notes, profiles, lines]);
const generated = generateTypedefs(tables);
const tableOf = (slug: string) => {
    const found = tables.find(table => table.slug === slug);
    if (!found) throw new Error(`no table ${slug}`);
    return found;
};

/** The compile errors of the generated file followed by `use`. */
function errorsWith(use: string): string[] {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-codegen-access-"));
    const file = path.join(dir, "database.types.ts");
    try {
        fs.writeFileSync(file, `${generated}\n${use}`, "utf-8");
        const program = ts.createProgram([file], {
            noEmit: true,
            strict: true,
            target: ts.ScriptTarget.ESNext,
            module: ts.ModuleKind.ESNext,
            moduleResolution: ts.ModuleResolutionKind.Bundler,
            skipLibCheck: true,
            lib: ["lib.esnext.d.ts"]
        });
        return ts.getPreEmitDiagnostics(program).map(d => ts.flattenDiagnosticMessageText(d.messageText, " "));
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe("a required foreign key has two spellings, and either one is enough", () => {
    it("compiles with the key, with the relation's name, and not with neither", () => {
        expect(errorsWith(`
export const a: Database["profiles"]["Insert"] = { userId: "u" };
export const b: Database["profiles"]["Insert"] = { user: "u" };
// @ts-expect-error neither spelling
export const c: Database["profiles"]["Insert"] = { bio: "x" };
export const d: Database["lines"]["Insert"] = { orderId: "o", sku: "s", buyerId: "b", plainId: "p" };
export const e: Database["lines"]["Insert"] = { order: "o", sku: "s", buyer: "b", plain: "p" };
// @ts-expect-error no buyer
export const f: Database["lines"]["Insert"] = { orderId: "o", sku: "s", plainId: "p" };
// @ts-expect-error no order
export const g: Database["lines"]["Insert"] = { sku: "s", buyerId: "b", plainId: "p" };
// @ts-expect-error no plain
export const h: Database["lines"]["Insert"] = { orderId: "o", sku: "s", buyerId: "b" };
`)).toEqual([]);
    });
});

describe("Update", () => {
    it("leaves out a primary key that is also a foreign key, under both names", () => {
        expect(keysOf(block(generated, "Update", "profiles"))).toEqual(["bio"]);
        const keys = keysOf(block(generated, "Update", "lines"));
        for (const key of ["orderId", "order", "sku"]) expect(keys).not.toContain(key);
        expect(keys).toEqual(expect.arrayContaining(["buyerId", "buyer", "plainId", "plain"]));
    });
});

describe("column access", () => {
    const viewer = { uid: "u", roles: ["admin"] };
    const table = tableOf("notes");
    const masked = maskedColumns(table, viewer).map(column => column.key);

    it.each(table.columns.map(column => [column.key, column] as const))("%s is in the types the server's rules put it in", (key, column) => {
        const served = canReadColumn(column, viewer) || masked.includes(key);
        expect(keysOf(block(generated, "Row", "notes")).includes(key)).toBe(served);
        expect(keysOf(block(generated, "Insert", "notes")).includes(key)).toBe(canWriteColumn(column, viewer));
    });

    it("covers each kind of closed column", () => {
        expect(masked).toEqual(expect.arrayContaining(["masked", "served"]));
        expect(keysOf(block(generated, "Row", "notes"))).not.toContain("writeOnly");
        expect(keysOf(block(generated, "Insert", "notes"))).toContain("writeOnly");
    });

    it("offers an include only of a relation the server would include", () => {
        const related = (slug: string) => tables.find(candidate => candidate.slug === slug);
        for (const slug of ["people", "notes"]) {
            const owner = tableOf(slug);
            for (const relation of owner.relations) {
                const readable = canReadRelation(owner, relation, viewer, related);
                const names = { row: keysOf(block(generated, "Row", slug)).includes(relation.name), relations: keysOf(block(generated, "Relations", slug)).includes(relation.name) };
                expect({ name: relation.name, ...names }).toEqual({ name: relation.name, row: readable, relations: readable });
            }
        }
        expect(keysOf(block(generated, "Relations", "people"))).toEqual(["open"]);
    });
});
