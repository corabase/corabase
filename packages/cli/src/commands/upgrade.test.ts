/**
 * `cora upgrade`, end to end, with the registry and the installer stood in.
 *
 * The control plane runs this command when it rebuilds a project on a newer
 * release and reads its `--json`, so the document's shape is a contract, and
 * stdout must hold that document and nothing else — the installer's own output
 * included.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import net from "net";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { askNpm, cloudLinked, nextStepsLine, npmFailure, npmViewVersion, upgradeCommand, type UpgradeIo } from "./upgrade";

class Exited extends Error {
    constructor(readonly code: number) {
        super(`process.exit(${code})`);
    }
}

let root: string;
let cwd: string;
let argv: string[];
let stdout: string[];
let stderr: string[];

beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "corabase-upgrade-cmd-")));
    cwd = process.cwd();
    argv = process.argv;
    stdout = [];
    stderr = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
        stdout.push(args.map(String).join(" "));
    });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        stderr.push(args.map(String).join(" "));
    });
    vi.spyOn(process, "exit").mockImplementation((code) => {
        throw new Exited(Number(code ?? 0));
    });
});

afterEach(() => {
    process.chdir(cwd);
    process.argv = argv;
    vi.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
});

function write(relative: string, content: string): void {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

function read(relative: string): string {
    return fs.readFileSync(path.join(root, relative), "utf8");
}

/** A small managed project, pinned to 0.19.1, with a pnpm lockfile. */
function project(): void {
    write(".git/HEAD", "ref: refs/heads/main\n");
    write("corabase.json", JSON.stringify({ corabase: "^1", apps: { backend: { type: "backend", runtime: "managed" } } }, null, 4));
    write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    write("package.json", JSON.stringify({ devDependencies: { "@corabase/cli": "0.19.1" } }, null, 2) + "\n");
    write("backend/package.json", JSON.stringify({
        dependencies: { "@corabase/server": "^0.19.1", "@corabase/types": "workspace:*" }
    }, null, 2) + "\n");
    write("pnpm-workspace.yaml", "packages:\n  - backend\noverrides:\n  \"@corabase/client\": \"link:../client\"\n");
    process.chdir(root);
}

type FakeIo = UpgradeIo & {
    npmView: ReturnType<typeof vi.fn>;
    install: ReturnType<typeof vi.fn>;
    runProjectCli: ReturnType<typeof vi.fn>;
};

/** node_modules as an install of `version` leaves it, for every package `project()` pins. */
function installedPackages(version: string): void {
    write("node_modules/@corabase/cli/package.json", JSON.stringify({ name: "@corabase/cli", version, bin: { rebase: "bin/cora.js" } }));
    write("node_modules/@corabase/cli/bin/cora.js", "");
    write("node_modules/@corabase/server/package.json", JSON.stringify({ name: "@corabase/server", version }));
}

function io(overrides: Partial<UpgradeIo> = {}): FakeIo {
    return {
        npmView: vi.fn(async () => "0.21.0"),
        install: vi.fn(async () => undefined),
        runProjectCli: vi.fn(async () => undefined),
        ...overrides
    } as FakeIo;
}

/** Run the command with `line` as the whole of `process.argv`, the way `cli.ts` does. */
async function run(line: string[], fake: UpgradeIo): Promise<number> {
    const full = ["node", "cora", "upgrade", ...line];
    process.argv = full;
    try {
        await upgradeCommand(full, fake);
        return 0;
    } catch (err) {
        if (err instanceof Exited) return err.code;
        throw err;
    }
}

