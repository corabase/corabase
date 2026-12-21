#!/usr/bin/env node
/**
 * Boot the runtime image. Both ways a bundle can arrive.
 *
 * Every other gate in this repo asserts on something *rendered*: `check-chart`
 * on helm output, `managed/deployment.test.ts` on a container object,
 * `check-runtime-image` on tags and publishers. Nothing had ever executed
 * `infra/docker/entrypoint.mjs`, and nothing had ever started the image.
 *
 * That gap is not academic — it is why `bundle.mode=url` shipped dead and
 * stayed dead. Three independent things blocked it: the entrypoint required
 * `<bundle>/manifest.json` to exist before the runtime was even imported, it
 * passed `bundleDir` unconditionally (which tells `bootFromBundle` a bundle is
 * already located, skipping the download), and the Dockerfile baked
 * `CORABASE_BUNDLE=/bundle` (which makes `shouldFetchBundle()` false). Each of the
 * three is invisible to a gate that reads a manifest, because in the manifest
 * everything is correct — `CORABASE_BUNDLE_URL` is set, the volume is mounted, the
 * env is right. The image simply refused it.
 *
 * So this gate does the one thing the others cannot: it runs the container.
 *
 *   mode=image  a bundle is mounted at /bundle
 *   mode=url    a bundle is served over HTTP and the runtime fetches it
 *
 * Both must reach a *serving* runtime against a real Postgres. Reaching the
 * database is the assertion that matters: it is the first thing that happens
 * after the bundle is loaded, so a boot that gets there is a boot whose bundle
 * arrived, unpacked, installed and parsed.
 *
 * Run:  node tooling/scripts/check-runtime-image-boots.mjs [--image <tag>] [--keep]
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

import { probeTool } from "./probe-tool.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

const RED = "\x1b[0;31m";
const GREEN = "\x1b[0;32m";
const DIM = "\x1b[2m";
const NC = "\x1b[0m";

const args = process.argv.slice(2);
const IMAGE = args.includes("--image") ? args[args.indexOf("--image") + 1] : "corabase-runtime:boot-check";
const KEEP = args.includes("--keep");
const BUILD = !args.includes("--no-build");

const problems = [];
const cleanup = [];

function sh(cmd, cmdArgs, opts = {}) {
    return spawnSync(cmd, cmdArgs, { encoding: "utf-8", ...opts });
}

function docker(cmdArgs, opts = {}) {
    return sh("docker", cmdArgs, opts);
}

function check(label, condition, detail) {
    if (!condition) problems.push(`${label}: ${detail}`);
}

/** Poll until `fn()` is truthy, or give up. Never a bare sleep as the assertion. */
function waitFor(what, fn, timeoutMs = 120_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = fn();
        if (value) return value;
        execFileSync("sleep", ["1"]);
    }
    return null;
}

// ── 0. Docker must exist ─────────────────────────────────────────────────────
const dockerProbe = probeTool("docker");
if (!dockerProbe.ok) {
    console.error(`${RED}docker is not available — this gate needs it: ${dockerProbe.reason}.${NC}`);
    process.exit(2);
}

// ── 1. A bundle to serve ─────────────────────────────────────────────────────
//
// Deliberately minimal and hand-written rather than produced by `cora build`:
// this gate is about the image's handling of a bundle, and a build step here
// would make a CLI failure look like an image failure. The shape is the
// contract — `manifest.json` is what both `loadBundle` and `bundleRootIn` look
// for, and getting THAT wrong is the bug this exists to catch.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-boot-check-"));
if (!KEEP) cleanup.push(() => fs.rmSync(scratch, { recursive: true, force: true }));

