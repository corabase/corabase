/**
 * Small seeded sequences of live edits: after each one the database is as a
 * restart from the edited source leaves it — structure, policies and grants.
 *
 * An edit the live apply refuses (a drop) is committed as source only, as the
 * panel offers, and what a restart then makes of it is the next edit's start.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { RlsPosture, TablePatch } from "@corabase/types";

import { liveApplyProject } from "./helpers/live-apply-stand";

const SEEDS = [45, 49];
const EDITS = 5;

/** mulberry32: small and seeded, the same sequences every run. */
function random(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6D2B79F5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

interface Table {
    columns: string[];
    relations: { name: string; target: string }[];
    rules: number;
    tenant: boolean;
    indexed: boolean;
}

const RULES: RlsPosture = [{ name: "members", operations: ["select", "insert", "update", "delete"], access: "authenticated" }];

const source = (name: string): string => [
    "import { defineTable, col } from \"@corabase/types\";",
    `export const ${name} = defineTable("${name}", {`,
    "    columns: { id: col.serial().primaryKey(), title: col.text(), org_id: col.text().notNull() },",
    `    rls: ${JSON.stringify(RULES)}`,
    "});",
    ""
].join("\n");

const viewSource = (table: string, n: number): string => [
    "import { defineView, col } from \"@corabase/types\";",
    "export const listed = defineView(\"listed\", {",
    "    columns: { id: col.integer().primaryKey(), title: col.text() },",
    `    query: "SELECT id, title FROM ${table} WHERE id > ${n}"`,
    "});",
    ""
].join("\n");

const indexSource = (names: Iterable<string>): string => [...names].map(name => `export { ${name} } from "./${name}";\n`).join("");

type Edit = { name: string; patches: TablePatch[]; byHand?: Record<string, string> };

/** The next edit, and what the project is after it. */
function nextEdit(tables: Map<string, Table>, next: () => number, n: number): Edit {
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)];
    const names = [...tables.keys()];
    const on = pick(names);
    const table = tables.get(on)!;
    const other = pick(names.filter(name => name !== on));
    const spare = table.columns.filter(column => column.startsWith("c"));
    const edits: Record<string, () => Omit<Edit, "name"> | undefined> = {
        addColumn: () => {
            table.columns.push(`c${n}`);
            return { patches: [{ op: "addColumn", table: on, key: `c${n}`, column: pick<Extract<TablePatch, { op: "addColumn" }>["column"]>([
                { type: { kind: "text" } }, { type: { kind: "integer" }, default: { kind: "literal", value: 3 } }, { type: { kind: "text" }, unique: true }, { type: { kind: "boolean" }, notNull: true, default: { kind: "literal", value: false } }
            ]) }] };
        },
        dropColumn: () => {
            if (spare.length === 0 || table.indexed) return undefined;
            const key = pick(spare);
            table.columns = table.columns.filter(column => column !== key);
            return { patches: [{ op: "removeColumn", table: on, key }] };
        },
        addTable: () => {
            tables.set(`t${n}`, { columns: ["id", "title", "org_id"], relations: [], rules: 1, tenant: false, indexed: false });
            return { patches: [{ op: "createTable", table: {
                name: `t${n}`,
                columns: { id: { type: { kind: "integer" }, primaryKey: true }, title: { type: { kind: "text" } }, org_id: { type: { kind: "text" } } },
                rls: RULES
            } }] };
        },
        dropTable: () => {
            const free = names.filter(name => name.startsWith("t") && name !== "tags"
                && ![...tables.values()].some(({ relations }) => relations.some(relation => relation.target === name)));
            if (free.length === 0) return undefined;
            const gone = pick(free);
            tables.delete(gone);
            return { patches: [{ op: "deleteTable", table: gone }] };
        },
        belongsTo: () => {
            table.relations.push({ name: `r${n}`, target: other });
            return { patches: [{ op: "addRelation", table: on, name: `r${n}`, relation: { kind: "belongsTo", target: other } }] };
        },
        manyToMany: () => {
            table.relations.push({ name: `r${n}`, target: other });
            return { patches: [{ op: "addRelation", table: on, name: `r${n}`, relation: { kind: "manyToMany", target: other, through: `${on}_${other}_${n}` } }] };
        },
        dropRelation: () => {
            const last = table.relations.pop();
            return last ? { patches: [{ op: "removeRelation", table: on, name: last.name }] } : undefined;
        },
        addRule: () => {
            table.rules++;
            return { patches: [{ op: "addRule", table: on, rule: { name: `rule_${n}`, operation: pick(["select", "update", "delete"] as const), access: "authenticated", ...(next() < 0.4 ? { mode: "restrictive" as const } : {}) } }] };
        },
        dropRule: () => {
            if (table.rules < 2) return undefined;
            table.rules--;
            return { patches: [{ op: "removeRule", table: on, index: table.rules }] };
        },
        tenant: () => {
            table.tenant = !table.tenant;
            return { patches: [{ op: "setOption", table: on, option: "tenant", value: table.tenant ? { field: "org_id", from: { claim: "org_id" } } : null }] };
        },
        index: () => {
            table.indexed = !table.indexed;
            return { patches: [{ op: "setOption", table: on, option: "indexes", value: table.indexed ? [{ columns: ["title"], ...(next() < 0.5 ? { unique: true } : {}) }] : null }] };
        },
        view: () => ({
            byHand: { "listed.ts": viewSource(on, n), "index.ts": indexSource([...tables.keys(), "listed"]) },
            patches: [{ op: "setOption", table: on, option: "description", value: `Edit ${n}` }]
        })
    };
    for (;;) {
        const name = pick(Object.keys(edits));
        const edit = edits[name]();
        if (edit) return { name: `${name} on ${on}`, ...edit };
    }
}

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
});

describe("a sequence of live edits leaves the database as a restart would", () => {
    it.each(SEEDS)("seed %i", async (seed) => {
        const next = random(seed);
        const fresh = (): Table => ({ columns: ["id", "title", "org_id"], relations: [], rules: 1, tenant: false, indexed: false });
        const tables = new Map([["posts", fresh()], ["tags", fresh()]]);
        const p = await liveApplyProject({ "index.ts": indexSource(tables.keys()), "posts.ts": source("posts"), "tags.ts": source("tags") }, cleanups);
        const state = async () => ({ structure: await p.structure(), policies: await p.policies(), grants: await p.grants() });
        const made: string[] = [];
        for (let n = 1; n <= EDITS; n++) {
            const edit = nextEdit(tables, next, n);
            if (edit.byHand) p.editByHand(edit.byHand);
            let answer = await p.post("apply", { patches: edit.patches });
            const refused = answer.status !== 200;
            if (refused) answer = await p.post("apply", { patches: edit.patches, sourceOnly: true });
            made.push(`${edit.name}${refused ? " (source only)" : ""}`);
            if (answer.status !== 200) throw new Error(`${made.join(", ")}: ${answer.text}`);
            const live = await state();
            await p.restart();
            const restarted = await state();
            // An index on a table that was there is built in the background, some
            // time after a start; the plan says so. A unique one is not.
            const late = (line: string) => line.startsWith("index CREATE INDEX ") && !live.structure.includes(line);
            expect({ made, ...restarted, structure: restarted.structure.filter(line => !late(line)) }).toEqual({ made, ...live });
        }
    }, 120_000);
});
