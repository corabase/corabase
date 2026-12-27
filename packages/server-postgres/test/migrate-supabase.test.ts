/**
 * `cora migrate supabase`, below the command: a Supabase schema read from its
 * catalogue and planned as a Corabase project.
 *
 * The promise is that no table is more open than it was, so the last suite
 * asks the databases: the same rows in the Supabase schema and in the project
 * planned from it, and every read, insert, update and delete tried in both, as
 * a visitor, two users and a guest.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import type { StorageAuthorize } from "@corabase/types";
import ts from "typescript";
import { uuid_ossp } from "@electric-sql/pglite/contrib/uuid_ossp";

import { generatePostgresDdl, generatePostgresPoliciesDdl } from "../src/schema/generate-postgres-ddl-logic";
import { loadTables } from "../src/schema/load-tables";
import { RLS_BOOTSTRAP_SQL } from "../src/schema/rls-bootstrap-sql";
import { readSqlFiles } from "../src/schema/sql-files";
import {
    planSupabaseMigration,
    prepareSupabaseMigration,
    readSupabaseCatalogue,
    redactSecrets,
    supabaseBaseSql,
    SUPABASE_SESSION_SQL,
    type MigrationItem,
    type SupabaseCatalogue,
    type SupabaseMigration
} from "../src/schema/supabase";
import { ensureAppRole } from "../src/security/rls-enforcement";

const FIXTURE = fs.readFileSync(path.join(__dirname, "fixtures", "supabase-migration.sql"), "utf8");
const AVAILABLE = new Set(["uuid-ossp", "pgcrypto"]);

async function supabase(sql: string): Promise<PGlite> {
    const db = await PGlite.create({ extensions: { pgcrypto, uuid_ossp } });
    await db.exec(supabaseBaseSql());
    for (const name of AVAILABLE) await db.exec(`CREATE EXTENSION "${name}" WITH SCHEMA extensions`);
    await db.exec(SUPABASE_SESSION_SQL);
    await db.exec(prepareSupabaseMigration(sql, AVAILABLE).sql);
    await db.exec("RESET ALL; SET search_path = public");
    return db;
}

const catalogueOf = (db: PGlite): Promise<SupabaseCatalogue> => readSupabaseCatalogue({
    query: async <R>(text: string, values?: unknown[]) => ({ rows: (await db.query<R>(text, values)).rows })
});
const plan = async (db: PGlite, exposedSchemas = ["public"]): Promise<SupabaseMigration> => planSupabaseMigration(await catalogueOf(db), { exposedSchemas });

let source: PGlite;
let migration: SupabaseMigration;
beforeAll(async () => {
    source = await supabase(FIXTURE);
    migration = await plan(source);
}, 60_000);
afterAll(() => source.close());

const file = (name: string): string => {
    const content = migration.files.get(name);
    if (content === undefined) throw new Error(`no ${name}; there are ${[...migration.files.keys()].join(", ")}`);
    return content;
};
const table = (name: string): string => file(`backend/schema/${name}.ts`);
const item = (kind: MigrationItem["kind"], name: string): MigrationItem => {
    const found = migration.items.find(candidate => candidate.kind === kind && candidate.name === name);
    if (!found) throw new Error(`no ${kind} ${name}; there are ${migration.items.filter(candidate => candidate.kind === kind).map(candidate => candidate.name).join(", ")}`);
    return found;
};

describe("the report", () => {
    it("accounts for every policy in the source, whatever table it is on", async () => {
        const { rows } = await source.query<{ schemaname: string; tablename: string; policyname: string }>(
            "SELECT schemaname, tablename, policyname FROM pg_policies");
        expect(rows.length).toBeGreaterThan(20);
        const named = migration.items.filter(({ kind }) => kind === "policy" || kind === "storage policy").map(({ name }) => name);
        for (const row of rows) {
            expect(named).toContain(row.schemaname === "storage" ? `"${row.policyname}"` : `"${row.policyname}" on ${row.schemaname}.${row.tablename}`);
        }
    });

    it("accounts for every table", async () => {
        const { rows } = await source.query<{ name: string }>(
            "SELECT n.nspname || '.' || c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'private')");
        const named = migration.items.filter(({ kind }) => kind === "table").map(({ name }) => name);
        for (const { name } of rows) expect(named).toContain(name);
    });

    it("says what it could not carry", () => {
        expect(item("table", "public.settings").outcome).toBe("not-carried");
        expect(item("table", "public.events_2026").outcome).toBe("not-carried");
        expect(item("policy", "\"partition policy\" on public.events_2026").outcome).toBe("not-carried");
        expect(item("policy", "\"listen\" on realtime.messages").outcome).toBe("not-carried");
        expect(item("scheduled job", "nightly")).toMatchObject({ outcome: "needs-a-person", sql: "DELETE FROM public.contact_messages" });
        expect(item("view", "public.published_notes").outcome).toBe("needs-a-person");
    });

    it("warns, for every private bucket, that the server opens keys under public/", () => {
        for (const bucket of ["private-files", "drops"]) {
            expect(migration.items.filter(({ kind, name }) => kind === "bucket" && name === bucket).map(({ detail }) => detail).join(" ")).toContain("public/");
        }
    });

    it("counts the files a live source already has there", async () => {
        const db = await supabase(FIXTURE);
        await db.exec("INSERT INTO storage.objects (bucket_id, name) VALUES ('private-files', 'public/invoice.pdf'), ('private-files', 'other/public/x.pdf'), ('avatars', 'public/a.png')");
        const found = (await plan(db)).items.filter(({ kind, name }) => kind === "bucket" && name === "private-files");
        expect(found.map(({ detail }) => detail).join(" ")).toMatch(/\b1 file\b/);
        await db.close();
    });

    it("names a policy with neither clause, which admitted no row", () => {
        for (const name of ["blank read", "blank all", "blank insert"]) expect(item("policy", `"${name}" on public.blank_rules`).detail).toContain("neither");
    });

    it("carries no key into a file or the report", () => {
        expect([...migration.files.values()].join("\n")).not.toContain("eyJ");
        expect(JSON.stringify(migration.items)).not.toContain("eyJ");
        for (const token of ["opaqueone77", "opaquetwo88", "opaquethree99"]) {
            expect([...migration.files.values()].join("\n")).not.toContain(token);
            expect(JSON.stringify(migration.items)).not.toContain(token);
        }
        // Still there to read, without the token.
        expect(item("scheduled job", "ping").sql).toContain("https://example.com");
    });

    it("carries no two tables into one file or one identifier, and none into the schema's index", () => {
        expect(item("table", "public.index").outcome).toBe("not-carried");
        const names = [...migration.files.keys()].map(name => name.toLowerCase());
        expect(new Set(names).size).toBe(names.length);
        expect(migration.items.filter(({ kind, name, outcome }) => kind === "table" && /^public\.labels$/i.test(name) && outcome === "not-carried")).toHaveLength(1);
        expect(migration.items.filter(({ kind, name, outcome }) => kind === "table" && /^public\.user_?tags$/i.test(name) && outcome === "not-carried")).toHaveLength(1);
        const exported = [...file("backend/schema/index.ts").matchAll(/^export \{ (\w+) \}/gm)].map(match => match[1]);
        expect(new Set(exported).size).toBe(exported.length);
    });

    it("lists a bucket's limits, which a bucket here does not enforce", () => {
        expect(migration.items.filter(({ kind, name }) => kind === "bucket" && name === "limited").map(({ detail }) => detail).join(" ")).toMatch(/1000 bytes.*image\/png/);
    });

    it("keeps a trigger firing when it fired: not one for replicas, and ALWAYS as it was", () => {
        expect(item("trigger", "on_replica on public.notes").outcome).toBe("needs-a-person");
        expect(file("backend/sql/20-triggers.sql")).not.toContain("on_replica");
        expect(file("backend/sql/20-triggers.sql")).toContain("ENABLE ALWAYS TRIGGER \"everywhere\"");
    });

    it("holds back a schema that has the name of the helpers' own", async () => {
        const db = await supabase(`CREATE SCHEMA supabase; CREATE FUNCTION supabase.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';
            CREATE TABLE public.t (id uuid PRIMARY KEY); ALTER TABLE public.t ENABLE ROW LEVEL SECURITY; CREATE POLICY p ON public.t USING (id = supabase.uid());`);
        const result = await plan(db);
        await db.close();
        expect(result.files.get("backend/schema/t.ts")).toContain("admin-only");
        expect(result.files.get("backend/sql/10-functions.sql")).toBeUndefined();
    });

    it("leaves words that only name a credential alone", () => {
        for (const sql of [
            "kind IN ('api_key', 'session_token', 'authorization')",
            "jsonb_build_object('Authorization', 'Bearer ' || token)",
            "COMMENT ON COLUMN a.b IS 'the token, then the secret'",
            "'{\"Content-type\":\"application/json\"}'",
            "NEW.token := encode(gen_random_bytes(16), 'hex')"
        ]) expect(redactSecrets(sql)).toBe(sql);
    });

    it.each([
        ["Authorization: Basic", "'{\"authorization\": \"Basic dXNlcjpwYXNz\"}'", "dXNlcjpwYXNz"],
        ["a joined scheme", "jsonb_build_object('Authorization', 'Bearer ' || 'plainword')", "plainword"],
        ["a header with no scheme", "'{\"Authorization\":\"plainword\"}'", "plainword"],
        ["a doubled quote", "EXECUTE 'SELECT f(''apikey'', ''opaque1234'')'", "opaque1234"],
        ["a variable", "DECLARE api_key text := 'opaque1234';", "opaque1234"],
        ["a URL's password", "'postgres://me:hunter2@db.example.com/x'", "hunter2"],
        ["a query parameter", "'https://example.com/hook?token=opaque1234&x=1'", "opaque1234"],
        ["a Slack hook", "'https://hooks.slack.com/services/T000/B000/abcdefgh'", "abcdefgh"],
        ["an OpenAI key", "'sk-proj-abcdefghij1234567890'", "abcdefghij"]
    ])("redacts %s", (_what, sql, secret) => {
        expect(redactSecrets(sql)).not.toContain(secret);
        expect(redactSecrets(sql)).toContain("<secret removed>");
    });

    it("says which accounts an import leaves out, with how many there are", async () => {
        const db = await supabase(FIXTURE);
        await db.exec(`SET session_replication_role = replica;
            INSERT INTO auth.users (id, email) VALUES ('${A}', 'a@example.com');
            INSERT INTO auth.users (id, email, banned_until) VALUES ('${B}', 'b@example.com', now() + interval '1 day');
            INSERT INTO auth.users (id, email, deleted_at) VALUES ('${C}', 'c@example.com', now());
            INSERT INTO auth.users (id, phone) VALUES (gen_random_uuid(), '123'), (gen_random_uuid(), '456');
            INSERT INTO auth.users (id, is_anonymous) VALUES (gen_random_uuid(), true);
            INSERT INTO auth.mfa_factors (id, user_id, status) VALUES (gen_random_uuid(), '${A}', 'verified'), (gen_random_uuid(), '${B}', 'unverified');`);
        const detail = (await plan(db)).items.filter(({ kind }) => kind === "accounts").map(({ detail: text }) => text).join("\n");
        // A folder has no accounts to count.
        const uncounted = planSupabaseMigration({ ...await catalogueOf(db), users: null, accountExceptions: null }).items
            .filter(({ kind }) => kind === "accounts").map(({ detail: text }) => text).join("\n");
        await db.close();
        expect(detail).toMatch(/1 is banned/);
        expect(detail).toMatch(/1 is deleted/);
        expect(detail).toMatch(/2 have no email/);
        expect(detail).toMatch(/1 is a guest/);
        expect(detail).toMatch(/1 has a second factor/);
        for (const word of ["banned", "deleted", "second factor"]) expect(uncounted).toContain(word);
    });
});

describe("access rules", () => {
    it("writes the common shapes as rules, not SQL", () => {
        expect(table("users")).toMatch(/name: "own profile", operation: "all", ownerField: "id"/);
        expect(table("users")).toMatch(/name: "profiles are public", operation: "select", access: "public"/);
        expect(table("members")).toMatch(/operation: "select", ownerField: "userId"/);
    });

    it.each([
        ["tenants", "a claim Corabase does not carry"],
        ["tenant_files", "a policy over a table that is now closed"],
        ["salaries", "a grant on some columns only"],
        ["beta_features", "a function whose built SQL reads a table left out"],
        ["invoices", "row-level security with no policy"],
        ["unprotected", "row-level security off"],
        ["by_setting", "a session setting, spelled with its schema"],
        ["by_user", "the database role, as USER"],
        ["no_email", "a caller with no email, which an unverified one has none of here"],
        ["audit", "a schema the API did not serve"]
    ])("closes %s: %s", name => {
        expect(table(name)).toContain("rls: \"admin-only\"");
    });

    it("tells nobody to grant Supabase's roles, which its rules no longer name", () => {
        const naming = [...migration.files].filter(([name, content]) => name.startsWith("backend/schema/") && /a request runs as|pgRoles/.test(content));
        expect(naming.map(([name]) => name)).toEqual([]);
    });

    it("keeps an untranslated policy's own SQL, and its table's other policies, in the report", () => {
        expect(item("policy", "\"by tenant claim\" on public.tenants")).toMatchObject({ outcome: "needs-a-person", sql: expect.stringContaining("app_metadata") });
        expect(item("policy", "\"all may add\" on public.tenants").outcome).toBe("needs-a-person");
    });

    it("tells a column called \"user\" from USER", () => {
        expect(table("by_function")).not.toContain("admin-only");
        expect(item("function", "public.who()").outcome).toBe("needs-a-person");
        expect(item("function", "public.claims()").outcome).toBe("needs-a-person");
    });

    it("gives no update rule to a table whose update guard was not carried", () => {
        expect(table("documents")).toMatch(/operations: \["select", "insert", "delete"\]/);
    });

    it("opens another schema only when told to", async () => {
        const opened = await plan(source, ["public", "private"]);
        expect(opened.files.get("backend/schema/audit.ts")).toContain("access: \"public\"");
    });
});

describe("accounts, code and storage", () => {
    it("gives the accounts another name when the source has a users table", () => {
        expect(migration.accounts.table).toBe("auth_users");
        expect(table("users")).toContain("rel.belongsTo(() => authUsers");
    });

    it("fills a default that calls auth.uid() from a trigger, since a push cannot plan against that DEFAULT", () => {
        expect(table("teams")).toMatch(/createdBy: col\.uuid\(\)\.notNull\(\)\.dbDefault\(\)/);
        const sql = file("backend/sql/30-constraints.sql");
        expect(sql).toContain("NEW.\"created_by\" := supabase.uid()");
        expect(sql).not.toContain("SET DEFAULT");
    });

    it("holds back, commented out, what needs a person", () => {
        const drafts = file("backend/sql/_drafts.sql");
        for (const name of ["handle_new_user", "guard_documents", "call_home", "is_enabled", "published_notes"]) expect(drafts).toContain(name);
        expect(drafts.split("\n").filter(line => line.trim() !== "" && !line.startsWith("--"))).toEqual([]);
    });

    it("grants in storage only what a policy it can read granted", () => {
        const storage = file("backend/storage.ts");
        expect(storage).toMatch(/"avatars": \{ public: true/);
        expect(storage).toMatch(/"private-files": \{ read: "own-folder"/);
        expect(item("storage policy", "\"odd rule\"").outcome).toBe("needs-a-person");
    });
});

describe("a source that is not Supabase", () => {
    it("is refused by name", async () => {
        const db = await PGlite.create();
        await expect(plan(db)).rejects.toThrow(/anon|authenticated/);
        await db.close();
    });
});

/** The project as `cora db push` and the server's boot leave it. */
async function pushed(): Promise<PGlite> {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-migrate-supabase-"));
    try {
        for (const [name, content] of migration.files) {
            const at = path.join(root, name);
            fs.mkdirSync(path.dirname(at), { recursive: true });
            // jest maps bare `@corabase/<pkg>` onto source, never a subpath.
            fs.writeFileSync(at, content.replace("@corabase/server/schema", "@corabase/types"));
        }
        const compiled = await loadTables(path.join(root, "backend", "schema"));
        const db = await PGlite.create();
        await db.exec(RLS_BOOTSTRAP_SQL);
        await db.exec(generatePostgresDdl(compiled, { includePolicies: false }));
        for (const { sql } of readSqlFiles(path.join(root, "backend", "sql"))) await db.exec(`BEGIN; ${sql}\nCOMMIT;`);
        await ensureAppRole(async text => (await db.query<Record<string, unknown>>(text)).rows, ["public", "cora", "private"]);
        await db.exec(generatePostgresPoliciesDdl(compiled));
        return db;
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
}

/** The generated `storageAuthorize`, running. */
function storageHook(): StorageAuthorize {
    const { outputText } = ts.transpileModule(file("backend/storage.ts"), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    const exported: { storageAuthorize?: StorageAuthorize } = {};
    new Function("exports", outputText)(exported);
    if (!exported.storageAuthorize) throw new Error("backend/storage.ts exports no storageAuthorize");
    return exported.storageAuthorize;
}

const A = "aaaaaaaa-0000-4000-8000-000000000000";
const B = "bbbbbbbb-0000-4000-8000-000000000000";
const C = "cccccccc-0000-4000-8000-000000000000";

const OWNED = [{ id: A, owner: A }, { id: B, owner: B }];

/** Rows for both databases, in an order their foreign keys allow. */
const ROWS: readonly (readonly [string, readonly Record<string, unknown>[]])[] = [
    ["public.users", [{ id: A, display_name: "a" }, { id: B, display_name: "b" }]],
    ["public.teams", [{ id: A, name: "one", created_by: A }, { id: B, name: "two", created_by: B }, { id: C, name: "three", created_by: C }]],
    ["public.members", [{ team_id: A, user_id: A, role: "owner" }, { team_id: A, user_id: B, role: "viewer" }, { team_id: C, user_id: B, role: "owner" }]],
    ["public.notes", [
        { id: 1, team_id: A, author: A, body: "x", published: true }, { id: 2, team_id: A, author: A, body: "y", published: false },
        { id: 3, team_id: B, author: B, body: "z", published: false }, { id: 4, team_id: null, author: null, body: "w", published: false },
        { id: 5, team_id: null, author: C, body: "guest", published: false }
    ]],
    ["public.contact_messages", [{ id: A, body: "hi" }]],
    ["public.invoices", [{ id: A, amount: 1 }]],
    ["public.unprotected", [{ id: A, body: "x" }]],
    ["public.tenants", [{ id: A, name: "x" }]],
    ["public.tenant_files", [{ id: A, tenant_id: A }]],
    ["public.salaries", [{ id: A, owner: A, amount: 1 }]],
    ["public.receipts", [{ id: A, owner: A }, { id: B, owner: B }]],
    ["public.beta_features", [{ id: A, name: "x" }]],
    ["public.documents", [{ id: A, owner: A, locked: false }, { id: B, owner: B, locked: false }]],
    ["public.drop_box", OWNED],
    ["public.open_box", OWNED],
    ["public.blank_rules", OWNED],
    ["public.handovers", OWNED],
    ["public.bounded", OWNED],
    ["public.ledger", OWNED],
    ["public.shifts", OWNED],
    ["public.invites", [{ id: A, email: "a@example.com" }, { id: B, email: "b@example.com" }, { id: C, email: "c@example.com" }]],
    ["private.audit", [{ id: A, body: "x" }]]
];

/** Tables that are closed on purpose, each asserted above: what they allowed is gone. */
const CLOSED = new Set(["public.unprotected", "public.tenants", "public.tenant_files", "public.salaries", "public.beta_features", "private.audit"]);

interface Caller { name: string; id: string | null; guest: boolean }
const CALLERS: readonly Caller[] = [
    { name: "a visitor", id: null, guest: false }, { name: "A", id: A, guest: false }, { name: "B", id: B, guest: false }, { name: "a guest", id: C, guest: true }
];

const literal = (text: string): string => `'${text.replace(/'/g, "''")}'`;
const settings = (values: Record<string, string>): string => `SELECT ${Object.entries(values).map(([name, value]) => `set_config(${literal(name)}, ${literal(value)}, true)`).join(", ")};`;
const asSupabase = ({ id, guest }: Caller): string => settings({
    "request.jwt.claims": JSON.stringify(id ? { sub: id, role: "authenticated", is_anonymous: guest, ...(guest ? {} : { email: `${id[0]}@example.com` }) } : { role: "anon" })
}) + `SET LOCAL ROLE ${id ? "authenticated" : "anon"};`;
const asCorabase = ({ id, guest }: Caller): string => {
    const uid = id ?? "anonymous";
    return `${settings({ "app.uid": uid, "app.user_id": uid, "app.user_roles": "", "app.is_anonymous": String(guest), "app.jwt": JSON.stringify({ sub: uid, roles: [], is_anonymous: guest }) })}SET LOCAL ROLE cora_user;`;
};

describe("the same questions asked of both databases", () => {
    let target: PGlite;
    beforeAll(async () => {
        target = await pushed();
        // Fires whatever the replication role; the rows below are not its business.
        for (const db of [source, target]) await db.exec("ALTER TABLE public.notes ENABLE TRIGGER everywhere");
        for (const db of [source, target]) {
            await db.exec("SET session_replication_role = replica");
            for (const id of [A, B, C]) {
                if (db === source) await db.query("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [id, `${id[0]}@example.com`]);
                else await db.query("INSERT INTO cora.auth_users (id, email, email_verified, is_anonymous) VALUES ($1, $2, true, $3)", [id, `${id[0]}@example.com`, id === C]);
            }
            for (const [name, rows] of ROWS) {
                for (const row of rows) await db.query(`INSERT INTO ${name} SELECT * FROM json_populate_record(NULL::${name}, $1::json)`, [JSON.stringify(row)]);
            }
            await db.exec("SET session_replication_role = origin");
        }
    }, 60_000);
    afterAll(() => target.close());

    /** What one statement reaches, as text; `refused` for a denial, and nothing kept. */
    async function reach(db: PGlite, caller: Caller, before: string, sql: string): Promise<string[]> {
        await db.exec(`BEGIN; SET LOCAL session_replication_role = replica; ${before} SET LOCAL session_replication_role = origin; ${db === source ? asSupabase(caller) : asCorabase(caller)}`);
        try {
            const { rows, affectedRows } = await db.query(sql);
            return sql.startsWith("SELECT") ? rows.map(row => JSON.stringify(row)).sort() : affectedRows ? ["done"] : [];
        } catch (error) {
            const code = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
            if (code === "42501") return [];
            throw error;
        } finally {
            await db.exec("ROLLBACK");
        }
    }

    it.each(ROWS.map(([name, rows]) => ({ name, rows })))("$name answers no caller more, and every caller the same unless it was closed", async ({ name, rows }) => {
        const keys = name === "public.members" ? ["team_id", "user_id"] : ["id"];
        const where = (row: Record<string, unknown>): string => keys.map(key => `${key} = ${literal(String(row[key]))}`).join(" AND ");
        let allowed = 0;
        for (const caller of CALLERS) {
            const questions: [string, string][] = [["", `SELECT ${keys.join(", ")} FROM ${name}`]];
            for (const row of rows) {
                const columns = Object.keys(row).filter(column => !keys.includes(column));
                questions.push(["", `DELETE FROM ${name} WHERE ${where(row)}`]);
                questions.push([`DELETE FROM ${name};`, `INSERT INTO ${name} SELECT * FROM json_populate_record(NULL::${name}, ${literal(JSON.stringify(row))}::json)`]);
                // Each row as it is, then given each other row's values: an owner handing it over.
                for (const other of rows) {
                    questions.push(["", `UPDATE ${name} SET (${columns.join(", ")}) = ROW(${columns.map(column => other[column] === null ? "NULL" : literal(String(other[column]))).join(", ")}) WHERE ${where(row)}`]);
                }
            }
            for (const [before, sql] of questions) {
                // The guard this migration does not carry: updates are closed with it.
                const guarded = name === "public.documents" && sql.startsWith("UPDATE");
                const was = await reach(source, caller, before, sql);
                const is = await reach(target, caller, before, sql);
                allowed += was.length;
                const question = `${caller.name}: ${sql}`;
                expect({ question, reached: is }).toEqual({ question, reached: CLOSED.has(name) || guarded ? [] : was });
            }
        }
        // A comparison in which nobody was ever allowed anything proves nothing.
        if (!["public.invoices", "public.beta_features", "public.blank_rules"].includes(name)) expect(allowed).toBeGreaterThan(0);
    }, 60_000);

    it("keeps every foreign key and exclusion constraint as it was, or reports it", async () => {
        const read = async (db: PGlite): Promise<string[]> => (await db.query<{ line: string }>(`
            SELECT con.conrelid::regclass::text || ' ' || CASE con.contype WHEN 'x' THEN pg_get_constraintdef(con.oid) ELSE
                (SELECT string_agg(a.attname, ',' ORDER BY k.ord) FROM unnest(con.conkey) WITH ORDINALITY k(n, ord) JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.n)
                || '>' || con.confrelid::regclass || ' ' || con.confupdtype::text || con.confdeltype::text || con.condeferrable::text || con.condeferred::text END AS line
            FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE con.contype IN ('f', 'x') AND n.nspname = 'public' AND con.confrelid NOT IN (COALESCE(to_regclass('auth.users'), 1), COALESCE(to_regclass('cora.auth_users'), 1))
            ORDER BY 1`)).rows.map(({ line }) => line);
        const was = (await read(source)).filter(line => !line.startsWith("bookings swap"));
        expect(was.length).toBeGreaterThan(5);
        expect((await read(target)).filter(line => !line.startsWith("bookings swap"))).toEqual(was);
        expect(item("constraint", "public.bookings: bookings_swap_fkey").outcome).toBe("needs-a-person");
    });

    it("says when people may add rows they cannot read, which the server's insert cannot do", async () => {
        const said = migration.items.filter(({ kind, detail }) => kind === "access" && detail.includes("with `returning: false`")).map(({ name }) => name);
        expect(said).toEqual(expect.arrayContaining(["public.contact_messages", "public.drop_box", "public.open_box"]));
        for (const name of ["public.notes", "public.documents"]) expect(said).not.toContain(name);
        const [, a] = CALLERS;
        const add = `INSERT INTO public.drop_box (id, owner) VALUES ('${B}', '${B}')`;
        expect(await reach(target, a, "DELETE FROM public.drop_box;", add)).toEqual(["done"]);
        expect(await reach(target, a, "DELETE FROM public.drop_box;", `${add} RETURNING id`)).toEqual([]);
    });

    it("loads rows without running the triggers, then turns them on again", async () => {
        const row = "INSERT INTO public.notes (id, body) VALUES (900, 'old')";
        const logged = async (): Promise<number> => (await target.query("SELECT id FROM public.note_log")).rows.length;
        await target.exec("BEGIN");
        await target.exec(file("scripts/before-rows.sql"));
        await target.exec(row);
        expect(await logged()).toBe(0);
        await target.exec(file("scripts/after-rows.sql"));
        await target.exec(row.replace("900", "901"));
        expect(await logged()).toBe(1);
        await target.exec("ROLLBACK");
        expect(migration.rows).toEqual({ schemas: ["public", "private"], exclude: expect.arrayContaining(["public.settings", "public.index"]) });
    });

    it("fills the owner of a new row, and refuses somebody else's", async () => {
        const [a] = CALLERS.slice(1);
        expect(await reach(target, a, "", "INSERT INTO public.teams (name) VALUES ('mine')")).toEqual(["done"]);
        expect(await reach(target, a, "", `INSERT INTO public.teams (name, created_by) VALUES ('theirs', '${B}')`)).toEqual([]);
    });

    it("knows a caller by an email only once it is verified", async () => {
        const [, , b] = CALLERS;
        const mine = "SELECT id FROM public.invites";
        expect(await reach(target, b, "", mine)).toHaveLength(1);
        expect(await reach(target, b, `UPDATE cora.auth_users SET email_verified = false WHERE id = '${B}';`, mine)).toEqual([]);
    });

    it("lets nobody but an administrator at a file the storage policies kept from them", async () => {
        const hook = storageHook();
        const keys = [`${A}/one.txt`, `${B}/two.txt`, "loose.txt", `${A}`];
        await source.exec("SET session_replication_role = replica");
        for (const bucket of ["avatars", "private-files", "drops"]) {
            for (const name of keys) await source.query("INSERT INTO storage.objects (bucket_id, name) VALUES ($1, $2)", [bucket, name]);
        }
        await source.exec("SET session_replication_role = origin");
        let allowed = 0;
        for (const caller of CALLERS) {
            const user = caller.id === null ? null : { uid: caller.id, roles: [] };
            for (const bucket of ["avatars", "private-files", "drops"]) {
                for (const key of keys) {
                    const at = `bucket_id = ${literal(bucket)} AND name = ${literal(key)}`;
                    const can = async (sql: string, before = ""): Promise<boolean> => (await reach(source, caller, before, sql)).length > 0;
                    const was = {
                        read: bucket === "avatars" || await can(`SELECT id FROM storage.objects WHERE ${at}`),
                        list: await can(`SELECT id FROM storage.objects WHERE ${at}`),
                        write: await can(`INSERT INTO storage.objects (bucket_id, name) VALUES (${literal(bucket)}, ${literal(key)})`, "DELETE FROM storage.objects;"),
                        delete: await can(`DELETE FROM storage.objects WHERE ${at}`)
                    };
                    for (const operation of ["read", "list", "write", "delete"] as const) {
                        const is = await hook({ key, bucket: "local", user, operation, storageId: bucket });
                        if (is) allowed++;
                        if (is) expect({ caller: caller.name, bucket, key, operation, was: was[operation] }).toMatchObject({ was: true });
                    }
                }
            }
        }
        expect(allowed).toBeGreaterThan(0);
        expect(await hook({ key: "x", bucket: "local", user: null, operation: "read", storageId: "avatars" })).toBe(false);
        expect(await hook({ key: "x", bucket: "local", user: { uid: A, roles: ["admin"] }, operation: "delete", storageId: "drops" })).toBe(true);
    });
});
