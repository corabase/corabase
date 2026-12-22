import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { parseTablePatches } from "@corabase/types";
import type { TablePatch } from "@corabase/types";

import { TableSourceEditor } from "../src/api/table-source-editor";
import { SCHEMA_FILES, readSchemaFile, writeSchemaFixture } from "./helpers/schema-source-fixture";

/**
 * What the schema editor writes is data, printed — never text a request
 * carried — and one edit at a time, each against the files as they are on
 * disk when it starts.
 */

let fixture: ReturnType<typeof writeSchemaFixture>;
let editor: TableSourceEditor;

beforeEach(() => {
    fixture = writeSchemaFixture();
    editor = new TableSourceEditor(fixture.dir);
});

afterEach(() => fixture.cleanup());

describe("what a request cannot smuggle into the source", () => {
    it("quotes a column key that would otherwise close the property and open an expression", async () => {
        const key = "x: 1 }); process.exit(1); ({ y";
        const edit = await editor.preview([{ op: "addColumn", table: "tags", key, column: { type: { kind: "text" } } }]);
        const text = edit.files[0].contents;
        expect(text).toContain(`${JSON.stringify(key)}: col.text()`);
        expect(edit.schema.descriptors.find(d => d.slug === "tags")?.columns.map(c => c.key)).toContain(key);
    });

    it("escapes a string value, so a quote ends nothing", async () => {
        const description = "Tags\"); require(\"child_process\").execSync(\"touch pwned\"); (\"";
        const edit = await editor.preview([{ op: "setOption", table: "tags", option: "description", value: description }]);
        expect(edit.schema.descriptors.find(d => d.slug === "tags")?.description).toBe(description);
        expect(fs.existsSync(path.join(process.cwd(), "pwned"))).toBe(false);
    });

    it("writes a relation's target only as the table a slug names, never as code", async () => {
        const edit = await editor.preview([{
            op: "addRelation", table: "posts", name: "evil",
            relation: { kind: "belongsTo", target: "tags", localKey: "tag_id" }
        }]);
        expect(edit.files[0].contents).toContain("evil: rel.belongsTo(() => tags, { localKey: \"tag_id\" })");
        await expect(editor.preview([{
            op: "addRelation", table: "posts", name: "evil",
            relation: { kind: "belongsTo", target: "() => { require(\"child_process\") }" }
        }])).rejects.toThrow(/which is not a table in backend\/schema/);
    });

    describe("a value printed bare, where a string would be code", () => {
        /** Leaves a mark when the module it was printed into is loaded. */
        const mark = path.join(os.tmpdir(), `schema-edit-ran-${process.pid}`);
        const code = `(() => { process.getBuiltinModule("fs").writeFileSync(${JSON.stringify(mark)}, ""); return 10; })()`;
        const ran = (): boolean => fs.existsSync(mark);
        const wire = (patch: unknown): TablePatch[] => JSON.parse(JSON.stringify([patch]));
        const adopted = (over: Record<string, unknown>, amount: unknown): unknown => ({
            op: "adoptTable",
            table: {
                kind: "table", name: "zz", slug: "zz", table: "zz", schema: "public", primaryKey: ["id"], relations: [],
                rls: { posture: "admin-only", rules: [] },
                columns: [
                    { key: "id", column: "id", type: { kind: "text" }, nullable: false, primaryKey: true },
                    { key: "amount", column: "amount", nullable: true, type: amount }
                ],
                ...over
            }
        });

        afterEach(() => fs.rmSync(mark, { force: true }));

        const types: [string, unknown][] = [
            ["numeric precision", { kind: "numeric", precision: code }],
            ["numeric scale", { kind: "numeric", precision: 10, scale: code }],
            ["varchar length", { kind: "varchar", length: code }],
            ["vector dimensions", { kind: "vector", dimensions: code }],
            ["an array item's length", { kind: "array", of: { kind: "varchar", length: code } }],
            ["an array item's precision", { kind: "array", of: { kind: "array", of: { kind: "numeric", precision: code } } }],
            ["an array item's kind", { kind: "array", of: { kind: `text(), x: ${code}, y: col.text` } }]
        ];

        it.each(types)("%s is refused by the parser, and by the editor without it", async (_name, type) => {
            const patches = [
                { op: "addColumn", table: "tags", key: "amount", column: { type } },
                { op: "createTable", table: { name: "zz", columns: { id: { type: { kind: "text" }, primaryKey: true }, amount: { type } }, rls: "admin-only" } },
                { op: "addRelation", table: "tags", name: "peers", relation: { kind: "manyToMany", target: "tags", through: "tag_peers", sourceKey: "a_id", targetKey: "b_id", pivot: { amount: { type } } } },
                adopted({}, type)
            ];
            for (const patch of patches) {
                expect(() => parseTablePatches(wire(patch))).toThrow(/must be a/);
                await expect(editor.preview(wire(patch))).rejects.toThrow();
                expect(ran()).toBe(false);
            }
        });

        it("a relation's kind on an adopted table is refused by both too", async () => {
            const relation = { name: "tag", kind: `belongsTo(() => tags), x: ${code}, y: rel.belongsTo`, target: "tags", localKey: "amount" };
            const patch = adopted({ relations: [relation] }, { kind: "text" });
            await expect(editor.preview(wire(patch))).rejects.toThrow();
            expect(ran()).toBe(false);
            expect(() => parseTablePatches(wire(patch))).toThrow(/relations\.tag\.kind must be one of/);
        });
    });
});

