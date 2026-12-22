import { afterEach, describe, expect, it, jest } from "@jest/globals";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { rulePatches, type SecurityRule, type TablePatch } from "@corabase/types";

import { TableSourceEditor, TableSourceEditError, type TableSourceEdit } from "../src/api/table-source-editor";
import { SCHEMA_FILES, readSchemaFile, writeSchemaFixture } from "./helpers/schema-source-fixture";

/**
 * An edit changes what it names and nothing else: the neighbours on the same
 * line, the comments, the constants a value is written with. Where a change
 * reaches into code, it is refused.
 */

const HEAD = "import { defineTable, col, rel } from \"@corabase/server/schema\";\n";
const TEXT = { type: { kind: "text" } } as const;

let fixture: ReturnType<typeof writeSchemaFixture> | undefined;
afterEach(() => {
    fixture?.cleanup();
    fixture = undefined;
    jest.restoreAllMocks();
});

function open(files: Record<string, string>): TableSourceEditor {
    fixture?.cleanup();
    fixture = writeSchemaFixture({ ...SCHEMA_FILES, ...files });
    return new TableSourceEditor(fixture.dir);
}

const contentsOf = (edit: TableSourceEdit, name = "tags.ts"): string => {
    const found = edit.files.find(file => path.basename(file.path) === name);
    if (!found) throw new Error(`${name} was not changed`);
    return found.contents;
};

/** `tags.ts` after `patches`. */
const edited = async (files: Record<string, string>, patches: TablePatch[], name?: string): Promise<string> =>
    contentsOf(await open(files).preview(patches), name);

async function refused(files: Record<string, string>, patches: TablePatch[]): Promise<TableSourceEditError> {
    const editor = open(files);
    try {
        await editor.preview(patches);
    } catch (error) {
        if (error instanceof TableSourceEditError) return error;
        throw error;
    }
    throw new Error("the edit was not refused");
}

/** `tags.ts` with these column lines. */
const columns = (lines: string, head = HEAD, before = "", after = "    rls: \"admin-only\"\n"): Record<string, string> => ({
    "tags.ts": `${head}\nexport const tags = defineTable("tags", {\n${before}    columns: {\n${lines}\n    },\n${after}});\n`
});

const ID = "        id: col.uuid().primaryKey().defaultRandom(),\n";

describe("members that share a line", () => {
    const pair = columns(`${ID}        createdAt: col.date(), updatedAt: col.date(),\n        label: col.text()`);

    it("removing one leaves its neighbour", async () => {
        expect(await edited(pair, [{ op: "removeColumn", table: "tags", key: "updatedAt" }]))
            .toBe(pair["tags.ts"].replace(" updatedAt: col.date(),", ""));
        expect(await edited(pair, [{ op: "removeColumn", table: "tags", key: "createdAt" }]))
            .toBe(pair["tags.ts"].replace("createdAt: col.date(), ", ""));
    });

    it("moving one leaves its neighbour", async () => {
        expect(await edited(pair, [{ op: "moveColumn", table: "tags", key: "updatedAt" }]))
            .toBe(pair["tags.ts"].replace(" updatedAt: col.date(),", "").replace("label: col.text()", "label: col.text(),\n        updatedAt: col.date()"));
    });

    it("a column is added before the second of a pair, not before the pair", async () => {
        expect(await edited(pair, [{ op: "addColumn", table: "tags", key: "x", column: TEXT, before: "updatedAt" }]))
            .toBe(pair["tags.ts"].replace("updatedAt:", "x: col.text(), updatedAt:"));
    });

    it("removing an option leaves the slug beside it", async () => {
        const files = columns(ID.trimEnd().replace(/,$/, ""), HEAD, "    slug: \"labels\", description: \"Labels\",\n");
        const editor = open(files);
        const edit = await editor.preview([{ op: "setOption", table: "labels", option: "description", value: null }]);
        expect(contentsOf(edit)).toBe(files["tags.ts"].replace(" description: \"Labels\",", ""));
        expect(edit.schema.descriptors.some(descriptor => descriptor.slug === "labels")).toBe(true);
    });

    it("removing a rule leaves the rule beside it", async () => {
        const files = columns(`${ID}        label: col.text()`, HEAD, "",
            "    rls: [\n        { operation: \"delete\", roles: [\"admin\"] }, { operation: \"insert\", access: \"authenticated\" }\n    ]\n");
        expect(await edited(files, [{ op: "removeRule", table: "tags", index: 1 }]))
            .toBe(files["tags.ts"].replace(", { operation: \"insert\", access: \"authenticated\" }", ""));
    });

    it("dropping an import leaves the statement beside it", async () => {
        const users = SCHEMA_FILES["users.ts"].replace("import { posts } from \"./posts\";", "import { posts } from \"./posts\"; export const LIMIT = 3;");
        const text = await edited({ "users.ts": users }, [{ op: "removeRelation", table: "users", name: "posts" }], "users.ts");
        expect(text).toContain("export const LIMIT = 3;");
        expect(text).not.toContain("./posts");
    });
});

