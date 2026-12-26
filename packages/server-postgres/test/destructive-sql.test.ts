import { PGlite } from "@electric-sql/pglite";
import {
    detectDestructiveStatements,
    renamedColumnHint,
    splitSqlStatements,
    decidePushSafety,
    isLosslessTypeChange,
    COLUMN_TYPES_SQL,
    type ExistingColumnType
} from "../src/schema/destructive-sql";
import { columnsGainingSequence } from "../src/schema/sequence-alignment";
import { parseColumnMutations } from "../src/schema/generated-column-conflicts";

describe("splitSqlStatements", () => {
    it("splits on semicolons and trims", () => {
        expect(splitSqlStatements("ALTER TABLE a ADD COLUMN x int;\nCREATE INDEX i ON a(x);"))
            .toEqual(["ALTER TABLE a ADD COLUMN x int", "CREATE INDEX i ON a(x)"]);
    });
    it("drops -- comment lines so a commented DROP is ignored", () => {
        const stmts = splitSqlStatements("-- DROP TABLE users;\nCREATE TABLE keep (id int);");
        expect(stmts).toEqual(["CREATE TABLE keep (id int)"]);
    });
    it("returns nothing for empty or whitespace input", () => {
        expect(splitSqlStatements("")).toEqual([]);
        expect(splitSqlStatements("   \n  ")).toEqual([]);
    });
});

describe("detectDestructiveStatements", () => {
    it("flags DROP COLUMN (field removal / rename)", () => {
        const found = detectDestructiveStatements('ALTER TABLE "users" DROP COLUMN "nickname";');
        expect(found).toHaveLength(1);
        expect(found[0].kind).toBe("DROP COLUMN");
    });

    it("flags DROP TABLE, DROP SCHEMA, DROP VIEW, DROP TYPE and TRUNCATE", () => {
        const plan = [
            'DROP TABLE "orders";',
            'DROP SCHEMA "sales";',
            'DROP MATERIALIZED VIEW "mv";',
            'DROP TYPE "status";',
            'TRUNCATE "logs";'
        ].join("\n");
        const kinds = detectDestructiveStatements(plan).map((d) => d.kind);
        expect(kinds).toEqual(["DROP TABLE", "DROP SCHEMA", "DROP VIEW", "DROP TYPE", "TRUNCATE"]);
    });

    it("does NOT flag additive/safe changes", () => {
        const plan = [
            'CREATE TABLE "posts" ("id" int);',
            'ALTER TABLE "posts" ADD COLUMN "title" text;',
            'CREATE INDEX "idx" ON "posts" ("title");',
            'ALTER TABLE "posts" ALTER COLUMN "title" SET NOT NULL;'
        ].join("\n");
        expect(detectDestructiveStatements(plan)).toEqual([]);
    });

    it("is case-insensitive and tolerant of extra whitespace", () => {
        const found = detectDestructiveStatements('alter table x  drop   column   y;');
        expect(found).toHaveLength(1);
        expect(found[0].kind).toBe("DROP COLUMN");
    });

    it("treats an empty / no-op plan as safe", () => {
        expect(detectDestructiveStatements("Schema is synced, no changes to be made")).toEqual([]);
    });
});

