#!/usr/bin/env node
/**
 * Wait until every package at a version can be downloaded from npm, not just
 * looked up.
 *
 *     node tooling/scripts/wait-for-npm-tarballs.mjs --version 0.42.0 \
 *       $(node tooling/scripts/publishable-packages.mjs)
 *
 * After a publish, npm answers in two places, and they don't agree for a while.
 * The version document (what `npm view` reads) lists the new version within
 * seconds. The tarball it names, the file `npx` and `npm install` actually
 * download, can answer 404 for minutes longer. 0.32.0 and 0.42.0 both lost
 * their release smoke to this. In each, the largest tarballs (`cli`, then
 * `cli` and `server-postgres`) 404'd for about 12 minutes after `npm view`
 * listed them, including from the origin with the CDN bypassed. A wait on
 * `npm view` alone let `npx @corabase/cli@<version> init` run into the 404.
 *
 * So a package is ready only when its version document answers AND a HEAD
 * request for the tarball it names answers 200. The tarball URL is requested
 * exactly as npm clients request it, so a 404 the CDN has cached is seen here
 * the same way an install would see it.
 *
 * Polls every `--interval` seconds (default 30), up to `--attempts` times
 * (default 40, so 20 minutes). Exits 0 when every package is ready, 1 when the
 * attempts run out (listing what is still missing and why), 2 on a usage error.
 */
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const REGISTRY = "https://registry.npmjs.org";

/**
 * `{ ready: boolean, why: string }` for one package at one version.
 *
 * `fetchImpl` is injectable so the decision can be tested without a network.
 */
export async function tarballReady(name, version, { fetchImpl = fetch, registry = REGISTRY } = {}) {
    let doc;
    try {
        const res = await fetchImpl(`${registry}/${name}/${version}`, {
            headers: { accept: "application/json", "cache-control": "no-cache" }
        });
        if (res.status === 404) return { ready: false, why: "version not listed yet" };
        if (!res.ok) return { ready: false, why: `version lookup answered ${res.status}` };
        doc = await res.json();
    } catch (err) {
        return { ready: false, why: `version lookup failed (${err instanceof Error ? err.message : String(err)})` };
    }
    if (!doc || doc.version !== version) return { ready: false, why: "version not listed yet" };
    const tarball = doc.dist?.tarball;
    if (typeof tarball !== "string" || tarball === "") return { ready: false, why: "listed with no tarball" };

    try {
        const res = await fetchImpl(tarball, { method: "HEAD" });
        if (res.status === 200) return { ready: true, why: "tarball downloadable" };
        return { ready: false, why: `listed, but its tarball answers ${res.status}` };
    } catch (err) {
        return { ready: false, why: `tarball request failed (${err instanceof Error ? err.message : String(err)})` };
    }
}

/**
 * Poll until every package is ready or the attempts run out.
 * Returns the packages still not ready (empty when all are), each with its reason.
 */
export async function waitForTarballs(names, version, {
    attempts = 40,
    intervalMs = 30_000,
    fetchImpl = fetch,
    sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
    log = line => console.log(line)
} = {}) {
    let pending = [...names];
    let missing = [];
    for (let attempt = 1; attempt <= attempts; attempt++) {
        const results = await Promise.all(pending.map(async name => ({ name, ...(await tarballReady(name, version, { fetchImpl })) })));
        missing = results.filter(r => !r.ready);
        if (missing.length === 0) {
            log(`✓ all ${names.length} packages at ${version} are downloadable (attempt ${attempt}/${attempts})`);
            return [];
        }
        // A package that was ready once stays ready: only the rest are asked again.
        pending = missing.map(r => r.name);
        log(`waiting for ${missing.length} of ${names.length} at ${version} (${attempt}/${attempts}): ` +
            missing.map(r => `${r.name} (${r.why})`).join(", "));
        if (attempt < attempts) await sleep(intervalMs);
    }
    return missing.map(({ name, why }) => ({ name, why }));
}

function parseArgs(argv) {
    const names = [];
    let version = "";
    let attempts = 40;
    let interval = 30;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === "--version") version = argv[++i] ?? "";
        else if (arg === "--attempts") attempts = Number(argv[++i]);
        else if (arg === "--interval") interval = Number(argv[++i]);
        else if (arg.startsWith("-")) return null;
        else names.push(arg);
    }
    const valid = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)
        && names.length > 0
        && names.every(n => /^(@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(n))
        && Number.isInteger(attempts) && attempts > 0
        && Number.isFinite(interval) && interval >= 0;
    return valid ? { names, version, attempts, interval } : null;
}

async function main() {
    const args = parseArgs(process.argv.slice(2));
    if (!args) {
        console.error("usage: wait-for-npm-tarballs.mjs --version <x.y.z> [--attempts N] [--interval SECONDS] <package> [<package> …]");
        process.exit(2);
    }
    const missing = await waitForTarballs(args.names, args.version, {
        attempts: args.attempts,
        intervalMs: args.interval * 1000
    });
    if (missing.length > 0) {
        console.error(`::error::Still not downloadable from npm at ${args.version} after ${args.attempts} attempts: ` +
            missing.map(m => `${m.name} (${m.why})`).join(", "));
        process.exit(1);
    }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
    await main();
}
