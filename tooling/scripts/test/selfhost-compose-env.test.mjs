/**
 * Tests that the reference self-host stack reads a `.env` written before the
 * rename to Corabase.
 *
 * `REBASE_*` is read when its `CORABASE_*` twin is unset: the runtime, the CLI
 * and the image's entrypoint all do that. The compose file is a door in front
 * of them. Compose interpolates on the host, so a name it does not read never
 * reaches the container, and the entrypoint's alias has nothing to copy. With
 * only `${CORABASE_X…}` in the file, a kept `infra/docker/.env` was refused
 * ("set CORABASE_SERVICE_KEY…" with the key in the file under its old name),
 * and its `REBASE_PROVISION=false`, `REBASE_MIGRATE_ON_BOOT`, `REBASE_VERSION`
 * pin and `REBASE_BUNDLE_DIR` were replaced by the defaults without a word.
 *
 * The optional variables fall back in the compose file. The three required
 * ones cannot: Compose evaluates a nested default even when the outer variable
 * is set, so `${NEW:-${OLD:?message}}` refuses a `.env` that has only the new
 * name (seen on Compose 2.33; the second compose test below holds that door
 * shut). They stay `:?` on the new name with a message that names the old one,
 * and `quickstart.sh` passes the old names of those three on.
 *
 * Three layers: a static read of every interpolation, `docker compose config`
 * over the real file when Compose is installed (it resolves the model and
 * contacts nothing), and `quickstart.sh` run against a stand-in `docker`.
 *
 * Run: node --test tooling/scripts/test/selfhost-compose-env.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const COMPOSE = path.join(ROOT, "infra/docker/docker-compose.selfhost.yml");
const QUICKSTART = path.join(ROOT, "infra/docker/quickstart.sh");

/**
 * The compose files this test holds to the rule. The scaffolded
 * `packages/cli/templates/template/docker-compose.yml` has the same shape; add
 * it here when it reads both spellings.
 */
const COMPOSE_FILES = ["infra/docker/docker-compose.selfhost.yml"];

/**
 * Every `${CORABASE_X…}` in a compose file that neither falls back to
 * `${REBASE_X…}` nor, being required (`:?`), names `REBASE_X` in the message
 * Compose stops with. Commented-out services count: they are what an operator
 * uncomments. A Dockerfile line quoted in a comment does not: `FROM` is not
 * interpolated by Compose.
 */
export function interpolationsWithoutLegacyName(text) {
    const missing = [];
    text.split("\n").forEach((line, i) => {
        if (/^\s*#\s*FROM\s/.test(line)) return;
        for (const m of line.matchAll(/\$\{CORABASE_([A-Z0-9_]+)/g)) {
            const rest = line.slice(m.index + m[0].length);
            const fallsBack = rest.startsWith(`:-\${REBASE_${m[1]}`);
            const required = /^:\?([^}]*)\}/.exec(rest);
            const namesIt = required !== null && new RegExp(`\\bREBASE_${m[1]}\\b`).test(required[1]);
            if (!fallsBack && !namesIt) missing.push({ line: i + 1, name: `CORABASE_${m[1]}` });
        }
    });
    return missing;
}

test("the reader finds an interpolation that does not know the old name, and passes one that does", () => {
    assert.deepEqual(
        interpolationsWithoutLegacyName("  image: corabase/server:${CORABASE_VERSION:-latest}\n"),
        [{ line: 1, name: "CORABASE_VERSION" }]
    );
    assert.deepEqual(
        interpolationsWithoutLegacyName("  #   CORABASE_SERVICE_KEY: ${CORABASE_SERVICE_KEY}\n"),
        [{ line: 1, name: "CORABASE_SERVICE_KEY" }]
    );
    assert.deepEqual(
        interpolationsWithoutLegacyName("  K: ${CORABASE_SERVICE_KEY:?set CORABASE_SERVICE_KEY to a random string}\n"),
        [{ line: 1, name: "CORABASE_SERVICE_KEY" }]
    );
    // The same name, not any REBASE_ variable.
    assert.equal(interpolationsWithoutLegacyName("a: ${CORABASE_VERSION:-${REBASE_PROVISION:-x}}").length, 1);
    assert.equal(interpolationsWithoutLegacyName("a: ${CORABASE_SERVICE_KEY:?was REBASE_SERVICE_KEY_OLD}").length, 1);
    assert.deepEqual(interpolationsWithoutLegacyName(
        "  image: corabase/server:${CORABASE_VERSION:-${REBASE_VERSION:-latest}}\n" +
        "  K: ${CORABASE_SERVICE_KEY:?set CORABASE_SERVICE_KEY (a .env from before the rename calls it REBASE_SERVICE_KEY)}\n" +
        "  #     FROM corabase/server:${CORABASE_VERSION}\n"
    ), []);
});