describe("a DROP after a default of several lines", () => {
    const frontMatter = "'---\ntitle: x\n\n-----\n-> y\nz; ---'";
    const statement = `ALTER TABLE "public"."posts" ALTER COLUMN "body" SET DEFAULT ${frontMatter}, DROP COLUMN "legacy"`;

    it("is found in Atlas's report, where the default holds blank lines, dashes and arrows", () => {
        const report = [
            "Planning migration statements (1 in total):",
            "",
            "  -- modify \"posts\" table:",
            `    -> ${statement.replace(/\n/g, "\n         ")};`,
            "",
            "-------------------------------------------",
            "",
            "Analyzing planned statements (1 in total):",
            ""
        ].join("\n");
        expect(detectDestructiveStatements(report).map(({ kind }) => kind)).toEqual(["DROP COLUMN"]);
        expect(detectDestructiveStatements(report.replace(/\n {9}/g, "\n")).map(({ kind }) => kind)).toEqual(["DROP COLUMN"]);
    });

    it("is found in plain SQL", () => {
        expect(detectDestructiveStatements(`${statement};\nSELECT 1;`).map(({ kind }) => kind)).toEqual(["DROP COLUMN"]);
        expect(splitSqlStatements(`${statement};\nSELECT 1;`)).toEqual([statement, "SELECT 1"]);
    });

    it("is found after a comment that ends in a carriage return, or stands for a space", () => {
        expect(detectDestructiveStatements("-- note\rDROP TABLE a;").map(({ kind }) => kind)).toEqual(["DROP TABLE"]);
        expect(detectDestructiveStatements("DROP/* note */TABLE a;").map(({ kind }) => kind)).toEqual(["DROP TABLE"]);
    });

    it("does not hide a type change behind an escaped quote", () => {
        const plan = "ALTER TABLE \"t\" ALTER COLUMN \"a\" SET DEFAULT E'it\\'s', ALTER COLUMN \"b\" TYPE integer;";
        expect(detectDestructiveStatements(plan).map(({ kind }) => kind)).toEqual(["ALTER COLUMN TYPE"]);
    });
});

describe("decidePushSafety", () => {
    it("applies when there are no destructive changes", () => {
        expect(decidePushSafety({ destructiveCount: 0, allowDestructive: false, interactive: false })).toBe("apply");
        expect(decidePushSafety({ destructiveCount: 0, allowDestructive: false, interactive: true })).toBe("apply");
    });

    it("applies destructive changes only when explicitly allowed", () => {
        expect(decidePushSafety({ destructiveCount: 3, allowDestructive: true, interactive: false })).toBe("apply");
    });

    it("refuses a plan it could not read in full, whoever approves it", () => {
        for (const allowDestructive of [true, false]) for (const interactive of [true, false]) {
            expect(decidePushSafety({ destructiveCount: 1, allowDestructive, interactive, unreadable: true })).toBe("refuse");
        }
    });

    it("prompts for confirmation on an interactive TTY", () => {
        expect(decidePushSafety({ destructiveCount: 1, allowDestructive: false, interactive: true })).toBe("confirm");
    });

    it("REFUSES destructive changes in a non-interactive shell (CI / agent / pipe)", () => {
        expect(decidePushSafety({ destructiveCount: 1, allowDestructive: false, interactive: false })).toBe("refuse");
    });
});

