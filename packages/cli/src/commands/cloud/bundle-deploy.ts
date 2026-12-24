/**
 * Deploying a project as a managed **bundle** rather than a source build.
 *
 * `cora cloud deploy --bundle` builds the bundle, tars it, uploads it to the
 * control plane's bundle endpoint, and triggers a deploy carrying the bundle id
 * and its generated manifest. The control plane resolves a runtime from the
 * manifest's range and runs the platform image with this bundle — the managed
 * path. A project not in managed mode, or one whose bundle fails intake, is told
 * so by the control plane; this side just packages and hands it over.
 *
 * The pieces here are separated from the network calls so they can be tested: the
 * manifest read, the tar packaging, and the request body assembly are pure enough
 * to check without a control plane.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { Transform, type TransformCallback } from "stream";
import { pipeline } from "stream/promises";
import { spawn, execFileSync } from "child_process";
import type { CorabaseBundleManifest } from "@corabase/types";
import { readTimedFetch } from "./context";
import type { RebuildSource } from "./rebuild-source";
import { toolStdio } from "../../utils/tool-stdio";

/** Read and shallow-validate a built bundle's manifest. */
export function readBundleManifest(bundleDir: string): CorabaseBundleManifest {
    const manifestPath = path.join(bundleDir, "manifest.json");
    if (!fs.existsSync(manifestPath)) {
        throw new Error(
            `No manifest.json in ${bundleDir}. Run \`cora build\` first.`
        );
    }
    let manifest: CorabaseBundleManifest;
    try {
        manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as CorabaseBundleManifest;
    } catch (err) {
        throw new Error(`${manifestPath} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (typeof manifest.bundleFormat !== "number" || !manifest.runtime?.range) {
        throw new Error(`${manifestPath} is not a valid bundle manifest.`);
    }
    return manifest;
}

/**
 * The control plane's cap on an uploaded bundle: its `MAX_BUNDLE_BYTES`, which
 * it checks before reading the body.
 */
export const MAX_BUNDLE_UPLOAD_BYTES = 1024 * 1024 * 1024;

/**
 * The packages the managed runtime deletes from a fetched bundle's
 * `node_modules` at boot and replaces with a link to its own copy: the
 * runtime's `RUNTIME_PROVIDED_PACKAGES`, each `@corabase/*` one also under
 * its pre-rename `@rebasepro/*` name (`runtimeLinks` in
 * `packages/server/src/boot/fetch-bundle.ts`). Every runtime image that can
 * run a bundle does this, unconditionally, since 0.26.0.
 *
 * So their top-level copies were uploaded, stored, downloaded on every pod
 * start and unpacked only to be deleted: 8.8 of prospector's 30.9 MB archive
 * (2026-12-20). The upload leaves them out. Only the top-level copy: one nested
 * under another package is that package's own version, and boot leaves it
 * where it is. Their own dependencies stay too, since a project's code may
 * import one it never declared.
 *
 * Not `typescript` and `tsx`, which `RUNTIME_PROVIDED` in `bundle.ts` strips
 * from the declared dependencies but the runtime does not provide.
 * `tooling/scripts/test/runtime-provided.test.mjs` holds this list to the
 * runtime's.
 */
export const REPLACED_AT_BOOT = [
    "@corabase/server",
    "@corabase/types",
    "@corabase/client",
    "@corabase/common",
    "@corabase/utils",
    "zod",
    "hono",
    "@hono/node-server"
] as const;

const LEGACY_SCOPE_OF_REPLACED = "@rebasepro/";

/** `node_modules/<name>` for every package {@link REPLACED_AT_BOOT}, under both scopes. */
function replacedModulePaths(): Set<string> {
    const names = REPLACED_AT_BOOT.flatMap((pkg) => pkg.startsWith("@corabase/")
        ? [pkg, LEGACY_SCOPE_OF_REPLACED + pkg.slice("@corabase/".length)]
        : [pkg]);
    return new Set(names.map((name) => `node_modules/${name}`));
}

/**
 * Every path to archive from `bundleDir`, parents before children, as `./…`.
 *
 * Listed one by one and handed to tar with recursion off, rather than as
 * `--exclude` patterns: bsdtar (macOS, Windows) matches an exclude anywhere in
 * the path, so `--exclude ./node_modules/zod` also drops
 * `node_modules/foo/node_modules/zod`, a different copy that `foo` needs. A
 * list means the same thing to every tar. Symbolic links are listed, not
 * followed (`node_modules/.bin`).
 */
export function bundleArchiveEntries(bundleDir: string, options: { withModules?: boolean; layer?: BundleLayer } = {}): string[] {
    const skip = replacedModulePaths();
    const { layer } = options;
    const entries: string[] = layer === "deps" ? [] : ["."];
    const walk = (relative: string): void => {
        const names = fs.readdirSync(path.join(bundleDir, relative)).sort();
        for (const name of names) {
            const child = relative ? `${relative}/${name}` : name;
            const topLevel = relative === "";
            // The two layers split at the top-level `node_modules`: the deps
            // layer is that tree and nothing else, the app layer everything
            // else. Together they are the archive `withModules` packs.
            if (layer === "deps" && topLevel && name !== "node_modules") continue;
            if (layer === "app" && topLevel && name === "node_modules") continue;
            // Without modules, none at any depth, as `--exclude node_modules` did.
            if (!layer && name === "node_modules" && !options.withModules) continue;
            if (skip.has(child)) continue;
            entries.push(`./${child}`);
            const stat = fs.lstatSync(path.join(bundleDir, child));
            if (stat.isDirectory()) walk(child);
        }
    };
    walk("");
    return entries;
}

/**
 * The two halves of a split upload.
 *
 * `deps` is the vendored `node_modules`, which changes when a lockfile does;
 * `app` is the rest (the compiled backend, static files, the manifest), which
 * changes on every deploy. On prospector (2026-12-20) the single archive is
 * 20.0 MB, the deps layer 13.7 MB and the app layer 6.2 MB (most of it the
 * built admin panel): at the 0.57 MB/s one developer's uplink moves, a repeat
 * deploy uploads for 11 s instead of 35.
 */
export type BundleLayer = "app" | "deps";

/**
 * What the deps hash commits to besides the files. Bumped if the layer's
 * composition changes, so a layer stored under the old rule is never taken for
 * one built under the new.
 */
export const DEPS_LAYER_FORMAT = "corabase-deps-layer/1";

/**
 * The content address of a bundle's deps layer: a sha256 over every entry the
 * layer archives, and the platform the tree was vendored for.
 *
 * Over what the files ARE, not over the archive's bytes. tar records mtimes,
 * and `cora build` vendors a fresh `node_modules` on every build, so the bytes
 * of two archives of one dependency tree never match; each entry's path, kind,
 * permission bits, and content digest (or link target) do. The vendor target
 * goes in because a tree resolved for linux-x64 and one for linux-arm64 can
 * hold the same JavaScript and different optional binaries; naming it means a
 * change of target is a new layer even where no file differs.
 */
export function depsLayerHash(bundleDir: string, entries: string[], manifest: CorabaseBundleManifest): string {
    const digest = crypto.createHash("sha256");
    const target = manifest.deps?.vendorTarget ?? null;
    digest.update(`${DEPS_LAYER_FORMAT}\n${JSON.stringify(target)}\n`);
    for (const entry of entries) {
        const full = path.join(bundleDir, entry);
        const stat = fs.lstatSync(full);
        const mode = (stat.mode & 0o7777).toString(8);
        const name = JSON.stringify(entry);
        if (stat.isSymbolicLink()) {
            digest.update(`L ${name} ${JSON.stringify(fs.readlinkSync(full))}\n`);
        } else if (stat.isDirectory()) {
            digest.update(`D ${name} ${mode}\n`);
        } else if (stat.isFile()) {
            const content = crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex");
            digest.update(`F ${name} ${mode} ${stat.size} ${content}\n`);
        } else {
            // A socket or a fifo in node_modules is not something tar carries
            // meaningfully; naming it keeps the hash honest about the list.
            digest.update(`O ${name}\n`);
        }
    }
    return digest.digest("hex");
}

/** Whether a 512-byte tar block is all zeros: the end-of-archive marker. */
function isZeroBlock(block: Buffer): boolean {
    for (let i = 0; i < block.length; i++) if (block[i] !== 0) return false;
    return true;
}

/** The size of the data that follows a tar header, octal or (past 8 GB) base-256. */
export function tarEntrySize(header: Buffer): number {
    const field = header.subarray(124, 136);
    if (field[0] & 0x80) {
        let size = 0;
        for (let i = 1; i < field.length; i++) size = size * 256 + field[i];
        return size;
    }
    const text = field.toString("latin1").replace(/\0.*$/s, "").trim();
    const size = text === "" ? 0 : parseInt(text, 8);
    if (!Number.isFinite(size)) throw new Error(`Unreadable tar entry size: ${JSON.stringify(text)}`);
    return size;
}

/** Whether a header's checksum holds, so a misread offset is an error and not a broken layer. */
function headerChecksumHolds(header: Buffer): boolean {
    const recorded = parseInt(header.subarray(148, 156).toString("latin1").replace(/\0.*$/s, "").trim(), 8);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i];
    return sum === recorded;
}

/**
 * A tar stream, passed through without its end-of-archive marker.
 *
 * What lets the control plane serve the two layers as ONE archive to a
 * runtime that predates the split: gzip members concatenate into one gzip
 * stream, so `deps.tar.gz` followed by `app.tar.gz` unpacks as one tar, but
 * only if the first tar does not end. GNU tar stops at the first pair of zero
 * blocks. Without them it reads on into the app layer; unpacked alone, both
 * GNU tar 1.34 and bsdtar take the end of input as the end, silently.
 *
 * The marker cannot be cut by trimming trailing zeros, because a file whose
 * content ends in a zero block would lose them: the headers are walked, and the
 * stream ends at the first zero block where a header belongs.
 */
export class WithoutEndOfArchive extends Transform {
    private pending: Buffer = Buffer.alloc(0);
    /** Bytes of entry data, padding included, still to pass through. */
    private data = 0;
    private ended = false;

    override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
        // Past the marker, everything is tar's padding to its record size.
        if (this.ended) return done();
        const input = this.pending.length > 0 ? Buffer.concat([this.pending, chunk]) : chunk;
        this.pending = Buffer.alloc(0);
        const out: Buffer[] = [];
        let at = 0;
        try {
            while (at < input.length) {
                if (this.data > 0) {
                    const take = Math.min(this.data, input.length - at);
                    out.push(input.subarray(at, at + take));
                    at += take;
                    this.data -= take;
                    continue;
                }
                if (input.length - at < 512) {
                    this.pending = Buffer.from(input.subarray(at));
                    break;
                }
                const header = input.subarray(at, at + 512);
                if (isZeroBlock(header)) {
                    this.ended = true;
                    break;
                }
                if (!headerChecksumHolds(header)) throw new Error("A tar header failed its checksum while packing the dependency layer.");
                out.push(header);
                at += 512;
                this.data = Math.ceil(tarEntrySize(header) / 512) * 512;
            }
        } catch (error: unknown) {
            return done(error instanceof Error ? error : new Error(String(error)));
        }
        done(null, out.length === 1 ? out[0] : Buffer.concat(out));
    }

    override _flush(done: TransformCallback): void {
        if (!this.ended && (this.pending.length > 0 || this.data > 0)) {
            return done(new Error("The dependency layer's tar stream ended partway through an entry."));
        }
        done();
    }
}

/**
 * Pack the deps layer: `entries` (from {@link bundleArchiveEntries} with
 * `layer: "deps"`) as a gzipped tar with no end-of-archive marker. Returns the
 * archive's size and the sha256 of its bytes, which the control plane checks
 * the upload against before it will reuse the layer for anything.
 */
export async function packDepsLayer(bundleDir: string, entries: string[], outPath: string): Promise<{ bytes: number; sha256: string }> {
    const listPath = `${outPath}.files`;
    fs.writeFileSync(listPath, entries.join("\n") + "\n");
    try {
        const child = spawn(
            "tar",
            // As `packBundle`, but to stdout and uncompressed: the marker is cut
            // from the tar stream, then the rest is compressed here.
            ["-cf", "-", "--no-xattrs", "--no-recursion", "-C", bundleDir, "-T", listPath],
            { stdio: ["ignore", "pipe", "inherit"],
env: { ...process.env,
COPYFILE_DISABLE: "1" } }
        );
        const exited = new Promise<void>((resolve, reject) => {
            child.on("error", reject);
            child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${code}`))));
        });
        const digest = crypto.createHash("sha256");
        let bytes = 0;
        await Promise.all([
            pipeline(
                child.stdout,
                new WithoutEndOfArchive(),
                zlib.createGzip(),
                new Transform({
                    transform(chunk: Buffer, _encoding, done) {
                        digest.update(chunk);
                        bytes += chunk.length;
                        done(null, chunk);
                    }
                }),
                fs.createWriteStream(outPath)
            ),
            exited
        ]);
        return { bytes, sha256: digest.digest("hex") };
    } finally {
        fs.rmSync(listPath, { force: true });
    }
}

/**
 * Tar a built bundle into a gzipped archive.
 *
 * `node_modules` goes in only with `withModules`: a tree the build vendored for
 * the runtime's platform is the point of vendoring, while one installed into a
 * prebuilt bundle by hand was installed for whatever machine ran it. Either way
 * without the packages the runtime replaces at boot ({@link REPLACED_AT_BOOT}).
 */
export async function packBundle(bundleDir: string, outPath: string, options: { withModules?: boolean; layer?: "app" } = {}): Promise<void> {
    // Beside the archive, so it is removed with it (`withTempArchive`).
    const listPath = `${outPath}.files`;
    fs.writeFileSync(listPath, bundleArchiveEntries(bundleDir, options).join("\n") + "\n");
    try {
        await new Promise<void>((resolve, reject) => {
            const child = spawn(
                "tar",
                // `--no-xattrs` (plus COPYFILE_DISABLE) keeps macOS from writing
                // `LIBARCHIVE.xattr.com.apple.provenance` headers into the archive,
                // which GNU tar on the runtime image then warns about once per file.
                // Harmless, but it buries real extraction errors in noise.
                //
                // `--no-recursion` before `-T`: the list names every path itself.
                // Each line starts `./`, so GNU tar never reads one as an option.
                ["-czf", outPath, "--no-xattrs", "--no-recursion", "-C", bundleDir, "-T", listPath],
                // Only a deploy packs a bundle, and a deploy's stdout may be its JSON result.
                { stdio: toolStdio(true),
env: { ...process.env,
COPYFILE_DISABLE: "1" } }
            );
            child.on("error", reject);
            child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`tar exited ${code}`))));
        });
    } finally {
        fs.rmSync(listPath, { force: true });
    }
}

/**
 * Pack a bundle for upload, with the dependency tree the build vendored for it.
 *
 * Vendoring is what lets a pod untar and boot rather than spending 35-55s of
 * every start in `npm install`, which is the bulk of a new instance's time to
 * ready. The control plane streams an archive in both directions, so its size
 * costs that process nothing.
 *
 * A vendored tree that takes the archive over the cap is left out rather than
 * failing the deploy: a bundle without its dependencies still boots, only more
 * slowly. `modulesLeftOut` says that happened.
 */
export async function packBundleForUpload(
    bundleDir: string,
    outPath: string,
    manifest: CorabaseBundleManifest,
    maxBytes: number = MAX_BUNDLE_UPLOAD_BYTES
): Promise<{ bytes: number; modulesLeftOut: boolean }> {
    if (manifest.deps?.vendored === true) {
        await packBundle(bundleDir, outPath, { withModules: true });
        const bytes = fs.statSync(outPath).size;
        if (bytes <= maxBytes) return { bytes, modulesLeftOut: false };
        fs.rmSync(outPath, { force: true });
        await packBundle(bundleDir, outPath, { withModules: false });
        return { bytes: refuseOverCap(outPath, maxBytes), modulesLeftOut: true };
    }
    await packBundle(bundleDir, outPath, { withModules: false });
    return { bytes: refuseOverCap(outPath, maxBytes), modulesLeftOut: false };
}

/**
 * The control plane, as a split upload talks to it. An interface so the
 * sequence is testable against a fake one: {@link controlPlaneBundleApi} is the
 * real thing.
 */
export interface BundleUploadApi {
    /**
     * Whether the project already holds the deps layer `hash`; null when the
     * control plane cannot take layers at all (one older than the split), which
     * means: upload one archive, as before.
     */
    depsLayerStored(hash: string): Promise<boolean | null>;
    uploadDepsLayer(hash: string, sha256: string, archivePath: string): Promise<void>;
    /** Upload an archive; with `depsHash` it is the app layer of a split bundle. */
    uploadBundle(archivePath: string, depsHash?: string): Promise<string>;
}

/** What {@link packAndUploadBundle} did, for the deploy to report. */
export interface BundleUploadResult {
    bundleId: string;
    /** Bytes that went over the wire, every layer counted. */
    uploadedBytes: number;
    /** The vendored tree was over the cap and was left out: pods install it at start. */
    modulesLeftOut: boolean;
    /** The deps layer's hash, for a split upload. */
    depsHash?: string;
    /** For a split upload: whether the control plane already had the deps layer, so it was not sent. */
    depsReused?: boolean;
}

/**
 * Pack a bundle and upload it, sending the vendored dependency tree only when
 * the control plane does not already hold it.
 *
 * A vendored bundle goes up as two layers ({@link BundleLayer}): the deps layer
 * under its content hash, and only if that hash is new to the project, then the
 * app layer naming it. A repeat deploy with unchanged dependencies therefore
 * sends the app layer alone. Anything else goes up as one archive, exactly as
 * before: a bundle with nothing vendored, a control plane older than layers, or
 * a tree that would take the bundle over the cap (left out, as
 * {@link packBundleForUpload} does).
 *
 * `workDir` holds the archives and is the caller's to remove. `onPacked` runs
 * once nothing more is read from `bundleDir`.
 */
export async function packAndUploadBundle(input: {
    bundleDir: string;
    manifest: CorabaseBundleManifest;
    workDir: string;
    api: BundleUploadApi;
    maxBytes?: number;
    onPacked?: () => void;
    progress?: (line: string) => void;
}): Promise<BundleUploadResult> {
    const { bundleDir, manifest, workDir, api } = input;
    const maxBytes = input.maxBytes ?? MAX_BUNDLE_UPLOAD_BYTES;
    const progress = input.progress ?? (() => undefined);
    const single = path.join(workDir, "bundle.tar.gz");
    const mb = (bytes: number): string => (bytes / 1024 / 1024).toFixed(1);

    const uploadSingle = async (): Promise<BundleUploadResult> => {
        const packed = await packBundleForUpload(bundleDir, single, manifest, maxBytes);
        input.onPacked?.();
        progress(`Uploading bundle (${mb(packed.bytes)} MB)...`);
        return { bundleId: await api.uploadBundle(single), uploadedBytes: packed.bytes, modulesLeftOut: packed.modulesLeftOut };
    };

    if (manifest.deps?.vendored !== true || !fs.existsSync(path.join(bundleDir, "node_modules"))) return uploadSingle();

    const depsEntries = bundleArchiveEntries(bundleDir, { layer: "deps" });
    const depsHash = depsLayerHash(bundleDir, depsEntries, manifest);
    const stored = await api.depsLayerStored(depsHash);
    if (stored === null) return uploadSingle();

    const appArchive = path.join(workDir, "app.tar.gz");
    const depsArchive = path.join(workDir, "deps.tar.gz");
    let deps: { bytes: number; sha256: string } | null = null;
    if (!stored) deps = await packDepsLayer(bundleDir, depsEntries, depsArchive);
    await packBundle(bundleDir, appArchive, { layer: "app" });
    const appBytes = fs.statSync(appArchive).size;
    // The cap is on what a pod unpacks, which is both layers. A layer the
    // project already holds passed it on the way in.
    if (deps && deps.bytes + appBytes > maxBytes) return uploadSingle();
    input.onPacked?.();

    if (deps) {
        progress(`Uploading dependencies (${mb(deps.bytes)} MB, new since the last upload)...`);
        await api.uploadDepsLayer(depsHash, deps.sha256, depsArchive);
    } else {
        progress("Dependencies unchanged since an earlier upload, so they are not sent again.");
    }
    progress(`Uploading bundle (${mb(appBytes)} MB)...`);
    const bundleId = await api.uploadBundle(appArchive, depsHash);
    return {
        bundleId,
        uploadedBytes: appBytes + (deps?.bytes ?? 0),
        modulesLeftOut: false,
        depsHash,
        depsReused: deps === null
    };
}

/** The archive's size, or a refusal naming the limit: nothing can be left out of it now. */
function refuseOverCap(archive: string, maxBytes: number): number {
    const bytes = fs.statSync(archive).size;
    if (bytes > maxBytes) {
        throw new Error(
            `The bundle is ${(bytes / 1024 / 1024).toFixed(1)} MB without its dependencies, over the ` +
            `${Math.round(maxBytes / 1024 / 1024)} MB upload limit.`
        );
    }
    return bytes;
}

/**
 * Assemble the deploy-trigger body for a bundle deploy.
 *
 * The manifest travels with the trigger so the control plane can validate intake
 * without unpacking the uploaded archive first — a rejection (native deps, no
 * matching runtime) is then a fast, cheap answer.
 */
/** The commit a bundle was built from, as far as the working directory knows. */
export interface BundleCommit {
    hash: string;
    message: string;
}

/**
 * The commit HEAD is on, read here because here is the only place it exists.
 *
 * A bundle deploy has no repository anywhere near the control plane: the CLI
 * builds a tarball and uploads it, so the three paths `deploy.ts` documents for
 * learning a commit — clone, `ls-remote`, or "there is no repo at all" — all
 * resolve to the third. Every bundle deployment therefore recorded an empty
 * hash, which is 291 of the 305 rows in production: a Deployments list where
 * almost nothing says what it shipped.
 *
 * But the CLI is standing IN the repository. `git -C <dir> log -1` answers
 * exactly, message included — the one thing even the git-build path cannot get
 * from `ls-remote`.
 *
 * Returns null rather than guessing, for every reason it can fail: no git, not a
 * repository, no commits yet. The server records what it is given and nothing
 * more, so null here stays `UNKNOWN_COMMIT_HASH` there.
 *
 * A dirty tree is NOT reported as a different commit. The bundle may contain
 * uncommitted work, and the honest statement about that is "built from a tree at
 * <hash>", not a fabricated identifier — the same rule the rest of this file
 * follows about inventing values.
 */
export function bundleCommit(cwd: string, run: (args: string[]) => string = gitIn(cwd)): BundleCommit | null {
    try {
        const hash = run(["rev-parse", "--short=7", "HEAD"]).trim();
        if (!/^[0-9a-f]{7,40}$/.test(hash)) return null;
        // `%s` is the subject alone. A full body would put newlines into a
        // single-line column that the console renders in a table row.
        const message = run(["log", "-1", "--pretty=%s"]).trim();
        return { hash, message };
    } catch {
        return null;
    }
}

/** `git -C <cwd> …`, as a function, so `bundleCommit` is testable without a repo. */
function gitIn(cwd: string): (args: string[]) => string {
    return (args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

export function bundleDeployBody(input: {
    projectId: string;
    bundleId: string;
    manifest: CorabaseBundleManifest;
    app?: string;
    message?: string;
    /**
     * Every app this repository declares in `corabase.json`, so the platform can
     * register the whole set rather than only the one being deployed.
     */
    declaredApps?: DeclaredApp[];
    /**
     * What HEAD said when this bundle was built, or null outside a repository.
     *
     * Omitted from the body entirely when null — an absent field and an empty
     * one are the same to the server, and sending `""` would make "we did not
     * look" indistinguishable from "we looked and there was nothing".
     */
    commit?: BundleCommit | null;
    /**
     * The source this bundle was built from, uploaded so a platform upgrade can
     * rebuild it on a newer release. Omitted when none was uploaded — `--no-source`,
     * a static app, or an upload that failed — never sent empty.
     */
    rebuildSource?: RebuildSource | null;
    /** `--allow-downgrade`: deploy a bundle built on an older release than the project runs. */
    allowFrameworkDowngrade?: boolean;
}): Record<string, unknown> {
    return {
        projectId: input.projectId,
        bundleId: input.bundleId,
        bundleManifest: input.manifest,
        app: input.app ?? input.manifest.app ?? "backend",
        client: "cli",
        frameworkVersion: input.manifest.runtime?.builtAgainst,
        ...(input.declaredApps?.length ? { declaredApps: input.declaredApps } : {}),
        ...(input.message ? { message: input.message } : {}),
        ...(input.commit
            ? { gitCommitHash: input.commit.hash, gitCommitMessage: input.commit.message }
            : {}),
        ...(input.rebuildSource
            ? {
                rebuildSource: {
                    sourceId: input.rebuildSource.sourceId,
                    projectPath: input.rebuildSource.projectPath,
                    buildEnv: input.rebuildSource.buildEnv
                }
            }
            : {}),
        ...(input.allowFrameworkDowngrade ? { allowFrameworkDowngrade: true } : {})
    };
}

/** An app as `corabase.json` declares it, reduced to what the registry stores. */
export interface DeclaredApp {
    name: string;
    type: string;
}

/**
 * The apps a project manifest declares.
 *
 * A deploy only ever ships ONE app's bundle, so the trigger alone could never
 * tell the platform that the repository also contains a web frontend and an
 * admin panel — and the Apps page, whose whole job is to show the set, listed a
 * single entry called "backend". Sending the declared set fixes that without
 * pretending the others are deployed: the platform registers them, and their
 * status says what is actually true.
 */
export function declaredAppsFrom(manifest: { apps?: Record<string, { type?: string }> } | null | undefined): DeclaredApp[] {
    const apps = manifest?.apps;
    if (!apps || typeof apps !== "object") return [];
    return Object.entries(apps)
        .filter(([name]) => name.trim().length > 0)
        // Two types, and the control plane accepts exactly those — anything else
        // is a registration it would reject, which shows up as deploy noise
        // rather than as the manifest error it actually is. `backend` is the
        // narrow case; everything a repository declares that is not the backend
        // is served as files.
        .map(([name, value]) => ({ name,
type: value?.type === "backend" ? "backend" : "static" }));
}

/** The control plane's bundle routes, as {@link packAndUploadBundle} uses them. */
export function controlPlaneBundleApi(url: string, token: () => Promise<string>, projectId: string): BundleUploadApi {
    const depsRoute = (query: Record<string, string>): string =>
        `${url}/api/functions/deploy/bundle/layers/deps?${new URLSearchParams({ projectId, ...query }).toString()}`;
    return {
        depsLayerStored: async (hash) => {
            // A control plane from before layers answers this path with a 400
            // (it reads `layers` as a project and `deps` as a bundle id) or a
            // 404. Any refusal means one archive, which every control plane
            // takes; a real problem with the credential then fails that upload,
            // with its own message.
            let res: Response;
            try {
                res = await readTimedFetch(depsRoute({ hash }), { headers: { Authorization: `Bearer ${await token()}` } });
            } catch {
                return null;
            }
            if (!res.ok) return null;
            const body: unknown = await res.json().catch(() => null);
            return isRecord(body) && typeof body.stored === "boolean" ? body.stored : null;
        },
        uploadDepsLayer: async (hash, sha256, archivePath) => {
            const res = await fetch(depsRoute({ hash, sha256 }), {
                method: "POST",
                headers: { Authorization: `Bearer ${await token()}`,
"Content-Type": "application/gzip" },
                body: await fs.openAsBlob(archivePath)
            });
            if (!res.ok) {
                const body = await res.text().catch(() => "");
                throw new Error(`Dependency layer upload failed (${res.status}): ${body || res.statusText}`);
            }
        },
        uploadBundle: async (archivePath, depsHash) => uploadBundle(url, await token(), projectId, archivePath, depsHash)
    };
}

/** Upload a bundle archive; returns the control-plane bundle id. */
export async function uploadBundle(
    url: string,
    token: string,
    projectId: string,
    tarPath: string,
    /** The deps layer this archive is the app layer of. */
    depsHash?: string
): Promise<string> {
    const query = new URLSearchParams({ projectId, ...(depsHash ? { depsHash } : {}) });
    const res = await fetch(
        `${url}/api/functions/deploy/bundle/upload?${query.toString()}`,
        {
            method: "POST",
            headers: { Authorization: `Bearer ${token}`,
"Content-Type": "application/gzip" },
            // Read from disk as it is sent: the archive can be far larger than
            // anything worth holding in memory, and a Blob still declares its
            // length, which the control plane checks before reading a byte.
            body: await fs.openAsBlob(tarPath)
        }
    );
    if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`Bundle upload failed (${res.status}): ${body || res.statusText}`);
    }
    const data = (await res.json()) as { bundleId?: string };
    if (!data.bundleId) throw new Error("Bundle upload endpoint did not return a bundle id.");
    return data.bundleId;
}

/** One DNS record a hostname needs, as the control plane lists it. */
export interface DeployHostRecord {
    type: string;
    name: string;
    values: string[];
}

/**
 * A hostname an app in this deploy is declared on, as the deploy found it.
 *
 * The control plane registers each one on the project as it deploys — an app
 * whose `path` is `https://admin.example.com` needs that host on the project
 * before anything can route it — and a new one starts `pending`, because it is
 * served only once its DNS is published and verified. `records` is what to
 * publish, present for a pending host.
 */
export interface DeployHost {
    host: string;
    status: "verified" | "pending";
    records?: DeployHostRecord[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordFrom(value: unknown): DeployHostRecord | null {
    if (!isRecord(value) || typeof value.type !== "string" || typeof value.name !== "string") return null;
    const values = Array.isArray(value.values) ? value.values.filter((v): v is string => typeof v === "string") : [];
    return values.length > 0 ? { type: value.type, name: value.name, values } : null;
}

/**
 * The `hosts` a deploy response carries, read defensively.
 *
 * `undefined` when there is no such field, which is what a control plane that
 * predates host-routed apps answers: the caller then leaves `hosts` out of its
 * own output rather than reporting an empty set nobody looked for. An entry
 * with no hostname is dropped, and any status but `verified` is pending — the
 * same rule `cloud domains` reads rows by, because an unreadable status must
 * not print as live.
 */
export function deployHostsFrom(response: unknown): DeployHost[] | undefined {
    if (!isRecord(response) || !Array.isArray(response.hosts)) return undefined;
    const hosts: DeployHost[] = [];
    for (const entry of response.hosts) {
        if (!isRecord(entry) || typeof entry.host !== "string" || entry.host === "") continue;
        const records = Array.isArray(entry.records)
            ? entry.records.map(recordFrom).filter((r): r is DeployHostRecord => r !== null)
            : [];
        hosts.push({
            host: entry.host,
            status: entry.status === "verified" ? "verified" : "pending",
            ...(records.length > 0 ? { records } : {})
        });
    }
    return hosts;
}

/**
 * What to tell somebody whose deploy declared a hostname that is not live yet.
 *
 * A deploy that succeeds with an app on a hostname nobody can reach reads as a
 * broken deploy, so each pending host gets its own block: that it is registered
 * but waiting, the records to create, and the command that finishes the job.
 * The records come from the control plane, never composed here — A or CNAME
 * depends on apex-vs-subdomain and on the ingress behind the project, which
 * the CLI cannot know. Plain text: the caller colours it.
 */
export function pendingHostNotices(hosts: DeployHost[]): Array<{ headline: string; details: string[] }> {
    return hosts
        .filter(host => host.status !== "verified")
        .map(({ host, records }) => ({
            headline: `${host} is registered on this project, but not served until its DNS is verified.`,
            details: [
                ...(records?.length
                    ? [
                        "Create these records with your DNS provider:",
                        ...records.map(record => `  ${record.type}  ${record.name}  →  ${record.values.join(", ")}`)
                    ]
                    : ["See the records it needs with `cora cloud domains list`."]),
                `Then run \`cora cloud domains verify ${host}\`.`
            ]
        }));
}
