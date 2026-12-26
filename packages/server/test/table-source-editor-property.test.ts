import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import path from "node:path";
import { Node, Project, ts, type ObjectLiteralExpression } from "ts-morph";
import { columnDefFromWire, type ColumnDef, type SecurityRule, type TablePatch, type WireColumnDef } from "@corabase/types";

import { TableSourceEditor, TableSourceEditError } from "../src/api/table-source-editor";
import { SCHEMA_FILES, writeSchemaFixture } from "./helpers/schema-source-fixture";

/**
 * Every operation on every member of schema files written the way people write
 * them. Whatever the file looks like, an edit is one of two things: a refusal,
 * or a file in which every member it did not name, every comment that is not
 * the removed member's own and every other statement is byte for byte what it
 * was — and which still compiles.
 *
 * A comment that belongs to one member says so: `[title]`, `[rule 0]`.
 */

/** Several members on one line, and comments in every place one can stand. */
const DENSE = `import { defineTable, col } from "@corabase/server/schema"; import { rel, sql } from "@corabase/server/schema";
import { users } from "./users"; // The people.

// Free: what the labels may be.
const LABELS = ["one", "two"] as const;

/** Free: the table. */
export const tags = defineTable("tags", { slug: "tags", description: "Tags, all of them", history: true,
    columns: { id: col.uuid().primaryKey().defaultRandom(), label: col.enum(LABELS).notNull(), /* [title] */ title: col.text(), // free: the end of the line
        // [position] by hand

        // Free: a section.
        position: col.integer().default(0), ownerId: col.uuid("owner_id"), reviewerId: col.uuid("reviewer_id"), createdAt: col.timestamp({ withTimezone: true }).default(sql\`now()\`) },
    relations: { owner: rel.belongsTo(() => users, { localKey: "owner_id" }), reviewer: rel.belongsTo(() => users, { localKey: "reviewer_id" }) },
    rls: [{ operation: "select", access: "public" }, /* [rule 1] */ { operation: "insert", roles: ["editor"] }, { operation: "delete", roles: ["admin"] }] });

export const after = 1; // Free: the last line.
`;

/** Values held in code: constants, spreads, calls, a transform with a template literal, quotes of both kinds. */
const CODED = `import {
    defineTable, // free: the table builder
    col,
    rel,
    type AnyTableDef,
} from '@corabase/server/schema';
import { users } from './users';

const STAFF = ['admin', 'editor'];
const staffOnly = { roles: STAFF };
const ownsRow = (field: string) => ({ ownerField: field });
const LENGTH = 80;

export const tags = defineTable('tags', {
    // [description]
    description: 'It\\'s a "tag"',
    columns: {
        id: col.uuid().primaryKey().defaultRandom(), // [id] made by Postgres
        // [label] trimmed, and
        // [label] kept on two lines.
        label: col
            .varchar({ length: LENGTH }) // [label]
            .notNull()
            .transform({
                beforeSave: ({ value }) => \`
  \${value.trim()}
      ends here\`.trim()
            }),

        /* [title] */
        title: col.text('the_title').notNull(),
        'odd-key': col.text("odd_key"), /* [odd-key] */
        ownerId: col.uuid('owner_id'),
        meta: col.jsonb().$type<{ a: string }>()
    },
    relations: {
        owner: rel.belongsTo((): AnyTableDef => users, {
            localKey: 'owner_id' // [owner]
        }),
    },
    rls: [
        // [rule 0] for everyone
        { operation: 'select', access: 'public' },
        { operations: ['insert', 'update'], ...staffOnly }, // [rule 1]
        // Free: after a gap.

        { operation: 'delete', roles: STAFF /* [rule 2] */ },
        { operation: 'select', ...ownsRow('ownerId') }
    ],
    history: true, // [history]
});
`;

/** Wrapped, cast and tabbed. */
const WRAPPED = `import { rel, sql } from "@corabase/server/schema"
import { defineTable, col } from "@corabase/server/schema"
import { users } from "./users"

const config = 1

export const tags = defineTable("tags", {
\tcolumns: ({
\t\tid: col.uuid().primaryKey().defaultRandom()
\t\t, label: col.text()
\t\t, title: col.text().default("a, b } // not a comment")
\t\t, ownerId: col.uuid("owner_id")
\t}),
\trelations: { owner: rel.belongsTo(() => users, { localKey: "owner_id" }) },
\trls: [
\t\t{ operation: "select", access: "public" }, { operation: "insert", access: "public" },
\t\t{ operation: "update", access: "public" } as const,
\t] as const,
\tdescription: "Tags" })
`;

