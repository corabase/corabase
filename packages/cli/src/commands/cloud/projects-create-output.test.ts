/**
 * What `cora cloud projects create` says.
 *
 * Its confirmation read "Create project Shop at shop in org c2926495-805c-…":
 * the organization's id, for a person to recognise. And with `--link` it ended
 * on "Deploy it with: cora cloud deploy --project shop" — a flag the linked
 * directory does not need, in a scaffold whose README says `pnpm run deploy`.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./context", async (importOriginal) => {
    const actual = await importOriginal<typeof import("./context")>();
    return {
        ...actual,
        requireClient: vi.fn(),
        confirmDestructive: vi.fn(async () => undefined),
        getContextOrg: vi.fn(() => "c2926495-805c-4c1e-9d55-0b1a2c3d4e5f"),
        fetchTenantBaseDomain: vi.fn(async () => "corabase.net"),
        fetchDeployTargets: vi.fn(async () => [{ clusterId: null, provider: "gcp", region: "europe-west1" }]),
        writeLink: vi.fn()
    };
});

import * as context from "./context";
import { fakeCloudClient, type InvokeAnswer } from "../../../test/helpers/cloud-client";
import { createProject, deployHint } from "./projects";

const ORG_ID = "c2926495-805c-4c1e-9d55-0b1a2c3d4e5f";

function argv(...words: string[]): string[] {
    return ["/usr/bin/node", "/x/y/cora.js", "cloud", "projects", "create", ...words];
}

let said: string[];
let dir: string;
const startedIn = process.cwd();

function client(orgRow: Record<string, unknown> | undefined, invoke: InvokeAnswer = () => ({ available: true })) {
    return fakeCloudClient({
        user: { uid: "user_1" },
        session: { accessToken: "t" },
        collection: (name) => ({
            create: (data) => ({ id: `${name}_1`, ...data }),
            find: () => ({ data: [] }),
            findById: () => (name === "organizations" ? orgRow : undefined)
        }),
        invoke
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "corabase-projects-create-")));
    process.chdir(dir);
    said = [];
    const capture = (...args: unknown[]) => { said.push(args.map(String).join(" ")); };
    vi.spyOn(console, "log").mockImplementation(capture);
    vi.spyOn(console, "error").mockImplementation(capture);
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        said.push(String(chunk));
        return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
        said.push(String(chunk));
        return true;
    });
    context.setJsonModeForTest(false);
});

afterEach(() => {
    process.chdir(startedIn);
    fs.rmSync(dir, { recursive: true, force: true });
    vi.restoreAllMocks();
});

describe("the projects create confirmation", () => {
    it("names the organization, not its id", async () => {
        vi.mocked(context.requireClient).mockResolvedValue({ client: client({ id: ORG_ID, name: "Camberi" }), url: "https://cp.example" });

        await createProject(argv("--name", "Shop", "--subdomain", "shop"));

        const prompt = vi.mocked(context.confirmDestructive).mock.calls[0][0].prompt;
        expect(prompt).toContain("in org Camberi");
        expect(prompt).not.toContain(ORG_ID);
    });

    it("falls back to the id when the organization cannot be read", async () => {
        vi.mocked(context.requireClient).mockResolvedValue({ client: client(undefined), url: "https://cp.example" });

        await createProject(argv("--name", "Shop", "--subdomain", "shop"));

        expect(vi.mocked(context.confirmDestructive).mock.calls[0][0].prompt).toContain(`in org ${ORG_ID}`);
    });
});

describe("the price of a new project", () => {
    const quoting = (invoke: InvokeAnswer) =>
        vi.mocked(context.requireClient).mockResolvedValue({ client: client({ name: "Camberi" }, invoke), url: "https://cp.example" });

    it("is said before it is created, for the size and region asked for", async () => {
        const asked: unknown[] = [];
        quoting((name, body) => {
            if (name !== "pricing") return { available: true };
            asked.push(body);
            return { lines: [], totalEur: 24.63 };
        });

        await createProject(argv("--name", "Shop", "--subdomain", "shop", "--memory", "1Gi", "--region", "fsn1"));

        expect(vi.mocked(context.confirmDestructive).mock.calls[0][0].prompt).toContain("it costs €24.63 a month");
        expect(asked).toEqual([{ memory: "1Gi", region: "fsn1", databaseType: "managed" }]);
        expect(said.join("\n")).toContain("€24.63 a month");
    });

    it("does not stop a project whose price cannot be read", async () => {
        quoting((name) => {
            if (name === "pricing") throw new Error("down");
            return { available: true };
        });

        await createProject(argv("--name", "Shop", "--subdomain", "shop"));

        expect(vi.mocked(context.confirmDestructive).mock.calls[0][0].prompt).toContain("the price could not be read");
        expect(said.join("\n")).toContain("Created project");
    });
});

describe("the price, where nobody is asked", () => {
    const priced: InvokeAnswer = (name) => (name === "pricing" ? { lines: [], totalEur: 24.63 } : { available: true });
    const unpriced: InvokeAnswer = (name) => {
        if (name === "pricing") throw new Error("down");
        return { available: true };
    };
    const use = (invoke: InvokeAnswer) =>
        vi.mocked(context.requireClient).mockResolvedValue({ client: client({ name: "Camberi" }, invoke), url: "https://cp.example" });
    /** The document on stdout, apart from what stderr carried. */
    const printed = (): unknown => JSON.parse(said.find((line) => line.trimStart().startsWith("{")) ?? "null");

    it("counts the managed database for --db none, and says so", async () => {
        const asked: unknown[] = [];
        use((name, body) => {
            if (name === "pricing") asked.push(body);
            return priced(name, body);
        });

        await createProject(argv("--name", "Shop", "--subdomain", "shop", "--db", "none"));

        expect(asked).toEqual([expect.objectContaining({ databaseType: "managed" })]);
        expect(vi.mocked(context.confirmDestructive).mock.calls[0][0].prompt).toContain("with the managed database it needs");
        expect(said.join("\n")).toContain("with the managed database it needs");
    });

    it("leaves the database out for a database of the project's own", async () => {
        const asked: unknown[] = [];
        use((name, body) => {
            if (name === "pricing") asked.push(body);
            return priced(name, body);
        });

        await createProject(argv("--name", "Shop", "--subdomain", "shop", "--db", "byodb", "--connection-string", "postgres://u:p@db.example/shop"));

        expect(asked).toEqual([expect.objectContaining({ databaseType: "byodb" })]);
        expect(vi.mocked(context.confirmDestructive).mock.calls[0][0].prompt).not.toContain("managed database");
    });

    it("is in the refusal without --yes", async () => {
        use(priced);
        await createProject(argv("--name", "Shop", "--subdomain", "shop"));
        expect(vi.mocked(context.confirmDestructive).mock.calls[0][0].refusal).toContain("it costs €24.63 a month");

        use(unpriced);
        await createProject(argv("--name", "Shop", "--subdomain", "shop"));
        expect(vi.mocked(context.confirmDestructive).mock.calls[1][0].refusal).toContain("the price could not be read");
    });

    it("is in the --json document", async () => {
        context.setJsonModeForTest(true);
        use(priced);
        await createProject(argv("--name", "Shop", "--subdomain", "shop", "--yes", "--json"));
        expect(printed()).toMatchObject({ success: true, monthlyEur: 24.63 });
    });

    it("is null in the --json document when it could not be read, and --yes is told", async () => {
        context.setJsonModeForTest(true);
        use(unpriced);
        await createProject(argv("--name", "Shop", "--subdomain", "shop", "--yes", "--json"));
        expect(printed()).toMatchObject({ success: true, monthlyEur: null });
        expect(said.join("\n")).toMatch(/warning: .*the price could not be read/);
    });
});

