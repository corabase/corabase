/**
 * `schema.generated.ts` is loaded by the server, and the names in it can come
 * from a database somebody else made (`cora schema introspect`). A Postgres
 * name may hold any character, a line break included: whatever it holds stays
 * a string, and never becomes a statement.
 */
import { describe, expect, it } from "@jest/globals";
import ts from "typescript";

import { renderDrizzleSchema } from "../src/schema/plan/render-drizzle";
import type { SchemaPlan } from "../src/schema/plan/types";
import { planSchema } from "../src/schema/plan/plan-schema";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";

/** Each closes the line, the string or the template it is written in, and then runs something. */
const HOSTILE = [
    "x\n]));globalThis.PWNED=1;(a=>([//",
    "x\u2028]));globalThis.PWNED=1;(a=>([//",
    "x\r]));globalThis.PWNED=1;//",
    "x\");globalThis.PWNED=1;(\"",
    "x`);globalThis.PWNED=1;(`",
    "x${globalThis.PWNED=1}",
    "x*/globalThis.PWNED=1;/*"
];

/** Whether `PWNED` is anywhere in the code itself, rather than in a string or a comment. */
function runsIt(source: string): boolean {
    const file = ts.createSourceFile("schema.generated.ts", source, ts.ScriptTarget.Latest, true);
    let found = false;
    const visit = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && node.text === "PWNED") found = true;
        ts.forEachChild(node, visit);
    };
    visit(file);
    return found;
}

const events = defineTable("events", {
    columns: { id: col.integer().primaryKey(), kind: col.text(), note: col.text() },
    indexes: [{ columns: ["kind"], include: ["note"], where: { column: "kind", op: "=", value: "MARK" }, reason: "listed by kind" }],
    rls: "admin-only"
});

/** The plan with every string that is `from`, or holds it, carrying `to` there instead. */
function renamed<T>(value: T, from: string, to: string): T {
    if (typeof value === "string") return value.split(from).join(to) as T;
    if (Array.isArray(value)) return value.map(item => renamed(item, from, to)) as T;
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([key, item]) =>
            [key, key === "varName" || key === "kind" ? item : renamed(item, from, to)])) as T;
    }
    return value;
}

describe("names in the generated schema", () => {
    const plan: SchemaPlan = planSchema(compileSchema([events]));

    it("starts from a plan with an INCLUDE and a predicate, or proves nothing", () => {
        const source = renderDrizzleSchema(plan);
        expect(source).toContain("// INCLUDE (note)");
        expect(source).toContain("MARK");
    });

    for (const name of HOSTILE) {
        it(`keeps ${JSON.stringify(name)} a string, wherever it stands`, () => {
            for (const place of ["note", "MARK", "events_kind", "events_", "admin"]) {
                expect(runsIt(renderDrizzleSchema(renamed(plan, place, name)))).toBe(false);
            }
            const inSchema: SchemaPlan = {
                ...plan,
                declaredSchemas: [name],
                tables: plan.tables.map(table => ({ ...table, table: name, schema: name, declaredSchema: name }))
            };
            expect(runsIt(renderDrizzleSchema(inSchema))).toBe(false);
        });
    }
});