describe("comments the edit did not name", () => {
    it("a removed first member leaves the comment of the next one", async () => {
        const source = `${HEAD}\nexport const tags = defineTable("tags", {\n    columns: { legacy: col.text(),\n        // Public: shown on the site\n        label: col.text(),\n        id: col.uuid().primaryKey() },\n    rls: "admin-only"\n});\n`;
        expect(await edited({ "tags.ts": source }, [{ op: "removeColumn", table: "tags", key: "legacy" }]))
            .toBe(source.replace(" legacy: col.text(),", ""));
    });

    it("a moved column takes the comment at the end of its line", async () => {
        const files = columns(`${ID}        label: col.text(), // shown in the header\n        other: col.text()`);
        expect(await edited(files, [{ op: "moveColumn", table: "tags", key: "label" }]))
            .toContain("        other: col.text(),\n        label: col.text() // shown in the header\n    },");
    });

    it("a section heading above a blank line stays when the column under it goes", async () => {
        const files = columns(`${ID}        // ── Shown on the site ──\n\n        // the short name\n        label: col.text(),\n        other: col.text()`);
        expect(await edited(files, [{ op: "removeColumn", table: "tags", key: "label" }]))
            .toBe(files["tags.ts"].replace("        // the short name\n        label: col.text(),\n", ""));
    });

    it("an empty object keeps the note inside it", async () => {
        const files = columns(`${ID}        label: col.text()`, HEAD, "", "    relations: {\n        // TODO: once settled with Ana\n    },\n    rls: \"admin-only\"\n");
        expect(await edited(files, [{ op: "addRelation", table: "tags", name: "p", relation: { kind: "hasMany", target: "posts", foreignKey: "tag_id" } }]))
            .toContain("        // TODO: once settled with Ana\n        p: rel.hasMany(() => posts, { foreignKey: \"tag_id\" })\n    },");
    });

    it("the header of the index stays when its first export goes", async () => {
        const files = {
            "index.ts": "// The tables this backend serves.\nexport { tags } from \"./tags\"; // labels\nexport { users } from \"./users\"; // people\nexport { posts } from \"./posts\";\n",
            "archived.ts": ""
        };
        expect(await edited(files, [{ op: "deleteTable", table: "tags" }], "index.ts"))
            .toBe("// The tables this backend serves.\nexport { users } from \"./users\"; // people\nexport { posts } from \"./posts\";\n");
    });

    it("comments inside a list of indexes stay when another index is added", async () => {
        const files = columns(`${ID}        label: col.text()`, HEAD, "", "    rls: \"admin-only\",\n    indexes: [\n        // the search box\n        { columns: ['label'] } // keep\n    ]\n");
        expect(await edited(files, [{ op: "setOption", table: "tags", option: "indexes", value: [{ columns: ["label"] }, { columns: ["id", "label"] }] }]))
            .toBe(files["tags.ts"].replace("{ columns: ['label'] } // keep", "{ columns: ['label'] }, // keep\n        { columns: [\"id\", \"label\"] }"));
    });
});

