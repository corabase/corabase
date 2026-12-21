import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { execFileSync } from "child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
    readBundleManifest,
    bundleDeployBody,
    bundleCommit,
    packBundleForUpload,
    bundleArchiveEntries,
    declaredAppsFrom,
    deployHostsFrom,
    pendingHostNotices,
    depsLayerHash,
    packDepsLayer,
    packAndUploadBundle,
    WithoutEndOfArchive,
    tarEntrySize,
    type BundleUploadApi
} from "./bundle-deploy";
import type { CorabaseBundleManifest } from "@corabase/types";

let scratch: string;

beforeEach(() => {
    scratch = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-bundle-deploy-"));
});

afterEach(() => {
    fs.rmSync(scratch, { recursive: true,
force: true });
});

function bundleManifest(overrides: Partial<CorabaseBundleManifest> = {}): CorabaseBundleManifest {
    return {
        bundleFormat: 2,
        runtime: { range: "^1",
builtAgainst: "1.4.2",
contract: 1 },
        schemaVersion: "v1:abc",
        app: "backend",
        kind: "backend",
        entry: {},
        hooks: { native: false },
        deps: { declared: {} },
        build: { cli: "0.11.0",
node: "22",
createdAt: "2026-07-24T00:00:00Z" },
        ...overrides
    };
}

describe("readBundleManifest", () => {
    it("reads a valid manifest", () => {
        fs.writeFileSync(path.join(scratch, "manifest.json"), JSON.stringify(bundleManifest()));
        const m = readBundleManifest(scratch);
        expect(m.runtime.range).toBe("^1");
    });

    it("explains a missing manifest, pointing at cora build", () => {
        expect(() => readBundleManifest(scratch)).toThrow(/cora build/);
    });

    it("rejects a document that is not a bundle manifest", () => {
        fs.writeFileSync(path.join(scratch, "manifest.json"), JSON.stringify({ nope: true }));
        expect(() => readBundleManifest(scratch)).toThrow(/not a valid bundle manifest/);
    });

    it("reports malformed JSON", () => {
        fs.writeFileSync(path.join(scratch, "manifest.json"), "{ broken");
        expect(() => readBundleManifest(scratch)).toThrow(/not valid JSON/);
    });
});

describe("bundleDeployBody", () => {
    it("carries the manifest so the control plane can validate intake fast", () => {
        const body = bundleDeployBody({ projectId: "p1",
bundleId: "b1",
manifest: bundleManifest() });
        expect(body.projectId).toBe("p1");
        expect(body.bundleId).toBe("b1");
        expect((body.bundleManifest as CorabaseBundleManifest).schemaVersion).toBe("v1:abc");
        expect(body.client).toBe("cli");
    });

    it("defaults the app to the manifest's app, overridable", () => {
        expect(bundleDeployBody({ projectId: "p",
bundleId: "b",
manifest: bundleManifest({ app: "api" }) }).app).toBe("api");
        expect(bundleDeployBody({ projectId: "p",
bundleId: "b",
manifest: bundleManifest(),
app: "web" }).app).toBe("web");
    });

    it("passes the framework version and an optional message", () => {
        const body = bundleDeployBody({ projectId: "p",
bundleId: "b",
manifest: bundleManifest(),
message: "ship it" });
        expect(body.frameworkVersion).toBe("1.4.2");
        expect(body.message).toBe("ship it");
    });
});

/**
 * A managed upload carries the tree `cora build` vendored and no other, so a
 * new instance untars and boots instead of installing (see packBundleForUpload).
 */
