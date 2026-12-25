import { PGlite } from "@electric-sql/pglite";
import { atlasExcludeSegment, excludePatternParts } from "../src/schema/atlas-exclude";
import {
    UNDECLARABLE_CONSTRAINTS_SQL,
    declaredConstraintNames,
    isAutomaticUniqueName,
    undeclaredConstraintExcludes,
    type ExistingConstraint
} from "../src/schema/undeclarable-constraints";
import { ExcludeIntrospectionError, getUndeclaredConstraintExcludes } from "../src/cli-helpers";
import { describeDestructiveFindings, detectDestructiveStatements } from "../src/schema/destructive-sql";

/**
 * A collection cannot declare a CHECK or an EXCLUDE constraint, so the desired
 * state never has one, and `db push` handed Atlas every such constraint on a
 * managed table to drop — the first push after `schema introspect` dropped
 * `orders_total_check` without a prompt. The push now excludes them; the gate
 * refuses a plan that drops one anyway.
 */

const ORDERS_CHECK: ExistingConstraint = { schema: "public", table: "orders", name: "orders_total_check", kind: "check" };
const ORDERS_EXCL: ExistingConstraint = { schema: "public", table: "orders", name: "orders_no_overlap", kind: "exclude" };

describe("undeclaredConstraintExcludes", () => {
    it("keeps every CHECK and EXCLUDE out of the plan, three-part", () => {
        expect(undeclaredConstraintExcludes([ORDERS_CHECK, ORDERS_EXCL], "CREATE TABLE \"public\".\"orders\" (\"id\" serial);"))
            .toEqual(["public.orders.orders_total_check", "public.orders.orders_no_overlap"]);
    });

    it("leaves a constraint the desired state declares to Atlas", () => {
        const desired = `CREATE TABLE "public"."orders" ("total" numeric, CONSTRAINT "orders_total_check" CHECK ("total" >= 0));`;
        expect(undeclaredConstraintExcludes([ORDERS_CHECK, ORDERS_EXCL], desired)).toEqual(["public.orders.orders_no_overlap"]);
    });

    it("keeps everything when there is no desired state to read", () => {
        expect(undeclaredConstraintExcludes([ORDERS_CHECK], "")).toEqual(["public.orders.orders_total_check"]);
    });
});

/**
 * A UNIQUE over two columns, which no column can declare, was dropped by the
 * first push without a question, as was one over a column the schema does not
 * call `.unique()`; from then on the database took the duplicates.
 */
