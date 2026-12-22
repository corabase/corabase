/**
 * What a restart would do to the database, a live schema apply does too, and
 * nothing a restart would not: the views, the grants of the request role, and
 * which database a table belongs to.
 *
 * The edited source is read whole, so an edit written by hand beside the
 * running server comes with the next live apply.
 */
import { afterEach, describe, expect, it } from "@jest/globals";

import { liveApplyProject, type StandOptions } from "./helpers/live-apply-stand";

const TIMEOUT = 120_000;

const MEMBER_RULES = "[{ operations: [\"select\", \"insert\", \"update\", \"delete\"], access: \"authenticated\" }]";

const table = (name: string, columns: string, extra = ""): string => [
    "import { defineTable, col } from \"@corabase/types\";",
    `export const ${name} = defineTable("${name}", {`,
    `    columns: { id: col.serial().primaryKey(), ${columns} },`,
    ...(extra ? [`    ${extra},`] : []),
    `    rls: ${MEMBER_RULES}`,
    "});",
    ""
].join("\n");

const view = (query: string, extra = ""): string => [
    "import { defineView, col } from \"@corabase/types\";",
    "export const titles = defineView(\"titles\", {",
    "    columns: { id: col.integer().primaryKey(), title: col.text() },",
    `    query: ${JSON.stringify(query)}${extra ? `,\n    ${extra}` : ""}`,
    "});",
    ""
].join("\n");

const index = (...names: string[]): string => names.map(name => `export { ${name} } from "./${name}";\n`).join("");

const FILES = {
    "index.ts": index("posts", "tags"),
    "posts.ts": table("posts", "title: col.text(), org_id: col.text().notNull()"),
    "tags.ts": table("tags", "label: col.text()")
};

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
});

const project = (files: Record<string, string>, options?: StandOptions) => liveApplyProject(files, cleanups, options);

/** Postgres refuses every ALTER of `ledger`, `ENABLE ROW LEVEL SECURITY` among them. */
const REFUSE_ALTER_LEDGER = `
    CREATE TABLE ledger (id serial PRIMARY KEY, title text);
    INSERT INTO ledger (title) VALUES ('secret');
    CREATE FUNCTION refuse_ledger() RETURNS event_trigger LANGUAGE plpgsql AS $$
    BEGIN
        IF EXISTS (SELECT 1 FROM pg_event_trigger_ddl_commands() WHERE object_identity = 'public.ledger') THEN
            RAISE EXCEPTION 'must be owner of table ledger';
        END IF;
    END $$;
    CREATE EVENT TRIGGER refuse_ledger ON ddl_command_end WHEN TAG IN ('ALTER TABLE') EXECUTE FUNCTION refuse_ledger();`;

describe("a table row-level security could not be enabled on", () => {
    const LEDGER = { ...FILES, "index.ts": index("posts", "tags", "ledger"), "ledger.ts": table("ledger", "title: col.text()") };

    it.each(["managed", "schema"] as const)("stays out of the request role's reach when an edit adds a table (grants: %s)", async (grants) => {
        const p = await project(LEDGER, { grants, prepare: async db => { await db.exec(REFUSE_ALTER_LEDGER); } });
        const ledger = async () => (await p.grants()).find(row => row.relname === "ledger");
        expect(await ledger()).toEqual({ relname: "ledger", reads: false, writes: false });
        await p.apply({ op: "createTable", table: { name: "notes", columns: { id: { type: { kind: "integer" }, primaryKey: true }, title: { type: { kind: "text" } } }, rls: "admin-only" } });
        expect((await p.grants()).find(row => row.relname === "notes")).toEqual({ relname: "notes", reads: true, writes: true });
        expect(await ledger()).toEqual({ relname: "ledger", reads: false, writes: false });
    }, TIMEOUT);

    it("is reached again once an edit writes its policies", async () => {
        const p = await project(LEDGER, { prepare: async db => { await db.exec(REFUSE_ALTER_LEDGER); } });
        await p.db.exec("DROP EVENT TRIGGER refuse_ledger");
        await p.apply({ op: "setRls", table: "ledger", rls: "admin-only" });
        const live = await p.grants();
        expect(live.find(row => row.relname === "ledger")).toEqual({ relname: "ledger", reads: true, writes: true });
        await p.restart();
        expect(await p.grants()).toEqual(live);
    }, TIMEOUT);
});