for (const rel of COMPOSE_FILES) {
    test(`${rel}: every \${CORABASE_X} falls back to \${REBASE_X}, or names it when required`, () => {
        const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
        const count = [...text.matchAll(/\$\{CORABASE_[A-Z0-9_]+/g)].length;
        assert.ok(count >= 7, `only ${count} CORABASE_ interpolation(s) in ${rel}: the file changed shape`);
        const missing = interpolationsWithoutLegacyName(text);
        assert.deepEqual(missing, [], missing.map(m => `${rel}:${m.line} ${m.name}`).join("\n"));
    });
}

// ── docker compose config ────────────────────────────────────────────────────

const hasCompose = spawnSync("docker", ["compose", "version"], { encoding: "utf8" }).status === 0;
const composeSkip = hasCompose ? false : "docker compose is not installed";

const BASE = {
    POSTGRES_PASSWORD: "pg-password",
    JWT_SECRET: "j".repeat(40),
    CORS_ORIGINS: "http://localhost:8080"
};

const REQUIRED = {
    CORABASE_SERVICE_KEY: "n".repeat(40),
    CORABASE_ADMIN_EMAIL: "new@example.com",
    CORABASE_ADMIN_PASSWORD: "new-password-123"
};

/**
 * The `api` service as Compose resolves it from a `.env` holding `env`, or the
 * error it stops with. `shell` is what the process running Compose exports.
 */
function resolve(env, shell = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "selfhost-env-"));
    const envFile = path.join(dir, ".env");
    fs.writeFileSync(envFile, Object.entries(env).map(([k, v]) => `${k}=${v}\n`).join(""));
    // Only PATH and HOME from here: a CORABASE_* or REBASE_* variable in the
    // shell running the tests would be read ahead of the file.
    const result = spawnSync(
        "docker",
        ["compose", "-f", COMPOSE, "--env-file", envFile, "config", "--format", "json"],
        { encoding: "utf8", env: { PATH: process.env.PATH, HOME: process.env.HOME, ...shell } }
    );
    if (result.status !== 0) return { error: result.stderr };
    return { api: JSON.parse(result.stdout).services.api };
}

test("the optional settings of a pre-rename .env are honoured", { skip: composeSkip }, () => {
    const { api, error } = resolve({
        ...BASE,
        ...REQUIRED,
        REBASE_VERSION: "0.38.2",
        REBASE_MIGRATE_ON_BOOT: "none",
        REBASE_PROVISION: "false",
        REBASE_BUNDLE_DIR: "/srv/old-bundle"
    });
    assert.equal(error, undefined, error);
    assert.equal(api.image, "corabase/server:0.38.2");
    assert.equal(api.environment.CORABASE_MIGRATE_ON_BOOT, "none");
    assert.equal(api.environment.CORABASE_PROVISION, "false");
    assert.deepEqual(api.volumes.map(v => v.source), ["/srv/old-bundle"]);
});

test("a .env with only the new names resolves, and the new name wins when both are set", { skip: composeSkip }, () => {
    const alone = resolve({ ...BASE, ...REQUIRED });
    assert.equal(alone.error, undefined, alone.error);
    assert.equal(alone.api.image, "corabase/server:latest");
    assert.equal(alone.api.environment.CORABASE_SERVICE_KEY, REQUIRED.CORABASE_SERVICE_KEY);
    assert.equal(alone.api.environment.CORABASE_MIGRATE_ON_BOOT, "ensure");
    assert.equal(alone.api.environment.CORABASE_PROVISION, "true");
    assert.match(alone.api.volumes[0].source, /dist-bundle$/);

    const both = resolve({
        ...BASE,
        ...REQUIRED,
        CORABASE_VERSION: "0.41.0",
        CORABASE_PROVISION: "true",
        CORABASE_MIGRATE_ON_BOOT: "ensure",
        REBASE_SERVICE_KEY: "o".repeat(40),
        REBASE_ADMIN_EMAIL: "old@example.com",
        REBASE_VERSION: "0.38.2",
        REBASE_PROVISION: "false",
        REBASE_MIGRATE_ON_BOOT: "none"
    });
    assert.equal(both.error, undefined, both.error);
    assert.equal(both.api.image, "corabase/server:0.41.0");
    assert.equal(both.api.environment.CORABASE_SERVICE_KEY, REQUIRED.CORABASE_SERVICE_KEY);
    assert.equal(both.api.environment.CORABASE_ADMIN_EMAIL, "new@example.com");
    assert.equal(both.api.environment.CORABASE_PROVISION, "true");
    assert.equal(both.api.environment.CORABASE_MIGRATE_ON_BOOT, "ensure");
});