describe("a UNIQUE constraint", () => {
    const unique = (name: string, over: Partial<ExistingConstraint> = {}): ExistingConstraint =>
        ({ schema: "public", table: "orders", name, kind: "unique", columns: 1, column: "code", plain: true, ...over });
    const table = (code: string) => `CREATE TABLE "public"."orders" (\n  "id" INTEGER PRIMARY KEY,\n  "code" ${code}\n);\n`;

    it("is kept when it spans several columns, whatever its name", () => {
        const composite = unique("orders_code_total_key", { columns: 2, column: null, plain: false, offKey: false });
        expect(undeclaredConstraintExcludes([composite], table("TEXT UNIQUE"))).toEqual(["public.orders.orders_code_total_key"]);
    });

    it("is kept under a name of its own on a column the schema does not call unique", () => {
        expect(undeclaredConstraintExcludes([unique("one_code")], table("TEXT DEFAULT 'x'"))).toEqual(["public.orders.one_code"]);
    });

    it("goes to Atlas under the name `.unique()` gives it: it was declared, and is not any more", () => {
        expect(undeclaredConstraintExcludes([unique("orders_code_key"), unique("orders_code_key1")], table("TEXT"))).toEqual([]);
    });

    it("is a foreign key into a schema nothing here declares", () => {
        const key: ExistingConstraint = { schema: "sales", table: "orders", name: "orders_rep_id_fkey", kind: "foreign key", columns: 1, target: { schema: "hr", table: "staff" } };
        const orders = 'CREATE TABLE "sales"."orders" (\n  "id" INTEGER\n);\n';
        expect(undeclaredConstraintExcludes([key], orders)).toEqual(["sales.orders.orders_rep_id_fkey"]);
        expect(undeclaredConstraintExcludes([key], `${orders}CREATE TABLE "hr"."staff" (\n  "id" INTEGER\n);\n`)).toEqual([]);
        expect(undeclaredConstraintExcludes([{ ...key, target: { schema: "cora", table: "users" } }], orders)).toEqual([]);
    });

    it("is replaced by the declared one, unless it says more or the declared one is there", () => {
        expect(undeclaredConstraintExcludes([unique("one_code")], table("TEXT UNIQUE NOT NULL"))).toEqual([]);
        expect(undeclaredConstraintExcludes([unique("one_code", { plain: false })], table("TEXT UNIQUE"))).toEqual(["public.orders.one_code"]);
        // Nor under the name `.unique()` would have had: it is not what that wrote.
        expect(undeclaredConstraintExcludes([unique("orders_code_key", { plain: false })], table("TEXT"))).toEqual(["public.orders.orders_code_key"]);
        expect(undeclaredConstraintExcludes([unique("one_code"), unique("orders_code_key")], table("TEXT UNIQUE"))).toEqual(["public.orders.one_code"]);
    });

    it("asks before one is dropped, and not when it only takes the declared name", () => {
        const found = detectDestructiveStatements(`ALTER TABLE "public"."orders" DROP CONSTRAINT "orders_code_key";`, [], [unique("orders_code_key")]);
        expect(found.map(d => d.kind)).toEqual(["DROP CONSTRAINT"]);
        expect(found[0].detail).toContain("loses UNIQUE \"orders_code_key\"");
        expect(detectDestructiveStatements(
            `ALTER TABLE "public"."orders" DROP CONSTRAINT "one_code", ADD CONSTRAINT "orders_code_key" UNIQUE ("code");`, [], [unique("one_code")]
        )).toEqual([]);
    });
});

describe("declaredConstraintNames", () => {
    it("reads CHECK and EXCLUDE names, inline or added, with quotes undoubled", () => {
        const desired = [
            `CREATE TABLE "s"."t" ("a" int, CONSTRAINT "t_a_check" CHECK ("a" > 0));`,
            `ALTER TABLE "s"."t" ADD CONSTRAINT "say ""hi""" EXCLUDE USING gist ("r" WITH &&);`,
            // A foreign key is not one of them.
            `ALTER TABLE "s"."t" ADD CONSTRAINT "t_b_fkey" FOREIGN KEY ("b") REFERENCES "s"."u" ("id");`
        ].join("\n");
        expect([...declaredConstraintNames(desired)].sort()).toEqual(["say \"hi\"", "t_a_check"]);
    });
});

describe("atlasExcludeSegment", () => {
    it("leaves an ordinary name as it is", () => {
        expect(atlasExcludeSegment("orders_total_check")).toBe("orders_total_check");
    });

    // Measured against atlas 1.2.3: a raw dot refuses the whole command with
    // `too many parts in pattern`; escaped glob syntax matches the literal.
    it("quotes a dot, so the pattern keeps three parts", () => {
        expect(atlasExcludeSegment("dot.ted")).toBe("\"dot.ted\"");
        expect(excludePatternParts(undeclaredConstraintExcludes([{ ...ORDERS_CHECK, name: "v1.total" }], "")[0])).toHaveLength(3);
    });

    it("escapes glob syntax", () => {
        expect(atlasExcludeSegment("weird[1]*?")).toBe("weird\\[1\\]\\*\\?");
        expect(atlasExcludeSegment("back\\slash")).toBe("back\\\\slash");
    });
});

describe("getUndeclaredConstraintExcludes", () => {
    it("fails closed when the catalogue cannot be read", async () => {
        const cause = new Error("connect ECONNREFUSED 127.0.0.1:5432");
        await expect(getUndeclaredConstraintExcludes("postgres://x/db", "", {
            queryConstraints: async () => { throw cause; }
        })).rejects.toBeInstanceOf(ExcludeIntrospectionError);
        await expect(getUndeclaredConstraintExcludes("postgres://x/db", "", {
            queryConstraints: async () => { throw cause; }
        })).rejects.toMatchObject({ cause, message: expect.stringContaining("ECONNREFUSED") });
    });

    it("excludes what the catalogue lists", async () => {
        await expect(getUndeclaredConstraintExcludes("postgres://x/db", "", {
            queryConstraints: async () => [ORDERS_CHECK]
        })).resolves.toEqual(["public.orders.orders_total_check"]);
    });
});