describe("packing a bundle for upload", () => {
    function bundleWithModules(): void {
        fs.writeFileSync(path.join(scratch, "manifest.json"), "{}");
        fs.mkdirSync(path.join(scratch, "backend", "schema"), { recursive: true });
        fs.writeFileSync(path.join(scratch, "backend", "schema", "index.js"), "export const x = 1;");
        fs.mkdirSync(path.join(scratch, "node_modules", "pg", "node_modules", "pg-types"), { recursive: true });
        fs.writeFileSync(path.join(scratch, "node_modules", "pg", "index.js"), "module.exports = {};");
        fs.writeFileSync(path.join(scratch, "node_modules", "pg", "node_modules", "pg-types", "index.js"), "x");
    }

    function entries(archive: string): string[] {
        return execFileSync("tar", ["-tzf", archive], { encoding: "utf8" }).split("\n").filter(Boolean);
    }

    const out = (): string => path.join(scratch, "..", `out-${path.basename(scratch)}.tar.gz`);
    afterEach(() => fs.rmSync(out(), { force: true }));

    it("carries the tree the build vendored", async () => {
        bundleWithModules();

        const packed = await packBundleForUpload(scratch, out(), bundleManifest({ deps: { declared: { pg: "^8" }, vendored: true } }));

        expect(packed.modulesLeftOut).toBe(false);
        expect(packed.bytes).toBe(fs.statSync(out()).size);
        const listing = entries(out());
        expect(listing).toContain("./backend/schema/index.js");
        expect(listing.some(entry => entry.includes("node_modules"))).toBe(true);
    });

    it("drops a vendored tree that would take the archive over the cap, and says so", async () => {
        bundleWithModules();
        fs.writeFileSync(path.join(scratch, "node_modules", "blob.bin"), crypto.randomBytes(64 * 1024));

        const packed = await packBundleForUpload(scratch, out(), bundleManifest({ deps: { declared: { pg: "^8" }, vendored: true } }), 32 * 1024);

        expect(packed.modulesLeftOut).toBe(true);
        expect(packed.bytes).toBe(fs.statSync(out()).size);
        expect(packed.bytes).toBeLessThan(32 * 1024);
        expect(entries(out()).some(entry => entry.includes("node_modules"))).toBe(false);
    });

    it("leaves out a node_modules the build did not vendor, with nothing to report", async () => {
        // Installed by hand into a prebuilt bundle, for whatever machine it ran on.
        bundleWithModules();

        const packed = await packBundleForUpload(scratch, out(), bundleManifest({ deps: { declared: { pg: "^8" } } }));

        expect(packed.modulesLeftOut).toBe(false);
        const listing = entries(out());
        expect(listing).toContain("./backend/schema/index.js");
        expect(listing.some(entry => entry.includes("node_modules"))).toBe(false);
    });

    /** A vendored tree as `cora build` leaves one, holding every kind of entry the trim must tell apart. */
    function bundleWithProvidedPackages(): void {
        bundleWithModules();
        const put = (rel: string, body = "x"): void => {
            fs.mkdirSync(path.dirname(path.join(scratch, rel)), { recursive: true });
            fs.writeFileSync(path.join(scratch, rel), body);
        };
        // Replaced at boot: under the current scope, the old one, and unscoped.
        put("node_modules/@corabase/server/package.json", "{\"name\":\"@corabase/server\"}");
        put("node_modules/@corabase/types/dist/index.js");
        put("node_modules/@rebasepro/server/package.json");
        put("node_modules/zod/index.js");
        put("node_modules/hono/index.js");
        put("node_modules/@hono/node-server/index.js");
        // Kept: a package's own nested copy, look-alike names, the driver, and
        // a dependency only the runtime's packages declare.
        put("node_modules/foo/node_modules/zod/index.js", "foo's own zod");
        put("node_modules/zodiac/index.js");
        put("node_modules/@corabase/server-postgres/index.js");
        put("node_modules/@corabase/cms-types/index.js");
        put("node_modules/@hono/zod-validator/index.js");
        put("node_modules/jsonwebtoken/index.js");
        put("node_modules/-dash/index.js");
        fs.mkdirSync(path.join(scratch, "node_modules", ".bin"), { recursive: true });
        fs.symlinkSync("../pg/index.js", path.join(scratch, "node_modules", ".bin", "pg"));
    }

    const vendored = (): ReturnType<typeof bundleManifest> => bundleManifest({ deps: { declared: { pg: "^8" }, vendored: true } });

    it("leaves out the top-level copies the runtime replaces at boot, and nothing else", async () => {
        bundleWithProvidedPackages();

        await packBundleForUpload(scratch, out(), vendored());

        const listing = entries(out()).map(entry => entry.replace(/\/$/, ""));
        for (const gone of ["@corabase/server", "@corabase/types", "@rebasepro/server", "zod", "hono", "@hono/node-server"]) {
            expect(listing.filter(entry => entry === `./node_modules/${gone}` || entry.startsWith(`./node_modules/${gone}/`))).toEqual([]);
        }
        for (const kept of [
            "./node_modules/foo/node_modules/zod/index.js",
            "./node_modules/zodiac/index.js",
            "./node_modules/@corabase/server-postgres/index.js",
            "./node_modules/@corabase/cms-types/index.js",
            "./node_modules/@hono/zod-validator/index.js",
            "./node_modules/jsonwebtoken/index.js",
            "./node_modules/-dash/index.js",
            "./node_modules/pg/node_modules/pg-types/index.js",
            "./backend/schema/index.js",
            "./manifest.json"
        ]) {
            expect(listing).toContain(kept);
        }
    });

    it("unpacks to the same tree, a link still a link, less only what boot replaces", async () => {
        bundleWithProvidedPackages();
        await packBundleForUpload(scratch, out(), vendored());

        const unpacked = fs.mkdtempSync(path.join(scratch, "..", "unpacked-"));
        try {
            execFileSync("tar", ["-xzf", out(), "-C", unpacked]);
            expect(fs.lstatSync(path.join(unpacked, "node_modules", ".bin", "pg")).isSymbolicLink()).toBe(true);
            expect(fs.readlinkSync(path.join(unpacked, "node_modules", ".bin", "pg"))).toBe("../pg/index.js");
            expect(fs.readFileSync(path.join(unpacked, "node_modules", "foo", "node_modules", "zod", "index.js"), "utf8")).toBe("foo's own zod");
            expect(fs.existsSync(path.join(unpacked, "node_modules", "zod"))).toBe(false);
            // The scope directory stays, holding what it still has.
            expect(fs.readdirSync(path.join(unpacked, "node_modules", "@corabase")).sort()).toEqual(["cms-types", "server-postgres"]);
        } finally {
            fs.rmSync(unpacked, { recursive: true, force: true });
        }
    });

    it("keeps node_modules itself when everything in it is replaced, so the runtime does not install", async () => {
        fs.writeFileSync(path.join(scratch, "manifest.json"), "{}");
        fs.mkdirSync(path.join(scratch, "node_modules", "zod"), { recursive: true });
        fs.writeFileSync(path.join(scratch, "node_modules", "zod", "index.js"), "x");

        await packBundleForUpload(scratch, out(), vendored());

        const listing = entries(out()).map(entry => entry.replace(/\/$/, ""));
        expect(listing).toContain("./node_modules");
        expect(listing.some(entry => entry.startsWith("./node_modules/zod"))).toBe(false);
    });

    it("leaves out a nested node_modules too when modules are not vendored", () => {
        bundleWithModules();
        fs.mkdirSync(path.join(scratch, "static", "app", "node_modules", "x"), { recursive: true });
        expect(bundleArchiveEntries(scratch).some(entry => entry.includes("node_modules"))).toBe(false);
        expect(bundleArchiveEntries(scratch, { withModules: true })).toContain("./static/app/node_modules/x");
    });

    it("refuses a bundle over the upload cap before uploading it", async () => {
        bundleWithModules();
        fs.writeFileSync(path.join(scratch, "backend", "schema", "blob.bin"), crypto.randomBytes(64 * 1024));

        await expect(packBundleForUpload(scratch, out(), bundleManifest({}), 32 * 1024)).rejects.toThrow(/over the .* upload limit/);
    });
});