test("a required value missing under the new name stops Compose, naming both spellings", { skip: composeSkip }, () => {
    for (const missing of Object.keys(REQUIRED)) {
        const legacy = missing.replace(/^CORABASE_/, "REBASE_");
        const rest = Object.fromEntries(Object.entries(REQUIRED).filter(([name]) => name !== missing));

        const neither = resolve({ ...BASE, ...rest });
        assert.ok(neither.error, `${missing} unset under both names, and Compose resolved the file`);
        assert.match(neither.error, new RegExp(`set ${missing} `), neither.error);

        // Only the old name in the file: still a stop, and the message says
        // which line to rename.
        const oldOnly = resolve({ ...BASE, ...rest, [legacy]: "old-value-123456" });
        assert.ok(oldOnly.error, `${legacy} alone resolved; the test above no longer describes the file`);
        assert.match(oldOnly.error, new RegExp(`set ${missing} `), oldOnly.error);
        assert.match(oldOnly.error, new RegExp(`\\b${legacy}\\b`), oldOnly.error);
    }
});

test("what quickstart.sh exports reaches Compose ahead of a pre-rename .env", { skip: composeSkip }, () => {
    const { api, error } = resolve(
        { ...BASE, REBASE_SERVICE_KEY: "s".repeat(40), REBASE_ADMIN_EMAIL: "old@example.com", REBASE_ADMIN_PASSWORD: "old-password-123", REBASE_VERSION: "0.38.2" },
        { CORABASE_SERVICE_KEY: "s".repeat(40), CORABASE_ADMIN_EMAIL: "old@example.com", CORABASE_ADMIN_PASSWORD: "old-password-123" }
    );
    assert.equal(error, undefined, error);
    assert.equal(api.environment.CORABASE_SERVICE_KEY, "s".repeat(40));
    assert.equal(api.environment.CORABASE_ADMIN_EMAIL, "old@example.com");
    assert.equal(api.environment.CORABASE_ADMIN_PASSWORD, "old-password-123");
    assert.equal(api.image, "corabase/server:0.38.2");
});

// ── quickstart.sh ────────────────────────────────────────────────────────────

/**
 * A copy of the stack in a temp project, a kept `.env`, and a `docker` that
 * records how it was called, and with which of the three required values,
 * instead of starting anything.
 */
function quickstartProject(envText) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "selfhost-quickstart-"));
    const here = path.join(root, "infra/docker");
    fs.mkdirSync(here, { recursive: true });
    fs.copyFileSync(QUICKSTART, path.join(here, "quickstart.sh"));
    fs.copyFileSync(COMPOSE, path.join(here, "docker-compose.selfhost.yml"));
    fs.writeFileSync(path.join(here, ".env"), envText);

    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    const log = path.join(root, "docker.log");
    fs.writeFileSync(
        path.join(bin, "docker"),
        "#!/bin/bash\n" +
        `{ echo "args: $*"; for n in CORABASE_SERVICE_KEY CORABASE_ADMIN_EMAIL CORABASE_ADMIN_PASSWORD; do echo "$n=[\${!n-<unset>}]"; done; } >> ${JSON.stringify(log)}\n` +
        "exit 0\n",
        { mode: 0o755 }
    );
    return {
        root,
        envFile: path.join(here, ".env"),
        run: (env = {}) => {
            fs.rmSync(log, { force: true });
            return spawnSync("bash", [path.join(here, "quickstart.sh"), "-d"], {
                encoding: "utf8",
                env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, HOME: process.env.HOME, ...env }
            });
        },
        /** The stand-in's record of the `compose … up` call: its arguments and the three values. */
        up: () => {
            const text = fs.existsSync(log) ? fs.readFileSync(log, "utf8") : "";
            const at = text.lastIndexOf("args: compose -f");
            return at === -1 ? "" : text.slice(at);
        }
    };
}

const bundleAt = dir => {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "manifest.json"), "{}");
};

