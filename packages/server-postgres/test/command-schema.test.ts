/**
 * One `db push | generate | migrate` reads its schema once and plans it once.
 *
 * Each step of those commands asks for the tables and their plan by itself:
 * about twenty and fifty times in a push. Inside `withDatabaseTarget` they get
 * the first answer again, and the answers are the same bytes as without it.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { database, resetDeclaredResources } from "@corabase/types";
import type { CompiledTable } from "@corabase/types";

import { resolveDatabaseTarget, withDatabaseTarget, type DatabaseTarget } from "../src/database-target";
import { generatePostgresDdl, generatePostgresPoliciesDdl, planTablePolicies } from "../src/schema/generate-postgres-ddl-logic";
import { loadTables, loadTableSchema } from "../src/schema/load-tables";
import { planSchema } from "../src/schema/plan/plan-schema";
import { loadPlanCorpus, renderAllOutputs, type PlanCorpus } from "./helpers/plan-corpus";
import { INPUT_ADJUSTMENTS, compileSet } from "./helpers/plan-tables";

const scratch: string[] = [];
afterEach(() => resetDeclaredResources());
afterAll(() => {
    for (const dir of scratch.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function project(): string {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-command-schema-"));
    scratch.push(root);
    const dir = path.join(root, "backend", "schema");
    fs.mkdirSync(dir, { recursive: true });
    const table = (name: string, extra = ""): string =>
        "import { col, defineTable } from \"@corabase/types\";\n" +
        `export const ${name} = defineTable("${name}", {\n` +
        "    columns: { id: col.uuid().primaryKey().defaultRandom(), kind: col.enum([\"a\", \"b\"]), ownerId: col.text() },\n" +
        `    rls: [{ operation: "all", ownerField: "ownerId" }]${extra}\n});\n`;
    fs.writeFileSync(path.join(dir, "posts.ts"), table("posts"));
    fs.writeFileSync(path.join(dir, "authors.ts"), table("authors"));
    fs.writeFileSync(path.join(dir, "events.ts"), table("events", ", database: \"analytics\""));
    fs.writeFileSync(path.join(dir, "index.ts"), ["posts", "authors", "events"].map(name => `export { ${name} } from "./${name}";`).join("\n"));
    return dir;
}

function targetFor(key: string): DatabaseTarget {
    return resolveDatabaseTarget({
        requested: key,
        env: { DATABASE_URL: "postgres://main", DATABASE_URL__ANALYTICS: "postgres://analytics" },
        configDir: "/project/backend",
        cwd: "/project/backend"
    });
}

const slugs = (tables: readonly CompiledTable[]): string[] => tables.map(table => table.descriptor.slug);

describe("inside one schema command", () => {
    beforeEach(() => {
        database("analytics");
    });

    it("the schema is compiled once and each plan of it is made once, whichever step asks", async () => {
        const dir = project();
        await withDatabaseTarget(targetFor("(default)"), async () => {
            const [first, again, beside] = [await loadTables(dir), await loadTables(dir), (await loadTableSchema(dir)).tables];
            expect(slugs(first)).toEqual(["authors", "posts"]);
            expect(again.map((table, i) => table === first[i])).toEqual([true, true]);
            expect(beside.map((table, i) => table === first[i])).toEqual([true, true]);

            const plan = planSchema(first);
            generatePostgresDdl(again);
            generatePostgresPoliciesDdl(again);
            planTablePolicies(beside);
            expect(planSchema(beside)).toBe(plan);
        });
    });

    it("a caller may do as it likes with the arrays it is given", async () => {
        const dir = project();
        await withDatabaseTarget(targetFor("(default)"), async () => {
            const mine = await loadTables(dir);
            const plan = planSchema(mine);
            mine.reverse().pop();
            expect(slugs(await loadTables(dir))).toEqual(["authors", "posts"]);
            expect(planSchema(mine)).not.toBe(plan);
            expect(planSchema(mine).tables.map(table => table.table)).toEqual(["posts"]);
        });
    });

    it("what a plan depends on makes another plan", async () => {
        const dir = project();
        await withDatabaseTarget(targetFor("(default)"), async () => {
            const tables = await loadTables(dir);
            const plan = planSchema(tables);
            expect(planSchema([...tables].reverse())).not.toBe(plan);
            expect(planSchema(tables, { databaseExtensions: ["vector"] })).not.toBe(plan);
            expect(planSchema(tables, { comparedAsText: new Set() })).not.toBe(plan);
            expect(planSchema(tables)).toBe(plan);

            const before = process.env.CORABASE_RLS_DEFAULT_POLICIES;
            process.env.CORABASE_RLS_DEFAULT_POLICIES = "false";
            try {
                expect(planSchema(tables)).not.toBe(plan);
            } finally {
                if (before === undefined) delete process.env.CORABASE_RLS_DEFAULT_POLICIES;
                else process.env.CORABASE_RLS_DEFAULT_POLICIES = before;
            }
        });
    });

    it("another command, another database and all the tables are read for themselves", async () => {
        const dir = project();
        const [one, two] = await Promise.all(["(default)", "analytics"].map(key => withDatabaseTarget(targetFor(key), async () => {
            expect(slugs(await loadTables(dir, { allDatabases: true }))).toEqual(["authors", "events", "posts"]);
            return loadTables(dir);
        })));
        expect(slugs(one)).toEqual(["authors", "posts"]);
        expect(slugs(two)).toEqual(["events"]);
        const later = await withDatabaseTarget(targetFor("(default)"), () => loadTables(dir));
        expect(later[0]).not.toBe(one[0]);
        expect(planSchema(later)).not.toBe(planSchema(later));
    });

    it("a schema that could not be read is read again", async () => {
        const dir = project();
        const index = path.join(dir, "index.ts");
        await withDatabaseTarget(targetFor("(default)"), async () => {
            fs.renameSync(index, `${index}.away`);
            await expect(loadTables(dir)).rejects.toThrow();
            fs.renameSync(`${index}.away`, index);
            expect(slugs(await loadTables(dir))).toEqual(["authors", "posts"]);
        });
    });
});

describe("the shared plan", () => {
    let corpus: PlanCorpus;
    beforeAll(async () => {
        corpus = await loadPlanCorpus();
        for (const { set, apply } of INPUT_ADJUSTMENTS) apply(corpus.sets.find(({ id }) => id === set)?.collections ?? []);
    }, 120_000);
    afterAll(() => corpus?.dispose());

    it("renders the same bytes as a plan made for each output, and no renderer changes it", async () => {
        for (const set of corpus.sets) {
            const tables = compileSet(set.collections);
            const alone = renderAllOutputs(tables, set.options);
            const [shared, again] = await withDatabaseTarget(targetFor("(default)"), async () =>
                [renderAllOutputs(tables, set.options), renderAllOutputs(tables, set.options)]);
            for (const name of Object.keys(alone)) {
                expect({ set: set.id, name, same: shared[name] === alone[name] && again[name] === alone[name] })
                    .toEqual({ set: set.id, name, same: true });
            }
        }
    });
});
