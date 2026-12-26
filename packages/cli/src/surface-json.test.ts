/**
 * What every command prints under `--json` when it succeeds, held against
 * `contracts/surfaces/cli-json.txt`: the keys and JSON types a script reads.
 *
 * `contracts/surfaces/cli.txt` pins the flags, error codes and exit codes; this
 * pins the answer. Each command is run the way `bin/cora.js` runs it, through
 * `entry`, in a project directory or against a real server on PGlite (the one
 * whose HTTP answers `packages/server-postgres/test/surface-responses.test.ts`
 * records). A command that takes `--json` and is neither run here nor named in
 * `NOT_RECORDED` fails the test, so a new one cannot be forgotten.
 *
 *     pnpm write:surfaces:recorded     # record a change on purpose
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { col, defineTable } from "@corabase/types";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { holdSurface, textAt, type Observation } from "../../server-postgres/test/helpers/record-surface";
import { PASSWORD, SERVICE_KEY, surfaceStand, type SurfaceStand } from "../../server-postgres/test/helpers/surface-stand";
import { CLOUD_URL, fakeCloudClient } from "../test/helpers/cloud-client";
import { scaffoldProject, TYPES_SOURCE } from "../test/helpers/project";
import { entry } from "./cli";
import { CLOUD_GROUP_NAMES } from "./commands/cloud";
import * as cloudContext from "./commands/cloud/context";
import { upgradeCommand } from "./commands/upgrade";

vi.mock("./commands/cloud/context", async importOriginal => ({
    ...await importOriginal<typeof import("./commands/cloud/context")>(),
    requireClient: vi.fn(),
    requireProject: vi.fn(async () => "p1")
}));

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI_SURFACE = path.resolve(PACKAGE_ROOT, "../../contracts/surfaces/cli.txt");

/** Every command that takes `--json` and is not run below, with the reason. */
const NOT_RECORDED: Record<string, string> = {
    "cora migrate supabase": "reads a Supabase project's own Postgres, by connection string",
    "cora schema reconcile": "connects to Postgres by connection string, and PGlite has none",
    "cora storage move": "copies between two storage sources, and the test server has one",
    ...Object.fromEntries(["create", "get", "list", "revoke", "scopes", "update"].map(action =>
        [`cora api-keys ${action}`, "accepts --json and prints text (its --help says so)"]))
};

/** The `cora cloud` groups recorded below, through the control-plane double the CLI's own tests use. */
const CLOUD_RECORDED = ["deployments", "env", "orgs", "projects"];

/** Thrown in place of `process.exit`, so the command stops where it would have. */
class Exited extends Error {
    constructor(readonly code: number) { super(`process.exit(${code})`); }
}

let stand: SurfaceStand;
let origin: string;
let project: string;
const seen: Observation[] = [];
const recorded = new Set<string>();

beforeAll(async () => {
    stand = await surfaceStand();
    origin = await stand.listen();
    // The first account of a server is its administrator.
    await stand.app.request("/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "owner@example.com", password: PASSWORD, displayName: "Owner" })
    });
    project = scaffoldProject({
        // Under the package, so the project's modules resolve the workspace's packages.
        root: fs.mkdtempSync(path.join(PACKAGE_ROOT, ".tmp-surface-json-")),
        tables: [defineTable("notes", { columns: { id: col.uuid().primaryKey(), title: col.text() }, rls: "admin-only" })],
        specifier: TYPES_SOURCE,
        backendDependencies: { "@corabase/server": "^0.42.0" },
        files: {
            "authors.json": JSON.stringify([{ id: 50, name: "Cy" }]),
            "users.json": JSON.stringify([{ email: "imported@example.com" }]),
            "upload.txt": "hello"
        }
    });
}, 90_000);

afterAll(async () => {
    await stand?.close();
    if (project) fs.rmSync(project, { recursive: true, force: true });
});

/** Runs `run` as a process would, and answers what reached stdout. */
async function stdoutOf(label: string, argv: string[], run: (argv: string[]) => Promise<void>): Promise<string> {
    const out: string[] = [];
    const err: string[] = [];
    const [cwd, before] = [process.cwd(), process.argv];
    const spies = [
        vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { out.push(`${args.map(String).join(" ")}\n`); }),
        vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { err.push(args.map(String).join(" ")); }),
        vi.spyOn(console, "warn").mockImplementation(() => undefined),
        vi.spyOn(process.stdout, "write").mockImplementation(chunk => { out.push(String(chunk)); return true; }),
        vi.spyOn(process.stderr, "write").mockImplementation(chunk => { err.push(String(chunk)); return true; }),
        vi.spyOn(process, "exit").mockImplementation(code => { throw new Exited(Number(code ?? 0)); })
    ];
    let code = 0;
    try {
        process.chdir(project);
        process.argv = [process.execPath, "cora", ...argv];
        await run(process.argv);
        code = Number(process.exitCode ?? 0);
    } catch (error) {
        if (!(error instanceof Exited)) throw error;
        code = error.code;
    } finally {
        for (const spy of spies) spy.mockRestore();
        process.exitCode = 0;
        process.argv = before;
        process.chdir(cwd);
    }
    if (code !== 0) throw new Error(`${label} exited ${code}: ${out.join("")}${err.join("\n")}`);
    return out.join("");
}

