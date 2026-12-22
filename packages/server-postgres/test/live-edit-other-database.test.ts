/**
 * Planning a live edit whose change belongs to another database: the
 * statements run on the default one, so nothing another stores may reach them.
 * `live-apply-restart.test.ts` holds the same against two real databases.
 */
import { describe, expect, it } from "@jest/globals";
import { compileSchema } from "@corabase/common";
import { col, defineTable, defineView, type CompiledTable } from "@corabase/types";
import { classifySchemaEdit, generateSchemaCommit, SchemaCommitError } from "../src/schema/generate-schema-commit";

interface Shape {
    database?: string;
    indexed?: boolean;
    open?: boolean;
}

const project = ({ database = "analytics", indexed, open }: Shape = {}): readonly CompiledTable[] => compileSchema([
    defineTable("posts", { columns: { id: col.uuid().defaultRandom().primaryKey() }, rls: "admin-only" }),
    defineTable("events", {
        ...(database === "(default)" ? {} : { database }),
        columns: {
            id: col.uuid().defaultRandom().primaryKey(),
            size: col.integer()
        },
        ...(indexed ? { indexes: [{ columns: ["size"] }] } : {}),
        rls: open ? [{ operation: "select", access: "authenticated" }] : "admin-only"
    })
]);

const verdicts = (before: readonly CompiledTable[], after: readonly CompiledTable[]) =>
    classifySchemaEdit(before, after).changes.map(({ collection, verdict }) => ({ collection, verdict }));

describe("an edit of a table on another database", () => {
    it("refuses a move between databases, both ways", () => {
        const [here, there] = [project({ database: "(default)" }), project()];
        expect(verdicts(here, there)).toEqual([{ collection: "events", verdict: "needs-migration" }]);
        expect(verdicts(there, here)).toEqual([{ collection: "events", verdict: "needs-migration" }]);
    });

    it("refuses a view added there", async () => {
        const after = [...project(), ...compileSchema([defineView("sizes", {
            database: "analytics",
            columns: { id: col.uuid().primaryKey() },
            query: "SELECT id FROM events"
        })])];
        await expect(generateSchemaCommit({ before: project(), after })).rejects.toBeInstanceOf(SchemaCommitError);
    });

    it("applies a change to its rules, which needs no statement", async () => {
        const commit = await generateSchemaCommit({ before: project(), after: project({ open: true }) });
        expect(commit.statements).toEqual([]);
        expect(commit.classified.applicable).toBe(true);
    });

    it("can be committed as source only, saying when the change is made", async () => {
        const commit = await generateSchemaCommit({
            before: project().filter(table => table.descriptor.slug !== "events"), after: project(), sourceOnly: true
        });
        expect(commit.statements).toEqual([]);
        expect(commit.message).toContain("analytics changed at next start");
        expect(commit.files.some(file => file.contents.includes("events"))).toBe(true);
    });

    it("refuses an index added there", () => {
        expect(verdicts(project(), project({ indexed: true }))).toEqual([{ collection: "events", verdict: "needs-migration" }]);
    });
});