/**
 * The split upload: the vendored tree as a deps layer named by its content,
 * sent only when the control plane does not hold it, and the rest every time.
 */
describe("a split bundle upload", () => {
    const put = (rel: string, body: string | Buffer = "x"): void => {
        fs.mkdirSync(path.dirname(path.join(scratch, rel)), { recursive: true });
        fs.writeFileSync(path.join(scratch, rel), body);
    };

    function vendoredBundle(): void {
        put("manifest.json", "{}");
        put("backend/index.js", "export default 1;");
        put("static/app/node_modules/x/index.js", "a nested tree outside node_modules");
        put("node_modules/pg/index.js", "module.exports = {};");
        put("node_modules/pg/node_modules/pg-types/index.js", "x");
        put("node_modules/zod/index.js", "replaced at boot");
        // A file whose content ends in zero blocks, the case that rules out
        // cutting the end marker by trimming trailing zeros.
        put("node_modules/pg/zeros.bin", Buffer.concat([Buffer.from("head"), Buffer.alloc(2048)]));
        fs.mkdirSync(path.join(scratch, "node_modules", ".bin"), { recursive: true });
        fs.symlinkSync("../pg/index.js", path.join(scratch, "node_modules", ".bin", "pg"));
    }

    const vendored = (vendorTarget = { os: "linux", cpu: "x64", node: "22" }): CorabaseBundleManifest =>
        bundleManifest({ deps: { declared: { pg: "^8" }, vendored: true, vendorTarget } });

    const hashOf = (manifest = vendored()): string =>
        depsLayerHash(scratch, bundleArchiveEntries(scratch, { layer: "deps" }), manifest);

    let work: string;
    beforeEach(() => {
        work = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-split-work-"));
    });
    afterEach(() => fs.rmSync(work, { recursive: true, force: true }));

    /** A control plane in memory: what it holds, and every request it was sent. */
    function fakeControlPlane(options: { layers?: boolean } = {}) {
        const stored = new Map<string, Buffer>();
        const calls: string[] = [];
        let uploads = 0;
        const api: BundleUploadApi = {
            depsLayerStored: async (hash) => {
                calls.push(`check ${hash.slice(0, 8)}`);
                return options.layers === false ? null : stored.has(hash);
            },
            uploadDepsLayer: async (hash, sha256, archive) => {
                const bytes = fs.readFileSync(archive);
                expect(crypto.createHash("sha256").update(bytes).digest("hex")).toBe(sha256);
                stored.set(hash, bytes);
                calls.push(`deps ${hash.slice(0, 8)}`);
            },
            uploadBundle: async (archive, depsHash) => {
                calls.push(depsHash ? `app ${depsHash.slice(0, 8)}` : "single");
                const copy = path.join(work, `uploaded-${++uploads}.tar.gz`);
                fs.copyFileSync(archive, copy);
                return copy;
            }
        };
        return { api, stored, calls };
    }

    function unpack(...archives: string[]): string {
        const into = fs.mkdtempSync(path.join(work, "unpacked-"));
        const combined = path.join(work, `combined-${path.basename(into)}.tar.gz`);
        fs.writeFileSync(combined, Buffer.concat(archives.map(a => fs.readFileSync(a))));
        execFileSync("tar", ["-xzf", combined, "-C", into]);
        return into;
    }

    function tree(dir: string): string[] {
        const out: string[] = [];
        const walk = (rel: string): void => {
            for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
                const child = rel ? `${rel}/${name}` : name;
                const stat = fs.lstatSync(path.join(dir, child));
                if (stat.isSymbolicLink()) out.push(`${child} -> ${fs.readlinkSync(path.join(dir, child))}`);
                else if (stat.isDirectory()) { out.push(`${child}/`); walk(child); }
                else out.push(`${child} ${crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, child))).digest("hex").slice(0, 12)}`);
            }
        };
        walk("");
        return out;
    }

    it("splits at the top-level node_modules, and the two halves are the whole archive", () => {
        vendoredBundle();
        const whole = bundleArchiveEntries(scratch, { withModules: true });
        const deps = bundleArchiveEntries(scratch, { layer: "deps" });
        const app = bundleArchiveEntries(scratch, { layer: "app" });

        expect(deps.every(entry => entry === "./node_modules" || entry.startsWith("./node_modules/"))).toBe(true);
        expect(app.some(entry => entry === "./node_modules" || entry.startsWith("./node_modules/"))).toBe(false);
        expect(app).toContain("./static/app/node_modules/x/index.js");
        expect(deps).not.toContain("./node_modules/zod");
        expect([...app, ...deps].sort()).toEqual([...whole].sort());
    });

    it("names the tree by what it holds, not by when it was written", () => {
        vendoredBundle();
        const before = hashOf();
        // `cora build` vendors afresh every time: same bytes, new mtimes.
        const later = new Date(Date.now() + 86_400_000);
        for (const rel of ["node_modules/pg/index.js", "node_modules/pg", "node_modules"]) {
            fs.utimesSync(path.join(scratch, rel), later, later);
        }
        expect(hashOf()).toBe(before);
        // What boot replaces is not in the layer, so it is not in the name.
        put("node_modules/zod/index.js", "another zod");
        expect(hashOf()).toBe(before);
        // Nor is the app.
        put("backend/index.js", "export default 2;");
        expect(hashOf()).toBe(before);
    });

    it("is a new layer when a file, a mode, a link or the vendor target changes", () => {
        vendoredBundle();
        const base = hashOf();

        put("node_modules/pg/index.js", "module.exports = { changed: true };");
        const content = hashOf();
        expect(content).not.toBe(base);

        fs.chmodSync(path.join(scratch, "node_modules", "pg", "index.js"), 0o755);
        const mode = hashOf();
        expect(mode).not.toBe(content);

        fs.unlinkSync(path.join(scratch, "node_modules", ".bin", "pg"));
        fs.symlinkSync("../pg/other.js", path.join(scratch, "node_modules", ".bin", "pg"));
        const link = hashOf();
        expect(link).not.toBe(mode);

        expect(hashOf(vendored({ os: "linux", cpu: "arm64", node: "22" }))).not.toBe(link);
    });

    it("writes a deps layer without the end marker, so the app layer after it unpacks as one archive", async () => {
        vendoredBundle();
        const { api } = fakeControlPlane();
        const first = await packAndUploadBundle({ bundleDir: scratch, manifest: vendored(), workDir: work, api });
        expect(first.depsReused).toBe(false);

        // What an old runtime is served: the deps layer, then the app layer.
        const single = path.join(work, "single.tar.gz");
        const { packBundle } = await import("./bundle-deploy");
        await packBundle(scratch, single, { withModules: true });
        const split = unpack(path.join(work, "deps.tar.gz"), first.bundleId);
        expect(tree(split)).toEqual(tree(unpack(single)));
        expect(fs.readFileSync(path.join(split, "node_modules", "pg", "zeros.bin")).length).toBe(2052);

        // And each layer alone is a readable archive.
        expect(tree(unpack(path.join(work, "deps.tar.gz"))).some(entry => entry.startsWith("manifest.json"))).toBe(false);
        expect(tree(unpack(first.bundleId))).toContain("manifest.json 44136fa355b3");
    });

    it("sends the dependencies once: a repeat deploy with the same tree uploads only the app layer", async () => {
        vendoredBundle();
        const cp = fakeControlPlane();
        const lines: string[] = [];

        const first = await packAndUploadBundle({ bundleDir: scratch, manifest: vendored(), workDir: work, api: cp.api, progress: l => lines.push(l) });
        put("backend/index.js", "export default 2;");
        const second = await packAndUploadBundle({ bundleDir: scratch, manifest: vendored(), workDir: work, api: cp.api, progress: l => lines.push(l) });

        const hash = first.depsHash!.slice(0, 8);
        expect(cp.calls).toEqual([`check ${hash}`, `deps ${hash}`, `app ${hash}`, `check ${hash}`, `app ${hash}`]);
        expect(second.depsReused).toBe(true);
        expect(second.depsHash).toBe(first.depsHash);
        expect(second.uploadedBytes).toBe(fs.statSync(second.bundleId).size);
        expect(second.uploadedBytes).toBeLessThan(first.uploadedBytes);
        expect(lines.some(line => /not sent again/.test(line))).toBe(true);
    });

    it("sends a new layer when the tree changed", async () => {
        vendoredBundle();
        const cp = fakeControlPlane();
        const first = await packAndUploadBundle({ bundleDir: scratch, manifest: vendored(), workDir: work, api: cp.api });
        put("node_modules/left-pad/index.js", "module.exports = s => s;");
        const second = await packAndUploadBundle({ bundleDir: scratch, manifest: vendored(), workDir: work, api: cp.api });

        expect(second.depsHash).not.toBe(first.depsHash);
        expect(second.depsReused).toBe(false);
        expect(cp.stored.size).toBe(2);
    });

    it("uploads one archive, as before, to a control plane that cannot take layers", async () => {
        vendoredBundle();
        const cp = fakeControlPlane({ layers: false });
        const result = await packAndUploadBundle({ bundleDir: scratch, manifest: vendored(), workDir: work, api: cp.api });

        expect(cp.calls.map(c => c.split(" ")[0])).toEqual(["check", "single"]);
        expect(result.depsHash).toBeUndefined();
        expect(tree(unpack(result.bundleId)).some(entry => entry.startsWith("node_modules/pg/index.js"))).toBe(true);
    });

    it("uploads one archive without asking when nothing was vendored", async () => {
        vendoredBundle();
        const cp = fakeControlPlane();
        await packAndUploadBundle({ bundleDir: scratch, manifest: bundleManifest({ deps: { declared: { pg: "^8" } } }), workDir: work, api: cp.api });
        expect(cp.calls).toEqual(["single"]);
    });

    it("leaves a tree over the cap out of one archive, as the single upload does", async () => {
        vendoredBundle();
        put("node_modules/blob.bin", crypto.randomBytes(64 * 1024));
        const cp = fakeControlPlane();
        const result = await packAndUploadBundle({ bundleDir: scratch, manifest: vendored(), workDir: work, api: cp.api, maxBytes: 32 * 1024 });

        expect(result.modulesLeftOut).toBe(true);
        expect(cp.calls.map(c => c.split(" ")[0])).toEqual(["check", "single"]);
        expect(cp.stored.size).toBe(0);
    });

    it("calls onPacked once, after the last read of the bundle directory", async () => {
        vendoredBundle();
        const cp = fakeControlPlane();
        const order: string[] = [];
        const tracked: BundleUploadApi = {
            ...cp.api,
            uploadDepsLayer: async (...args) => { order.push("deps"); return cp.api.uploadDepsLayer(...args); },
            uploadBundle: async (...args) => { order.push("app"); return cp.api.uploadBundle(...args); }
        };
        await packAndUploadBundle({ bundleDir: scratch, manifest: vendored(), workDir: work, api: tracked, onPacked: () => order.push("packed") });
        expect(order).toEqual(["packed", "deps", "app"]);
    });

    it("cuts the end marker at a header, never inside an entry's data", async () => {
        vendoredBundle();
        const entries = bundleArchiveEntries(scratch, { layer: "deps" });
        const archive = path.join(work, "layer.tar.gz");
        const packed = await packDepsLayer(scratch, entries, archive);
        expect(packed.bytes).toBe(fs.statSync(archive).size);

        // Walked header to header, the stream ends exactly where the last
        // entry's data does, with no zero block where a header would be. The
        // last entry is `pg/zeros.bin`, whose own content ends in zero blocks.
        const raw = (await import("zlib")).gunzipSync(fs.readFileSync(archive));
        let at = 0;
        let last = "";
        while (at < raw.length) {
            const header = raw.subarray(at, at + 512);
            expect(header.every(byte => byte === 0)).toBe(false);
            last = header.subarray(0, 100).toString("latin1").replace(/\0.*$/s, "");
            at += 512 + Math.ceil(tarEntrySize(header) / 512) * 512;
        }
        expect(at).toBe(raw.length);
        expect(last).toMatch(/zeros\.bin$/);
    });

    it("refuses a tar stream that stops partway through an entry", async () => {
        const header = Buffer.alloc(512);
        header.write("file.txt", 0);
        header.write("0000644\0", 100);
        header.write("00000001000\0", 124); // 512 bytes of data that never come
        header.write("        ", 148);
        header[156] = "0".charCodeAt(0);
        let sum = 0;
        for (const byte of header) sum += byte;
        header.write(sum.toString(8).padStart(6, "0") + "\0 ", 148);

        const strip = new WithoutEndOfArchive();
        const failed = new Promise<Error>(resolve => strip.on("error", resolve));
        strip.resume();
        strip.end(Buffer.concat([header, Buffer.alloc(100, 1)]));
        expect((await failed).message).toMatch(/partway/);
    });
});