describe("cora upgrade --json", () => {
    it("prints one document with every change, relative to the project root", async () => {
        project();
        const fake = io();

        expect(await run(["--to", "0.21.0", "--no-install", "--json"], fake)).toBe(0);

        const doc = JSON.parse(stdout.join("\n"));
        expect(Object.keys(doc)).toEqual(["target", "changed", "skipped", "overrides", "unreadable", "installed", "dryRun", "wouldRefuse", "skills", "projectFiles", "removedNames", "nameLeftovers", "rowNames", "slots", "slotLeftovers", "runtimeImage", "legacyCommands", "runtimeVersionPins"]);
        expect(doc).toMatchObject({ target: "0.21.0", installed: false, dryRun: false, wouldRefuse: null });
        expect(doc.changed).toEqual([
            { file: "backend/package.json", name: "@corabase/server", field: "dependencies", from: "^0.19.1", to: "^0.21.0" },
            { file: "package.json", name: "@corabase/cli", field: "devDependencies", from: "0.19.1", to: "0.21.0" }
        ]);
        expect(doc.skipped).toEqual([{
            file: "backend/package.json",
            name: "@corabase/types",
            field: "dependencies",
            spec: "workspace:*",
            reason: expect.any(String)
        }]);
        expect(doc.overrides).toEqual([
            { file: "pnpm-workspace.yaml", name: "@corabase/client", spec: "link:../client", action: "kept-local" }
        ]);

        // Written, and not installed, and nobody asked the registry about an
        // exact version.
        expect(read("backend/package.json")).toContain("\"@corabase/server\": \"^0.21.0\"");
        expect(fake.install).not.toHaveBeenCalled();
        expect(fake.npmView).not.toHaveBeenCalled();
    });

    it("leaves a gitignored copy of the project out of the document and on disk", async () => {
        project();
        // A real repository in place of the bare `.git/HEAD`, ignoring a stale
        // copy of the build context that pins the same packages.
        fs.rmSync(path.join(root, ".git"), { recursive: true, force: true });
        execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q"], { cwd: root, stdio: "ignore" });
        write(".gitignore", "scratch/\n");
        const copy = ["package.json", "backend/package.json", "pnpm-workspace.yaml"].map(file => {
            const target = `scratch/build-ctx/shop/${file}`;
            write(target, read(file));
            return [target, read(file)] as const;
        });
        const fake = io();

        expect(await run(["--to", "0.21.0", "--no-install", "--json"], fake)).toBe(0);

        const doc = JSON.parse(stdout.join("\n"));
        expect(doc.changed.map((pin: { file: string }) => pin.file)).toEqual(["backend/package.json", "package.json"]);
        expect(doc.skipped.map((skip: { file: string }) => skip.file)).toEqual(["backend/package.json"]);
        expect(doc.overrides.map((override: { file: string }) => override.file)).toEqual(["pnpm-workspace.yaml"]);
        expect(doc.unreadable).toEqual([]);
        for (const [file, content] of copy) expect(read(file)).toBe(content);
    });

    it("writes nothing on a dry run, and says so", async () => {
        project();
        const before = read("package.json");
        const fake = io();

        expect(await run(["--to", "0.21.0", "--dry-run", "--json", "--drop-local-overrides"], fake)).toBe(0);

        const doc = JSON.parse(stdout.join("\n"));
        expect(doc.dryRun).toBe(true);
        expect(doc.changed).toHaveLength(2);
        expect(doc.overrides[0].action).toBe("removed-local");
        expect(read("package.json")).toBe(before);
        expect(read("pnpm-workspace.yaml")).toContain("link:../client");
        expect(fake.install).not.toHaveBeenCalled();
    });

    it("installs with the lockfile's package manager, keeping stdout for the document", async () => {
        project();
        const fake = io();

        expect(await run(["--to", "0.21.0", "--json"], fake)).toBe(0);

        expect(fake.install).toHaveBeenCalledWith(["pnpm", ["install"]], root, true);
        expect(JSON.parse(stdout.join("\n")).installed).toBe(true);
    });

    it("resolves a tag through the registry, from the project", async () => {
        project();
        const fake = io({ npmView: vi.fn(async () => "0.21.1-canary.g8c5a265\n") });

        expect(await run(["--to", "canary", "--no-install", "--json"], fake)).toBe(0);

        expect(fake.npmView).toHaveBeenCalledWith("@corabase/cli@canary", root);
        expect(JSON.parse(stdout.join("\n")).target).toBe("0.21.1-canary.g8c5a265");
        expect(read("package.json")).toContain("0.21.1-canary.g8c5a265");
    });

    it("defaults to latest", async () => {
        project();
        const fake = io();
        await run(["--no-install", "--json"], fake);
        expect(fake.npmView).toHaveBeenCalledWith("@corabase/cli@latest", root);
    });

    it("refuses with the envelope when the tag does not resolve, and writes nothing", async () => {
        project();
        const before = read("package.json");
        const fake = io({ npmView: vi.fn(async () => { throw new Error("npm error 404 Not Found"); }) });

        expect(await run(["--to", "nosuchtag", "--json"], fake)).toBe(1);

        const doc = JSON.parse(stdout.join("\n"));
        expect(doc.error.code).toBe("target_unresolved");
        expect(read("package.json")).toBe(before);
    });

    it("refuses a release before 0.39 for a project on @rebasepro/*, which @corabase/* was never published at", async () => {
        write(".git/HEAD", "ref: refs/heads/main\n");
        write("corabase.json", JSON.stringify({ corabase: "^1", apps: { backend: { type: "backend", runtime: "managed" } } }));
        write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
        write("backend/package.json", JSON.stringify({ dependencies: { "@rebasepro/server": "^0.30.1" } }, null, 2) + "\n");
        write("backend/schema/posts.ts", "import { defineTable } from \"@rebasepro/server/schema\";\n");
        process.chdir(root);
        const before = read("backend/package.json");
        const fake = io();

        expect(await run(["--to", "0.38.1", "--json"], fake)).toBe(1);

        const doc = JSON.parse(stdout.join("\n"));
        expect(doc.error.code).toBe("target_before_rename");
        expect(doc.error.message).toContain("0.39.0");
        expect(read("backend/package.json")).toBe(before);
        expect(read("backend/schema/posts.ts")).toContain("@rebasepro/server/schema");
        expect(fake.install).not.toHaveBeenCalled();

        stdout.length = 0;
        expect(await run(["--to", "0.39.0", "--no-install", "--json"], fake)).toBe(0);
        expect(read("backend/package.json")).toContain("\"@corabase/server\": \"^0.39.0\"");
    });

    it("lists, and leaves as written, every command line that still fetches @rebasepro/cli", async () => {
        // After the pins move, these still download the 0.38 CLI, which looks
        // for @rebasepro/server-* in a project that now pins @corabase/* — in
        // CI, after a local upgrade that reported success.
        write(".git/HEAD", "ref: refs/heads/main\n");
        write("corabase.json", JSON.stringify({ corabase: "^1", apps: { backend: { type: "backend", runtime: "managed" } } }));
        write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
        const manifest = JSON.stringify({
            scripts: { deploy: "npx @rebasepro/cli cloud deploy", build: "rebase build" },
            devDependencies: { "@rebasepro/cli": "0.38.1" }
        }, null, 2) + "\n";
        write("package.json", manifest);
        const workflow = "jobs:\n  deploy:\n    steps:\n      - run: npx @rebasepro/cli@latest cloud deploy\n";
        write(".github/workflows/deploy.yml", workflow);
        const dockerfile = "FROM node:22\nRUN npm install -g @rebasepro/cli\n";
        write("Dockerfile", dockerfile);
        process.chdir(root);

        expect(await run(["--to", "0.39.0", "--no-install", "--json"], io())).toBe(0);

        const doc = JSON.parse(stdout.join("\n"));
        expect(doc.legacyCommands).toEqual([
            { file: ".github/workflows/deploy.yml", line: 4, text: "- run: npx @rebasepro/cli@latest cloud deploy" },
            { file: "Dockerfile", line: 2, text: "RUN npm install -g @rebasepro/cli" },
            { file: "package.json", line: 3, text: "\"deploy\": \"npx @rebasepro/cli cloud deploy\"" }
        ]);
        expect(read(".github/workflows/deploy.yml")).toBe(workflow);
        expect(read("Dockerfile")).toBe(dockerfile);
        expect(JSON.parse(read("package.json")).scripts.deploy).toBe("npx @rebasepro/cli cloud deploy");
        // The dependency itself is the pin pass's, and moved.
        expect(JSON.parse(read("package.json")).devDependencies).toEqual({ "@corabase/cli": "0.39.0" });

        // A person is told what to change, file by file.
        stdout.length = 0;
        expect(await run(["--to", "0.39.0", "--no-install", "--dry-run"], io())).toBe(0);
        const text = stdout.join("\n");
        expect(text).toContain("@rebasepro/cli");
        expect(text).toContain("@corabase/cli");
        expect(text).toContain(".github/workflows/deploy.yml:4");
        expect(text).toContain("Dockerfile:2");
        expect(text).toContain("package.json:3");
    });

    it("names the runtime image pin a pre-rename compose file reads, its value, and how to move it", async () => {
        // Compose interpolation has no alias: a reader who follows the docs
        // ("change CORABASE_VERSION") changes a variable this file never reads.
        write(".git/HEAD", "ref: refs/heads/main\n");
        write("corabase.json", JSON.stringify({ corabase: "^1", apps: { backend: { type: "backend", runtime: "managed" } } }));
        write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
        write("backend/package.json", JSON.stringify({ dependencies: { "@rebasepro/server": "^0.38.1" } }, null, 2) + "\n");
        const compose = "services:\n  api:\n    image: rebasepro/server:${REBASE_VERSION:-latest}\n";
        write("docker-compose.yml", compose);
        write(".env", "JWT_SECRET=x\nREBASE_VERSION=0.38.1\n");
        process.chdir(root);

        expect(await run(["--to", "0.39.0", "--no-install", "--json"], io())).toBe(0);

        const doc = JSON.parse(stdout.join("\n"));
        expect(doc.runtimeVersionPins).toEqual([{ file: "docker-compose.yml", line: 3, variable: "REBASE_VERSION", value: "0.38.1" }]);
        // The pin itself is the project's: only the image's repository moved.
        expect(read("docker-compose.yml")).toBe(compose.replace("rebasepro/server", "corabase/server"));
        expect(read(".env")).toContain("REBASE_VERSION=0.38.1");

        stdout.length = 0;
        expect(await run(["--to", "0.39.0", "--no-install", "--dry-run"], io())).toBe(0);
        const text = stdout.join("\n");
        expect(text).toContain("docker-compose.yml:3");
        expect(text).toContain("REBASE_VERSION");
        expect(text).toContain("0.38.1");
        expect(text).toContain("CORABASE_VERSION");
    });

    it("names the runtime image a scaffold pins in .env, when it stays older than the packages", async () => {
        write(".git/HEAD", "ref: refs/heads/main\n");
        write("corabase.json", JSON.stringify({ corabase: "^1", apps: { backend: { type: "backend", runtime: "managed" } } }));
        write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
        write("backend/package.json", JSON.stringify({ dependencies: { "@corabase/server": "^0.42.0" } }, null, 2) + "\n");
        write("docker-compose.yml", "# change CORABASE_VERSION and restart\nservices:\n  api:\n    image: corabase/server:${CORABASE_VERSION:-latest}\n");
        write(".env", "CORABASE_VERSION=0.42.0\n");
        process.chdir(root);

        expect(await run(["--to", "0.43.0", "--no-install", "--dry-run"], io())).toBe(0);
        const text = stdout.join("\n");
        expect(text).toContain("docker-compose.yml:4 tags the runtime image with ${CORABASE_VERSION}, which .env pins to 0.42.0.");
        expect(text).toContain("set CORABASE_VERSION=0.43.0 in .env");
        expect(text).not.toContain("REBASE_VERSION; compose");

        // Already there, or no release to compare: nothing to say.
        for (const value of ["0.43.0", "0.43.1", "latest", "my-build"]) {
            write(".env", `CORABASE_VERSION=${value}\n`);
            stdout.length = 0;
            expect(await run(["--to", "0.43.0", "--no-install", "--dry-run"], io())).toBe(0);
            expect(stdout.join("\n"), value).not.toContain("tags the runtime image");
        }
    });

    it("keeps the edits and exits non-zero when the install fails", async () => {
        project();
        const fake = io({ install: vi.fn(async () => { throw new Error("ERR_PNPM_NO_MATCHING_VERSION"); }) });

        expect(await run(["--to", "0.21.0", "--json"], fake)).toBe(1);

        const doc = JSON.parse(stdout.join("\n"));
        expect(doc.error.code).toBe("install_failed");
        expect(doc.error.hint).toContain("edits were kept");
        expect(read("package.json")).toContain("0.21.0");
    });

    it("names the command that undoes it when the install fails", async () => {
        // A typo in `--to` (0.99.0 for 0.29.0) rewrites every pin and then
        // fails to install. The remedy used to be "revert the edits with git",
        // in a project `cora init --yes` never made a repository — while
        // the real undo, moving the pins back, is a command this one knows.
        project();
        const fake = io({ install: vi.fn(async () => { throw new Error("ERR_PNPM_NO_MATCHING_VERSION"); }) });

        expect(await run(["--to", "0.99.0", "--json"], fake)).toBe(1);

        const doc = JSON.parse(stdout.join("\n"));
        expect(doc.error.hint).toContain("cora upgrade --to 0.19.1");
    });

    it("does not install when nothing changed and node_modules already holds the release", async () => {
        project();
        const fake = io();
        await run(["--to", "0.21.0", "--no-install", "--json"], fake);
        installedPackages("0.21.0");
        stdout = [];

        expect(await run(["--to", "0.21.0", "--json"], fake)).toBe(0);

        expect(JSON.parse(stdout.join("\n"))).toMatchObject({ changed: [], installed: false });
        expect(fake.install).not.toHaveBeenCalled();
    });

    /**
     * The registry was unreachable: the pins were already moved when the
     * install failed. Run again, the command found nothing to move, said
     * "already on 0.21.0", and stopped — node_modules still on the release
     * before, the skills never refreshed.
     */
    it("finishes an upgrade whose install failed: installs on the re-run, then refreshes the skills", async () => {
        project();
        installedPackages("0.19.1");
        write(".claude/skills/.rebase-skills.json", JSON.stringify({ version: 1, files: {} }) + "\n");
        const offline = io({ install: vi.fn(async () => { throw new Error("ERR_PNPM_META_FETCH_FAIL"); }) });
        expect(await run(["--to", "0.21.0", "--json"], offline)).toBe(1);
        expect(read("package.json")).toContain("0.21.0");
        expect(offline.runProjectCli).not.toHaveBeenCalled();

        stdout = [];
        const online = io({ install: vi.fn(async () => { installedPackages("0.21.0"); }) });
        expect(await run(["--to", "0.21.0", "--json"], online)).toBe(0);

        expect(online.install).toHaveBeenCalledWith(["pnpm", ["install"]], root, true);
        expect(online.install.mock.invocationCallOrder[0]).toBeLessThan(online.runProjectCli.mock.invocationCallOrder[0]);
        expect(online.runProjectCli.mock.calls[0][0]).toBe(path.join(root, "node_modules/@corabase/cli/bin/cora.js"));
        expect(JSON.parse(stdout.join("\n"))).toMatchObject({
            changed: [],
            installed: true,
            skills: { agents: ["claude"], refreshed: true }
        });
    });

    it("says the install is still owed, rather than \"already on\", when the re-run is --no-install", async () => {
        project();
        installedPackages("0.19.1");
        await run(["--to", "0.21.0", "--no-install"], io());
        stdout = [];
        const fake = io();

        expect(await run(["--to", "0.21.0", "--no-install"], fake)).toBe(0);

        const text = stdout.join("\n");
        expect(fake.install).not.toHaveBeenCalled();
        expect(text).not.toContain("This project is already on 0.21.0");
        expect(text).toContain("pnpm install");
    });
});

