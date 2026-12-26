/**
 * Random schemas, each changed at random and pushed over rows: a push either
 * refuses and leaves the database as it was, or leaves what a new database
 * would get from the same tables, with nothing left to plan.
 *
 * Seeded, so a failure repeats: its message carries both schemas. Raise `PAIRS`
 * to look further, at about thirteen seconds each.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import type pg from "pg";
import { CliProjects } from "./cli-project.js";

const PAIRS = 6;
const FIRST_SEED = 101;

let projects: CliProjects;
beforeAll(async () => { projects = await CliProjects.start(); }, 60_000);
afterAll(async () => { await projects?.stop(); }, 30_000);

type Random = () => number;
/** mulberry32. */
const seeded = (seed: number): Random => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(random: Random, from: readonly T[]): T => from[Math.floor(random() * from.length)];

/** Each kind: its builder, a value its rows hold, a default, and what it may be changed into
 * (never an enum with a value less, which a push does not do). */
const KINDS: Record<string, { builder: string; value: string; default?: string; into: string[] }> = {
    text: { builder: "col.text()", value: "'a'", default: `.default("it's; -- x")`, into: ["short"] },
    short: { builder: "col.varchar({ length: 20 })", value: "'12'", default: `.default("d")`, into: ["text"] },
    integer: { builder: "col.integer()", value: "2", default: ".default(7)", into: ["big", "money", "text", "small"] },
    small: { builder: "col.smallint()", value: "3", into: ["integer", "big"] },
    big: { builder: `col.bigint({ mode: "number" })`, value: "10000000000", into: ["integer", "text"] },
    money: { builder: "col.numeric({ precision: 10, scale: 2 })", value: "1.25", default: ".default(1.5)", into: ["integer", "text"] },
    flag: { builder: "col.boolean()", value: "true", default: ".default(false)", into: ["text", "integer"] },
    at: { builder: "col.timestamp({ withTimezone: true })", value: "now()", default: ".default(sql`now()`)", into: ["day", "text"] },
    day: { builder: "col.date()", value: "'2020-01-01'", into: ["at"] },
    data: { builder: "col.jsonb()", value: `'{"a":1}'`, default: ".default({})", into: ["text"] },
    ref: { builder: "col.uuid()", value: "gen_random_uuid()", into: ["text"] },
    tags: { builder: "col.text().array()", value: "ARRAY['a']", into: ["text"] },
    state: { builder: `col.enum(["a", "b"])`, value: "'a'", default: `.default("b")`, into: ["wider", "text"] },
    wider: { builder: `col.enum(["a", "x", "b"])`, value: "'x'", into: ["text"] }
};
const RULES = [`"admin-only"`, `[{ operation: "select", access: "public" }]`, `[{ operation: "all", ownerField: "ownerRef" }]`];
const NAMES = ["title", "camelCase", "order", "select", "Über", "qty", "aColumnWhoseNameGoesOnForMoreThanTheSixtyThreeBytesPostgresKeepsOfIt"];
const TABLES = ["posts", "tags", "order_items"];

interface Column { kind: string; modifiers: string }
/** `owner` is the kind of the column an owner rule reads. */
interface Table { columns: Record<string, Column>; owner: "text" | "short"; rule: string; indexed: boolean; parent?: string }
type Schema = Record<string, Table>;

const randomColumn = (random: Random): Column => {
    const kind = pick(random, Object.keys(KINDS));
    const fallback = random() < 0.35 ? KINDS[kind].default ?? "" : "";
    const roll = random();
    return { kind, modifiers: (roll < 0.15 && fallback ? ".notNull()" : roll < 0.25 ? ".unique()" : "") + fallback };
};
const randomSchema = (random: Random): Schema => Object.fromEntries(TABLES.map(name => [name, {
    columns: Object.fromEntries(NAMES.filter(() => random() < 0.5).map(column => [column, randomColumn(random)])),
    owner: "text",
    rule: pick(random, RULES),
    indexed: random() < 0.3,
    parent: random() < 0.5 ? pick(random, TABLES) : undefined
}]));

function changed(random: Random, schema: Schema): Schema {
    const next = structuredClone(schema);
    for (const table of Object.values(next)) {
        for (const name of NAMES) {
            const column = table.columns[name];
            const roll = random();
            if (!column) {
                if (roll < 0.15) table.columns[name] = randomColumn(random);
            } else if (roll < 0.12) {
                delete table.columns[name];
            } else if (roll < 0.35) {
                table.columns[name] = { kind: pick(random, KINDS[column.kind].into), modifiers: "" };
            } else if (roll < 0.45) {
                table.columns[name] = { kind: column.kind, modifiers: "" };
            }
        }
        if (random() < 0.4) table.owner = "short";
        if (random() < 0.3) table.rule = pick(random, RULES);
        if (random() < 0.2) table.indexed = !table.indexed;
        if (random() < 0.2) table.parent = random() < 0.5 ? pick(random, TABLES) : undefined;
    }
    return next;
}