describe("the gate, when a CHECK or EXCLUDE drop reaches the plan anyway", () => {
    const plan = `ALTER TABLE "public"."orders" DROP CONSTRAINT "orders_total_check", DROP CONSTRAINT "orders_no_overlap", ADD COLUMN "note" text NULL;`;

    it("flags the drop and names each constraint", () => {
        const found = detectDestructiveStatements(plan, [], [ORDERS_CHECK, ORDERS_EXCL]);
        expect(found.map(d => d.kind)).toEqual(["DROP CONSTRAINT"]);
        expect(found[0].detail).toBe(
            "public.orders loses CHECK \"orders_total_check\", EXCLUDE \"orders_no_overlap\": no row is lost, " +
            "and the database accepts every row they refuse today"
        );
    });

    it("names it beside a DROP COLUMN in the same statement", () => {
        const found = detectDestructiveStatements(
            `ALTER TABLE "public"."orders" DROP CONSTRAINT "orders_total_check", DROP COLUMN "note";`, [], [ORDERS_CHECK]
        );
        expect(found.map(d => d.kind)).toEqual(["DROP COLUMN"]);
        expect(found[0].detail).toMatch(/loses CHECK "orders_total_check"/);
    });

    it("does not read the drop of a constraint the catalogue does not list as one, nor a namesake on another table", () => {
        const others = [
            `ALTER TABLE "public"."orders" DROP CONSTRAINT "orders_customer_id_fkey";`,
            `ALTER TABLE "public"."orders" DROP CONSTRAINT "orders_code_key";`,
            `ALTER TABLE "crm"."orders" DROP CONSTRAINT "orders_total_check";`,
            `ALTER TABLE "public"."invoices" DROP CONSTRAINT "orders_total_check";`
        ].join("\n");
        expect(detectDestructiveStatements(others, [], [ORDERS_CHECK])).toEqual([]);
    });

    it("says nothing without the catalogue, as before", () => {
        expect(detectDestructiveStatements(plan)).toEqual([]);
    });
});

describe("the catalogue read the excludes come from", () => {
    let db: PGlite;

    // The name Postgres itself picks, for the ones cut to fit 63 bytes too.
    it("knows the name an inline UNIQUE gets", async () => {
        const names = [["t", "c"], ["a".repeat(50), "b".repeat(30)], ["a".repeat(20), "b".repeat(60)], ["é".repeat(31), "ñ".repeat(20)], ["x".repeat(63), "y".repeat(63)]];
        for (const [table, column] of names) {
            await db.exec(`CREATE TABLE "${table}" ("${column}" int UNIQUE)`);
            const { rows } = await db.query<{ name: string }>("SELECT conname AS name FROM pg_constraint WHERE contype = 'u' AND conrelid = $1::regclass", [`"${table}"`]);
            expect([rows[0].name, isAutomaticUniqueName(rows[0].name, table, column)]).toEqual([rows[0].name, true]);
        }
        expect(isAutomaticUniqueName("one_c", "t", "c")).toBe(false);
    });

    beforeAll(async () => {
        db = new PGlite();
        await db.waitReady;
    });

    afterAll(async () => {
        await db.close();
    });

    it("lists CHECK, EXCLUDE and UNIQUE constraints, and foreign keys with how many columns they span", async () => {
        await db.exec(`
            CREATE SCHEMA shop;
            CREATE TABLE shop.customers (id serial PRIMARY KEY);
            CREATE TABLE shop.orders (
                id serial PRIMARY KEY,
                code text UNIQUE,
                customer_id integer NOT NULL REFERENCES shop.customers (id),
                total numeric NOT NULL CONSTRAINT orders_total_check CHECK (total >= 0),
                starts_at integer,
                ends_at integer,
                UNIQUE (code, total),
                CONSTRAINT orders_no_overlap EXCLUDE USING gist (int4range(starts_at, ends_at) WITH &&)
            );
        `);
        const { rows } = await db.query<ExistingConstraint>(UNDECLARABLE_CONSTRAINTS_SQL);
        expect(rows.filter(row => row.schema === "shop")
            .sort((a, b) => a.name.localeCompare(b.name))
            .map(({ target, ...row }) => (target ? { ...row, target } : row)))
            .toEqual([
                { schema: "shop", table: "orders", name: "orders_code_key", kind: "unique", columns: 1, column: "code", plain: true, offKey: false },
                { schema: "shop", table: "orders", name: "orders_code_total_key", kind: "unique", columns: 2, column: null, plain: false, offKey: false },
                { schema: "shop", table: "orders", name: "orders_customer_id_fkey", kind: "foreign key", columns: 1, column: null, plain: null, offKey: false },
                { schema: "shop", table: "orders", name: "orders_no_overlap", kind: "exclude", columns: 1, column: null, plain: null, offKey: false },
                { schema: "shop", table: "orders", name: "orders_total_check", kind: "check", columns: 1, column: null, plain: null, offKey: false }
            ]);
    });
});

