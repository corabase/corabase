/**
 * `cora migrate supabase` into a new directory, by the built CLI: the scaffold
 * is made first, then the migration's files go into it. The unit suite covers
 * everything that needs no scaffold.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { execa } from "execa";
import { assertPackagesBuilt, cliBin, cliRoot, getCleanEnv } from "./helpers.js";

const FIXTURE = path.join(cliRoot, "src", "migrate-supabase", "__fixtures__", "team-notes", "supabase");

describe("cora migrate supabase into a new directory", () => {
    let root: string;
    let report: { status?: string; files?: string[] };
    const read = (file: string): string => fs.readFileSync(path.join(root, "my-app", file), "utf8");

    beforeAll(async () => {
        assertPackagesBuilt();
        root = fs.mkdtempSync(path.join(os.tmpdir(), "cora-migrate-supabase-e2e-"));
        const { stdout } = await execa("node", [cliBin, "migrate", "supabase", FIXTURE, "my-app", "--json"], { cwd: root, env: getCleanEnv() });
        // Only the report: the scaffold's own output stays out of the document.
        report = JSON.parse(stdout);
    }, 120_000);
    afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

    it("creates the project and writes every file it reports", () => {
        expect(report.status).toBe("converted");
        expect(fs.existsSync(path.join(root, "my-app", "corabase.json"))).toBe(true);
        for (const file of report.files ?? []) expect(fs.existsSync(path.join(root, "my-app", file)), file).toBe(true);
    });

    it("makes the source's users a table and moves the scaffold's accounts to auth_users", () => {
        expect(read("backend/schema/users.ts")).toContain("defineTable(\"users\"");
        expect(read("backend/schema/auth_users.ts")).toContain("defineAuthTable(");
        const customization = read("frontend/src/cms/users.tsx");
        expect(customization).toContain("import type { authUsers } from \"../../../backend/schema/auth_users\";");
        expect(customization).toContain("customizeTable<typeof authUsers>(\"auth_users\"");
    });
});
