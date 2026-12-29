import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { stripVTControlCharacters } from "util";
import { compileLoadedSchema, loadBackendSchema } from "@corabase/server";
import { generateSchema } from "@corabase/server-postgres";
import { generateSchemaModules, type SchemaMetadata } from "../../../server-postgres/src/schema/introspect-db-logic";
import { sortTablesBySlug } from "@corabase/common";

const { execa } = vi.hoisted(() => ({ execa: vi.fn() }));
vi.mock("execa", async (importOriginal) => {
    const actual = await importOriginal<typeof import("execa")>();
    return { ...actual, execa };
});

import { createCorabaseApp, initNextSteps } from "./init";
import { resourcesCommand } from "./resources";
import { getPMCommands } from "../utils/package-manager";

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

let tmp: string;
let cwd: string;
let printed: string[];

beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(PACKAGE_ROOT, ".tmp-beside-supabase-"));
    cwd = process.cwd();
    printed = [];
    vi.stubEnv("CORABASE_E2E", "1");
    vi.stubEnv("DO_NOT_TRACK", "1");
    const capture = (...parts: unknown[]) => {
        printed.push(parts.map(String).join(" "));
    };
    vi.spyOn(console, "log").mockImplementation(capture);
    vi.spyOn(console, "warn").mockImplementation(capture);
    vi.spyOn(console, "error").mockImplementation(capture);
    execa.mockReset();
    execa.mockResolvedValue({ stdout: "", exitCode: 0 });
});

afterEach(() => {
    process.chdir(cwd);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    process.exitCode = 0;
    fs.rmSync(tmp, { recursive: true, force: true });
});

describe("cora init --beside-supabase", () => {
    it("scaffolds a non-destructive Supabase sidecar that passes `cora resources --check` and matches `cora schema generate`", async () => {
        const project = path.join(tmp, "agency-sidecar");
        await createCorabaseApp([
            "node",
            "cora",
            "init",
            project,
            "--yes",
            "--beside-supabase",
            "--database-url",
            "postgresql://postgres.ref:secret@aws-0-eu-central-1.pooler.supabase.com:5432/postgres"
        ]);

        // 1. No cora.users table or usersCms customization is left behind
        expect(fs.existsSync(path.join(project, "backend", "schema", "users.ts"))).toBe(false);
        expect(fs.existsSync(path.join(project, "frontend", "src", "cms", "users.tsx"))).toBe(false);

        const appTsx = fs.readFileSync(path.join(project, "frontend", "src", "App.tsx"), "utf-8");
        expect(appTsx).not.toContain("usersCms");
        expect(appTsx).toContain("tableCustomizations={[]}");

        // 2. backend/resources.ts declares Supabase RLS identity + non-destructive grants/role posture
        const resourcesTs = fs.readFileSync(path.join(project, "backend", "resources.ts"), "utf-8");
        expect(resourcesTs).toContain('identity: "supabase"');
        expect(resourcesTs).toContain('anonymous: "anon", signedIn: "authenticated"');
        expect(resourcesTs).toContain('grants: "none"');
        expect(resourcesTs).toContain('provisionRole: "never"');

        // 3. .env sets CORABASE_PROVISION=false and SUPABASE_* variables
        const dotEnv = fs.readFileSync(path.join(project, ".env"), "utf-8");
        expect(dotEnv).toMatch(/^CORABASE_PROVISION=false$/m);
        expect(dotEnv).toMatch(/^SUPABASE_URL=/m);
        expect(dotEnv).toMatch(/^SUPABASE_ANON_KEY=$/m);
        expect(dotEnv).toMatch(/^SUPABASE_ADMIN_USER_IDS=$/m);

        // 4. Shipped schema.generated.ts matches what `cora schema generate` writes for the empty index
        const { tables } = compileLoadedSchema(await loadBackendSchema(path.join(project, "backend", "schema")));
        const expectedGenerated = String(generateSchema(sortTablesBySlug(tables)));
        expect(fs.readFileSync(path.join(project, "backend", "src", "schema.generated.ts"), "utf-8")).toBe(expectedGenerated);

        // 5. Committed corabase.resources.json passes `cora resources --check` immediately
        process.chdir(project);
        await resourcesCommand(["node", "cora", "resources", "--check"]);
        expect(printed.join("\n")).toContain("corabase.resources.json matches the declarations");
        expect(process.exitCode ?? 0).toBe(0);
    });

    it("passes `--rls external` to `cora schema introspect` when `--introspect` is combined with `--beside-supabase`", async () => {
        const project = path.join(tmp, "introspected-sidecar");
        await createCorabaseApp([
            "node",
            "cora",
            "init",
            project,
            "--yes",
            "--beside-supabase",
            "--install",
            "--introspect",
            "--database-url",
            "postgresql://postgres:secret@127.0.0.1:5432/postgres"
        ]);

        const calls = execa.mock.calls.map((call) => [call[0], ...(Array.isArray(call[1]) ? call[1] : [])].join(" "));
        const introspectCall = calls.find((line) => line.includes("schema introspect"));
        expect(introspectCall).toBeDefined();
        expect(introspectCall).toContain("--rls external");
        expect(introspectCall).toContain("--force");
        expect(introspectCall).toContain("--no-data-inference");
    });

    it("generates `rls: \"external\"` while preserving UUID columns on Supabase tables", () => {
        const metadata: SchemaMetadata = {
            schema: "public",
            tables: [{ table_name: "orders", rls_enabled: true }],
            columns: [
                {
                    table_name: "orders",
                    column_name: "id",
                    data_type: "uuid",
                    udt_name: "uuid",
                    is_nullable: "NO",
                    column_default: "gen_random_uuid()",
                    atttypmod: null
                },
                {
                    table_name: "orders",
                    column_name: "customer_id",
                    data_type: "uuid",
                    udt_name: "uuid",
                    is_nullable: "NO",
                    column_default: "auth.uid()",
                    atttypmod: null
                }
            ],
            enumValues: [],
            pks: [{ table_name: "orders", column_name: "id" }],
            fks: [],
            uniques: [],
            checks: [],
            comments: [],
            policies: [
                {
                    table_name: "orders",
                    policy_name: "customers_read_own",
                    permissive: "PERMISSIVE",
                    roles: ["authenticated"],
                    cmd: "SELECT",
                    qual: "(customer_id = auth.uid())",
                    with_check: null
                }
            ],
            rowCounts: {}
        };

        const generated = generateSchemaModules({
            metadata,
            supabaseAuth: true,
            adjust: (descriptor) => ({
                ...descriptor,
                rls: { posture: "external", rules: [], defaultPolicies: false }
            })
        });

        expect(generated.failed).toEqual([]);
        expect(generated.tables).toHaveLength(1);
        const ordersModule = generated.tables[0].schemaModule;
        expect(ordersModule).toContain("col.uuid()");
        expect(ordersModule).toContain('rls: "external"');
    });

    it("prints non-destructive sidecar next steps without suggesting db:push", () => {
        const lines = initNextSteps({
            headless: false,
            ownDatabase: true,
            introspect: false,
            introspected: false,
            installed: true,
            besideSupabase: true,
            cdTarget: "client-ops",
            pm: getPMCommands("pnpm")
        }).map((line) => stripVTControlCharacters(line));

        const joined = lines.join("\n");
        expect(joined).toContain("cora schema introspect --rls external --force");
        expect(joined).toContain("SUPABASE_URL");
        expect(joined).not.toContain("db:push");
    });
});