/**
 * A hand-written composite foreign key, which no relation declares, was
 * planned as `DROP CONSTRAINT` under "Planned changes" with no warning, while
 * a hand-written CHECK beside it was kept and a CHECK drop prompts.
 */
describe("a foreign key the push would drop", () => {
    const EVENTS_FK: ExistingConstraint = { schema: "public", table: "events", name: "events_agency_id_proposal_id_fkey", kind: "foreign key" };

    it("prompts for a one-column key, saying the database stops enforcing it and how to keep it", () => {
        const found = detectDestructiveStatements(
            `ALTER TABLE "public"."events" DROP CONSTRAINT "events_agency_id_proposal_id_fkey";`, [], [EVENTS_FK]
        );
        expect(found.map(d => d.kind)).toEqual(["DROP CONSTRAINT"]);
        expect(found[0].detail).toContain("FOREIGN KEY \"events_agency_id_proposal_id_fkey\"");
        expect(found[0].detail).toContain("keep the relation");
    });

    it("does not prompt for a key dropped and added back under its name (a changed ON DELETE)", () => {
        expect(detectDestructiveStatements(
            `ALTER TABLE "public"."events" DROP CONSTRAINT "events_agency_id_proposal_id_fkey", ADD CONSTRAINT "events_agency_id_proposal_id_fkey" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies" ("id") ON DELETE CASCADE;`,
            [], [EVENTS_FK]
        )).toEqual([]);
    });

    it("keeps a key over several columns out of the plan, which no relation can declare, and leaves a one-column key to the relations", () => {
        // introspect lists the composite key with the SQL to recreate it; a
        // push that dropped it again made that advice undo itself.
        expect(undeclaredConstraintExcludes([{ ...EVENTS_FK, columns: 2 }], "")).toEqual(["public.events.events_agency_id_proposal_id_fkey"]);
        expect(undeclaredConstraintExcludes([{ ...EVENTS_FK, name: "events_agency_id_fkey", columns: 1 }], "")).toEqual([]);
        // `REFERENCES agencies (code)`: a relation points at the primary key.
        expect(undeclaredConstraintExcludes([{ ...EVENTS_FK, columns: 1, offKey: true }], "")).toEqual(["public.events.events_agency_id_proposal_id_fkey"]);
    });

    it("heads the findings with what they do: a dropped constraint destroys no data", () => {
        const found = detectDestructiveStatements(
            `ALTER TABLE "public"."events" DROP CONSTRAINT "events_agency_id_proposal_id_fkey";\nALTER TABLE "public"."events" DROP COLUMN "note";`, [], [EVENTS_FK]
        );
        expect(describeDestructiveFindings(found)).toBe("1 destroys data, and 1 removes a constraint the database enforces");
        expect(describeDestructiveFindings(found.slice(0, 1))).toBe("1 removes a constraint the database enforces");
    });
});
