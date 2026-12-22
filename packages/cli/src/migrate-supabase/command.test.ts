/**
 * `cora migrate supabase` through the real entry point, on a migrations folder.
 * What the plan holds is `packages/server-postgres/test/migrate-supabase.test.ts`'s
 * business; here it is the command's: what it reads, refuses, writes and prints.
 * Creating the project is `test/e2e/migrate-supabase.test.ts`'s.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { entry } from "../cli";

const FIXTURE = path.join(path.dirname(fileURLToPath(import.meta.url)), "__fixtures__", "team-notes");
const INDEX = "backend/schema/index.ts";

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
        const out = printed(log);
        expect(out).toContain("Needs a person");
        expect(out).toContain("by plan claim");
        expect(out).toContain("Next steps");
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
});