describe("a column written with code", () => {
    const LABELS_FILE = "export const LABELS = [\"a\", \"b\"] as const;\nexport interface Meta { a: string }\n";
    const files: Record<string, string> = {
        ...columns(
            `${ID}        label: col.text({ enum: LABELS }) // trailing\n            // must match the mobile app\n            .default(LABELS[0]),\n        meta: col.jsonb().$type<Meta>()`,
            `${HEAD}import { LABELS, type Meta } from "./labels";\n`
        ),
        "labels.ts": LABELS_FILE
    };
    const label = { ...TEXT, oneOf: ["a", "b"], default: { kind: "literal", value: "a" } } as const;

    it("a flag is added beside the constants, the type and the comments", async () => {
        const text = await edited(files, [
            { op: "changeColumn", table: "tags", key: "label", column: { ...label, oneOf: ["a", "b"], notNull: true } },
            { op: "changeColumn", table: "tags", key: "meta", column: { type: { kind: "jsonb" }, notNull: true } }
        ]);
        expect(text).toBe(files["tags.ts"]
            .replace("col.text({ enum: LABELS }) //", "col.text({ enum: LABELS }).notNull() //")
            .replace(".$type<Meta>()", ".$type<Meta>().notNull()"));
    });

    it("a default is removed, whatever it was written with", async () => {
        const text = await edited(files, [{ op: "changeColumn", table: "tags", key: "label", column: { ...TEXT, oneOf: ["a", "b"] } }]);
        expect(text).toContain("col.text({ enum: LABELS }) // trailing\n");
        expect(text).not.toContain("LABELS[0]");
    });

    it("a change of the value a constant gives is refused, naming the constant", async () => {
        const error = await refused(files, [{ op: "changeColumn", table: "tags", key: "label", column: { ...label, oneOf: ["a", "b", "c"] } }]);
        expect(error.code).toBe("SCHEMA_EDIT_REFUSED");
        expect(error.message).toMatch(/column "label" of table "tags" is edited in code.*`LABELS`/);
        expect(error.problems).toEqual([expect.objectContaining({ table: "tags", key: "label" })]);
    });

    it("a rename keeps them too", async () => {
        const text = await edited(files, [{ op: "renameColumn", table: "tags", key: "label", to: "title", column: { ...label, oneOf: ["a", "b"], column: "label" } }]);
        expect(text).toContain("        title: col.text(\"label\", { enum: LABELS }) // trailing\n            // must match the mobile app\n            .default(LABELS[0]),");
    });

    it("a template literal in a kept transform keeps every line", async () => {
        const transform = ".transform({\n            beforeSave: ({ value }) => {\n                const t = `line one\nline two`;\n                return value + t;\n            }\n        })";
        const source = columns(`${ID}        label: col.text()${transform}`);
        expect(await edited(source, [{ op: "changeColumn", table: "tags", key: "label", column: { ...TEXT, notNull: true } }]))
            .toBe(source["tags.ts"].replace("col.text()", "col.text().notNull()"));
        expect(await edited(source, [{ op: "moveColumn", table: "tags", key: "label", before: "id" }]))
            .toContain(`        label: col.text()${transform},\n        id:`);
    });
});