/**
 * What a deploy tells the control plane this repository contains.
 *
 * The registry accepts exactly two app types. A declaration outside that set is
 * not a warning — the apps hook rejects the registration outright, and the user
 * sees it partway through a deploy rather than as the manifest problem it is.
 */
describe("declaredAppsFrom", () => {
    it("sends the backend as a backend and everything else as static", () => {
        expect(declaredAppsFrom({
            apps: {
                backend: { type: "backend" },
                admin: { type: "static" },
                site: { type: "static" }
            }
        })).toEqual([
            { name: "backend",
type: "backend" },
            { name: "admin",
type: "static" },
            { name: "site",
type: "static" }
        ]);
    });

    it("never emits a type the control plane would reject", () => {
        // This runs on the RAW parsed JSON, not a validated manifest, and it
        // used to default an unknown type to "custom" — which the narrowed
        // registry now refuses.
        const declared = declaredAppsFrom({
            apps: {
                backend: { type: "backend" },
                panel: { type: "admin" },
                phone: { type: "mobile" },
                nothing: {}
            }
        });

        expect(declared.every(app => app.type === "backend" || app.type === "static")).toBe(true);
        expect(declared.find(app => app.name === "panel")?.type).toBe("static");
    });

    it("skips a blank name and tolerates a missing apps section", () => {
        expect(declaredAppsFrom({ apps: { "  ": { type: "static" } } })).toEqual([]);
        expect(declaredAppsFrom({})).toEqual([]);
        expect(declaredAppsFrom(null)).toEqual([]);
        expect(declaredAppsFrom(undefined)).toEqual([]);
    });
});

