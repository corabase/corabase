/**
 * Declared validation as CHECK constraints, against a real Postgres (PGlite).
 *
 * For every rule that becomes a constraint, the database refuses exactly the
 * values the API's own check refuses — the same values on both sides of the
 * boundary, emoji included — and the refusal reaches the caller in the API's
 * own error shape. The plan is stable (plan, apply, plan again is empty),
 * rows stored before a rule existed never block it, and `VALIDATE` is a
 * separate step that finds them.
 */
import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { col, defineTable, policy, type CompiledTable, type TableDescriptor } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { assertWriteRequestValid } from "@corabase/server";

import { planSchema } from "../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../src/schema/plan/render-ddl";
import { readCatalogueSchema } from "../src/schema/catalogue-schema";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { RealtimeService } from "../src/services/realtimeService";
import { PostgresTableRegistry } from "../src/model/PostgresTableRegistry";
import {
    EXISTING_CHECKS_SQL,
    countViolatorsStatement,
    planCheckConstraintActions,
    planCheckConstraints,
    renderCheckConstraintsDdl,
    unvalidatedChecks,
    utf16LengthFunction,
    validateCheckStatement,
    type ExistingCheckConstraint
} from "../src/schema/plan/check-constraints";
import { parseCheckDefinition } from "../src/schema/introspect-db-constraints";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const items = defineTable("items", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        stock: col.integer().validate({ min: 0, max: 1000 }),
        quantity: col.integer().validate({ positive: true }),
        delta: col.integer().validate({ moreThan: -10, lessThan: 10, negative: true }),
        big: col.bigint({ mode: "number" }).validate({ max: 5000, min: -Number.MAX_SAFE_INTEGER - 2 }),
        title: col.text().validate({ min: 3, max: 10 }),
        code: col.varchar({ length: 20 }).validate({ length: 4 }),
        tags: col.text().array().validate({ minItems: 1, maxItems: 3 }),
        // Left to the API, each for its reason.
        price: col.numeric({ precision: 10, scale: 2 }).validate({ min: 0 }),
        email: col.text().validate({ email: true, matches: /^[a-z@.]+$/ }),
        startsAt: col.timestamp({ withTimezone: true }),
        endsAt: col.timestamp({ withTimezone: true })
    },
    checks: [{
        name: "ends_after_start",
        condition: policy.compare(policy.field("endsAt"), "gt", policy.field("startsAt")),
        message: "An item ends after it starts."
    }],
    rls: "admin-only"
});

const queryable = (db: PGlite) => ({
    query: async <T = unknown>(statement: string, values?: unknown[]) => ({ rows: (await db.query<T>(statement, values)).rows })
});

let db: PGlite;
let compiled: CompiledTable[];
let descriptor: TableDescriptor;

const existing = async (): Promise<ExistingCheckConstraint[]> =>
    (await db.query<ExistingCheckConstraint>(EXISTING_CHECKS_SQL)).rows;

const TABLES = [{ schema: "public", table: "items" }];

async function applyPlan(): Promise<number> {
    const actions = planCheckConstraintActions(planCheckConstraints([descriptor]), await existing(), TABLES);
    for (const action of actions) for (const statement of action.statements) await db.exec(statement);
    return actions.length;
}

beforeEach(async () => {
    db = new PGlite();
    await db.waitReady;
    compiled = compileSchema([items]);
    descriptor = compiled[0].descriptor;
    await db.exec(renderPostgresDdl(planSchema(compiled, { databaseExtensions: [] }), {
        includePolicies: false, includeSearch: false, includeVector: false
    }));
    await db.exec(`CREATE SCHEMA IF NOT EXISTS cora; ${utf16LengthFunction()}`);
});

afterEach(async () => {
    await db.close();
});