describe("a rule written with code", () => {
    const RULES_FILE = "import { policy } from \"@corabase/server/schema\";\nexport const STAFF = [\"staff\"];\nexport const staffOnly = { roles: STAFF };\nexport const ownsRow = (f: string) => policy.compare(policy.field(f), \"eq\", policy.authUid());\n";
    const files: Record<string, string> = {
        ...columns(`${ID}        ownerId: col.text("owner_id")`, "import { defineTable, col, policy } from \"@corabase/server/schema\";\nimport { ownsRow, staffOnly, STAFF } from \"./rules\";\n", "",
            "    rls: [\n        {\n            operation: \"select\",\n            // GDPR: never widen this without legal\n            roles: STAFF,\n            condition: ownsRow(\"ownerId\")\n        },\n        { ...staffOnly, operation: \"update\" },\n        { operation: \"delete\", condition: policy.compare(policy.field(\"ownerId\"), \"eq\", policy.authUid()) }\n    ]\n"),
        "rules.ts": RULES_FILE
    };
    const rules = async (): Promise<SecurityRule[]> =>
        [...(await open(files).compileCurrent()).descriptors.find(table => table.slug === "tags")!.rls.rules];

    it("is renamed with its constants, its call and its comment", async () => {
        const [first, second] = await rules();
        expect(await edited(files, [{ op: "replaceRule", table: "tags", index: 0, rule: { ...first, name: "staff_read" } }]))
            .toBe(files["tags.ts"].replace("condition: ownsRow(\"ownerId\")", "condition: ownsRow(\"ownerId\"),\n            name: \"staff_read\""));
        expect(await edited(files, [{ op: "replaceRule", table: "tags", index: 1, rule: { ...second, name: "staff_update" } }]))
            .toBe(files["tags.ts"].replace("...staffOnly, operation: \"update\"", "...staffOnly, operation: \"update\", name: \"staff_update\""));
    });

    it("is refused when the change is to what the code says", async () => {
        const [first, second] = await rules();
        const constant = await refused(files, [{ op: "replaceRule", table: "tags", index: 0, rule: { ...first, roles: ["staff", "owner"] } }]);
        expect(constant.code).toBe("SCHEMA_EDIT_REFUSED");
        expect(constant.message).toMatch(/Rule 0 of table "tags" is edited in code.*`STAFF`/);
        const spread = await refused(files, [{ op: "replaceRule", table: "tags", index: 1, rule: { ...second, roles: ["owner"] } }]);
        expect(spread.message).toMatch(/Rule 1 of table "tags" is edited in code.*staffOnly/);
    });

    it("a condition written with the policy builders alone is written here, and can change", async () => {
        const third = (await rules())[2];
        const text = await edited(files, [{ op: "replaceRule", table: "tags", index: 2, rule: { operation: "delete", roles: ["admin"], condition: { ownerId: "x" } } }]);
        expect(third.operation).toBe("delete");
        expect(text).toContain("{ operation: \"delete\", roles: [\"admin\"], condition: { ownerId: \"x\" } }");
    });

    it("rules held in a variable are not replaced by a posture", async () => {
        const held = columns(`${ID}        label: col.text()`, `${HEAD}\n// Reviewed by security\nconst staffRules = [{ operation: "select" as const, access: "authenticated" as const }];\n`, "", "    rls: staffRules\n");
        expect((await refused(held, [{ op: "setRls", table: "tags", rls: "admin-only" }])).message).toMatch(/edited in code.*`staffRules`/);
        const spread = { "tags.ts": held["tags.ts"].replace("rls: staffRules", "rls: [...staffRules]") };
        expect((await refused(spread, [{ op: "setRls", table: "tags", rls: "admin-only" }])).message).toMatch(/edited in code.*spreads/);
    });
});