/** Each file, and how many of its edits to make: every one, or every fifth for a file that differs only in its encoding. */
const CORPUS: [name: string, contents: string, every: number][] = [
    ["dense", DENSE, 1],
    ["coded", CODED, 1],
    ["wrapped", WRAPPED, 1],
    ["dense, CRLF", DENSE.replace(/\n/g, "\r\n"), 5],
    ["coded, CRLF and a byte order mark", `\uFEFF${CODED.replace(/\n/g, "\r\n")}`, 5],
    ["wrapped, with a byte order mark", `\uFEFF${WRAPPED}`, 5]
];

// ── Reading a file, without the editor ──────────────────────────────────────

const unwrap = (node: Node | undefined): Node | undefined =>
    Node.isAsExpression(node) || Node.isParenthesizedExpression(node) || Node.isSatisfiesExpression(node) ? unwrap(node.getExpression()) : node;

const MAPS = ["columns", "relations"] as const;

interface Written {
    /** The table's keys, by name, `columns`, `relations` and `rls` left out. */
    options: Map<string, string>;
    columns: Map<string, string>;
    relations: Map<string, string>;
    rules: string[];
    comments: string[];
    /** The statements that are neither the table nor an import, and the import lines' names. */
    others: string[];
    imports: string[];
}

const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { noLib: true } });

function read(raw: string): Written {
    const text = raw.replace(/^\uFEFF/, "");
    const source = project.createSourceFile("tags.ts", text, { overwrite: true });
    const config = source.getVariableDeclarationOrThrow("tags").getInitializerIfKindOrThrow(ts.SyntaxKind.CallExpression).getArguments()[1];
    if (!Node.isObjectLiteralExpression(config)) throw new Error("no config");
    const members = (object: ObjectLiteralExpression): Map<string, Node> => new Map(object.getProperties().map(property => {
        if (!Node.isPropertyAssignment(property)) throw new Error("not a property");
        const name = property.getNameNode();
        return [Node.isStringLiteral(name) ? name.getLiteralValue() : name.getText(), property];
    }));
    const texts = (nodes: Map<string, Node>) => new Map([...nodes].map(([key, node]) => [key, node.getText()]));
    const top = members(config);
    const value = (key: string): Node | undefined => {
        const property = top.get(key);
        return Node.isPropertyAssignment(property) ? unwrap(property.getInitializer()) : undefined;
    };
    const map = (key: typeof MAPS[number]): Map<string, string> => {
        const object = value(key);
        return Node.isObjectLiteralExpression(object) ? texts(members(object)) : new Map<string, string>();
    };
    const rls = value("rls");
    const options = texts(top);
    for (const key of [...MAPS, "rls"]) options.delete(key);

    const comments: string[] = [];
    const seen = new Set<number>();
    source.forEachDescendant(node => {
        for (const range of [...node.getLeadingCommentRanges(), ...node.getTrailingCommentRanges()]) {
            if (!seen.has(range.getPos())) comments.push(range.getText());
            seen.add(range.getPos());
        }
    });
    // Those before a comma or a closing brace hang on a token, not on a node.
    const visit = (node: ts.Node): void => {
        for (const child of node.getChildren(source.compilerNode)) {
            for (const range of [
                ...(ts.getLeadingCommentRanges(text, child.getFullStart()) ?? []),
                ...(ts.getTrailingCommentRanges(text, child.getEnd()) ?? [])
            ]) {
                if (child.kind !== ts.SyntaxKind.JsxText && !seen.has(range.pos)) comments.push(text.slice(range.pos, range.end));
                seen.add(range.pos);
            }
            visit(child);
        }
    };
    visit(source.compilerNode);

    return {
        options,
        columns: map("columns"),
        relations: map("relations"),
        rules: Node.isArrayLiteralExpression(rls) ? rls.getElements().map(each => each.getText()) : [],
        comments: comments.map(each => each.trimEnd()).sort(),
        others: source.getStatements().filter(each => !Node.isImportDeclaration(each) && !each.getText().includes("defineTable(")).map(each => each.getText()),
        imports: source.getImportDeclarations().flatMap(each => each.getNamedImports().map(name => `${name.getText()} from ${each.getModuleSpecifierValue()}`)).sort()
    };
}