describe("an ALTER COLUMN … TYPE in the plan", () => {
    // What the catalogue says the columns are now, in `format_type` spelling.
    const columns: ExistingColumnType[] = [
        { schema: "public", table: "posts", column: "published_at", type: "timestamp with time zone" },
        { schema: "public", table: "posts", column: "price", type: "numeric" },
        { schema: "public", table: "posts", column: "title", type: "character varying(255)" },
        { schema: "public", table: "posts", column: "views", type: "integer" }
    ];

    it("flags a conversion that loses data, naming the columns and their types", () => {
        // A date property gains `columnType: "date"`, a number gains
        // `validation.integer`: every row loses its time of day, and 19.99
        // becomes 20.
        const plan = 'ALTER TABLE "public"."posts" ALTER COLUMN "published_at" TYPE date, '
            + 'ALTER COLUMN "price" TYPE integer;';
        const found = detectDestructiveStatements(plan, columns);
        expect(found).toHaveLength(1);
        expect(found[0].kind).toBe("ALTER COLUMN TYPE");
        expect(found[0].detail).toBe(
            "\"published_at\" timestamp with time zone → date; \"price\" numeric → integer"
        );
    });

    it("flags every type change when it cannot read what the column is now", () => {
        const plan = 'ALTER TABLE "public"."posts" ALTER COLUMN "title" TYPE text;';
        const found = detectDestructiveStatements(plan);
        expect(found).toHaveLength(1);
        expect(found[0].detail).toBe("\"title\" (current type unknown) → text");
    });

    it("lets a widening through, which keeps every value as it was", () => {
        const plan = [
            'ALTER TABLE "public"."posts" ALTER COLUMN "title" TYPE text, ALTER COLUMN "views" TYPE bigint;',
            'ALTER TABLE ONLY public.posts ALTER COLUMN price SET DATA TYPE numeric;'
        ].join("\n");
        expect(detectDestructiveStatements(plan, columns)).toEqual([]);
    });

    it("names only the lossy clause of a statement that also widens", () => {
        const plan = 'ALTER TABLE "public"."posts" ALTER COLUMN "title" TYPE text, '
            + 'ALTER COLUMN "price" TYPE numeric(10, 2), ALTER COLUMN "views" TYPE bigint;';
        const found = detectDestructiveStatements(plan, columns);
        expect(found).toHaveLength(1);
        expect(found[0].detail).toBe("\"price\" numeric → numeric(10, 2)");
    });

    it("reads Atlas's dry-run rendering, a USING clause and a table named without its schema", () => {
        const plan = [
            '-- modify "posts" table',
            '-> ALTER TABLE "posts" ALTER COLUMN "views" TYPE smallint USING "views"::smallint;',
            '-- ok (12µs)'
        ].join("\n");
        const found = detectDestructiveStatements(plan, columns);
        expect(found.map(d => d.detail)).toEqual(["\"views\" integer → smallint"]);
    });

    it("finds the ALTER TABLE under a line of prose it could not strip", () => {
        // The second line of defence. Text the plan reader does not recognise
        // falls back to a `;` split, and the first statement then starts with
        // whatever preceded it — the shape that once read every plan as safe.
        const plan = 'Some heading Atlas has not printed before:\n\n  ALTER TABLE "public"."posts" ALTER COLUMN "views" TYPE smallint;';
        expect(detectDestructiveStatements(plan, columns).map(d => d.detail)).toEqual(["\"views\" integer → smallint"]);
    });

    it("refuses to call a plan safe when it read fewer statements than Atlas announced", () => {
        const plan = [
            "Planning migration statements (2 in total):",
            "",
            '  -- modify "posts" table:',
            '    -> ALTER TABLE "public"."posts" ADD COLUMN "note" text NULL;',
            "  ~~ a statement rendered some new way ~~",
            ""
        ].join("\n");
        const found = detectDestructiveStatements(plan, columns);
        expect(found.map(d => d.kind)).toEqual(["UNREADABLE PLAN"]);
        expect(found[0].detail).toMatch(/announced 2 statement\(s\) and 1 could be read/);
    });

    it("still reports a DROP in the same statement as a DROP", () => {
        const plan = 'ALTER TABLE "public"."posts" DROP COLUMN "legacy", ALTER COLUMN "views" TYPE bigint;';
        expect(detectDestructiveStatements(plan, columns).map(d => d.kind)).toEqual(["DROP COLUMN"]);
    });
});

/**
 * The shapes of a primary key change Atlas has not been seen to print but
 * Postgres accepts. The ones it does print are pinned against real captures in
 * `atlas-plan-fixtures.test.ts`.
 */