describe("the line projects create ends on", () => {
    it("names --project when the directory was not linked", async () => {
        vi.mocked(context.requireClient).mockResolvedValue({ client: client({ name: "Camberi" }), url: "https://cp.example" });

        await createProject(argv("--name", "Shop", "--subdomain", "shop", "--yes"));

        expect(said.join("\n")).toContain("cora cloud deploy --project shop");
    });

    it("with --link, names the scaffold's own deploy script, with no --project", async () => {
        fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "shop", scripts: { deploy: "cora cloud deploy" } }));
        fs.writeFileSync(path.join(dir, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
        fs.writeFileSync(path.join(dir, "corabase.json"), JSON.stringify({ corabase: "^1", apps: { backend: { type: "backend" } } }));
        vi.mocked(context.requireClient).mockResolvedValue({ client: client({ name: "Camberi" }), url: "https://cp.example" });

        await createProject(argv("--name", "Shop", "--subdomain", "shop", "--link", "--yes"));

        const out = said.join("\n");
        expect(out).toContain("pnpm run deploy");
        expect(out).not.toContain("--project shop");
    });

    it("says nothing about deploying when deploy itself created the project", async () => {
        vi.mocked(context.requireClient).mockResolvedValue({ client: client({ name: "Camberi" }), url: "https://cp.example" });

        await createProject(argv("--name", "Shop", "--subdomain", "shop", "--link", "--yes"), { thenDeploying: true });

        const out = said.join("\n");
        expect(out).not.toContain("Deploy it with");
        expect(out).toContain("Deploying it now.");
    });
});

describe("deployHint", () => {
    it("is the bare command for a linked directory with no deploy script", () => {
        fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "shop" }));
        expect(deployHint({ linked: true, slug: "shop", projectRoot: dir })).toBe("cora cloud deploy");
    });

    it("is npm's script runner under an npm lockfile", () => {
        fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "shop", scripts: { deploy: "cora cloud deploy" } }));
        fs.writeFileSync(path.join(dir, "package-lock.json"), "{}");
        expect(deployHint({ linked: true, slug: "shop", projectRoot: dir })).toBe("npm run deploy");
    });
});