describe("which rules become constraints", () => {
    it("emits the exact ones and leaves the rest to the API", () => {
        const plans = planCheckConstraints([descriptor]);
        expect(plans.map(plan => plan.name)).toEqual([
            "items_stock_min_check",
            "items_stock_max_check",
            "items_quantity_positive_check",
            "items_delta_more_than_check",
            "items_delta_less_than_check",
            "items_delta_negative_check",
            // `min` is past 2^53: a double cannot hold it, so only `max` is exact.
            "items_big_max_check",
            "items_title_min_length_check",
            "items_title_max_length_check",
            "items_code_length_check",
            "items_tags_min_items_check",
            "items_tags_max_items_check",
            "items_ends_after_start_check"
        ]);
        expect(plans.find(plan => plan.name === "items_ends_after_start_check")?.expression).toBe("ends_at > starts_at");
    });

    it("names a long constraint within 63 bytes, keeping a hash so two never collide", () => {
        const long = defineTable("a_table_with_a_rather_long_name_for_this", {
            columns: {
                id: col.integer().primaryKey(),
                aColumnWithAnEvenLongerNameThanTheTableOne: col.integer().validate({ min: 1 }),
                aColumnWithAnEvenLongerNameThanTheTableTwo: col.integer().validate({ min: 1 })
            },
            rls: "admin-only"
        });
        const names = planCheckConstraints(compileSchema([long]).map(t => t.descriptor)).map(plan => plan.name);
        expect(names).toHaveLength(2);
        for (const name of names) expect(new TextEncoder().encode(name).byteLength).toBeLessThanOrEqual(63);
        expect(new Set(names).size).toBe(2);
    });
});