describe("cora upgrade, for a person", () => {
    it("groups the changes by file and names the next step", async () => {
        project();
        write(".corabase/cloud.json", JSON.stringify({ projectId: "p1" }));
        const fake = io();

        expect(await run(["--to", "0.21.0"], fake)).toBe(0);

        // eslint-disable-next-line no-control-regex
        const text = stdout.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
        expect(text).toContain("backend/package.json");
        expect(text).toMatch(/@corabase\/server\s+\^0\.19\.1 → \^0\.21\.0/);
        expect(text).toContain("local override — wins over every pin, the upgrade will not reach these packages");
        expect(text).toContain("--drop-local-overrides");
        expect(text).toContain("cora build");
        expect(fake.install).toHaveBeenCalledWith(["pnpm", ["install"]], root, false);
    });

    it("names the collections codemod as the next step for a project still on config/collections", async () => {
        project();
        write(".corabase/cloud.json", JSON.stringify({ projectId: "p1" }));
        write("config/collections/index.ts", "export const collections = [];\n");

        expect(await run(["--to", "0.32.0"], io())).toBe(0);

        // eslint-disable-next-line no-control-regex
        const text = stdout.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
        expect(text).toContain("Run `cora migrate collections-to-tables`, then type-check the project, then run `cora build`, then `cora cloud deploy`.");
        expect(text).toContain("tables are still in config/collections");
        expect(text).not.toContain("Run `cora build`, then");
    });

    it("says nothing about config/collections on a project that has backend/schema, or for a target before 0.31", async () => {
        project();
        write("config/collections/index.ts", "export const collections = [];\n");
        write("backend/schema/index.ts", "export {};\n");
        expect(await run(["--to", "0.32.0"], io())).toBe(0);
        expect(stdout.join("\n")).not.toContain("collections-to-tables");

        fs.rmSync(path.join(root, "backend", "schema"), { recursive: true });
        stdout.length = 0;
        expect(await run(["--to", "0.30.0", "--allow-downgrade"], io())).toBe(0);
        expect(stdout.join("\n")).not.toContain("collections-to-tables");
    });

    it("says the project is already there when it is", async () => {
        project();
        await run(["--to", "0.21.0", "--no-install"], io());
        installedPackages("0.21.0");
        stdout = [];

        await run(["--to", "0.21.0", "--no-install"], io());

        expect(stdout.join("\n")).toContain("already on 0.21.0");
    });

    it("does not say a project that moved nothing is already on the target", async () => {
        // Every pin left alone is not "already there": the pins below still
        // say `latest`, and the project is on whatever that resolved to.
        write(".git/HEAD", "ref: refs/heads/main\n");
        write("corabase.json", JSON.stringify({ corabase: "^1", apps: { backend: { type: "backend", runtime: "managed" } } }));
        write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
        write("backend/package.json", JSON.stringify({ dependencies: { "@corabase/server": "latest", "@corabase/client": "latest" } }));
        process.chdir(root);

        for (const line of [["--to", "0.22.0", "--no-install"], ["--to", "0.22.0", "--dry-run"]]) {
            stdout = [];
            expect(await run(line, io())).toBe(0);

            const text = stdout.join("\n");
            expect(text).not.toContain("already on");
            expect(text).toMatch(/Nothing (moved|to move) to 0\.22\.0: 2 entries (were|are) left alone/);
        }
    });

    it("rejects an unknown flag before touching anything", async () => {
        project();
        const before = read("package.json");
        await expect(upgradeCommand(["node", "cora", "upgrade", "--frobnicate"], io())).rejects.toThrow(/has no option --frobnicate/);
        expect(read("package.json")).toBe(before);
    });

    it("answers --help without needing a project", async () => {
        process.chdir(root);
        const fake = io();
        await upgradeCommand(["node", "cora", "upgrade", "--help"], fake);
        const text = stdout.join("\n");
        for (const flag of ["--to", "--allow-downgrade", "--drop-local-overrides", "--no-install", "--dry-run", "--json"]) {
            expect(text).toContain(flag);
        }
        // What is renamed is named by its old name, not as "X to X".
        const prose = text.replace(/\s+/g, " ");
        expect(prose).toContain(".rebase/ is moved to .corabase/");
        expect(prose).toContain("rebase.resources.json to corabase.resources.json");
        expect(prose).toContain(".rebase-dev-url, .rebase-dev-port, .rebase-dev-secrets.json and .rebaseignore to their .corabase spellings");
        expect(prose).toContain(".rebase/ is left alone while");
        expect(prose).not.toMatch(/\.corabase\/ is moved to \.corabase\//);
        expect(fake.npmView).not.toHaveBeenCalled();
    });
});

/** A project scaffolded by a canary CLI: every pin on one canary build. */
function canaryProject(version = "0.24.1-canary.gcb918fc"): void {
    write(".git/HEAD", "ref: refs/heads/main\n");
    write("corabase.json", JSON.stringify({ corabase: "^1", apps: { backend: { type: "backend", runtime: "managed" } } }, null, 4));
    write("pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
    write("package.json", JSON.stringify({ devDependencies: { "@corabase/cli": version } }, null, 2) + "\n");
    write("backend/package.json", JSON.stringify({ dependencies: { "@corabase/server": version } }, null, 2) + "\n");
    process.chdir(root);
}

/** A registry whose dist-tags are `tags`; any other tag is a 404. */
function registry(tags: Record<string, string>): Mock<UpgradeIo["npmView"]> {
    return vi.fn<UpgradeIo["npmView"]>(async (spec: string) => {
        const tag = spec.slice(spec.lastIndexOf("@") + 1);
        if (!(tag in tags)) throw new Error(`npm error 404 No match found for version ${tag}`);
        return `${tags[tag]}\n`;
    });
}

/**
 * `cora upgrade` with no flags, on a project a canary CLI scaffolded, moved
 * all sixteen pins to `latest` — 0.24.0, older than the 0.24.1 canary the
 * project was on — labelled the lines `(older)`, and installed. A command
 * called upgrade went backwards without stopping.
 */
/**
 * The closing line named `cora cloud deploy` on every project, self-hosted
 * ones included: a custom runtime with its own Dockerfile and deploy script
 * was told to deploy to a platform it has never been linked to.
 */
describe("the next step cora upgrade names", () => {
    it("is `cora build` then `cora cloud deploy` on a project linked to Corabase Cloud, by either link file", async () => {
        for (const link of [".corabase/cloud.json", ".rebase/cloud.json"]) {
            project();
            write(link, JSON.stringify({ projectId: "p1", url: "https://app.corabase.dev" }));
            stdout = [];
            expect(await run(["--to", "0.21.0"], io())).toBe(0);
            expect(stdout.join("\n")).toContain("Type-check the project, then run `cora build`, then `cora cloud deploy`.");
            // The upgrade moves a legacy `.rebase/` to `.corabase/`.
            fs.rmSync(path.join(root, ".corabase", "cloud.json"), { force: true });
            fs.rmSync(path.join(root, link), { force: true });
        }
    });

    it("is the project's own build and deploy on a project with no Cloud link", async () => {
        project();
        stdout = [];
        expect(await run(["--to", "0.21.0"], io())).toBe(0);

        const text = stdout.join("\n");
        expect(text).toContain("Type-check the project, then build and deploy it the way this project does.");
        expect(text).not.toContain("cora cloud deploy");
    });

    it("says the same in the collections notice, and in the line after a finished install", async () => {
        project();
        write("config/collections/index.ts", "export const collections = [];\n");
        stdout = [];
        expect(await run(["--to", "0.32.0"], io())).toBe(0);
        const text = stdout.join("\n");
        expect(text).toContain("commit, then build and deploy it the way this project does.");
        expect(text).toContain("Run `cora migrate collections-to-tables`, then type-check the project, then build and deploy it the way this project does.");
        expect(text).not.toContain("cora cloud deploy");
    });

    it("spells every combination as one sentence", () => {
        const typeCheck = "`backend` and `frontend`";
        expect(nextStepsLine({ cloud: true, typeCheck, migrateFirst: false }))
            .toBe("Type-check `backend` and `frontend`, then run `cora build`, then `cora cloud deploy`.");
        expect(nextStepsLine({ cloud: true, typeCheck, migrateFirst: true }))
            .toBe("Run `cora migrate collections-to-tables`, then type-check `backend` and `frontend`, then run `cora build`, then `cora cloud deploy`.");
        expect(nextStepsLine({ cloud: true, typeCheck, migrateFirst: false, install: "pnpm install" }))
            .toBe("Install with `pnpm install`, then type-check `backend` and `frontend`, then run `cora build`, then `cora cloud deploy`.");
        expect(nextStepsLine({ cloud: false, typeCheck, migrateFirst: false }))
            .toBe("Type-check `backend` and `frontend`, then build and deploy it the way this project does.");
        expect(nextStepsLine({ cloud: false, typeCheck, migrateFirst: true, install: "npm install" }))
            .toBe("Install with `npm install`, then run `cora migrate collections-to-tables`, then type-check `backend` and `frontend`, then build and deploy it the way this project does.");
    });

    it("takes only a link file that holds a JSON object as a link", () => {
        write(".corabase/cloud.json", "not json");
        expect(cloudLinked(root)).toBe(false);
        write(".corabase/cloud.json", JSON.stringify({ projectId: "p1" }));
        expect(cloudLinked(root)).toBe(true);
    });
});

describe("cora upgrade on a prerelease", () => {
    it("stays on the project's channel by default", async () => {
        canaryProject();
        const fake = io({ npmView: registry({ latest: "0.24.0", canary: "0.24.1-canary.g8c5a265" }) });

        expect(await run(["--no-install", "--json"], fake)).toBe(0);

        // Two canary builds of one version are ordered by when they were
        // published, which their git hashes do not say — the tag does.
        const doc = JSON.parse(stdout.join("\n"));
        expect(doc.target).toBe("0.24.1-canary.g8c5a265");
        expect(read("package.json")).toContain("0.24.1-canary.g8c5a265");
    });

    it("takes the stable release when it is ahead of the channel", async () => {
        canaryProject();
        const fake = io({ npmView: registry({ latest: "0.25.0", canary: "0.24.1-canary.g8c5a265" }) });

        expect(await run(["--no-install", "--json"], fake)).toBe(0);

        expect(JSON.parse(stdout.join("\n")).target).toBe("0.25.0");
    });

    it("refuses to move it back to latest, says how to stay or move, and writes nothing", async () => {
        canaryProject();
        const before = read("package.json");
        const fake = io({ npmView: registry({ latest: "0.24.0", canary: "0.24.1-canary.g8c5a265" }) });

        expect(await run(["--to", "latest", "--json"], fake)).toBe(1);

        const doc = JSON.parse(stdout.join("\n"));
        expect(doc.error.code).toBe("downgrade_refused");
        expect(doc.error.message).toContain("0.24.0");
        expect(doc.error.message).toContain("0.24.1-canary.gcb918fc");
        expect(doc.error.hint).toContain("cora upgrade --to canary");
        expect(doc.error.hint).toContain("--allow-downgrade");
        expect(read("package.json")).toBe(before);
        expect(fake.install).not.toHaveBeenCalled();
    });

    /**
     * A dry run is how an agent or a CI step asks "would this work?", and the
     * document answered `dryRun: true` with exit 0 and the changes — while the
     * real run, the moment it was tried, refused with `downgrade_refused`. Only
     * the human output said so.
     */
    it("says in a --dry-run --json document that the real run would refuse, and why", async () => {
        canaryProject();
        const before = read("package.json");
        const fake = io({ npmView: registry({ latest: "0.24.0", canary: "0.24.1-canary.g8c5a265" }) });

        expect(await run(["--to", "latest", "--dry-run", "--json"], fake)).toBe(0);

        const doc = JSON.parse(stdout.join("\n"));
        expect(doc.dryRun).toBe(true);
        expect(doc.wouldRefuse).toMatchObject({ code: "downgrade_refused" });
        expect(doc.wouldRefuse.message).toContain("0.24.0");
        expect(doc.wouldRefuse.message).not.toContain("Nothing was changed");
        expect(doc.wouldRefuse.hint).toContain("--allow-downgrade");
        expect(read("package.json")).toBe(before);

        // And the real run refuses with the same code and hint.
        stdout.length = 0;
        expect(await run(["--to", "latest", "--json"], fake)).toBe(1);
        const refused = JSON.parse(stdout.join("\n")).error;
        expect(refused.code).toBe(doc.wouldRefuse.code);
        expect(refused.hint).toBe(doc.wouldRefuse.hint);
    });

    /**
     * The human dry run said "A real run refuses it without --allow-downgrade."
     * and then ended "Dry run — nothing was written. Run it without --dry-run to
     * apply." — the line a reader acts on was the one that was not true.
     */
    it("ends a dry run the real run would refuse with what to type instead", async () => {
        canaryProject();
        const fake = io({ npmView: registry({ latest: "0.24.0", canary: "0.24.1-canary.g8c5a265" }) });

        expect(await run(["--to", "latest", "--dry-run"], fake)).toBe(0);

        // eslint-disable-next-line no-control-regex
        const lines = stdout.join("\n").replace(/\x1b\[[0-9;]*m/g, "").trim().split("\n");
        const last = lines[lines.length - 1].trim();
        expect(last).not.toContain("Run it without --dry-run to apply");
        expect(last).toContain("Dry run — nothing was written");
        expect(last).toContain("cora upgrade --to canary");
        expect(last).toContain("--allow-downgrade");
    });

    it("still tells a dry run the real run would carry out to run it without --dry-run", async () => {
        canaryProject();
        const fake = io({ npmView: registry({ latest: "0.24.0", canary: "0.24.1-canary.g8c5a265" }) });

        expect(await run(["--to", "latest", "--allow-downgrade", "--dry-run"], fake)).toBe(0);

        expect(stdout.join("\n")).toContain("Run it without --dry-run to apply.");
    });

    it("leaves wouldRefuse null on a dry run the real run would carry out", async () => {
        canaryProject();
        const fake = io({ npmView: registry({ latest: "0.24.0", canary: "0.24.1-canary.g8c5a265" }) });

        expect(await run(["--to", "latest", "--allow-downgrade", "--dry-run", "--json"], fake)).toBe(0);
        expect(JSON.parse(stdout.join("\n")).wouldRefuse).toBeNull();
    });

    it("refuses by default too, when the channel cannot be resolved", async () => {
        canaryProject();
        const before = read("package.json");
        const fake = io({ npmView: registry({ latest: "0.24.0" }) });

        expect(await run(["--json"], fake)).toBe(1);

        expect(JSON.parse(stdout.join("\n")).error.code).toBe("downgrade_refused");
        expect(read("package.json")).toBe(before);
    });

    it("moves it back with --allow-downgrade, and says it is older", async () => {
        canaryProject();
        const fake = io({ npmView: registry({ latest: "0.24.0", canary: "0.24.1-canary.g8c5a265" }) });

        expect(await run(["--to", "latest", "--allow-downgrade", "--no-install"], fake)).toBe(0);

        // eslint-disable-next-line no-control-regex
        const text = stdout.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
        expect(text).toContain("(older)");
        expect(text).toMatch(/older release/);
        expect(read("package.json")).toContain("\"0.24.0\"");
    });

    it("takes an exact older version as asked, and names it as a downgrade", async () => {
        canaryProject();
        const fake = io();

        expect(await run(["--to", "0.24.0", "--no-install"], fake)).toBe(0);

        // eslint-disable-next-line no-control-regex
        const text = stdout.join("\n").replace(/\x1b\[[0-9;]*m/g, "");
        expect(text).toMatch(/older release/);
        expect(read("package.json")).toContain("\"0.24.0\"");
        expect(fake.npmView).not.toHaveBeenCalled();
    });
});

/**
 * The managed database outlives every command, and its proxy runs inside it:
 * after an upgrade the daemon the older CLI started kept serving with the old
 * proxy, and nothing said so.
 */
describe("cora upgrade with the development database running", () => {
    const servers: net.Server[] = [];

    afterEach(async () => {
        await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))));
    });

    /** A daemon record whose identity check this process answers, as a live daemon's would. */
    async function daemonRunning(cliVersion?: string): Promise<void> {
        const token = "0123456789abcdef";
        const identity = net.createServer(socket => socket.end(`corabase-dev-db ${token}\n`));
        servers.push(identity);
        await new Promise<void>(resolve => identity.listen(0, "127.0.0.1", resolve));
        write(".corabase/pglite.json", JSON.stringify({
            port: 25999,
            pid: process.pid,
            dataDir: path.join(root, ".corabase", "pgdata"),
            startedAt: new Date().toISOString(),
            token,
            identityPort: (identity.address() as net.AddressInfo).port,
            ...(cliVersion ? { cliVersion } : {})
        }));
    }

    it("says the daemon an older CLI started is still running, and how it restarts", async () => {
        project();
        await daemonRunning("0.19.1");

        expect(await run(["--to", "0.21.0", "--no-install"], io())).toBe(0);

        const text = stdout.join("\n");
        expect(text).toContain("development database is still running");
        expect(text).toContain("Corabase CLI 0.19.1");
        expect(text).toContain("cora db stop");
    });

    it("says it of a daemon from before daemons were stamped", async () => {
        project();
        await daemonRunning();

        expect(await run(["--to", "0.21.0", "--no-install"], io())).toBe(0);

        expect(stdout.join("\n")).toContain("an earlier Corabase CLI");
    });

    it("says it on stderr under --json, keeping stdout to the document", async () => {
        project();
        await daemonRunning("0.19.1");

        expect(await run(["--to", "0.21.0", "--no-install", "--json"], io())).toBe(0);

        expect(JSON.parse(stdout.join("\n"))).toMatchObject({ target: "0.21.0" });
        expect(stderr.join("\n")).toContain("cora db stop");
    });

    it("says nothing when no daemon is running, or when it is already on the target", async () => {
        project();
        expect(await run(["--to", "0.21.0", "--no-install"], io())).toBe(0);
        expect(stdout.join("\n")).not.toContain("development database");

        await daemonRunning("0.21.0");
        write("package.json", JSON.stringify({ devDependencies: { "@corabase/cli": "0.19.1" } }, null, 2) + "\n");
        stdout.length = 0;
        expect(await run(["--to", "0.21.0", "--no-install"], io())).toBe(0);
        expect(stdout.join("\n")).not.toContain("development database");
    });
});