test("quickstart.sh keeps a pre-rename .env, passes its three required values on, and says so", () => {
    const envText =
        "POSTGRES_PASSWORD=p\nJWT_SECRET=j\nREBASE_SERVICE_KEY=0123abcd\nCORS_ORIGINS=http://localhost:8080\n" +
        "REBASE_ADMIN_EMAIL=admin@example.com\nREBASE_ADMIN_PASSWORD=pw-0123456789\nREBASE_VERSION=latest\nPORT=8080\n";
    const project = quickstartProject(envText);
    bundleAt(path.join(project.root, "dist-bundle"));
    const result = project.run();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /Using the existing docker\/\.env/);

    const up = project.up();
    assert.match(up, /^args: compose -f \S+docker-compose\.selfhost\.yml --env-file \S+\.env up -d$/m);
    assert.match(up, /^CORABASE_SERVICE_KEY=\[0123abcd\]$/m);
    assert.match(up, /^CORABASE_ADMIN_EMAIL=\[admin@example\.com\]$/m);
    assert.match(up, /^CORABASE_ADMIN_PASSWORD=\[pw-0123456789\]$/m);

    // It names what it found and what it did about it.
    assert.match(result.stdout, /names from before the rename to Corabase: .*REBASE_ADMIN_EMAIL.*REBASE_SERVICE_KEY.*REBASE_VERSION/);
    assert.match(result.stdout, /Compose requires REBASE_SERVICE_KEY, REBASE_ADMIN_EMAIL, REBASE_ADMIN_PASSWORD under the current name/);
    assert.match(result.stdout, /Rename those lines/);
    // The kept file is kept: byte for byte.
    assert.equal(fs.readFileSync(project.envFile, "utf8"), envText);
});

test("quickstart.sh reads a quoted value, a trailing comment and a later assignment as Compose does", () => {
    const project = quickstartProject(
        "REBASE_SERVICE_KEY=first\nREBASE_SERVICE_KEY=\"quoted key\"\n" +
        "export REBASE_ADMIN_EMAIL=admin@example.com   # the first account\n" +
        "REBASE_ADMIN_PASSWORD='p#ss word'\r\n"
    );
    bundleAt(path.join(project.root, "dist-bundle"));
    const result = project.run();
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const up = project.up();
    assert.match(up, /^CORABASE_SERVICE_KEY=\[quoted key\]$/m);
    assert.match(up, /^CORABASE_ADMIN_EMAIL=\[admin@example\.com\]$/m);
    assert.match(up, /^CORABASE_ADMIN_PASSWORD=\[p#ss word\]$/m);
});

test("quickstart.sh passes nothing on, and says nothing, when the .env names the values the current way", () => {
    for (const envText of [
        "POSTGRES_PASSWORD=p\nCORABASE_SERVICE_KEY=k\nCORABASE_ADMIN_EMAIL=a@example.com\nCORABASE_ADMIN_PASSWORD=pw\nCORABASE_VERSION=latest\n",
        // Both spellings: the file's own CORABASE_ line is what Compose reads.
        "POSTGRES_PASSWORD=p\nCORABASE_SERVICE_KEY=k\nREBASE_SERVICE_KEY=old\nCORABASE_ADMIN_EMAIL=a@example.com\nCORABASE_ADMIN_PASSWORD=pw\n"
    ]) {
        const project = quickstartProject(envText);
        bundleAt(path.join(project.root, "dist-bundle"));
        const result = project.run();
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.doesNotMatch(result.stdout + result.stderr, /REBASE_/);
        assert.match(project.up(), /^CORABASE_SERVICE_KEY=\[<unset>\]$/m);
        assert.match(project.up(), /^CORABASE_ADMIN_EMAIL=\[<unset>\]$/m);
    }
});

test("quickstart.sh leaves a value the shell already exports under the current name alone", () => {
    const project = quickstartProject("REBASE_SERVICE_KEY=from-file\nREBASE_ADMIN_EMAIL=file@example.com\nREBASE_ADMIN_PASSWORD=pw-file\n");
    bundleAt(path.join(project.root, "dist-bundle"));
    const result = project.run({ CORABASE_SERVICE_KEY: "from-shell", REBASE_ADMIN_EMAIL: "shell@example.com" });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const up = project.up();
    assert.match(up, /^CORABASE_SERVICE_KEY=\[from-shell\]$/m);
    // Compose reads the shell before the file, under either name.
    assert.match(up, /^CORABASE_ADMIN_EMAIL=\[shell@example\.com\]$/m);
    assert.match(up, /^CORABASE_ADMIN_PASSWORD=\[pw-file\]$/m);
    assert.doesNotMatch(result.stdout, /Compose requires REBASE_SERVICE_KEY/);
});

test("quickstart.sh finds the bundle through REBASE_BUNDLE_DIR", () => {
    const project = quickstartProject("POSTGRES_PASSWORD=p\nCORABASE_SERVICE_KEY=k\n");
    const elsewhere = path.join(project.root, "elsewhere");
    bundleAt(elsewhere);

    const result = project.run({ REBASE_BUNDLE_DIR: elsewhere });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(project.up(), /^args: compose -f/);

    // The new name wins when both are set.
    const wrong = project.run({ REBASE_BUNDLE_DIR: elsewhere, CORABASE_BUNDLE_DIR: path.join(project.root, "absent") });
    assert.equal(wrong.status, 1, wrong.stdout + wrong.stderr);
    assert.match(wrong.stderr, /No bundle at .*absent/);
    assert.equal(project.up(), "");
});