describe("the plan", () => {
    it("adds every constraint, and planning again finds nothing to do", async () => {
        expect(await applyPlan()).toBe(13);
        expect(planCheckConstraintActions(planCheckConstraints([descriptor]), await existing(), TABLES)).toEqual([]);
    });

    it("adds none a CHECK of the adopted database already holds, whoever named it, by a push or by a migration", async () => {
        const rated = defineTable("rated", {
            columns: {
                id: col.integer().primaryKey(),
                stars: col.integer().validate({ min: 1, max: 5 }),
                delta: col.integer().validate({ min: -5 }),
                title: col.text().validate({ max: 20 }),
                votes: col.integer().validate({ min: 1 })
            },
            rls: "admin-only"
        });
        await db.exec(`CREATE TABLE rated (id int PRIMARY KEY, stars int CHECK (stars BETWEEN 1 AND 5), delta int, title text CHECK (char_length(title) < 21),
            votes int, CONSTRAINT low CHECK (delta >= -5), CONSTRAINT some_votes CHECK (votes >= 1 OR stars = 1))`);
        const actions = planCheckConstraintActions(planCheckConstraints(compileSchema([rated]).map(t => t.descriptor)), await existing(), [{ schema: "public", table: "rated" }]);
        expect(actions.map(action => action.kind === "drop" ? action.constraint.name : action.plan.name)).toEqual(["rated_votes_min_check"]);

        const migration = renderCheckConstraintsDdl(planCheckConstraints(compileSchema([rated]).map(t => t.descriptor)), [{ schema: "public", table: "rated" }]);
        for (let run = 0; run < 2; run++) {
            await db.exec(migration);
            expect((await existing()).filter(check => check.comment !== null).map(check => check.name)).toEqual(["rated_votes_min_check"]);
        }
    });

    // The migration asks in SQL what the push asks in JavaScript: the two may not come apart.
    it.each([
        ["stars integer", "stars >= 1"], ["stars integer", "stars > 0"], ["stars integer", "stars > 1"], ["stars integer", "1 <= stars"],
        ["stars bigint", "stars >= 1"], ["stars smallint", "stars BETWEEN 1 AND 9"], ["stars integer", "NOT stars < 1"],
        ["stars integer", "stars >= 1 AND title <> ''"], ["stars integer", "(stars >= 1) AND (length(title) > 2)"], ["stars integer", "stars IS NULL OR stars >= 1"],
        ["stars integer", "char_length(title) <= 20"], ["stars integer", "length(title::varchar(30)) < 21"], ["stars integer", "cora.utf16_length(title) <= 20 AND stars > 0"],
        ["stars integer", "stars >= -1"], ["stars integer", "octet_length(title) <= 20"], ["\"Stars\" integer, stars integer", "\"Stars\" >= 1"]
    ])("a migration agrees with a push about %s CHECK (%s)", async (column, condition) => {
        await db.exec(`CREATE TABLE rated (id int PRIMARY KEY, ${column}, title text, CONSTRAINT theirs CHECK (${condition}))`);
        const [rated] = compileSchema([defineTable("rated", {
            columns: { id: col.integer().primaryKey(), stars: col.integer().validate({ min: 1 }), title: col.text().validate({ max: 20 }) },
            rls: "admin-only"
        })]);
        const plans = planCheckConstraints([rated.descriptor]);
        const scope = [{ schema: "public", table: "rated" }];
        const pushed = planCheckConstraintActions(plans, await existing(), scope).flatMap(action => action.kind === "add" ? [action.plan.name] : []);
        await db.exec(renderCheckConstraintsDdl(plans, scope));
        expect((await existing()).filter(check => check.comment !== null).map(check => check.name).sort()).toEqual(pushed.sort());
    });

    it("replaces a constraint whose bound changed, under the same name, and drops one no rule declares", async () => {
        await applyPlan();
        const changed = defineTable("items", {
            columns: {
                id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
                stock: col.integer().validate({ min: 0, max: 2000 }),
                quantity: col.integer(),
                delta: col.integer(), big: col.bigint({ mode: "number" }), title: col.text(), code: col.varchar({ length: 20 }),
                tags: col.text().array(), price: col.numeric({ precision: 10, scale: 2 }), email: col.text(),
                startsAt: col.timestamp({ withTimezone: true }), endsAt: col.timestamp({ withTimezone: true })
            },
            rls: "admin-only"
        });
        const plans = planCheckConstraints(compileSchema([changed]).map(t => t.descriptor));
        const actions = planCheckConstraintActions(plans, await existing(), TABLES);
        expect(actions.filter(a => a.kind === "replace").map(a => a.kind === "replace" && a.plan.name)).toEqual(["items_stock_max_check"]);
        expect(actions.filter(a => a.kind === "drop")).toHaveLength(11);
        for (const action of actions) for (const statement of action.statements) await db.exec(statement);
        expect(planCheckConstraintActions(plans, await existing(), TABLES)).toEqual([]);
        await expect(db.query("INSERT INTO items (stock) VALUES (1500)")).resolves.toBeDefined();
        await expect(db.query("INSERT INTO items (stock) VALUES (2500)")).rejects.toMatchObject({ code: "23514" });
    });

    it("never touches a CHECK that is not Corabase's, even under the same name", async () => {
        await db.exec("ALTER TABLE items ADD CONSTRAINT items_stock_min_check CHECK (stock >= -5); ALTER TABLE items ADD CONSTRAINT mine CHECK (stock <> 7)");
        const actions = planCheckConstraintActions(planCheckConstraints([descriptor]), await existing(), TABLES);
        expect(actions.find(a => a.kind === "conflict")).toMatchObject({ plan: { name: "items_stock_min_check" } });
        expect(actions.some(a => a.kind === "drop")).toBe(false);
    });

    it("as the migration's SQL, does the same and replays as a no-op", async () => {
        const plans = planCheckConstraints([descriptor]);
        const ddl = renderCheckConstraintsDdl(plans, TABLES);
        await db.exec(ddl);
        expect(planCheckConstraintActions(plans, await existing(), TABLES)).toEqual([]);
        await db.exec(ddl);
        expect((await existing()).length).toBe(13);
    });

    it("is read back by introspection as the validation it came from", async () => {
        await applyPlan();
        const defs = await db.query<{ name: string; def: string }>(
            "SELECT conname AS name, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contype = 'c' ORDER BY conname");
        const facts = Object.fromEntries(defs.rows.map(row => [row.name, Object.fromEntries(parseCheckDefinition(row.def))]));
        expect(facts.items_stock_min_check).toEqual({ stock: { min: 0 } });
        expect(facts.items_stock_max_check).toEqual({ stock: { max: 1000 } });
        expect(facts.items_quantity_positive_check).toEqual({ quantity: { moreThan: 0 } });
        expect(facts.items_title_min_length_check).toEqual({ title: { lengthMin: 3 } });
        expect(facts.items_title_max_length_check).toEqual({ title: { lengthMax: 10 } });
        expect(facts.items_code_length_check).toEqual({ code: { lengthMin: 4, lengthMax: 4 } });
        expect(facts.items_tags_min_items_check).toEqual({ tags: { itemsMin: 1 } });
        expect(facts.items_tags_max_items_check).toEqual({ tags: { itemsMax: 3 } });
    });
});