describe("npmViewVersion", () => {
    // npm retries after 10 and 60 seconds by default: `cora init` and `cora
    // upgrade` without a network said nothing for 70 seconds.
    it("asks once more at most, and at once", () => {
        const args = npmViewVersion("@corabase/server@1.0.0");
        expect(args.slice(0, 3)).toEqual(["view", "@corabase/server@1.0.0", "version"]);
        expect(args).toContain("--fetch-retries=1");
        expect(args).toContain("--fetch-retry-mintimeout=1000");
        expect(args).toContain("--fetch-retry-maxtimeout=1000");
    });

    // A registry that took 12 seconds failed, under an `.npmrc` allowing it 60.
    it("leaves the time an answer may take to the reader's npm configuration", () => {
        expect(npmViewVersion("@corabase/server@1.0.0").join(" ")).not.toContain("--fetch-timeout");
    });
});

describe("askNpm", () => {
    // Behind a firewall that drops packets, `cora init` was silent for two and a half minutes.
    it("says what it is waiting for when npm takes more than 3 seconds, and nothing when it does not", async () => {
        const npmAnswering = (seconds: number) => {
            const bin = path.join(root, `bin-${seconds}`);
            fs.mkdirSync(bin);
            fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh\nsleep ${seconds}\necho 1.2.3\n`, { mode: 0o755 });
            vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH}`);
        };
        try {
            npmAnswering(0);
            expect(await askNpm("@corabase/cli@latest")).toBe("1.2.3");
            expect(stderr).toEqual([]);

            npmAnswering(4);
            expect(await askNpm("@corabase/cli@latest")).toBe("1.2.3");
            expect(stderr.join("\n")).toContain("Waiting for the npm registry to answer");
            expect(stdout).toEqual([]);
        } finally {
            vi.unstubAllEnvs();
        }
    }, 15_000);
});

