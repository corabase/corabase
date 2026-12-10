/**
 * The release smoke waits until every package's tarball downloads, not just
 * until `npm view` lists the version: 0.32.0 and 0.42.0 both failed in the
 * minutes between the two. These pin that decision, the half of it that never
 * meets the network.
 *
 * Run: node --test tooling/scripts/test/wait-for-npm-tarballs.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";

import { tarballReady, waitForTarballs } from "../wait-for-npm-tarballs.mjs";

const tarballOf = (name, version) => `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`;

/** A fake registry: `listed` names have a version document, `downloadable` ones also a tarball. */
function registry({ listed, downloadable }) {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
        calls.push(`${init.method ?? "GET"} ${url}`);
        const tarball = /\/-\/[^/]+\.tgz$/.test(url);
        if (tarball) {
            const name = [...downloadable].find(n => tarballOf(n, "1.2.3") === url);
            return { status: name ? 200 : 404, ok: Boolean(name) };
        }
        const name = url.replace("https://registry.npmjs.org/", "").replace(/\/1\.2\.3$/, "");
        if (!listed.has(name)) return { status: 404, ok: false, json: async () => ({}) };
        return { status: 200, ok: true, json: async () => ({ version: "1.2.3", dist: { tarball: tarballOf(name, "1.2.3") } }) };
    };
    return { fetchImpl, calls };
}

test("a listed version whose tarball downloads is ready", async () => {
    const { fetchImpl } = registry({ listed: new Set(["@corabase/cli"]), downloadable: new Set(["@corabase/cli"]) });
    assert.deepEqual(await tarballReady("@corabase/cli", "1.2.3", { fetchImpl }), { ready: true, why: "tarball downloadable" });
});

test("a listed version whose tarball still answers 404 is not ready: the 0.42.0 failure", async () => {
    const { fetchImpl } = registry({ listed: new Set(["@corabase/cli"]), downloadable: new Set() });
    assert.deepEqual(await tarballReady("@corabase/cli", "1.2.3", { fetchImpl }),
        { ready: false, why: "listed, but its tarball answers 404" });
});

test("a version npm does not list yet is not ready, and its tarball is not asked for", async () => {
    const { fetchImpl, calls } = registry({ listed: new Set(), downloadable: new Set() });
    assert.deepEqual(await tarballReady("@corabase/cli", "1.2.3", { fetchImpl }), { ready: false, why: "version not listed yet" });
    assert.ok(calls.every(c => !c.endsWith(".tgz")), calls.join("\n"));
});

test("a document for another version, a missing tarball field or a network error is not ready", async () => {
    const other = async () => ({ status: 200, ok: true, json: async () => ({ version: "1.2.2", dist: { tarball: "x" } }) });
    assert.equal((await tarballReady("p", "1.2.3", { fetchImpl: other })).ready, false);
    const bare = async () => ({ status: 200, ok: true, json: async () => ({ version: "1.2.3", dist: {} }) });
    assert.deepEqual(await tarballReady("p", "1.2.3", { fetchImpl: bare }), { ready: false, why: "listed with no tarball" });
    const down = async () => { throw new Error("ECONNRESET"); };
    assert.match((await tarballReady("p", "1.2.3", { fetchImpl: down })).why, /ECONNRESET/);
});

test("the wait polls until the late tarball appears, asking again only for what is missing", async () => {
    const downloadable = new Set(["@corabase/client"]);
    const { fetchImpl, calls } = registry({ listed: new Set(["@corabase/client", "@corabase/cli"]), downloadable });
    const sleeps = [];
    const lines = [];
    const missing = await waitForTarballs(["@corabase/client", "@corabase/cli"], "1.2.3", {
        attempts: 5,
        intervalMs: 1000,
        fetchImpl,
        sleep: async ms => { sleeps.push(ms); if (sleeps.length === 2) downloadable.add("@corabase/cli"); },
        log: line => lines.push(line)
    });
    assert.deepEqual(missing, []);
    assert.deepEqual(sleeps, [1000, 1000]);
    assert.equal(calls.filter(c => c.includes("@corabase/client")).length, 2, "client was asked once (document + tarball)");
    assert.match(lines[0], /waiting for 1 of 2 .*@corabase\/cli \(listed, but its tarball answers 404\)/);
    assert.match(lines.at(-1), /all 2 packages at 1\.2\.3 are downloadable \(attempt 3\/5\)/);
});

test("the wait gives up after its attempts, naming each package still missing and why", async () => {
    const { fetchImpl } = registry({ listed: new Set(["@corabase/cli"]), downloadable: new Set() });
    let slept = 0;
    const missing = await waitForTarballs(["@corabase/cli", "@corabase/server-postgres"], "1.2.3", {
        attempts: 3, intervalMs: 0, fetchImpl, sleep: async () => { slept++; }, log: () => {}
    });
    assert.deepEqual(missing, [
        { name: "@corabase/cli", why: "listed, but its tarball answers 404" },
        { name: "@corabase/server-postgres", why: "version not listed yet" }
    ]);
    assert.equal(slept, 2, "no sleep after the last attempt");
});