/**
 * The commit a bundle was built from.
 *
 * Nothing near the control plane has a repository on this path — the CLI uploads
 * a tarball — so every bundle deployment recorded an empty hash: 291 of 305
 * production rows, a Deployments list on which almost nothing said what it
 * shipped. The CLI is the one party standing in the repo.
 */
describe("bundleCommit", () => {
    const git = (answers: Record<string, string>) => (args: string[]) => {
        const key = args[0];
        if (!(key in answers)) throw new Error(`unexpected git ${args.join(" ")}`);
        return answers[key];
    };

    it("reports the short hash and the subject", () => {
        expect(bundleCommit(".", git({ "rev-parse": "0a1b2c3\n", log: "fix: the thing\n" })))
            .toEqual({ hash: "0a1b2c3", message: "fix: the thing" });
    });

    it("reports nothing outside a repository, rather than a guess", () => {
        // No git, not a repo, no commits yet — all the same answer, and the
        // server records what it is given and nothing more.
        expect(bundleCommit(".", () => { throw new Error("not a git repository"); })).toBeNull();
    });

    it("refuses an answer that is not a hash", () => {
        expect(bundleCommit(".", git({ "rev-parse": "HEAD\n", log: "m\n" }))).toBeNull();
    });
});

describe("bundleDeployBody carries the commit only when there is one", () => {
    const manifest = bundleManifest();

    it("sends both fields when the repo answered", () => {
        const body = bundleDeployBody({
            projectId: "p1", bundleId: "b1", manifest,
            commit: { hash: "0a1b2c3", message: "fix: the thing" }
        });
        expect(body.gitCommitHash).toBe("0a1b2c3");
        expect(body.gitCommitMessage).toBe("fix: the thing");
    });

    it("omits them entirely when it did not", () => {
        // Not `""`. An absent field and an empty one are the same to the server,
        // and sending the empty string would make "we did not look"
        // indistinguishable from "we looked and there was nothing".
        const body = bundleDeployBody({ projectId: "p1", bundleId: "b1", manifest, commit: null });
        expect("gitCommitHash" in body).toBe(false);
        expect("gitCommitMessage" in body).toBe(false);
    });
});