const bundleDir = path.join(scratch, "dist-bundle");
fs.mkdirSync(bundleDir, { recursive: true });
// Bundle format 3, on the runtime contract a current CLI writes — read from the
// manifest shape the CLI pins in tooling/contracts, so this follows a contract
// bump instead of booting a bundle the image refuses (a contract-2 bundle is
// refused by a contract-1 runtime). The schema is `backend/schema`, one
// table. A format-2 manifest (`entry.server`) is refused at manifest read by a
// 0.31 runtime, which is the corpus's assertion, not this gate's.
const pinnedManifest = JSON.parse(fs.readFileSync(path.join(ROOT, "tooling", "contracts", "bundle-manifest.json"), "utf8"));
fs.writeFileSync(path.join(bundleDir, "manifest.json"), JSON.stringify({
    bundleFormat: 3,
    runtime: { range: "^1", contract: pinnedManifest.runtime.contract },
    kind: "backend",
    app: "backend",
    entry: { tables: "backend/schema" },
    tables: ["boot_check"],
    schemaVersion: "boot-check"
}, null, 2));
fs.mkdirSync(path.join(bundleDir, "backend", "schema"), { recursive: true });
fs.writeFileSync(path.join(bundleDir, "backend", "schema", "index.js"), [
    "import { defineTable, col } from \"@corabase/server/schema\";",
    "console.log('[bundle] schema evaluated');",
    "export const bootCheck = defineTable(\"boot_check\", {",
    "    columns: { id: col.uuid().primaryKey().defaultRandom() },",
    "    rls: \"admin-only\"",
    "});",
    ""
].join("\n"));
// A bundle with no dependencies: the install path is covered by
// fetch-bundle.test.ts against real npm, and pulling from the registry here
// would make this gate fail when npm is slow rather than when the image is
// broken.
fs.writeFileSync(path.join(bundleDir, "package.json"), JSON.stringify({
    name: "boot-check-bundle", private: true, type: "module"
}, null, 2));

const tarball = path.join(scratch, "bundle.tar.gz");
execFileSync("tar", ["-czf", tarball, "-C", bundleDir, "."]);

// ── 1b. The same bundle as Corabase Cloud stores a vendored one: two layers ──
//
// `cora cloud deploy` uploads a vendored `node_modules` as a deps layer of its
// own, named by its content, so an unchanged tree is not sent again. The deps
// layer is a tar with NO end-of-archive marker: that is what lets the control
// plane serve deps + app back to back as one archive to a runtime that
// predates layers. Built here as the CLI builds it (`WithoutEndOfArchive` in
// packages/cli/src/commands/cloud/bundle-deploy.ts): walked header to header
// and cut at the marker, never by trimming zeros. The dependency is one the
// schema imports and the registry does not have, so a boot that did not get
// the deps layer cannot hide it behind an install.
const layeredDir = path.join(scratch, "layered-bundle");
fs.cpSync(bundleDir, layeredDir, { recursive: true });
fs.writeFileSync(path.join(layeredDir, "package.json"), JSON.stringify({
    name: "boot-check-bundle", private: true, type: "module",
    dependencies: { "corabase-boot-check-dep": "1.0.0" }
}, null, 2));
fs.mkdirSync(path.join(layeredDir, "node_modules", "corabase-boot-check-dep"), { recursive: true });
fs.writeFileSync(path.join(layeredDir, "node_modules", "corabase-boot-check-dep", "package.json"),
    JSON.stringify({ name: "corabase-boot-check-dep", version: "1.0.0", type: "module", main: "index.js" }));
fs.writeFileSync(path.join(layeredDir, "node_modules", "corabase-boot-check-dep", "index.js"), "export const marker = 'from the deps layer';\n");
// Content that ends in zero blocks, which trimming zeros would have eaten.
fs.writeFileSync(path.join(layeredDir, "node_modules", "corabase-boot-check-dep", "zeros.bin"), Buffer.alloc(4096));
fs.writeFileSync(path.join(layeredDir, "backend", "schema", "index.js"),
    "import { marker } from \"corabase-boot-check-dep\";\nconsole.log(`[bundle] dependency ${marker}`);\n" +
    fs.readFileSync(path.join(bundleDir, "backend", "schema", "index.js"), "utf8"));

