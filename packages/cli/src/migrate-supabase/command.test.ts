/**
 * `cora migrate supabase` through the real entry point, on a migrations folder.
 * What the plan holds is `packages/server-postgres/test/migrate-supabase.test.ts`'s
 * business; here it is the command's: what it reads, refuses, writes and prints.
 * Creating the project is `test/e2e/migrate-supabase.test.ts`'s.
 */
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { Client } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { supabaseBaseSql } from "@corabase/server-postgres/supabase";
import { entry } from "../cli";
import { connectionFor } from "./source";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "team-notes");
const INDEX = "backend/schema/index.ts";
const TEMPLATE = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "templates", "template");

class ExitCalled extends Error {}

let log: MockInstance<typeof console.log>;
let error: MockInstance<typeof console.error>;
let root: string;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "cora-migrate-supabase-"));
    log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(process, "exit").mockImplementation(code => {
        throw new ExitCalled(`process.exit(${code})`);
    });
});

afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
});

const printed = (spy: MockInstance<typeof console.log>): string => spy.mock.calls.map(call => call.map(String).join(" ")).join("\n");
const migrate = (...args: string[]): Promise<void> => entry(["node", "cora", "migrate", "supabase", ...args]);

/** A project that exists: the manifest, and a schema with one table of its own. */
function project(): string {
    const dir = path.join(root, "app");
    fs.mkdirSync(path.join(dir, "backend", "schema"), { recursive: true });
    fs.writeFileSync(path.join(dir, "corabase.json"), "{}\n");
    fs.writeFileSync(path.join(dir, ".env"), "SECRET=1\n");
    fs.writeFileSync(path.join(dir, INDEX), "export { tags } from \"./tags\";\n");
    fs.writeFileSync(path.join(dir, "backend", "schema", "tags.ts"), "// tags\n");
    return dir;
}

interface Report {
    status: string;
    exposedSchemas: string[];
    files: string[];
    accountsTable: string;
    items: { outcome: string; kind: string; name: string }[];
}
const isReport = (value: unknown): value is Report => typeof value === "object" && value !== null && "items" in value && "files" in value;
function report(): Report {
    const value: unknown = JSON.parse(printed(log));
    if (!isReport(value)) throw new Error("not a report");
    return value;
}