describe("edits through one editor", () => {
    it("run one at a time, in the order they arrived, a refused one included", async () => {
        const results = await Promise.allSettled([
            editor.apply([{ op: "addColumn", table: "tags", key: "a", column: { type: { kind: "text" } } }]),
            editor.apply([{ op: "removeColumn", table: "tags", key: "id" }]),
            editor.apply([{ op: "addColumn", table: "tags", key: "b", column: { type: { kind: "text" } } }])
        ]);
        expect(results.map(result => result.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
        const text = readSchemaFile(fixture.dir, "tags.ts");
        expect(text).toContain("        a: col.text(),\n        b: col.text()\n");
    });

    it("all land when many arrive at once", async () => {
        const keys = Array.from({ length: 6 }, (_, index) => `c${index}`);
        await Promise.all(keys.map(key => editor.apply([{ op: "addColumn", table: "tags", key, column: { type: { kind: "text" } } }])));
        const text = readSchemaFile(fixture.dir, "tags.ts");
        for (const key of keys) expect(text).toContain(`${key}: col.text()`);
    });

    it("read the disk at the start of each edit: a change made in the IDE between two is kept", async () => {
        await editor.apply([{ op: "addColumn", table: "tags", key: "a", column: { type: { kind: "text" } } }]);
        const edited = `// edited in the IDE\n${readSchemaFile(fixture.dir, "tags.ts")}`;
        fs.writeFileSync(path.join(fixture.dir, "tags.ts"), edited);
        await editor.apply([{ op: "addColumn", table: "tags", key: "b", column: { type: { kind: "text" } } }]);
        const text = readSchemaFile(fixture.dir, "tags.ts");
        expect(text.startsWith("// edited in the IDE\n")).toBe(true);
        expect(text).toContain("b: col.text()");
    });

    it("see a table file created on disk after the editor was built", async () => {
        fs.writeFileSync(path.join(fixture.dir, "notes.ts"), SCHEMA_FILES["tags.ts"].replace(/tags/g, "notes"));
        fs.writeFileSync(path.join(fixture.dir, "index.ts"), `${SCHEMA_FILES["index.ts"]}export { notes } from "./notes";\n`);
        const edit = await editor.apply([{ op: "setOption", table: "notes", option: "history", value: true }]);
        expect(edit.files.map(file => path.basename(file.path))).toEqual(["notes.ts"]);
    });
});