/**
 * The two fields a platform upgrade's rebuild depends on.
 *
 * Absent, not empty, when there is nothing to say: a control plane reading
 * `rebuildSource: null` or `allowFrameworkDowngrade: false` would have to treat
 * them as statements, and "no source was uploaded" is already what an absent
 * field means.
 */
describe("bundleDeployBody carries the rebuild source and the downgrade opt-in only when there is one", () => {
    const manifest = bundleManifest();
    const rebuildSource = {
        sourceId: "0123456789abcdef0123456789abcdef",
        projectPath: "app",
        buildEnv: { VITE_TITLE: "Shop" }
    };

    it("sends the uploaded source as one object", () => {
        const body = bundleDeployBody({ projectId: "p1", bundleId: "b1", manifest, rebuildSource });
        expect(body.rebuildSource).toEqual(rebuildSource);
    });

    it("omits it entirely when no source was uploaded", () => {
        expect("rebuildSource" in bundleDeployBody({ projectId: "p1", bundleId: "b1", manifest })).toBe(false);
        expect("rebuildSource" in bundleDeployBody({ projectId: "p1", bundleId: "b1", manifest, rebuildSource: null })).toBe(false);
    });

    it("says allowFrameworkDowngrade only when it was asked for", () => {
        expect(bundleDeployBody({ projectId: "p1", bundleId: "b1", manifest, allowFrameworkDowngrade: true }).allowFrameworkDowngrade)
            .toBe(true);
        expect("allowFrameworkDowngrade" in bundleDeployBody({ projectId: "p1", bundleId: "b1", manifest, allowFrameworkDowngrade: false }))
            .toBe(false);
        expect("allowFrameworkDowngrade" in bundleDeployBody({ projectId: "p1", bundleId: "b1", manifest })).toBe(false);
    });
});