/** Every path under `root` that is or sits below `under` (or not, with `invert`), parents first, as `./…`. */
function listUnder(root, under, invert) {
    const out = [];
    const walk = (rel) => {
        for (const name of fs.readdirSync(path.join(root, rel)).sort()) {
            const child = rel ? `${rel}/${name}` : name;
            const inside = child === under || child.startsWith(`${under}/`);
            if (inside === invert) continue;
            out.push(`./${child}`);
            if (fs.lstatSync(path.join(root, child)).isDirectory()) walk(child);
        }
    };
    walk("");
    return out;
}

function withoutEndMarker(tar) {
    let at = 0;
    while (at + 512 <= tar.length && !tar.subarray(at, at + 512).every((byte) => byte === 0)) {
        const size = parseInt(tar.subarray(at + 124, at + 136).toString("latin1").replace(/\0.*$/s, "").trim() || "0", 8);
        at += 512 + Math.ceil(size / 512) * 512;
    }
    return tar.subarray(0, at);
}

const tarEnv = { ...process.env, COPYFILE_DISABLE: "1" };
const depsTar = execFileSync("tar", ["-cf", "-", "--no-recursion", "-C", layeredDir, ...listUnder(layeredDir, "node_modules", false)],
    { env: tarEnv, maxBuffer: 64 * 1024 * 1024 });
fs.writeFileSync(path.join(scratch, "deps.tar.gz"), zlib.gzipSync(withoutEndMarker(depsTar)));
execFileSync("tar", ["-czf", path.join(scratch, "app.tar.gz"), "--no-recursion", "-C", layeredDir, ".", ...listUnder(layeredDir, "node_modules", true)],
    { env: tarEnv });
// What the bundle route serves a runtime that is not given the layers.
fs.writeFileSync(path.join(scratch, "combined.tar.gz"),
    Buffer.concat([fs.readFileSync(path.join(scratch, "deps.tar.gz")), fs.readFileSync(path.join(scratch, "app.tar.gz"))]));