describe("npmFailure", () => {
    it("gives the failure, not a warning about npm's configuration or a bare code above it", () => {
        const stderr = [
            'npm warn Unknown env config "store-dir". This will error in a future major version of npm.',
            "npm error code ENOTFOUND",
            "npm error syscall getaddrinfo",
            "npm error errno ENOTFOUND",
            "npm error network request to https://registry.npmjs.org/@corabase%2fserver failed, reason: getaddrinfo ENOTFOUND registry.npmjs.org"
        ].join("\n");
        expect(npmFailure(Object.assign(new Error("Command failed"), { stderr }))).toContain("reason: getaddrinfo ENOTFOUND");
    });

    it("prints npm's reason, not the command line that failed", () => {
        const err = Object.assign(new Error("Command failed with exit code 1: npm view '@corabase/cli@nope' version"), {
            stderr: "npm error code E404\nnpm error 404 No match found for version nope\nnpm error 404\nnpm error A complete log of this run can be found in: /x.log\n"
        });
        expect(npmFailure(err)).toBe("404 No match found for version nope");
    });

    it("falls back to the message when npm said nothing", () => {
        expect(npmFailure(new Error("spawn npm ENOENT"))).toBe("spawn npm ENOENT");
    });
});

describe("cora upgrade refreshes the project's agent skills", () => {
    /** Skills installed for one agent directory, as `cora skills install` leaves them. */
    function skillsFor(targetDir: string): void {
        write(`${targetDir}/.rebase-skills.json`, JSON.stringify({ version: 1, files: {} }) + "\n");
    }

    /** The project's own `@corabase/cli`, as an install leaves it in node_modules. */
    function projectCli(version = "0.21.0"): string {
        write("node_modules/@corabase/cli/package.json", JSON.stringify({ name: "@corabase/cli", version, bin: { rebase: "bin/cora.js" } }));
        write("node_modules/@corabase/cli/bin/cora.js", "");
        return path.join(root, "node_modules/@corabase/cli/bin/cora.js");
    }

    it("runs the newly installed CLI's `skills install` for every assistant with skills, and reports it", async () => {
        project();
        skillsFor(".claude/skills");
        skillsFor(".cursor/rules");
        const bin = projectCli();
        const fake = io();

        expect(await run(["--to", "0.21.0", "--json"], fake)).toBe(0);

        // After the install: the CLI it runs is the one that install put there.
        expect(fake.install.mock.invocationCallOrder[0]).toBeLessThan(fake.runProjectCli.mock.invocationCallOrder[0]);
        expect(fake.runProjectCli).toHaveBeenCalledWith(bin, ["skills", "install", "--agent", "cursor,claude"], root, true);
        expect(JSON.parse(stdout.join("\n")).skills).toEqual({ agents: ["cursor", "claude"], refreshed: true });
    });

    it("names a shared directory once: Gemini and Codex both read .agents/skills", async () => {
        project();
        skillsFor(".agents/skills");
        projectCli();
        const fake = io();

        expect(await run(["--to", "0.21.0", "--json"], fake)).toBe(0);

        expect(fake.runProjectCli.mock.calls[0][1]).toEqual(["skills", "install", "--agent", "gemini"]);
    });

    it("leaves an agent directory no install wrote alone", async () => {
        project();
        write(".cursor/settings.json", "{}\n");
        projectCli();
        const fake = io();

        expect(await run(["--to", "0.21.0", "--json"], fake)).toBe(0);

        expect(fake.runProjectCli).not.toHaveBeenCalled();
        expect(JSON.parse(stdout.join("\n")).skills).toBeNull();
    });

    it("refreshes a project already on the release too", async () => {
        project();
        write("package.json", JSON.stringify({ devDependencies: { "@corabase/cli": "0.21.0" } }, null, 2) + "\n");
        write("backend/package.json", JSON.stringify({ dependencies: { "@corabase/server": "^0.21.0" } }, null, 2) + "\n");
        skillsFor(".claude/skills");
        installedPackages("0.21.0");
        projectCli();
        const fake = io();

        expect(await run(["--to", "0.21.0", "--json"], fake)).toBe(0);

        expect(fake.install).not.toHaveBeenCalled();
        expect(JSON.parse(stdout.join("\n")).skills).toEqual({ agents: ["claude"], refreshed: true });
    });

    it("does not refresh from the old CLI when the install was skipped, and says what to run", async () => {
        project();
        skillsFor(".claude/skills");
        projectCli("0.19.1");
        const fake = io();

        expect(await run(["--to", "0.21.0", "--no-install"], fake)).toBe(0);

        expect(fake.runProjectCli).not.toHaveBeenCalled();
        expect(stdout.join("\n")).toContain("after installing, run `cora skills install`");
    });

    it("touches nothing on a dry run", async () => {
        project();
        skillsFor(".claude/skills");
        projectCli();
        const fake = io();

        expect(await run(["--to", "0.21.0", "--dry-run", "--json"], fake)).toBe(0);

        expect(fake.runProjectCli).not.toHaveBeenCalled();
        expect(JSON.parse(stdout.join("\n")).skills).toEqual({ agents: ["claude"], refreshed: false, reason: "dry_run" });
    });

    it("says so when the project does not install the CLI itself", async () => {
        project();
        skillsFor(".claude/skills");
        const fake = io();

        expect(await run(["--to", "0.21.0"], fake)).toBe(0);

        expect(fake.runProjectCli).not.toHaveBeenCalled();
        expect(stdout.join("\n")).toContain("which the project does not install itself");
    });

    it("keeps the upgrade when the refresh fails, and names the command", async () => {
        project();
        skillsFor(".claude/skills");
        projectCli();
        const fake = io({ runProjectCli: vi.fn(async () => { throw new Error("exit 1"); }) });

        expect(await run(["--to", "0.21.0"], fake)).toBe(0);

        expect(read("package.json")).toContain("0.21.0");
        expect(stdout.join("\n")).toContain("were not refreshed. Run `cora skills install`");
    });
});