describe("a check that a column is not null", () => {
    it("refuses a null, which `<> NULL` let through", async () => {
        const table = compileSchema([defineTable("slots", {
            columns: { id: col.integer().primaryKey(), room: col.text() },
            checks: [{ name: "has_room", condition: policy.compare(policy.field("room"), "neq", policy.literal(null)) }],
            rls: "admin-only"
        })])[0].descriptor;
        const [check] = planCheckConstraints([table]);
        await db.exec(`CREATE TABLE slots (id integer PRIMARY KEY, room text, CHECK (${check.expression}))`);
        await expect(db.exec("INSERT INTO slots VALUES (1, NULL)")).rejects.toMatchObject({ code: "23514" });
        await db.exec("INSERT INTO slots VALUES (1, 'a')");
    });
});

describe("rows stored before the rule", () => {
    it("do not block it; VALIDATE is a separate step that names them", async () => {
        await db.exec("INSERT INTO items (stock, title) VALUES (-4, 'no'), (5, 'fine')");
        expect(await applyPlan()).toBe(13);
        // New writes are held to the rule at once.
        await expect(db.query("INSERT INTO items (stock) VALUES (-1)")).rejects.toMatchObject({ code: "23514" });

        const plans = planCheckConstraints([descriptor]);
        const pending = unvalidatedChecks(plans, await existing());
        expect(pending).toHaveLength(13);
        const stockMin = pending.find(plan => plan.name === "items_stock_min_check")!;
        expect((await db.query<{ n: number }>(countViolatorsStatement(stockMin))).rows[0].n).toBe(1);
        await expect(db.exec(validateCheckStatement(stockMin))).rejects.toMatchObject({ code: "23514" });

        await db.exec("UPDATE items SET stock = 0, title = 'yes' WHERE stock = -4");
        for (const plan of pending) await db.exec(validateCheckStatement(plan));
        expect(unvalidatedChecks(plans, await existing())).toEqual([]);
        // A validated constraint is still the same constraint: nothing to replan.
        expect(planCheckConstraintActions(plans, await existing(), TABLES)).toEqual([]);
    });
});

/** One value per row the API and the database must agree on. */
const CASES: ReadonlyArray<[column: string, value: unknown, refused: boolean]> = [
    ["stock", 0, false], ["stock", -1, true], ["stock", 1000, false], ["stock", 1001, true],
    ["quantity", 1, false], ["quantity", 0, true], ["quantity", -3, true],
    ["delta", -1, false], ["delta", 0, true], ["delta", -10, true], ["delta", -9, false],
    ["big", 5000, false], ["big", 5001, true],
    ["title", "abc", false], ["title", "ab", true], ["title", "0123456789", false], ["title", "0123456789x", true],
    // An emoji is two UTF-16 units: "a😀" is 3 long to JavaScript, as to the constraint.
    ["title", "a😀", false], ["title", "😀😀😀😀😀", false], ["title", "😀😀😀😀😀x", true], ["title", "é", true],
    ["code", "abcd", false], ["code", "abc", true], ["code", "ab😀", false], ["code", "abcde", true],
    ["tags", ["a"], false], ["tags", [], true], ["tags", ["a", "b", "c"], false], ["tags", ["a", "b", "c", "d"], true]
];