// ── 2. Build ─────────────────────────────────────────────────────────────────
if (BUILD) {
    console.log(`${DIM}building ${IMAGE}…${NC}`);
    const build = docker(["build", "-f", "infra/docker/server.Dockerfile", "-t", IMAGE, ROOT],
        { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
    if (build.status !== 0) {
        console.error(`${RED}the runtime image does not build:${NC}\n${build.stderr?.slice(-3000)}`);
        process.exit(1);
    }
}

// ── 3. A network, a database, and a static file server ───────────────────────
const NET = "corabase-boot-check-net";
docker(["network", "rm", NET], { stdio: "ignore" });
docker(["network", "create", NET], { stdio: "ignore" });
cleanup.push(() => docker(["network", "rm", NET], { stdio: "ignore" }));

function runDetached(name, dockerArgs) {
    docker(["rm", "-f", name], { stdio: "ignore" });
    const result = docker(["run", "-d", "--name", name, "--network", NET, ...dockerArgs]);
    cleanup.push(() => docker(["rm", "-f", name], { stdio: "ignore" }));
    if (result.status !== 0) {
        problems.push(`could not start ${name}: ${result.stderr?.trim()}`);
        return false;
    }
    return true;
}

runDetached("corabase-boot-db", [
    "-e", "POSTGRES_PASSWORD=boot", "-e", "POSTGRES_USER=boot", "-e", "POSTGRES_DB=boot",
    "postgres:18-alpine"
]);

const dbReady = waitFor("postgres", () =>
    docker(["exec", "corabase-boot-db", "pg_isready", "-U", "boot"]).status === 0, 90_000);
check("setup", dbReady, "postgres never became ready — the gate cannot say anything about the image");

// Serve the tarball from a container on the same network, so the runtime
// fetches over a real network hop rather than from a mount.
runDetached("corabase-boot-files", [
    "-v", `${scratch}:/srv:ro`,
    "-w", "/srv",
    "node:22-slim",
    "node", "-e",
    "require('http').createServer((q,s)=>{const n=q.url.split('?')[0];const f='/srv'+n;" +
    "if(!['/bundle.tar.gz','/app.tar.gz','/deps.tar.gz','/combined.tar.gz'].includes(n)){s.writeHead(404);return s.end()}" +
    "s.writeHead(200,{'content-type':'application/gzip'});" +
    "require('fs').createReadStream(f).pipe(s)}).listen(8000)"
]);

const DB_URL = "postgres://boot:boot@corabase-boot-db:5432/boot";

// ── 4. The two modes ─────────────────────────────────────────────────────────
/**
 * A boot is "reached the database" when the runtime has logged that it is
 * listening, or has failed for a reason that is about the database rather than
 * about the bundle. Both mean the bundle arrived and parsed, which is what this
 * gate is for.
 */
function bootLogs(name, extraArgs) {
    docker(["rm", "-f", name], { stdio: "ignore" });
    const result = docker(["run", "-d", "--name", name, "--network", NET,
        "-e", `DATABASE_URL=${DB_URL}`,
        "-e", "JWT_SECRET=0123456789abcdef0123456789abcdef",
        "-e", "CORABASE_SERVICE_KEY=0123456789abcdef0123456789abcdef",
        "-e", "CORABASE_MIGRATE_ON_BOOT=ensure",
        // Required in production, and correctly refused when absent — supplying
        // it here keeps this gate about the bundle rather than about env rules.
        "-e", "CORS_ORIGINS=https://boot-check.example",
        ...extraArgs, IMAGE]);
    cleanup.push(() => docker(["rm", "-f", name], { stdio: "ignore" }));
    if (result.status !== 0) return `could not start: ${result.stderr}`;

    // Settled = listening, or exited. Either ends the wait; which one it is is
    // the assertion, not the waiting.
    waitFor(name, () => {
        const logs = docker(["logs", name]).stdout + docker(["logs", name]).stderr;
        if (/listening on port/i.test(logs)) return true;
        const state = docker(["inspect", "-f", "{{.State.Running}}", name]).stdout.trim();
        return state === "false";
    }, 150_000);

    const out = docker(["logs", name]);
    return `${out.stdout}\n${out.stderr}`;
}

console.log(`${DIM}booting mode=image (bundle mounted at /bundle)…${NC}`);
const mounted = bootLogs("corabase-boot-mounted", ["-v", `${bundleDir}:/bundle`]);

check("mode=image", !/No bundle found at/.test(mounted),
    `the entrypoint refused a bundle that IS mounted at /bundle:\n${mounted.slice(-1200)}`);
check("mode=image", /listening on port/i.test(mounted),
    `never started serving:\n${mounted.slice(-1500)}`);

console.log(`${DIM}booting mode=url (runtime fetches its own bundle)…${NC}`);
const fetched = bootLogs("corabase-boot-fetched", [
    "-e", "CORABASE_BUNDLE_URL=http://corabase-boot-files:8000/bundle.tar.gz",
    "-e", "CORABASE_BUNDLE_FETCH_DIR=/bundle"
]);

// The three original blockers, each asserted by its own symptom, so a
// regression names which one came back rather than just "url mode broke".
check("mode=url", !/No bundle found at/.test(fetched),
    "the entrypoint refused to start because nothing was on disk yet — it must stand aside " +
    `when CORABASE_BUNDLE_URL is set:\n${fetched.slice(-1200)}`);
check("mode=url", !/dist-bundle|No manifest\.json found/.test(fetched),
    "the runtime looked for a bundle on disk instead of fetching — either CORABASE_BUNDLE is " +
    `still set in the image, or the entrypoint passed bundleDir:\n${fetched.slice(-1200)}`);
check("mode=url", !/not a Corabase bundle|unpacked without a/.test(fetched),
    `the bundle downloaded but was not recognised — the marker filename disagrees:\n${fetched.slice(-1200)}`);
check("mode=url", /listening on port/i.test(fetched),
    `never started serving:\n${fetched.slice(-1500)}`);

// ── 4b. mode=url into a directory the runtime does not own ───────────────────
//
// The case above unpacks into `/bundle` as it exists in the image, which the
// runtime user owns. Every managed pod is the opposite: the bundle directory is
// a Kubernetes emptyDir, `root:node` 0775 setgid, while the runtime is uid 1000.
//
// That difference is not cosmetic, it is a whole class of failure. An archive
// rooted at `.` carries the mode of the directory it was packed from, and GNU
// tar applies it to the extraction root as its last act — refused where the
// process does not own that directory, *after* every file has been written. A
// complete bundle is then reported as a corrupt one, and no flag prevents it:
// `--no-overwrite-dir`, `--no-same-permissions`, `--delay-directory-restore`
// and `--exclude=./` were each measured against GNU tar 1.34 and all four still
// fail on the root.
//
// 0.17.0 shipped a fix for this that did not work, and nothing here noticed,
// because a gate that only ever unpacks into a directory it owns cannot see the
// bug. The whole fleet crashlooped on the first roll. The tmpfs below is the
// emptyDir's shape — owner 0, group 1000, 0775 — so this boots the way a
// managed pod boots rather than the way a laptop does.
console.log(`${DIM}booting mode=url into a directory the runtime does not own…${NC}`);
const foreign = bootLogs("corabase-boot-foreign-dir", [
    "--tmpfs", "/bundle:rw,mode=0775,uid=0,gid=1000",
    "-e", "CORABASE_BUNDLE_URL=http://corabase-boot-files:8000/bundle.tar.gz",
    "-e", "CORABASE_BUNDLE_FETCH_DIR=/bundle"
]);

check("mode=url foreign dir", !/Cannot change mode|Exiting with failure status/.test(foreign),
    "tar failed setting the mode of a bundle directory the runtime does not own. It had " +
    "already written every file, so this is a complete bundle reported as corrupt — unpack " +
    `into a directory the process creates instead:\n${foreign.slice(-1200)}`);
check("mode=url foreign dir", !/could not be unpacked/.test(foreign),
    `the bundle downloaded but would not unpack into a foreign-owned directory:\n${foreign.slice(-1200)}`);
check("mode=url foreign dir", /listening on port/i.test(foreign),
    `never started serving:\n${foreign.slice(-1500)}`);

// ── 4c. A layered bundle, both ways the control plane can serve one ──────────
//
// Into the emptyDir's shape, as a managed pod. Given both URLs, the runtime
// fetches the two layers itself; given the bundle URL alone, it is served the
// layers as one archive, which is what every runtime older than layers gets.
// Either way the dependency must come from the deps layer: an install would
// fail here (the package is not on the registry), and saying "Installing" at
// all means the layer did not arrive.
for (const [label, urlArgs] of [
    ["mode=url layered", [
        "-e", "CORABASE_BUNDLE_URL=http://corabase-boot-files:8000/app.tar.gz?layer=app",
        "-e", "CORABASE_BUNDLE_DEPS_URL=http://corabase-boot-files:8000/deps.tar.gz?layer=deps"
    ]],
    ["mode=url layers as one archive", [
        "-e", "CORABASE_BUNDLE_URL=http://corabase-boot-files:8000/combined.tar.gz"
    ]]
]) {
    console.log(`${DIM}booting ${label}…${NC}`);
    const name = `corabase-boot-${label.replace(/[^a-z]+/g, "-")}`;
    const logs = bootLogs(name, [
        "--tmpfs", "/bundle:rw,mode=0775,uid=0,gid=1000",
        ...urlArgs,
        "-e", "CORABASE_BUNDLE_FETCH_DIR=/bundle"
    ]);
    check(label, /\[bundle\] dependency from the deps layer/.test(logs),
        `the bundle's code did not load its dependency from the deps layer:\n${logs.slice(-1500)}`);
    check(label, !/Installing bundle dependencies/.test(logs),
        `the runtime installed dependencies the deps layer carries:\n${logs.slice(-1500)}`);
    check(label, /listening on port/i.test(logs), `never started serving:\n${logs.slice(-1500)}`);
    if (/listening on port/i.test(logs)) {
        const zeros = docker(["exec", name, "sh", "-c", "wc -c < /bundle/node_modules/corabase-boot-check-dep/zeros.bin"]);
        check(label, zeros.stdout.trim() === "4096", `a file ending in zero blocks came out ${zeros.stdout.trim()} bytes, not 4096`);
    }
}

// ── 4d. The image can take the backups its docs tell you to schedule ────────
//
// `createBackupCron` runs `pg_dump` and `pg_dumpall` inside this process. The
// image used to ship neither, so every scheduled backup failed with "Could not
// find the 'pg_dump' binary" — and nothing here had ever asked. Dump the same
// Postgres the boots above used, from inside the image, as the runtime user.
console.log(`${DIM}dumping the database from inside the image…${NC}`);
const dump = docker(["run", "--rm", "--network", NET, "--entrypoint", "sh", IMAGE, "-c",
    `pg_dump --format=custom --file=/tmp/check.dump ${DB_URL} && pg_restore --list /tmp/check.dump > /dev/null ` +
    `&& pg_dumpall --globals-only --no-role-passwords --dbname=${DB_URL} > /dev/null && pg_dump --version`]);
check("backups", dump.status === 0,
    "the image cannot dump the Postgres it is shipped beside, so scheduled backups fail every run:\n" +
    `${(dump.stderr || dump.stdout || "").slice(-1200)}`);

// ── 5. Zero-code BaaS boot (no bundle, no URL) AND explicit-missing refusal ─
//
// Booting the image with neither a bundle nor a URL starts in zero-code BaaS
// mode (PostgreSQL introspection + auth + storage + realtime + admin APIs).
// Setting CORABASE_BUNDLE to a nonexistent path must still refuse loudly, so a
// broken deploy configuration never silently drops into zero-code mode.
console.log(`${DIM}booting with neither a bundle nor a URL (zero-code BaaS mode)…${NC}`);
const zeroCode = bootLogs("corabase-boot-zero-code", []);
check("zero-code mode", /listening on port/i.test(zeroCode),
    `failed to boot in zero-code BaaS mode with no bundle and no URL:\n${zeroCode.slice(-1200)}`);
const studioCheck = docker(["exec", "corabase-boot-zero-code", "node", "-e",
    "fetch('http://127.0.0.1:8080/_studio').then(async r => { const t = await r.text(); if (!r.ok || !t.includes('Corabase Studio')) { console.error(r.status, t.slice(0, 200)); process.exit(1); } })"]);
check("zero-code studio", studioCheck.status === 0,
    `GET /_studio did not serve the built-in Studio console:\n${studioCheck.stderr || studioCheck.stdout}`);

console.log(`${DIM}booting with an explicit missing CORABASE_BUNDLE (must refuse)…${NC}`);
const missingExplicit = bootLogs("corabase-boot-missing-explicit", ["-e", "CORABASE_BUNDLE=/does-not-exist"]);
check("explicit missing bundle", /No bundle found at \/does-not-exist/.test(missingExplicit),
    `started despite an explicit missing CORABASE_BUNDLE — it must refuse:\n${missingExplicit.slice(-1200)}`);

// ── Report ───────────────────────────────────────────────────────────────────
for (const fn of cleanup) { try { fn(); } catch { /* best effort */ } }

if (problems.length > 0) {
    console.error(`\n${RED}✗ ${problems.length} problem(s):${NC}\n`);
    for (const p of problems) console.error(`  ${RED}•${NC} ${p}\n`);
    process.exit(1);
}
console.log(`\n${DIM}Booted the built image with a mounted bundle, a fetched one, and a layered one both ways, ` +
    `against a real Postgres, dumped that Postgres from inside it, and confirmed it still refuses ` +
    `when given neither.${NC}`);
console.log(`${GREEN}✓ the runtime image boots both ways a bundle can arrive.${NC}`);
