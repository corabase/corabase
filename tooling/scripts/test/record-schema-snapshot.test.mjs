/**
 * Tests for `record-schema-snapshot.mts` and the release-dependent half of it in
 * `schema-snapshot.mjs`, with no database.
 *
 * Since 0.40 the framework's tables are in `cora`, and `rebase` holds only
 * compatibility views. The script dumped `--schema=rebase` and seeded
 * `cora.users`: against a 0.40+ database the dump had no `CREATE TABLE` and it
 * refused ("the `cora` schema is empty or absent"), so no release since 0.17.3
 * has a recorded snapshot. Had the dump held tables, its uuid test read
 * `CREATE TABLE rebase.users` and would have seeded a text id into a uuid
 * column.
 *
 * The end-to-end case runs the real script with a stand-in `pg_dump` that
 * answers the way a 0.40+ database does: tables for `--schema=cora`, views only
 * for `--schema=rebase`.
 *
 * Run: node --test tooling/scripts/test/record-schema-snapshot.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, rmSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { dumpArgs, frameworkSchemaFor, seedSql, usersIdIsUuid } from "../schema-snapshot.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const SCRIPT = path.join(ROOT, "tooling/scripts/record-schema-snapshot.mts");
const SNAPSHOT_DIR = path.join(ROOT, "packages/server-postgres/test/e2e/schema-snapshots");

const CORA_DUMP = `CREATE SCHEMA cora;

CREATE TABLE cora.users (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL
);

CREATE TABLE cora.refresh_tokens (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    uid uuid NOT NULL
);
`;

test("a release from 0.40 on keeps its tables in cora, and one before in rebase", () => {
    assert.equal(frameworkSchemaFor("0.41.0"), "cora");
    assert.equal(frameworkSchemaFor("0.40.0"), "cora");
    assert.equal(frameworkSchemaFor("1.0.0"), "cora");
    assert.equal(frameworkSchemaFor("0.39.4"), "rebase");
    assert.equal(frameworkSchemaFor("0.17.3"), "rebase");
    assert.throws(() => frameworkSchemaFor("next"), /not a version/);
});

test("the dump, the uuid test and the seed all name the one schema", () => {
    assert.ok(dumpArgs("cora", "postgres://x").includes("--schema=cora"));
    assert.equal(usersIdIsUuid(CORA_DUMP, "cora"), true);
    assert.equal(usersIdIsUuid(CORA_DUMP.replaceAll("cora.", "rebase."), "rebase"), true);
    assert.equal(usersIdIsUuid(CORA_DUMP.replace("id uuid DEFAULT", "id text DEFAULT"), "cora"), false);
    const seed = seedSql("cora", "u1", "stamp");
    assert.match(seed, /INSERT INTO cora\.users /);
    assert.match(seed, /INSERT INTO cora\.refresh_tokens /);
    assert.doesNotMatch(seedSql("rebase", "u1", "stamp"), /\bcora\./);
});

test("the script records a 0.40+ database: dumps cora and seeds a uuid user into it", () => {
    const work = mkdtempSync(path.join(tmpdir(), "record-snapshot-"));
    try {
        // `docker` fails, so the script falls back to the local `pg_dump`.
        writeFileSync(path.join(work, "docker"), "#!/bin/sh\nexit 1\n");
        writeFileSync(path.join(work, "cora.sql"), CORA_DUMP);
        writeFileSync(path.join(work, "pg_dump"), `#!/bin/sh
echo "$@" > "${work}/args"
case " $* " in
  *" --schema=cora "*) cat "${work}/cora.sql" ;;
  *) echo "CREATE VIEW rebase.users AS SELECT * FROM cora.users;" ;;
esac
`);
        chmodSync(path.join(work, "docker"), 0o755);
        chmodSync(path.join(work, "pg_dump"), 0o755);

        // `--out` is joined to the snapshot directory; send the file to scratch.
        const out = path.relative(SNAPSHOT_DIR, path.join(work, "snapshot.sql"));
        const run = spawnSync(process.execPath, ["--import", "tsx", SCRIPT, "--out", out], {
            cwd: ROOT,
            encoding: "utf8",
            env: { ...process.env, PATH: `${work}:${path.dirname(process.execPath)}:/usr/bin:/bin`, DATABASE_URL: "postgres://stand-in/db" }
        });
        assert.equal(run.status, 0, run.stdout + run.stderr);
        assert.match(readFileSync(path.join(work, "args"), "utf8"), /--schema=cora\b/);

        const snapshot = readFileSync(path.join(work, "snapshot.sql"), "utf8");
        assert.match(snapshot, /CREATE TABLE cora\.users/);
        assert.match(snapshot, /INSERT INTO cora\.users [^\n]*\nVALUES \('[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}'/);
        assert.doesNotMatch(snapshot, /\brebase\./);
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
    assert.equal(existsSync(path.join(SNAPSHOT_DIR, "snapshot.sql")), false);
});