// Each run starts a Postgres in this process, which a busy machine takes its time over.
describe("cora migrate supabase", { timeout: 90_000 }, () => {
    it.each(["", "supabase", "supabase/migrations"])("finds the migrations from the project, supabase/ or migrations/ (%s)", async inside => {
        const target = path.join(root, "new-app");
        await migrate(path.join(FIXTURE, inside), target, "--dry-run", "--json");
        const plan = report();
        expect(plan.status).toBe("planned");
        expect(plan.exposedSchemas).toEqual(["public"]);
        expect(plan.accountsTable).toBe("auth_users");
        expect(plan.files).toEqual(expect.arrayContaining(["SUPABASE-MIGRATION.md", INDEX, "backend/schema/notes.ts", "backend/schema/auth_users.ts", "backend/storage.ts"]));
        expect(plan.items).toEqual(expect.arrayContaining([
            expect.objectContaining({ outcome: "needs-a-person", kind: "policy", name: "\"by plan claim\" on public.plans" }),
            expect.objectContaining({ outcome: "needs-a-person", kind: "edge function", name: "send-invite" }),
            expect.objectContaining({ outcome: "needs-a-person", kind: "extension", name: "pg_cron" })
        ]));
        expect(plan.items.map(item => item.name)).not.toContain("_shared");
        expect(fs.existsSync(target)).toBe(false);
    });

    it("adds the new files to a project that exists, and leaves the rest of it alone", async () => {
        const dir = project();
        await migrate(FIXTURE, dir);
        const index = fs.readFileSync(path.join(dir, INDEX), "utf8");
        expect(index).toContain("export { tags } from \"./tags\";");
        expect(index).toContain("export { notes } from \"./notes\";");
        expect(fs.readFileSync(path.join(dir, ".env"), "utf8")).toBe("SECRET=1\n");
        const written = fs.readFileSync(path.join(dir, "SUPABASE-MIGRATION.md"), "utf8");
        expect(written).toContain("CREATE POLICY \"by plan claim\"");
        expect(written).toContain("cora users import users.csv");
        // Inside backticks Markdown shows an entity as it is typed.
        expect(written).toContain("`cora users update <id> --enable`");
        const out = printed(log);
        expect(out).toContain("Needs a person");
        expect(out).toContain("by plan claim");
        expect(out).toContain("Next steps");
    });

    it("replaces the accounts, storage and resources files `cora init` wrote when nobody has edited them", async () => {
        const dir = project();
        fs.writeFileSync(path.join(dir, INDEX), "export { users } from \"./users\";\nexport { tags } from \"./tags\";\n");
        for (const file of ["backend/schema/users.ts", "backend/storage.ts", "backend/resources.ts", "frontend/src/cms/users.tsx"]) {
            fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
            fs.copyFileSync(path.join(TEMPLATE, file), path.join(dir, file));
        }
        await migrate(FIXTURE, dir);
        const read = (file: string): string => fs.readFileSync(path.join(dir, file), "utf8");
        // The source has a table called users, so the accounts moved.
        expect(read("backend/schema/users.ts")).toContain("defineTable(\"users\"");
        expect(read("backend/schema/auth_users.ts")).toContain("defineAuthTable(");
        expect(read("frontend/src/cms/users.tsx")).toContain("typeof authUsers");
        expect(read(INDEX)).toMatch(/users[\s\S]*tags[\s\S]*authUsers/);
        expect(fs.readdirSync(path.join(dir, "backend")).some(name => name.includes("before-migration"))).toBe(false);
    });

    it("--force keeps a copy of every file it replaces, and says which", async () => {
        const dir = project();
        fs.writeFileSync(path.join(dir, "backend", "storage.ts"), "// my rules\n");
        await expect(migrate(FIXTURE, dir)).rejects.toBeInstanceOf(ExitCalled);
        await migrate(FIXTURE, dir, "--force");
        expect(fs.readFileSync(path.join(dir, "backend", "storage.ts.before-migration"), "utf8")).toBe("// my rules\n");
        expect(printed(log)).toContain("backend/storage.ts.before-migration");
        fs.writeFileSync(path.join(dir, "backend", "storage.ts"), "// my later rules\n");
        await migrate(FIXTURE, dir, "--force");
        expect(fs.readFileSync(path.join(dir, "backend", "storage.ts.before-migration"), "utf8")).toBe("// my rules\n");
        expect(fs.readFileSync(path.join(dir, "backend", "storage.ts.before-migration-2"), "utf8")).toBe("// my later rules\n");
    });

    it("gives the steps for the accounts and rows: who is left out, every schema, and no trigger twice", async () => {
        const dir = project();
        await migrate(FIXTURE, dir);
        const written = fs.readFileSync(path.join(dir, "SUPABASE-MIGRATION.md"), "utf8");
        expect(written).toMatch(/\\copy \(select id, email.*deleted_at is null and \(banned_until is null or banned_until < now\(\)\)/);
        expect(written).toMatch(/pg_dump .*--data-only.* --schema=public/);
        expect(written).toContain('--single-transaction -f scripts/before-rows.sql -f data.sql -f scripts/after-rows.sql -c "reset all"');
        // A push offers a draft in backend/sql to be renamed and run every time.
        expect(fs.readdirSync(path.join(dir, "backend", "sql")).filter(name => name.includes("rows"))).toEqual([]);
        expect(fs.existsSync(path.join(dir, "scripts", "before-rows.sql"))).toBe(true);
    });

    it("exports every account once: the usable ones to import, the rest switched off", async () => {
        const dir = project();
        await migrate(FIXTURE, dir);
        const written = fs.readFileSync(path.join(dir, "SUPABASE-MIGRATION.md"), "utf8");
        const usable = /\\copy \((select .*)\) to users\.csv csv header/.exec(written)?.[1] ?? "";
        const leftOut = /-Atc "(select format.*)" > left-out\.sql/.exec(written)?.[1] ?? "";
        const db = await PGlite.create();
        await db.exec(`${supabaseBaseSql()}
            INSERT INTO auth.users (id, email, encrypted_password, created_at, email_confirmed_at, banned_until, deleted_at, is_anonymous)
            SELECT ('00000000-0000-4000-8000-00000000000' || n)::uuid, email, 'hash', created, confirmed, banned, deleted, email IS NULL FROM (VALUES
                (1, 'ok@x.test', now(), now(), NULL::timestamptz, NULL::timestamptz), (2, 'unverified@x.test', now(), NULL, NULL, NULL),
                (3, 'ban-over@x.test', now(), now(), now() - interval '1 day', NULL), (4, 'banned@x.test', now(), now(), now() + interval '1 day', NULL),
                (5, 'deleted@x.test', now(), now(), NULL, now()), (6, NULL, NULL, NULL, NULL, NULL), (7, '', now(), NULL, NULL, NULL)
            ) AS v(n, email, created, confirmed, banned, deleted)`);
        const ids = async (query: string): Promise<string[]> => (await db.query<{ n: string }>(`SELECT right(id::text, 1) AS n FROM (${query}) q ORDER BY 1`)).rows.map(({ n }) => n);
        expect(await ids(usable)).toEqual(["1", "2", "3"]);
        await db.exec("CREATE SCHEMA cora; CREATE TABLE cora.auth_users (id uuid PRIMARY KEY, email text NOT NULL UNIQUE, created_at timestamptz NOT NULL, email_verified boolean NOT NULL, disabled_at timestamptz NOT NULL)");
        for (const { format } of (await db.query<{ format: string }>(leftOut)).rows) await db.exec(format);
        const { rows } = await db.query<{ email: string }>("SELECT email FROM cora.auth_users ORDER BY id");
        expect(rows.map(({ email }) => email)).toEqual(["banned@x.test", "deleted@x.test", "00000000-0000-4000-8000-000000000006@anonymous.local", "00000000-0000-4000-8000-000000000007@anonymous.local"]);
        // The managed development database hangs on COPY … FROM stdin.
        expect(written).toMatch(/pg_dump .*--rows-per-insert/);
        expect(written).not.toMatch(/TARGET_URL.*\\copy/);
        await db.close();
    });

    it("says when it assumed which schemas the API served", async () => {
        await migrate(FIXTURE, path.join(root, "x"), "--dry-run");
        expect(printed(log)).not.toContain("assumed");
        const bare = path.join(root, "bare");
        fs.cpSync(path.join(FIXTURE, "supabase", "migrations"), path.join(bare, "migrations"), { recursive: true });
        log.mockClear();
        await migrate(bare, path.join(root, "y"), "--dry-run");
        expect(printed(log)).toMatch(/assumed.*public/);
    });

    it("refuses to replace a file, and writes nothing then; --force replaces it and keeps the index's other tables", async () => {
        const dir = project();
        const notes = path.join(dir, "backend", "schema", "notes.ts");
        fs.writeFileSync(notes, "// mine\n");
        await expect(migrate(FIXTURE, dir)).rejects.toBeInstanceOf(ExitCalled);
        expect(printed(error)).toContain("backend/schema/notes.ts");
        expect(fs.readFileSync(notes, "utf8")).toBe("// mine\n");
        expect(fs.existsSync(path.join(dir, "SUPABASE-MIGRATION.md"))).toBe(false);

        await migrate(FIXTURE, dir, "--force");
        expect(fs.readFileSync(notes, "utf8")).toContain("defineTable(\"notes\"");
        expect(fs.readFileSync(path.join(dir, INDEX), "utf8")).toContain("export { tags }");
    });

    it("names the file and line of a migration that does not run, and writes nothing", async () => {
        const migrations = path.join(root, "supabase", "migrations");
        fs.mkdirSync(migrations, { recursive: true });
        fs.writeFileSync(path.join(migrations, "1_bad.sql"), "create table public.a (id int primary key);\n\ncreate table public.b (id nonsense);\n");
        const target = path.join(root, "out");
        await expect(migrate(path.join(root, "supabase"), target)).rejects.toBeInstanceOf(ExitCalled);
        expect(printed(error)).toMatch(/1_bad\.sql:3 did not run: type "nonsense" does not exist/);
        expect(fs.existsSync(target)).toBe(false);
    });

    it.each([
        ["no source", [], "Say what to migrate"],
        ["a folder that is not there", ["./nowhere"], "does not exist"],
        ["a folder with no migrations", [path.join(FIXTURE, "supabase", "functions")], "No .sql migrations"],
        ["a schema the source does not have", [FIXTURE, "x", "--dry-run", "--expose-schema", "billing"], "no schema \"billing\""]
    ])("refuses %s", async (_what, args, message) => {
        await expect(migrate(...args)).rejects.toBeInstanceOf(ExitCalled);
        expect(printed(error)).toContain(message);
    });

    it("refuses a directory that holds something else", async () => {
        fs.writeFileSync(path.join(root, "thesis.txt"), "");
        await expect(migrate(FIXTURE, root)).rejects.toBeInstanceOf(ExitCalled);
        expect(printed(error)).toContain("is not a Corabase project (thesis.txt)");
    });

    it("never prints the password of a database it cannot reach", async () => {
        await expect(migrate("postgresql://postgres:hunter2@127.0.0.1:1/postgres")).rejects.toBeInstanceOf(ExitCalled);
        expect(printed(error)).toContain("Could not connect to 127.0.0.1");
        expect(printed(error) + printed(log)).not.toContain("hunter2");
    });

    it.each([
        "host=127.0.0.1 port=1 user=postgres password=hunter2 dbname=postgres",
        "postgress://postgres:hunter2@127.0.0.1:1/postgres"
    ])("does not repeat the password of a connection string it cannot read: %s", async source => {
        await expect(migrate(source)).rejects.toBeInstanceOf(ExitCalled);
        expect(printed(error) + printed(log)).not.toContain("hunter2");
        if (source.startsWith("host=")) expect(printed(error)).toContain("postgresql://");
    });

    it("says how to go on when the server takes no encrypted connection", async () => {
        let asked = 0;
        const server = net.createServer(socket => socket.once("data", data => {
            // An SSLRequest: length 8, then its code. "N" declines it.
            asked = Buffer.isBuffer(data) && data.length === 8 ? data.readUInt32BE(4) : 0;
            socket.end("N");
        }));
        await new Promise<void>(resolve => { server.listen(0, "127.0.0.1", resolve); });
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        await expect(migrate(`postgresql://postgres:hunter2@127.0.0.1:${port}/postgres?sslmode=require`)).rejects.toBeInstanceOf(ExitCalled);
        await new Promise(resolve => { server.close(resolve); });
        expect(asked).toBe(80877103);
        expect(printed(error)).toContain("sslmode=disable");
    });

    it("reads a database in one transaction that cannot write, and leaves it", async () => {
        const db = await PGlite.create();
        await db.exec(supabaseBaseSql());
        await db.exec("CREATE TABLE public.t (id uuid PRIMARY KEY)");
        const server = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0 });
        await server.start();
        const sent: string[] = [];
        const refused: unknown[] = [];
        const query = Client.prototype.query;
        const spy = vi.spyOn(Client.prototype, "query").mockImplementation(async function(this: InstanceType<typeof Client>, ...args: unknown[]) {
            sent.push(String(args[0]));
            if (sent.length === 3) {
                await Reflect.apply(query, this, ["SAVEPOINT s"]);
                refused.push(await Promise.resolve(Reflect.apply(query, this, ["CREATE TABLE public.written ()"])).catch((failure: unknown) => typeof failure === "object" && failure !== null ? Reflect.get(failure, "code") : failure));
                await Reflect.apply(query, this, ["ROLLBACK TO s"]);
            }
            return Reflect.apply(query, this, args);
        });
        try {
            await migrate(`postgresql://postgres@${server.getServerConn()}/postgres?sslmode=disable`, path.join(root, "z"), "--dry-run", "--json");
        } finally {
            spy.mockRestore();
            await server.stop();
        }
        expect(report().items).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "table", name: "public.t" })]));
        expect(sent[0]).toContain("READ ONLY");
        expect(refused).toEqual(["25006"]);
        expect(sent.at(-1)).toBe("ROLLBACK");
        expect(sent.slice(1, -1).filter(sql => !/^\s*(?:\/\*[\s\S]*?\*\/|--[^\n]*\n|\s)*(?:SELECT|WITH|SET LOCAL)\b/i.test(sql))).toEqual([]);
        await db.close();
    });
});

describe("the connection to a database", () => {
    it.each([
        ["encrypts to another machine", "postgresql://u:p@db.example.com/x", { rejectUnauthorized: false }],
        ["encrypts when asked to, unverified", "postgresql://u:p@db.example.com/x?sslmode=require", { rejectUnauthorized: false }],
        ["takes prefer as a yes", "postgresql://u:p@db.example.com/x?sslmode=prefer", { rejectUnauthorized: false }],
        ["does not when told not to", "postgresql://u:p@db.example.com/x?sslmode=disable", false],
        ["encrypts to a host given as a parameter", "postgresql://u:p@localhost/x?host=db.example.com", { rejectUnauthorized: false }],
        ["leaves this machine to the driver", "postgresql://u:p@127.0.0.1:5432/x", undefined],
        ["leaves a verified connection to the driver", "postgresql://u:p@db.example.com/x?sslmode=verify-full&sslrootcert=/ca.pem", undefined]
    ])("%s", (_what, url, ssl) => {
        const options = connectionFor(url);
        expect(options.ssl).toEqual(ssl);
        // node-postgres lets the URL override the option.
        if (ssl !== undefined) expect(options.connectionString).not.toMatch(/ssl/);
        else expect(options.connectionString).toBe(url);
    });
});