describe("the names 0.43 removed", () => {
    /** A project on 0.42 whose hello function reads `ctx.rebase`. */
    function onRebaseNames(extra = ""): void {
        project();
        write("package.json", JSON.stringify({ devDependencies: { "@corabase/cli": "0.42.0" } }, null, 2) + "\n");
        write("backend/package.json", JSON.stringify({ dependencies: { "@corabase/server": "^0.42.0" } }, null, 2) + "\n");
        write("pnpm-workspace.yaml", "packages:\n  - backend\n");
        write("backend/functions/hello.ts", `import { defineFunction } from "@corabase/server";\n${extra}export default defineFunction((app, { rebase }) => { rebase.data; });\n`);
    }

    it("follow the pins, and the run ends in the next step when nothing is left", async () => {
        onRebaseNames();
        expect(await run(["--to", "0.43.0"], io())).toBe(0);

        expect(read("backend/functions/hello.ts")).toContain("(app, { corabase }) => { corabase.data; }");
        const text = stdout.join("\n");
        expect(text).toContain("Renamed what 0.43 removed");
        expect(text).toContain("✓ Moved 2 entries");
        expect(text).toContain("Type-check the project, then build and deploy it the way this project does.");
    });

    it("are listed last, with no tick, when one is left to the project", async () => {
        onRebaseNames("import { callerScopes } from \"@corabase/server\";\n");
        expect(await run(["--to", "0.43.0"], io())).toBe(0);

        const text = stdout.join("\n");
        expect(text).not.toContain("✓");
        expect(text).toContain("⚠ Moved 2 entries");
        const end = stdout.filter(line => line !== "").slice(-3).join("\n");
        expect(end).toContain("1 place in your source to finish by hand");
        expect(end).toContain("backend/functions/hello.ts:2  `callerScopes` is no longer exported by `@corabase/server`: write `getScopes(c) ?? []`");
        expect(end).toContain("When they are done: type-check the project, then build and deploy it the way this project does.");

        // The next run, with nothing to move, still does not say the project is ready.
        installedPackages("0.43.0");
        stdout = [];
        expect(await run(["--to", "0.43.0"], io())).toBe(0);
        expect(stdout.join("\n")).not.toContain("✓");
        expect(stdout.join("\n")).toContain("hello.ts:2");
    });

    it("are reported the same by a dry run, which writes nothing", async () => {
        onRebaseNames("import { callerScopes, rebase as db } from \"@rebasepro/server\";\ndb.data;\n");
        const before = read("backend/functions/hello.ts");
        expect(await run(["--to", "0.43.0", "--dry-run", "--json"], io())).toBe(0);
        const dry = JSON.parse(stdout.join("\n"));
        expect(read("backend/functions/hello.ts")).toBe(before);

        stdout = [];
        expect(await run(["--to", "0.43.0", "--no-install", "--json"], io())).toBe(0);
        const real = JSON.parse(stdout.join("\n"));
        expect(dry.removedNames).toEqual(["backend/functions/hello.ts"]);
        expect(dry.nameLeftovers).toHaveLength(1);
        for (const key of ["removedNames", "nameLeftovers", "rowNames", "slots", "slotLeftovers"]) expect(dry[key]).toEqual(real[key]);
    });

    it("are followed by the ones the target renamed, and not by a later release's", async () => {
        onRebaseNames("import type { EntityStatus } from \"@corabase/types\";\nexport const status: EntityStatus = \"new\";\n");
        expect(await run(["--to", "0.43.0"], io())).toBe(0);
        expect(read("backend/functions/hello.ts")).toContain("status: EntityStatus");
        expect(await run(["--to", "0.44.0-canary.1"], io())).toBe(0);
        expect(read("backend/functions/hello.ts")).toContain("status: RowStatus");
    });

    /** A project on 0.43 that meets each change 0.44 makes under the same name. */
    function onTheOldAnswers(): void {
        project();
        write("package.json", JSON.stringify({ scripts: { order: "cora functions invoke order --field sku=7", ls: "cora api /x -F a=1" }, devDependencies: { "@corabase/cli": "0.43.0" } }, null, 2) + "\n");
        write("backend/package.json", JSON.stringify({ dependencies: { "@corabase/server": "^0.43.0" } }, null, 2) + "\n");
        write("backend/tsconfig.json", "{}\n");
        write("frontend/tsconfig.json", "{}\n");
        write("pnpm-workspace.yaml", "packages:\n  - backend\n");
        write("scripts/api.sh", "#!/bin/sh\n# cora api /x --field a=1\npnpm exec cora functions invoke hello \\\n    --raw-field name=007 \"$@\"\ngh api /x --field a=1\n");
        write("frontend/src/Account.tsx", [
            "import { CollectionCardViewBinding } from \"@corabase/cms\";",
            "import type { CollectionToolbarProps } from \"@corabase/cms-types\";",
            "export const Bar = ({ parentEntityIds, path }: CollectionToolbarProps) => <i>{parentEntityIds.at(-1)}{path}</i>;",
            "export const Cards = (props: any) => <CollectionCardViewBinding {...props} onEntityClick={(entity) => open(entity.id)}/>;",
            "export async function secure(client: any, email: string, password: string) {",
            "    await client.auth.changeEmail(email);",
            "    await client.auth.mfa.enroll({ friendlyName: \"Phone\" });",
            "    const { user } = await client.auth.linkAnonymous(email, password);",
            "    return user.uid;",
            "}",
            ""
        ].join("\n"));
    }

    it("are followed, on the move to 0.44, by what keeps its name and does something else", async () => {
        onTheOldAnswers();
        expect(await run(["--to", "0.44.0"], io())).toBe(0);
        expect(read("frontend/src/Account.tsx")).toContain("({ parentRowIds, path }: CollectionToolbarProps) => <i>{parentRowIds.at(-1)}");

        const lines = stdout.filter(line => line !== "");
        expect(lines.join("\n")).not.toContain("✓");
        const listed = lines.slice(lines.findIndex(line => line.includes("6 places in your source to finish by hand")) + 1);
        expect(listed.map(line => line.trim().replace(/^(\S+ +`[^`]+`).*/, "$1"))).toEqual([
            "frontend/src/Account.tsx:4  `onEntityClick`",
            "frontend/src/Account.tsx:6  `changeEmail()`",
            "frontend/src/Account.tsx:7  `enroll()`",
            "frontend/src/Account.tsx:8  `linkAnonymous()`",
            "package.json:3  `--field`",
            "scripts/api.sh:3  `--field`",
            "When they are done: type-check `backend` and `frontend`, then build and deploy it the way this project does."
        ]);
    });

    it("are listed on the first run from a release published as @rebasepro too, whose factories took positional arguments", async () => {
        onTheOldAnswers();
        for (const file of ["package.json", "backend/package.json"]) write(file, read(file).replace("@corabase/", "@rebasepro/").replace("0.43.0", "0.38.1"));
        write("backend/src/db.ts", "import { createPostgresDatabaseConnection } from \"@rebasepro/server-postgres\";\nexport const connection = createPostgresDatabaseConnection(process.env.DATABASE_URL!, { max: 5 });\n");
        expect(await run(["--to", "1.0.0", "--json"], io())).toBe(0);
        expect(JSON.parse(stdout.join("\n")).nameLeftovers.map((left: { file: string; line: number }) => `${left.file}:${left.line}`)).toEqual([
            ...[4, 6, 7, 8].map(line => `frontend/src/Account.tsx:${line}`), "package.json:3", "scripts/api.sh:3"
        ]);
        expect(read("backend/src/db.ts")).toContain("createPostgresDatabaseConnection({");
    });

    it("lists those once: not on a project already there, nor on a move to a release before", async () => {
        onTheOldAnswers();
        expect(await run(["--to", "0.43.1", "--json"], io())).toBe(0);
        expect(JSON.parse(stdout.join("\n")).nameLeftovers).toEqual([]);

        // An install that fails ends the run before it can list them, so the one that finishes it does.
        const failing = io();
        failing.install.mockRejectedValueOnce(new Error("offline"));
        expect(await run(["--to", "1.0.0", "--json"], failing)).toBe(1);
        stdout = [];
        expect(await run(["--to", "1.0.0", "--json"], io())).toBe(0);
        expect(JSON.parse(stdout.join("\n")).nameLeftovers).toHaveLength(6);

        installedPackages("1.0.0");
        stdout = [];
        expect(await run(["--to", "1.0.0", "--json"], io())).toBe(0);
        // The deprecated prop is read from the source, and stays until it is gone.
        expect(JSON.parse(stdout.join("\n")).nameLeftovers).toEqual([expect.objectContaining({ line: 4 })]);
    });

    it("stay as they are on a move to a release that still has them", async () => {
        onRebaseNames();
        write("frontend/src/a.tsx", "import { RecordForm } from \"@corabase/cms\";\nexport const A = RecordForm;\n");
        expect(await run(["--to", "0.42.1", "--json"], io())).toBe(0);
        expect(read("backend/functions/hello.ts")).toContain("{ rebase }");
        expect(read("frontend/src/a.tsx")).toContain("RecordForm");
    });
});

describe("run by a CLI older than the release it moves to", () => {
    // The list of what a release changed ships with that release. 0.43.1 moved
    // a project to 0.44.0, ended in a tick, and had looked for none of it.
    it("says that it cannot list what that release changed, and which command can", async () => {
        project();
        const fake = io();
        fake.install.mockImplementation(async () => installedPackages("99.1.0"));
        expect(await run(["--to", "99.1.0"], fake)).toBe(0);
        const text = stdout.join("\n");
        expect(text).toContain("`pnpm dlx @corabase/cli@99.1.0 upgrade --to 99.1.0`");
        expect(text).toContain("`cora upgrade --to 0.19.1`");
        expect(text).not.toContain("✓");
    });

    it("names the command in a dry run too, with nothing to put back", async () => {
        project();
        expect(await run(["--to", "99.1.0", "--dry-run"], io())).toBe(0);
        const text = stdout.join("\n");
        expect(text).toContain("`pnpm dlx @corabase/cli@99.1.0 upgrade --to 99.1.0`");
        expect(text).not.toContain("--to 0.19.1");
    });

    it("tells --json callers on stderr, and keeps the document as it is", async () => {
        project();
        expect(await run(["--to", "99.1.0", "--dry-run", "--json"], io())).toBe(0);
        expect(stderr.join("\n")).toContain("@corabase/cli@99.1.0 upgrade");
        expect(JSON.parse(stdout.join("\n"))).toMatchObject({ target: "99.1.0", dryRun: true });
    });

    it("is silent when this CLI is the target's own, or newer", async () => {
        project();
        const fake = io();
        fake.install.mockImplementation(async () => installedPackages("0.21.0"));
        expect(await run(["--to", "0.21.0"], fake)).toBe(0);
        expect(stdout.join("\n")).not.toContain("dlx @corabase/cli");
        expect(stdout.join("\n")).toContain("✓");
    });
});