describe("the rule an edit was made against", () => {
    const at = async (editor: TableSourceEditor): Promise<SecurityRule[]> =>
        [...(await editor.compileCurrent()).descriptors.find(table => table.slug === "posts")!.rls.rules];

    it("a stale tab's edit is refused as stale, and writes nothing", async () => {
        const editor = open({});
        const old = await at(editor);
        await editor.apply([{ op: "removeRule", table: "posts", index: 0 }]);
        const now = readSchemaFile(fixture!.dir, "posts.ts");
        const tightened = old.map((rule, i) => (i === 1 ? { ...rule, roles: ["chief-editor"] } : rule));
        await expect(editor.apply(rulePatches("posts", old, tightened))).rejects.toMatchObject({ code: "SCHEMA_EDIT_STALE_FILE" });
        await expect(editor.apply(rulePatches("posts", old, old.slice(0, 2)))).rejects.toMatchObject({ code: "SCHEMA_EDIT_STALE_FILE" });
        expect(readSchemaFile(fixture!.dir, "posts.ts")).toBe(now);
    });

    it("a table that no longer has a list of rules is stale too", async () => {
        const editor = open({});
        const [first] = await at(editor);
        await editor.apply([{ op: "setRls", table: "posts", rls: "admin-only" }]);
        await expect(editor.apply([{ op: "removeRule", table: "posts", index: 0, expected: first }])).rejects.toMatchObject({ code: "SCHEMA_EDIT_STALE_FILE" });
    });

    it("the rule it expects is edited, and so is a rule with nothing expected", async () => {
        const editor = open({});
        const old = await at(editor);
        await editor.apply(rulePatches("posts", old, [old[0], { ...old[1], name: "write" }, old[2]]));
        await editor.apply([{ op: "removeRule", table: "posts", index: 2 }]);
        expect((await at(editor)).map(rule => rule.name)).toEqual([undefined, "write"]);
    });
});

describe("imports", () => {
    it("builders imported by two statements are not imported again", async () => {
        const files = columns(ID.trimEnd().replace(/,$/, ""), "import { defineTable } from \"@corabase/server/schema\";\nimport { col, rel } from \"@corabase/server/schema\";\n");
        const text = await edited(files, [{ op: "addColumn", table: "tags", key: "x", column: TEXT }]);
        expect(text.match(/\bcol\b[^.]*from/g)).toHaveLength(1);
        expect(text).toContain(files["tags.ts"].slice(0, files["tags.ts"].indexOf("        id:")));
    });

    it("sql imported from @corabase/types is used as it is", async () => {
        const files = columns(ID.trimEnd().replace(/,$/, ""), "import { defineTable, col } from \"@corabase/server/schema\";\nimport { sql } from \"@corabase/types\";\n");
        const text = await edited(files, [{ op: "addColumn", table: "tags", key: "x", column: { ...TEXT, default: { kind: "sql", expression: "f()" } } }]);
        expect(text.match(/import .*\bsql\b/g)).toHaveLength(1);
    });

    it("a name the file uses for something else is refused, not imported over", async () => {
        const files = columns(ID.trimEnd().replace(/,$/, ""), "import { defineTable, col } from \"@corabase/server/schema\";\nconst sql = \"select 1\";\nexport const q = sql;\n");
        const error = await refused(files, [{ op: "addColumn", table: "tags", key: "x", column: { ...TEXT, default: { kind: "sql", expression: "f()" } } }]);
        expect(error.message).toMatch(/`sql`/);
    });

    it("pivot columns bring the builders they use", async () => {
        const text = await edited({}, [{
            op: "addRelation", table: "tags", name: "posts",
            relation: { kind: "manyToMany", target: "posts", pivot: { code: { ...TEXT, default: { kind: "sql", expression: "f()" } }, k: { type: { kind: "enum", name: "k", values: ["a"] } } } }
        }]);
        expect(text).toMatch(/^import \{ defineTable, col, rel, sql, pgEnum \}|^import \{ defineTable, col(, (rel|sql|pgEnum)){3} \}/);
    });
});