describe("deployHostsFrom", () => {
    it("is undefined for a control plane that sends no hosts at all", () => {
        // Absent is not empty: an older control plane never looked.
        expect(deployHostsFrom({ success: true, deployment: { id: "d1" } })).toBeUndefined();
        expect(deployHostsFrom({ hosts: "admin.example.com" })).toBeUndefined();
        expect(deployHostsFrom(null)).toBeUndefined();
    });

    it("reads each host, and anything but verified as pending", () => {
        // An unreadable status must not print as live.
        expect(deployHostsFrom({
            hosts: [
                { host: "admin.example.com", status: "verified" },
                { host: "docs.example.com", status: "checking" },
                { host: "shop.example.com" }
            ]
        })).toEqual([
            { host: "admin.example.com", status: "verified" },
            { host: "docs.example.com", status: "pending" },
            { host: "shop.example.com", status: "pending" }
        ]);
    });

    it("drops what it cannot print rather than printing half of it", () => {
        expect(deployHostsFrom({
            hosts: [
                { status: "pending" },
                { host: "", status: "pending" },
                "admin.example.com",
                {
                    host: "admin.example.com",
                    status: "pending",
                    records: [
                        { type: "CNAME", name: "admin.example.com", values: ["shop.rebase.app", 7] },
                        { type: "TXT", name: "_rebase.admin.example.com", values: [] },
                        { name: "no-type", values: ["x"] }
                    ]
                }
            ]
        })).toEqual([
            {
                host: "admin.example.com",
                status: "pending",
                records: [{ type: "CNAME", name: "admin.example.com", values: ["shop.rebase.app"] }]
            }
        ]);
    });
});

describe("pendingHostNotices", () => {
    it("has nothing to say when every hostname is live", () => {
        expect(pendingHostNotices([{ host: "admin.example.com", status: "verified" }])).toEqual([]);
    });

    it("gives each pending hostname its records and the command that finishes the job", () => {
        const [notice] = pendingHostNotices([{
            host: "admin.example.com",
            status: "pending",
            records: [{ type: "A", name: "admin.example.com", values: ["203.0.113.7", "203.0.113.8"] }]
        }]);
        expect(notice.headline).toMatch(/^admin\.example\.com is registered on this project, but not served until its DNS is verified/);
        expect(notice.details).toEqual([
            "Create these records with your DNS provider:",
            "  A  admin.example.com  →  203.0.113.7, 203.0.113.8",
            "Then run `cora cloud domains verify admin.example.com`."
        ]);
    });
});