/** A column as Studio sends it: without its transform, which is code. */
function toWire(def: ColumnDef): WireColumnDef {
    const { transform: _transform, element: _element, json: _json, ...column } = def;
    return column;
}

const without = (map: Map<string, string>, ...keys: string[]): [string, string][] => [...map].filter(([key]) => !keys.includes(key));

/** What an edit names: everything else has to be as it was. */
interface Named {
    columns?: string[];
    relations?: string[];
    options?: string[];
    /** The rules before and after the edit that it leaves alone, by position. */
    rules?: { before: (index: number) => boolean; after: (index: number) => boolean };
    /** The columns are all as they were, in another order. */
    moves?: true;
    /** Whose own comments may go. */
    removes?: string;
}

interface Case {
    patch: TablePatch;
    named: Named;
    /** An edit of a value written out in full, so nothing excuses a refusal. */
    always?: boolean;
}

describe.each(CORPUS)("an edit of a file that is %s", (_name, contents, every) => {
    let fixture: ReturnType<typeof writeSchemaFixture>;
    let editor: TableSourceEditor;
    const before = read(contents);
    let columns: Map<string, WireColumnDef>;
    let rules: readonly SecurityRule[];

    beforeAll(async () => {
        fixture = writeSchemaFixture({ ...SCHEMA_FILES, "tags.ts": contents });
        editor = new TableSourceEditor(fixture.dir);
        const { defs } = await editor.compileCurrent();
        const def = defs.find(each => each.name === "tags");
        const rls = def && "rls" in def.config ? def.config.rls : undefined;
        if (!def || !Array.isArray(rls)) throw new Error("no tags");
        columns = new Map(Object.entries(def.config.columns ?? {}).map(([key, builder]) => [key, toWire(builder.def)]));
        rules = rls;
    });
    afterAll(() => fixture.cleanup());

    /** Make each edit alone, and hold the file it leaves against the one it was made on. */
    async function check(cases: readonly Case[]): Promise<void> {
        let made = 0;
        for (const { patch, named, always } of cases.filter((_case, index) => index % every === 0)) {
            const what = JSON.stringify(patch);
            let after: Written;
            try {
                const edit = await editor.preview([patch]);
                expect({ what, files: edit.files.map(file => path.basename(file.path)) }).toEqual({ what, files: ["tags.ts"] });
                const text = edit.files[0].contents;
                expect({ what, mark: text.startsWith("\uFEFF"), bare: /[^\r]\n/.test(text) && text.includes("\r\n") })
                    .toEqual({ what, mark: contents.startsWith("\uFEFF"), bare: false });
                after = read(text);
                if (patch.op === "changeColumn" || patch.op === "renameColumn") {
                    const key = patch.op === "renameColumn" ? patch.to : patch.key;
                    const def = edit.schema.defs.find(each => each.name === "tags")?.config.columns?.[key]?.def;
                    expect({ what, column: def && toWire(def) }).toEqual({ what, column: toWire(columnDefFromWire(patch.column)) });
                }
                made++;
            } catch (error) {
                if (!(error instanceof TableSourceEditError)) throw error;
                expect({ what, always: always ?? false, code: error.code, message: error.message })
                    .toEqual({ what, always: false, code: "SCHEMA_EDIT_REFUSED", message: expect.stringMatching(/edited in code|last rule|targets/) });
                continue;
            }
            const listed = (map: Map<string, string>, keys: string[] = []): [string, string][] =>
                named.moves ? without(map, ...keys).sort(([a], [b]) => a.localeCompare(b)) : without(map, ...keys);
            const kept = (rule: string, index: number, side: "before" | "after") => named.rules?.[side](index) ?? true;
            const own = named.removes;
            const left = [...after.comments];
            const lost = before.comments.filter(comment => {
                const at = left.indexOf(comment);
                if (at >= 0) left.splice(at, 1);
                return at < 0 && !(own !== undefined && comment.includes(`[${own}]`));
            });
            expect({
                what,
                columns: listed(after.columns, named.columns),
                relations: without(after.relations, ...(named.relations ?? [])),
                options: without(after.options, ...(named.options ?? [])),
                rules: after.rules.filter((rule, index) => kept(rule, index, "after")),
                others: after.others,
                lost,
                added: left,
                imports: before.imports.filter(name => !after.imports.includes(name)),
                importedTwice: after.imports.filter((name, index) => after.imports.indexOf(name) !== index)
            }).toEqual({
                what,
                columns: listed(before.columns, named.columns),
                relations: without(before.relations, ...(named.relations ?? [])),
                options: without(before.options, ...(named.options ?? [])),
                rules: before.rules.filter((rule, index) => kept(rule, index, "before")),
                others: before.others,
                lost: [],
                added: [],
                imports: [],
                importedTwice: []
            });
        }
        expect(made).toBeGreaterThan(0);
    }

    it("columns", async () => {
        const table = "tags";
        const cases: Case[] = [{ patch: { op: "addColumn", table, key: "added", column: { type: { kind: "text" } } }, named: { columns: ["added"] }, always: true }];
        const order = [...columns.keys()];
        for (const [key, column] of columns) {
            const needed = /id$/i.test(key);
            cases.push(
                { patch: { op: "addColumn", table, key: "added", column: { type: { kind: "text" } }, before: key }, named: { columns: ["added"] }, always: true },
                { patch: { op: "renameColumn", table, key, to: "renamed", column: { ...column, column: column.column ?? key } }, named: { columns: [key, "renamed"] } },
                { patch: { op: "changeColumn", table, key, column: { ...column, description: "New" } }, named: { columns: [key] }, always: true },
                { patch: { op: "changeColumn", table, key, column: { ...column, unique: true } }, named: { columns: [key] }, always: true }
            );
            // A relation, a rule or the table itself needs the others as they are.
            if (!needed) {
                const integer = { type: { kind: "integer" }, notNull: true, ...(column.column ? { column: column.column } : {}) } as const;
                cases.push({ patch: { op: "changeColumn", table, key, column: integer }, named: { columns: [key] } });
                cases.push({ patch: { op: "removeColumn", table, key }, named: { columns: [key], removes: key }, always: true });
            }
            // Before the first and the last but itself and the one it is before already.
            const others = order.filter(other => other !== key && order.indexOf(other) !== order.indexOf(key) + 1);
            for (const other of [others[0], others[others.length - 1]]) {
                cases.push({ patch: { op: "moveColumn", table, key, before: other }, named: { moves: true }, always: true });
            }
        }
        await check(cases);
    });

    it("rules", async () => {
        const table = "tags";
        const cases: Case[] = [];
        for (const [index, rule] of rules.entries()) {
            const others = { before: (at: number) => at !== index, after: (at: number) => at !== index };
            cases.push(
                { patch: { op: "addRule", table, index, rule: { operation: "select", roles: ["auditor"] } }, named: { rules: { before: () => true, after: at => at !== index } }, always: true },
                { patch: { op: "replaceRule", table, index, rule: { ...rule, name: "named" }, expected: rule }, named: { rules: others }, always: true },
                { patch: { op: "replaceRule", table, index, rule: { operation: "all", roles: ["root"] } }, named: { rules: others } },
                { patch: { op: "removeRule", table, index, expected: rule }, named: { rules: { before: at => at !== index, after: () => true }, removes: `rule ${index}` }, always: true }
            );
        }
        await check(cases);
    });

    it("relations and options", async () => {
        const table = "tags";
        const relation = { kind: "belongsTo", target: "users", localKey: "owner_id" } as const;
        const cases: Case[] = [
            { patch: { op: "addRelation", table, name: "added", relation: { ...relation, localKey: "added_id" } }, named: { relations: ["added"] }, always: true },
            { patch: { op: "setOption", table, option: "description", value: "Other" }, named: { options: ["description"] }, always: true },
            { patch: { op: "setOption", table, option: "defaultPolicies", value: true }, named: { options: ["defaultPolicies"] }, always: true },
            { patch: { op: "setOption", table, option: "description", value: null }, named: { options: ["description"], removes: "description" }, always: true }
        ];
        for (const name of before.relations.keys()) {
            cases.push({ patch: { op: "changeRelation", table, name, relation: { ...relation, localKey: name === "owner" ? "owner_id" : "reviewer_id", onDelete: "cascade" } }, named: { relations: [name] }, always: true });
            if (before.relations.size > 1) cases.push({ patch: { op: "removeRelation", table, name }, named: { relations: [name], removes: name }, always: true });
        }
        await check(cases);
    });
});
