/**
 * What the CLI says when Postgres will not drop something still in use.
 *
 * It said to drop it again `CASCADE`. For a column a policy reads, that drops
 * the policy, and a table losing a restrictive one answers rows it refused; for
 * a type it drops every column of the type. The box now shows how to find what
 * is in the way, with a command that reads the project's connection string from
 * `cora db url`: on the managed development database the shell has no
 * `DATABASE_URL`.
 *
 * And a migrations directory a release before 0.44 wedged, with a file that can
 * neither run nor let another be written, gets the way out by name.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { stripVTControlCharacters } from "util";

import { diagnoseAtlasFailure, diagnoseDbError } from "../src/cli-errors";

const DEPENDENCY_DROP = { code: "2BP01", message: "cannot drop type posts_status because other objects depend on it" };

describe("something Postgres would not drop", () => {
    const cwd = process.cwd();
    let project: string;

    beforeEach(() => {
        project = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-drop-type-"));
        fs.mkdirSync(path.join(project, "backend"));
        fs.writeFileSync(path.join(project, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
        process.chdir(path.join(project, "backend"));
    });

    afterEach(() => {
        process.chdir(cwd);
        fs.rmSync(project, { recursive: true, force: true });
    });

    it("reads the connection string from `cora db url`, spelled from the project's lockfile", () => {
        const banner = stripVTControlCharacters(diagnoseDbError(DEPENDENCY_DROP) ?? "");
        expect(banner).toContain("psql \"$(pnpm exec cora db url)\" -c '\\d+ \"<table>\"'");
        expect(banner).not.toContain("$DATABASE_URL");
    });

    it("never hands out a CASCADE", () => {
        const banner = stripVTControlCharacters(diagnoseDbError(DEPENDENCY_DROP) ?? "");
        expect(banner).toContain("Do not add CASCADE");
        expect(banner.replace("Do not add CASCADE", "")).not.toContain("CASCADE");
    });

    const STATEMENT = String.raw`ALTER TABLE \"public\".\"items\" DROP COLUMN \"owner\";`;
    const stopped = (reason: string) =>
        `Error: sql/migrate: read migration directory state: sql/migrate: executing statement "${STATEMENT}" from version "20261222203756": pq: ${reason}`;
    const migrations = (sql: string) => ({
        url: "file://drizzle/migrations",
        read: (version: string) => version === "20261222203756" ? { file: "drizzle/migrations/20261222203756_second.sql", sql } : null,
        validate: async () => ""
    });

    it.each([
        ["diff", "cannot drop column owner of table items because other objects depend on it (2BP01)"],
        ["apply", "cannot alter type of a column used in a policy definition (0A000)"],
        ["apply", "cannot alter type of a column used by a view or rule (0A000)"]
    ])("says how to get a migration written before 0.44 out of the way (%s)", async (command, reason) => {
        const hint = stripVTControlCharacters(await diagnoseAtlasFailure({
            domain: "migrate", args: [command], stderr: stopped(reason), migrations: migrations("ALTER TABLE …")
        }) ?? "");
        expect(hint).toContain("rm drizzle/migrations/20261222203756_second.sql");
        expect(hint).toContain("pnpm exec atlas migrate hash --dir file://drizzle/migrations");
        expect(hint).toContain("pnpm exec cora db generate <name>");
        expect(hint).not.toContain("CASCADE");
    });

    it("does not say so of a file this release wrote", async () => {
        expect(await diagnoseAtlasFailure({
            domain: "migrate", args: ["apply"], stderr: stopped("cannot drop column owner of table items because other objects depend on it (2BP01)"),
            migrations: migrations("DO $cora_release$ …")
        })).toBeNull();
    });
});