const source = (schema: Schema): string => Object.entries(schema).map(([name, table]) => {
    const columns = Object.entries(table.columns).map(([column, { kind, modifiers }]) => `${JSON.stringify(column)}: ${KINDS[kind].builder}${modifiers}`);
    const indexed = Object.keys(table.columns).filter(column => !["data", "tags"].includes(table.columns[column].kind)).slice(0, 2);
    return `export const ${name} = defineTable("${name}", {
    columns: { ${["id: col.integer().primaryKey()", `ownerRef: ${KINDS[table.owner].builder}`, ...columns].join(", ")} },
    relations: { ${table.parent ? `parent: rel.belongsTo(() => ${table.parent})` : ""} },
    rls: ${table.rule}${table.indexed && indexed.length > 0 ? `,\n    indexes: [{ columns: ${JSON.stringify(indexed)} }]` : ""}
});`;
}).join("\n");

/** Everything a push decides about the declared tables, one line per thing. */
const CATALOGUE = `
    SELECT 'column ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' not null=' || a.attnotnull || ' ' || COALESCE(pg_get_expr(d.adbin, d.adrelid), '') AS line
    FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
    WHERE a.attnum > 0 AND NOT a.attisdropped AND c.relkind = 'r' AND c.relnamespace = 'public'::regnamespace
    UNION ALL SELECT 'constraint ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND contype <> 'n'
    UNION ALL SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
    UNION ALL SELECT 'enum ' || t.typname || ' ' || string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid GROUP BY t.typname
    UNION ALL SELECT 'policy ' || tablename || ' ' || policyname || ' ' || cmd || roles::text || COALESCE(qual, '') || '|' || COALESCE(with_check, '') FROM pg_policies WHERE schemaname = 'public'
    UNION ALL SELECT 'table ' || relname || ' rls=' || relrowsecurity || ' ' || COALESCE((SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(relacl) x), '') FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace
    ORDER BY 1`;
const catalogue = async (client: pg.Client) => (await client.query<{ line: string }>(CATALOGUE)).rows.map(row => row.line);

/** One row per table, with a value in every column that is not a relation's key. */
async function fill(client: pg.Client, schema: Schema): Promise<void> {
    for (const [name, table] of Object.entries(schema)) {
        const { rows } = await client.query<{ name: string }>("SELECT quote_ident(attname) AS name FROM pg_attribute WHERE attrelid = $1::regclass AND attnum > 0 ORDER BY attnum", [`public.${name}`]);
        const values = ["1", "'ana'", ...Object.values(table.columns).map(column => KINDS[column.kind].value)];
        await client.query(`INSERT INTO ${name} (${rows.slice(0, values.length).map(row => row.name).join(", ")}) VALUES (${values.join(", ")})`);
    }
}

it.each(Array.from({ length: PAIRS }, (_, i) => FIRST_SEED + i))("changes a random schema into another (seed %i)", async (seed) => {
    const random = seeded(seed);
    const before = randomSchema(random);
    const after = changed(random, before);
    const pair = `\n${source(before)}\n--- to ---\n${source(after)}\n`;

    const project = await projects.create(`pair_${seed}`);
    project.schema(source(before));
    await project.cora("db", "push");
    await fill(project.client, before);

    const old = await catalogue(project.client);
    project.schema(source(after));
    let push = await project.tryCora("db", "push");
    const gated = push.exitCode !== 0 && push.output.includes("destructive");
    if (gated) {
        expect(await catalogue(project.client), pair).toEqual(old);
        push = await project.tryCora("db", "push", "--allow-destructive");
    }
    if (push.exitCode !== 0) {
        // What the rows cannot become: the only reason to refuse a declared change.
        expect(push.output, pair).toMatch(/out of range|overflow|cannot be cast|invalid input|contains null values/);
        expect(await catalogue(project.client), pair).toEqual(old);
        return;
    }
    for (const name of TABLES) expect((await project.client.query(`SELECT id FROM ${name}`)).rows, pair).toEqual([{ id: 1 }]);
    expect(await project.cora("db", "push", "--dry-run"), pair).toContain("No changes");

    const fresh = await projects.create(`fresh_${seed}`);
    fresh.schema(source(after));
    await fresh.cora("db", "push");
    expect(await catalogue(project.client), pair).toEqual(await catalogue(fresh.client));
}, 120_000);