describe("the database refuses what the API refuses", () => {
    for (const [column, value, refused] of CASES) {
        it(`${column} = ${JSON.stringify(value)}: ${refused ? "refused" : "accepted"} by both`, async () => {
            await applyPlan();
            let api: unknown;
            try {
                assertWriteRequestValid({ [column]: value }, descriptor, { status: "new" });
            } catch (error) {
                api = error;
            }
            let database: unknown;
            const sqlColumn = descriptor.columns.find(c => c.key === column)!.column;
            try {
                await db.query(`INSERT INTO items (${sqlColumn}) VALUES ($1)`, [value]);
            } catch (error) {
                database = error;
            }
            expect({ api: api !== undefined, database: database !== undefined }).toEqual({ api: refused, database: refused });
            if (refused) expect(database).toMatchObject({ code: "23514" });
        });
    }
});

describe("a refusal through the driver", () => {
    function boot(): Promise<PostgresBackendDriver> {
        return (async () => {
            const catalogue = await readCatalogueSchema({ client: queryable(db), tables: compiled.map(t => t.descriptor), defaultSchema: "public" });
            const registry = new PostgresTableRegistry();
            registry.registerTables(compiled);
            for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
            const orm = pgliteNodePg(db, { schema: catalogue.tables });
            const realtime = new RealtimeService(orm, registry);
            const driver = new PostgresBackendDriver(orm, realtime, registry);
            realtime.setDataDriver(driver);
            return driver;
        })();
    }

    it("answers in the API's own shape, naming the field and the rule", async () => {
        await applyPlan();
        let api: { code?: string; details?: unknown } | undefined;
        try {
            assertWriteRequestValid({ stock: -1 }, descriptor, { status: "new" });
        } catch (error) {
            api = error as typeof api;
        }
        const driver = await boot();
        // The driver itself does not run the API's check (in-process writes are
        // trusted): the database refuses it, and the answer is the API's.
        await db.exec("INSERT INTO items (id, stock) VALUES (1, 0)");
        let database: { code?: string; statusCode?: number; details?: unknown; message?: string } | undefined;
        try {
            await driver.save({ path: "items", id: "1", status: "existing", values: { stock: -1 } });
        } catch (error) {
            database = error as typeof database;
        }
        expect(database?.code).toBe(api?.code);
        expect(database?.code).toBe("VALIDATION_CONSTRAINT");
        expect(database?.statusCode).toBe(400);
        expect(database?.details).toEqual({
            collection: "items",
            violations: [{ field: "stock", code: "min", message: "'stock' must be at least 0." }],
            messages: ["'stock' must be at least 0."]
        });
        const apiViolation = (api?.details as { violations: { field: string; code: string }[] }).violations[0];
        expect({ field: apiViolation.field, code: apiViolation.code }).toEqual({ field: "stock", code: "min" });
    });

    it("names the columns a table check reads, with its message", async () => {
        await applyPlan();
        const driver = await boot();
        let refused: { code?: string; details?: unknown } | undefined;
        try {
            await driver.save({
                path: "items", status: "new",
                values: { startsAt: "2026-01-02T00:00:00Z", endsAt: "2026-01-01T00:00:00Z" }
            });
        } catch (error) {
            refused = error as typeof refused;
        }
        expect(refused?.code).toBe("VALIDATION_CONSTRAINT");
        expect(refused?.details).toEqual({
            collection: "items",
            violations: [
                { field: "endsAt", code: "check", message: "An item ends after it starts." },
                { field: "startsAt", code: "check", message: "An item ends after it starts." }
            ],
            messages: ["An item ends after it starts."]
        });
    });
});