interface Shape { opaque?: string[]; maps?: string[]; label?: string }

/** Records what `command` (its words, as cli.txt spells them) prints with `args`, and answers it. */
async function cora(command: string, args: string[] = [], { label, ...shape }: Shape = {}, run = entry): Promise<unknown> {
    const subject = `cora ${command}`;
    const text = await stdoutOf(subject, [...command.split(" "), ...args, "--json"], run);
    const body: unknown = JSON.parse(text);
    recorded.add(subject);
    seen.push({ section: command.split(" ")[0], subject: label ? `${subject} (${label})` : subject, body, ...shape });
    return body;
}

describe("--json output", () => {
    it("offline, in a project", async () => {
        await cora("status");
        await cora("resources");
        await cora("schema show");
        await cora("schema show", ["notes"], { label: "one table" });
        await cora("verify");
        await cora("migrate collections-to-tables", [], { label: "already migrated" });
        await cora("migrate sdk-calls", ["--force"]);
        // The registry answers and nothing is installed.
        await cora("upgrade", ["--no-install"], {}, argv => upgradeCommand(argv, {
            npmView: async () => "0.43.0",
            install: async () => undefined,
            runProjectCli: async () => undefined
        }));
        await cora("apps", ["list"], { maps: ["apps"] });
        await cora("apps", ["config", "backend"], { label: "config" });
    }, 60_000);

    it("against a server, with its service key", async () => {
        const live = ["--url", origin, "--token", SERVICE_KEY];
        const row = { opaque: [""] };
        const rows = { opaque: ["data[]"] };

        await cora("api", ["/api/data/books?limit=1", ...live], { label: "prints the response body", ...row });
        await cora("schema show", ["--remote", ...live], { label: "--remote", maps: ["[].auth.roles", "[].columns[].json.fields"] });
        await cora("functions list", live);
        await cora("functions invoke", ["greet", "-X", "POST", ...live], { label: "prints the response body", ...row });
        await cora("logs", live, { opaque: ["entries[].metadata"] });

        await cora("data query", ["books", "-n", "1", ...live], rows);
        await cora("data get", ["books", "1", ...live], { label: "prints the row", ...row });
        await cora("data count", ["books", ...live]);
        await cora("data aggregate", ["books", "--select", "count()", "--group-by", "genre", ...live], rows);
        await cora("data insert", ["books", "--data", "{\"id\":60,\"title\":\"New\"}", ...live], { label: "prints the row", ...row });
        await cora("data update", ["books", "60", "--data", "{\"pages\":3}", ...live], { label: "prints the row", ...row });
        await cora("data update", ["books", "--where", "id=eq.60", "--data", "{\"pages\":4}", "--yes", ...live], { label: "--where", ...rows });
        const history = await cora("data history", ["books", "60", ...live], { opaque: ["data[].values", "data[].previous_values"] });
        await cora("data revert", ["books", "60", textAt(history, "data.0.id"), "--yes", ...live], { opaque: ["data"] });
        await cora("data delete", ["books", "60", "--yes", ...live]);
        await cora("data delete", ["books", "--where", "id=eq.2", "--yes", ...live], { label: "--where" });
        await cora("data import", ["authors", "--file", "authors.json", ...live]);

        await cora("users create", ["made@example.com", "--role", "support", ...live]);
        await cora("users list", live);
        await cora("users get", ["made@example.com", ...live]);
        await cora("users roles", live);
        await stand.app.request("/api/auth/anonymous", { method: "POST" });
        await cora("users guests", live);
        await cora("users import", ["users.json", ...live]);
        await cora("users import", ["users.json", ...live], { label: "an account that exists" });
        await cora("users update", ["made@example.com", "--add-role", "admin", "--yes", ...live]);
        await cora("users reset-password", ["made@example.com", "--yes", ...live]);
        await cora("users mfa-reset", ["made@example.com", "--yes", ...live]);
        await cora("users delete", ["made@example.com", "--yes", ...live]);
        await cora("auth emails", live);

        const job = { opaque: ["log.result", "logs[].result"] };
        await cora("cron list", live);
        await cora("cron get", ["tidy", ...live]);
        await cora("cron run", ["tidy", "--yes", ...live], job);
        await cora("cron logs", ["tidy", ...live], job);
        for (const action of ["disable", "enable", "reset"]) await cora(`cron ${action}`, ["tidy", "--yes", ...live]);

        await cora("storage cp", ["upload.txt", ":notes/a.txt", ...live], { label: "up" });
        await cora("storage ls", live, { label: "folders" });
        await cora("storage ls", ["notes/", ...live], { label: "files" });
        await cora("storage stat", ["notes/a.txt", ...live]);
        await cora("storage url", ["notes/a.txt", ...live]);
        await cora("storage cp", [":notes/a.txt", "down.txt", ...live], { label: "down" });
        await cora("storage orphans", live);
        await cora("storage rm", ["notes/a.txt", "--yes", ...live]);
    }, 120_000);

    it("against a server, signed in", async () => {
        const at = ["--url", origin];
        await cora("auth login", ["--email", "owner@example.com", "--password", PASSWORD, ...at]);
        await cora("auth whoami", at);
        await cora("auth keys", ["create", "--name", "mine", "--scopes", "data:read", ...at], { label: "create" });
        await cora("auth keys", at);
        await cora("rls options", at);
        await cora("rls simulate", ["--role", "anon", ...at]);
        await cora("mcp url", at);
        await cora("mcp connect", ["--print", ...at]);
        await cora("auth logout", at);
    }, 60_000);

    it("data watch, one line for each change", async () => {
        const text = await stdoutOf("cora data watch", ["data", "watch", "authors", "--url", origin, "--token", SERVICE_KEY, "--json"], async argv => {
            const watching = entry(argv);
            const written = vi.mocked(process.stdout.write);
            await vi.waitFor(() => expect(written.mock.calls.length).toBeGreaterThan(0), { timeout: 10_000 });
            process.emit("SIGINT");
            await watching;
        });
        recorded.add("cora data watch");
        seen.push({ section: "data", subject: "cora data watch (each line)", body: JSON.parse(text.split("\n")[0]), opaque: ["data[]"] });
    }, 30_000);

    it("cora cloud, against the control-plane double", async () => {
        const at = "2026-01-01T00:00:00.000Z";
        const row = { id: "d1", status: "success", createdAt: at, finishedAt: at, imageRef: "registry/app:1", deployMessage: "a", gitCommitHash: "abc", gitCommitMessage: "m" };
        const collections: Record<string, Record<string, unknown>[]> = {
            projects: [{ id: "p1", name: "One", subdomain: "one", status: "active", provider: "hetzner", gitBranch: "main", organization: "o1" }],
            organizations: [{ id: "o1", name: "Org", slug: "org" }],
            deployments: [row]
        };
        const client = fakeCloudClient({
            invoke: () => ({ vars: [{ key: "A", value: "1", secret: false, valueSet: true, updatedAt: at }], success: true, var: { key: "A", secret: false, valueSet: true }, pendingRedeploy: true }),
            collection: slug => ({ find: () => ({ data: collections[slug] ?? [] }), findById: () => collections[slug]?.[0] })
        });
        vi.mocked(cloudContext.requireClient).mockResolvedValue({ client, url: CLOUD_URL });
        await cora("cloud projects", ["list"], { label: "list" });
        await cora("cloud orgs", ["list"], { label: "list" });
        await cora("cloud deployments", ["list", "--project", "one"], { label: "list" });
        await cora("cloud env", ["list", "--project", "one"], { label: "list" });
        await cora("cloud env", ["set", "A=1", "--project", "one"], { label: "set" });
    }, 30_000);

    it("are what contracts/surfaces/cli-json.txt records, and no command is missing", () => {
        const takesJson = [...fs.readFileSync(CLI_SURFACE, "utf8").matchAll(/^(cora .+?) --json Boolean$/gm)]
            .map(match => match[1])
            .filter(command => command !== "cora cloud <any>");
        expect(takesJson.length).toBeGreaterThan(50);
        const cloud = CLOUD_GROUP_NAMES.filter(group => !CLOUD_RECORDED.includes(group));
        expect(takesJson.filter(command => !recorded.has(command) && !(command in NOT_RECORDED)), "commands neither run here nor listed in NOT_RECORDED").toEqual([]);
        expect(Object.keys(NOT_RECORDED).filter(command => recorded.has(command) || !takesJson.includes(command)), "stale entries of NOT_RECORDED").toEqual([]);

        holdSurface("cli-json", [
            ...seen,
            ...Object.entries(NOT_RECORDED).sort().map(([command, reason]) => ({ section: "notes", subject: `${command} — not recorded: ${reason}` })),
            { section: "notes", subject: `cora cloud ${cloud.join(" | ")} — not recorded: the control plane answers them, and the test stands in for it only in the groups recorded below` }
        ]);
    });
});