describe("a primary key change", () => {
    it("is read through a named ADD CONSTRAINT … PRIMARY KEY", () => {
        const found = detectDestructiveStatements(
            'ALTER TABLE "public"."t" DROP CONSTRAINT IF EXISTS "t_pkey", ADD CONSTRAINT "t_pkey" PRIMARY KEY ("a", "b");'
        );
        expect(found.map(d => d.kind)).toEqual(["PRIMARY KEY CHANGE"]);
        expect(found[0].detail).toMatch(/^"public"\."t" is re-keyed on \("a", "b"\): every row's id changes/);
    });

    it("is read from the key's drop alone", () => {
        const found = detectDestructiveStatements('ALTER TABLE "t" DROP CONSTRAINT "t_pkey";');
        expect(found.map(d => d.kind)).toEqual(["PRIMARY KEY CHANGE"]);
        expect(found[0].detail).toMatch(/^"t" loses its primary key "t_pkey": every row's id changes/);
    });

    it("is named beside a DROP in the same statement", () => {
        const found = detectDestructiveStatements(
            'ALTER TABLE "public"."t" DROP CONSTRAINT "t_pkey", DROP COLUMN "id", ADD PRIMARY KEY ("code");'
        );
        expect(found.map(d => d.kind)).toEqual(["DROP COLUMN"]);
        expect(found[0].detail).toMatch(/is re-keyed on \("code"\)/);
    });

    it("is not read into another constraint's drop, or into a new table's key", () => {
        const plan = [
            'ALTER TABLE "public"."t" DROP CONSTRAINT "t_email_key";',
            'ALTER TABLE "public"."t" DROP CONSTRAINT "t_owner_id_fkey", ADD CONSTRAINT "t_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "public"."users" ("id");',
            'CREATE TABLE "public"."j" ("a" integer NOT NULL, "b" integer NOT NULL, PRIMARY KEY ("a", "b"));'
        ].join("\n");
        expect(detectDestructiveStatements(plan)).toEqual([]);
    });
});

describe("isLosslessTypeChange", () => {
    it.each([
        ["character varying(255)", "text"],
        ["character varying(100)", "character varying(255)"],
        ["varchar(100)", "character varying"],
        ["text", "character varying"],
        ["smallint", "integer"],
        ["integer", "bigint"],
        ["int4", "int8"],
        ["integer", "numeric"],
        ["bigint", "numeric(20, 0)"],
        ["numeric(10,2)", "numeric"],
        ["numeric(10,2)", "numeric(12,4)"],
        ["timestamp(3) with time zone", "timestamptz"],
        ["timestamp without time zone", "timestamp(6)"],
        ["text[]", "text[]"],
        ["character varying(20)[]", "text[]"],
        ["\"public\".\"posts_status\"", "\"public\".\"posts_status\""],
        // A Supabase user-id column moving to text, as Corabase's user ids are.
        ["uuid", "text"],
        ["uuid", "character varying(36)"]
    ])("%s → %s keeps every value", (from, to) => {
        expect(isLosslessTypeChange(from, to)).toBe(true);
    });

    it.each([
        ["text", "character varying(50)"],
        ["character varying(255)", "character varying(100)"],
        ["bigint", "integer"],
        ["integer", "smallint"],
        ["numeric", "bigint"],
        ["numeric", "integer"],
        ["numeric", "numeric(10,2)"],
        ["numeric(10,2)", "numeric(10,0)"],
        ["numeric(10,2)", "numeric(11,4)"],
        ["bigint", "numeric(18,0)"],
        ["timestamp with time zone", "date"],
        ["timestamp without time zone", "timestamp with time zone"],
        ["timestamp with time zone", "timestamptz(0)"],
        ["json", "jsonb"],
        ["real", "double precision"],
        ["integer", "text"],
        ["text", "integer"],
        ["character(10)", "text"],
        ["text[]", "text"],
        ["text", "\"public\".\"posts_status\""],
        ["uuid", "character varying(20)"],
        ["text", "uuid"]
    ])("%s → %s needs a confirmation", (from, to) => {
        expect(isLosslessTypeChange(from, to)).toBe(false);
    });
});

describe("the catalogue read the gate compares against", () => {
    let db: PGlite;

    beforeAll(async () => {
        db = new PGlite();
        await db.waitReady;
    });

    afterAll(async () => {
        await db.close();
    });

    it("returns types in a spelling the comparison understands", async () => {
        await db.exec(`
            CREATE SCHEMA crm;
            CREATE TABLE crm.deals (
                title varchar(255), amount numeric(10, 2), closed_at timestamptz(3),
                seats int, tags varchar(20)[]
            );
        `);
        const { rows } = await db.query<ExistingColumnType>(COLUMN_TYPES_SQL);
        const deals = rows.filter(row => row.schema === "crm" && row.table === "deals");
        const typeOf = (column: string) => deals.find(row => row.column === column)?.type ?? "";

        expect(isLosslessTypeChange(typeOf("title"), "text")).toBe(true);
        expect(isLosslessTypeChange(typeOf("amount"), "numeric")).toBe(true);
        expect(isLosslessTypeChange(typeOf("amount"), "integer")).toBe(false);
        expect(isLosslessTypeChange(typeOf("closed_at"), "timestamptz")).toBe(true);
        expect(isLosslessTypeChange(typeOf("closed_at"), "date")).toBe(false);
        expect(isLosslessTypeChange(typeOf("seats"), "bigint")).toBe(true);
        expect(isLosslessTypeChange(typeOf("tags"), "text[]")).toBe(true);
        // Catalogue tables stay out of it.
        expect(rows.some(row => row.schema === "pg_catalog" || row.schema === "information_schema")).toBe(false);
    });
});

describe("renamedColumnHint", () => {
    const hint = (sql: string) => renamedColumnHint(detectDestructiveStatements(sql)).join("\n");

    it("offers no rename for a column that is made anew under its own name", () => {
        const remade = 'DROP COLUMN "vip", ADD COLUMN "vip" boolean GENERATED ALWAYS AS (total >= 1000) STORED';
        expect(hint(`ALTER TABLE "public"."customers" ${remade};`)).toBe("");
        const beside = hint(`ALTER TABLE "public"."customers" ${remade}, DROP COLUMN "note", ADD COLUMN "remarks" text NULL;`);
        expect(beside).toContain('RENAME COLUMN "note" TO "remarks";');
        expect(beside).not.toContain('"vip"');
    });

    // The plan adds the column, so the database does not have it yet: the
    // UPDATE this gave for it could only fail, beside a claim that `cora dev`
    // had added the column.
    it("gives the rename when the plan adds the new column", () => {
        const said = hint('ALTER TABLE "public"."visits" DROP COLUMN "note", ADD COLUMN "remarks" text NULL;');
        expect(said).toContain('ALTER TABLE "public"."visits" RENAME COLUMN "note" TO "remarks";');
        expect(said).not.toContain("UPDATE");
        expect(said).not.toContain("cora dev");
    });

    it("sends the rename of a migration to its file, not to the database", () => {
        const found = detectDestructiveStatements('ALTER TABLE "visits" DROP COLUMN "note", ADD COLUMN "remarks" text NULL;');
        const said = renamedColumnHint(found, "migration").join("\n");
        expect(said).toContain("in the migration file");
        expect(said).not.toContain("push again");
    });

    it("leaves the new name open where the plan has several", () => {
        const said = hint('ALTER TABLE "visits" DROP COLUMN "note", ADD COLUMN "a" text NULL, ADD COLUMN "b" text NULL DEFAULT \'add column "c"\';');
        expect(said).toContain('ALTER TABLE "visits" RENAME COLUMN "note" TO <new column>;');
        expect(said).toContain('"a", "b"');
        expect(said).not.toContain('"c"');
    });

    it("gives the UPDATE when the database already has the new column", () => {
        const said = hint('ALTER TABLE "public"."visits" DROP COLUMN "note";');
        expect(said).toContain('UPDATE "public"."visits" SET <new column> = "note";');
    });

    // `"<new column>"` is a name Postgres takes: pasted as it stood, the advice
    // renamed the column to that.
    it("cannot be run before the name is filled in", () => {
        for (const sql of ['DROP COLUMN "a", DROP COLUMN "b", ADD COLUMN "c" text NULL', 'DROP COLUMN "a"']) {
            expect(hint(`ALTER TABLE "visits" ${sql};`)).not.toContain('"<new column>"');
        }
    });

    // The type is named after the column. Without its rename the next push
    // asked again, about two changes that "destroy data", and a migration
    // dropped the type the renamed column still was of.
    it("renames an enum column's type with it", () => {
        const plan = 'CREATE TYPE "public"."tasks_phase" AS ENUM (\'open\');\n' +
            'ALTER TABLE "public"."tasks" DROP COLUMN "state", ADD COLUMN "phase" "public"."tasks_phase" NOT NULL DEFAULT \'open\';\n' +
            'DROP TYPE "public"."tasks_state";';
        expect(hint(plan)).toContain('RENAME COLUMN "state" TO "phase";\n         ALTER TYPE "public"."tasks_state" RENAME TO "tasks_phase";');
        expect(renamedColumnHint(detectDestructiveStatements(plan), "migration").join("\n")).toContain("and of the type's CREATE and DROP");
        // Another column's type, or a type both columns can share.
        expect(hint(plan.replace("tasks_state", "tasks_kind"))).not.toContain("ALTER TYPE");
        expect(hint(plan.replaceAll("tasks_phase", "mood"))).not.toContain("ALTER TYPE");
    });

    it("says nothing when no column is dropped", () => {
        expect(renamedColumnHint(detectDestructiveStatements('DROP TABLE "visits";'))).toEqual([]);
    });
});

describe("words that are not SQL", () => {
    const kinds = (sql: string) => detectDestructiveStatements(sql).map(({ kind }) => kind);

    it("are not read as a change that destroys data", () => {
        for (const text of ["please drop table 5 off; thanks", "a; DROP TABLE y;", "line\n    -> DROP TABLE y;", "it''s time to TRUNCATE"]) {
            expect(kinds(`CREATE TABLE "public"."t" ("id" integer NOT NULL, "a" text NULL DEFAULT '${text}');`)).toEqual([]);
            expect(kinds(`COMMENT ON COLUMN "public"."t"."a" IS '${text}';`)).toEqual([]);
        }
        expect(kinds(`ALTER TYPE "public"."e" ADD VALUE 'drop view';`)).toEqual([]);
        expect(kinds(`ALTER TABLE "public"."t" ADD COLUMN "drop column" text NULL;`)).toEqual([]);
        expect(kinds(`ALTER TABLE "public"."t" ADD COLUMN "b" text NULL; -- drop table t`)).toEqual([]);
        const note = `ALTER TABLE "public"."t" ALTER COLUMN "a" SET DEFAULT 'alter column "id" type text, drop column "id"';`;
        expect(kinds(note)).toEqual([]);
        expect(parseColumnMutations(note)).toEqual([]);
        expect(columnsGainingSequence(note.replace("alter column", "alter column id set default nextval(), alter column"))).toEqual([]);
    });

    it("do not hide the change beside them, nor one a block or a function runs", () => {
        expect(kinds(`ALTER TABLE "public"."t" ALTER COLUMN "a" SET DEFAULT 'kept', DROP COLUMN "b";`)).toEqual(["DROP COLUMN"]);
        expect(kinds(`DROP TABLE "public"."drop";`)).toEqual(["DROP TABLE"]);
        expect(kinds("DO $$ BEGIN DROP TABLE t; END $$;")).toEqual(["DROP TABLE"]);
        expect(kinds("DO 'BEGIN DROP TABLE t; END';")).toEqual(["DROP TABLE"]);
        expect(kinds("SELECT dblink_exec('DROP TABLE t');")).toEqual(["DROP TABLE"]);
        const hint = renamedColumnHint(detectDestructiveStatements(`ALTER TABLE "public"."t" DROP COLUMN "b", ALTER COLUMN "a" SET DEFAULT 'drop column c';`));
        expect(hint.filter(line => line.includes("UPDATE"))).toHaveLength(1);
    });
});