describe("the bytes of the file", () => {
    it("a byte order mark is kept, and moves nothing", async () => {
        const text = await edited({ "tags.ts": `\uFEFF${SCHEMA_FILES["tags.ts"]}` }, [{ op: "addColumn", table: "tags", key: "x", column: TEXT }]);
        expect(text).toBe(`\uFEFF${SCHEMA_FILES["tags.ts"].replace("label: col.text().notNull()", "label: col.text().notNull(),\n        x: col.text()")}`);
    });

    it("a file with a byte order mark is written, not called stale", async () => {
        const editor = open({ "tags.ts": `\uFEFF${SCHEMA_FILES["tags.ts"]}` });
        await editor.apply([{ op: "addColumn", table: "tags", key: "x", column: TEXT }]);
        expect(readSchemaFile(fixture!.dir, "tags.ts").startsWith("\uFEFFimport")).toBe(true);
    });

    it("a CRLF file gets CRLF lines", async () => {
        const crlf = SCHEMA_FILES["tags.ts"].replace(/\n/g, "\r\n");
        const text = await edited({ "tags.ts": crlf }, [{ op: "addColumn", table: "tags", key: "x", column: TEXT }]);
        expect(text.replace(/\r\n/g, "")).not.toContain("\n");
        const removed = await edited({ "tags.ts": crlf }, [{ op: "removeColumn", table: "tags", key: "label" }]);
        expect(removed.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
        expect(removed).not.toContain("\r\n\r\n    }");
    });
});

describe("a relation", () => {
    it("keeps the annotation of its thunk", async () => {
        const users = SCHEMA_FILES["users.ts"].replace("{ defineTable, col, rel }", "{ defineTable, col, rel, type AnyTableDef }").replace("() => posts", "(): AnyTableDef => posts");
        const text = await edited({ "users.ts": users }, [{
            op: "changeRelation", table: "users", name: "posts",
            relation: { kind: "hasMany", target: "posts", foreignKey: "author_id", orderBy: [["title", "asc"]] }
        }], "users.ts");
        expect(text).toBe(users.replace("{ foreignKey: \"author_id\" }", "{ foreignKey: \"author_id\", orderBy: [[\"title\", \"asc\"]] }"));
    });

    it("keeps it when the target changes, and swaps the import", async () => {
        const users = SCHEMA_FILES["users.ts"].replace("{ defineTable, col, rel }", "{ defineTable, col, rel, type AnyTableDef }").replace("() => posts", "(): AnyTableDef => posts");
        const text = await edited({ "users.ts": users }, [{
            op: "changeRelation", table: "users", name: "posts", relation: { kind: "hasMany", target: "tags", foreignKey: "author_id" }
        }], "users.ts");
        expect(text).toContain("rel.hasMany((): AnyTableDef => tags, { foreignKey: \"author_id\" })");
        expect(text).not.toContain("./posts");
    });
});

describe("writing several files", () => {
    it("puts every file back when one cannot be written", async () => {
        const editor = open({});
        const edit = await editor.preview([
            { op: "addColumn", table: "posts", key: "x", column: TEXT },
            { op: "addColumn", table: "tags", key: "x", column: TEXT }
        ]);
        const blocked = path.join(fixture!.dir, "tags.ts");
        const rename = fsp.rename.bind(fsp);
        jest.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
            if (to === fs.realpathSync(blocked)) throw new Error("EIO");
            return rename(from, to);
        });
        const writeFile = fsp.writeFile.bind(fsp);
        jest.spyOn(fsp, "writeFile").mockImplementation(async (file, data, options) => {
            if (file === blocked) throw new Error("EIO");
            return writeFile(file, data, options);
        });
        await expect(editor.write(edit)).rejects.toThrow("EIO");
        expect(readSchemaFile(fixture!.dir, "posts.ts")).toBe(SCHEMA_FILES["posts.ts"]);
        expect(readSchemaFile(fixture!.dir, "tags.ts")).toBe(SCHEMA_FILES["tags.ts"]);
        expect(fs.readdirSync(fixture!.dir).sort()).toEqual(Object.keys(SCHEMA_FILES).sort());
    });
});
