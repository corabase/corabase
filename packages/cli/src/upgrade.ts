/**
 * Moving a project's `@corabase/*` pins to one release.
 *
 * Every `@corabase/*` package ships at one version, and a project declares them
 * in several `package.json` files — the root, `backend/`, `frontend/`,
 * `config/`, and whatever else the repository holds. Bumping them by hand means
 * finding every one, keeping each range's `^` or `~`, and noticing the override
 * that quietly wins over all of them. `cora upgrade` is that job, done the same
 * way every time; the control plane runs it too, when it rebuilds a managed
 * project on a newer release.
 *
 * Everything here is file work — git is asked only which files are the
 * project's — so it can be tested against a temporary directory: which files
 * are read, which specs move, the rewrite itself, and what overrides say. The
 * command in `commands/upgrade.ts` adds the registry lookup, the install and the
 * printing.
 *
 * ## The rewrite is textual
 *
 * A `package.json` is authored. Parsing it and writing `JSON.stringify` back
 * reformats the file, reorders nothing but reindents everything, and drops a
 * trailing newline or a two-space indent somebody chose — a one-line version
 * bump that arrives as a whole-file diff. So the file is scanned for the exact
 * byte range of each value, only those bytes are replaced, and the result is
 * parsed again and compared against what was intended. A file whose rewrite
 * does not parse back to exactly the intended values is not written.
 */
import type { CliErrorCode } from "./cli-contract";
import fs from "fs";
import path from "path";
import { renameProjectFileLiterals } from "./upgrade-project-files";
import { execFileSync } from "child_process";
import { isDeepStrictEqual } from "util";
import { getPMCommands } from "./utils/package-manager";
import { upgradeUiTablePreferences } from "@corabase/types";
import { rewriteRowNamesInProse, rewriteRowNamesInSource, type TsMorph } from "./codemod/row-names";
import { rewriteRemovedMembers } from "./codemod/removed-members";
import { rewriteRemovedExports, rewriteRemovedNamesInProse } from "./codemod/removed-names";
import { findChangedCalls } from "./codemod/changed-calls";
import { rewriteSlotWrappers } from "./codemod/slot-wrappers";
import { rewriteSlotsInProse, rewriteSlotsInSource } from "./codemod/slots";

/** The dependency blocks a pin is moved in. `peerDependencies` is not one. */
export const PIN_FIELDS = ["dependencies", "devDependencies", "optionalDependencies"] as const;
export type PinField = typeof PIN_FIELDS[number];

/**
 * A peer range states what a consumer may bring, and is not this project's pin
 * to move. A peer on the old scope is renamed all the same: a consumer can no
 * longer bring that package, so the range is carried over to the new name
 * ({@link peerRangeAtTarget}).
 */
const PEER_FIELD = "peerDependencies";

/** Every framework package lives under this scope. */
export const FRAMEWORK_SCOPE = "@corabase/";

/**
 * The framework's scope before the rename to Corabase (2026-11-30). `corabase
 * upgrade` moves a `@rebasepro/x` pin to `@corabase/x` at the target release,
 * and rewrites the project's imports (`rewriteLegacyImports`).
 */
export const LEGACY_FRAMEWORK_SCOPE = "@rebasepro/";

/** `@rebasepro/x` → `@corabase/x`; any other name as it is. */
export function currentPackageName(name: string): string {
    return name.startsWith(LEGACY_FRAMEWORK_SCOPE) ? FRAMEWORK_SCOPE + name.slice(LEGACY_FRAMEWORK_SCOPE.length) : name;
}

/**
 * The first release published under {@link FRAMEWORK_SCOPE}. Below it the
 * packages exist only as `@rebasepro/*`, so renaming a pin to `@corabase/x`
 * at such a target names a version that was never published.
 */
export const FIRST_CORABASE_RELEASE = "0.39.0";

/** The package whose published versions stand for the release as a whole. */
export const RELEASE_PACKAGE = "@corabase/cli";

/** `MAJOR.MINOR.PATCH`, with an optional prerelease and build, and nothing else. */
const SEMVER =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** Whether `value` is one exact version — `0.21.0`, `0.21.1-canary.g8c5a265`. */
export function isExactVersion(value: string): boolean {
    return SEMVER.test(value);
}

/** An error that carries the `--json` envelope's code and a remedy. */
export class UpgradeError extends Error {
    constructor(message: string, readonly code: CliErrorCode, readonly hint?: string) {
        super(message);
        this.name = "UpgradeError";
    }
}

/* ─── which specs move ─────────────────────────────────────────────────────── */

export type SpecClass =
    /** A plain version, optionally `^` or `~`: moved, keeping the prefix. */
    | { kind: "movable"; prefix: "" | "^" | "~"; version: string }
    /** A path on this machine. As a pin it is left alone; as an override it wins over every pin. */
    | { kind: "local"; protocol: "link:" | "file:" | "portal:" }
    /** A pnpm `catalog:` reference: the version is in pnpm-workspace.yaml's catalog, and moves there. */
    | { kind: "catalog"; catalog: string }
    /** Anything else, with the reason it is left alone. */
    | { kind: "other"; reason: string };

/**
 * What a dependency spec is, as far as moving it goes.
 *
 * Only a plain version is moved, because only a plain version has an obvious
 * answer: `^0.19.1` becomes `^0.21.0`. A `>=` floor, a `||` union or a partial
 * `^0.19` could each be rewritten several ways, and a tag or a workspace link
 * already means something other than "this release" — so each is reported with
 * its reason and left as written.
 */
export function classifySpec(spec: string): SpecClass {
    const movable = /^([\^~]?)(.+)$/.exec(spec);
    if (movable && isExactVersion(movable[2])) {
        return { kind: "movable", prefix: movable[1] as "" | "^" | "~", version: movable[2] };
    }
    for (const protocol of ["link:", "file:", "portal:"] as const) {
        if (spec.startsWith(protocol)) return { kind: "local", protocol };
    }
    const catalog = /^catalog:(.*)$/.exec(spec.trim());
    if (catalog) return { kind: "catalog", catalog: catalog[1].trim() || "default" };
    return { kind: "other", reason: otherReason(spec) };
}

/** Why a spec that does not move is left alone, as the report says it. */
function leftAloneReason(cls: Exclude<SpecClass, { kind: "movable" }>): string {
    if (cls.kind === "local") {
        return `a local ${cls.protocol} path, which points at a checkout on this machine rather than a release`;
    }
    if (cls.kind === "catalog") return "a catalog: reference inside a catalog, which pnpm does not resolve";
    return cls.reason;
}

function otherReason(spec: string): string {
    const trimmed = spec.trim();
    if (trimmed.startsWith("workspace:")) return "a workspace: link, resolved inside this repository rather than from the registry";
    if (trimmed.startsWith("npm:")) return "an npm: alias; move the aliased version by hand";
    if (/^(git\+|git:|github:|gitlab:|bitbucket:|git@)/.test(trimmed) || /^https?:\/\//.test(trimmed)) {
        return "a git or URL dependency, not a registry version";
    }
    if (trimmed === "" || trimmed === "*" || /^[xX]$/.test(trimmed)) return "a wildcard, which already takes whatever the registry has";
    if (trimmed.includes("||")) return "a union of ranges, with no single version to move";
    if (/^[<>=]/.test(trimmed) || /\s-\s/.test(trimmed)) return "a comparator range, with no single version to move";
    if (/^[\^~]?v?\d/.test(trimmed)) return "not a plain MAJOR.MINOR.PATCH version";
    return "a dist-tag, not a version";
}

/**
 * The framework package an override key targets, as written — `@corabase/x`,
 * or `@rebasepro/x` under the scope from before the rename — or null.
 *
 * pnpm and npm key an override by name, optionally narrowed: `@corabase/x@<1`,
 * `parent>@corabase/x`; yarn's `resolutions` by a path, `**\/@corabase/x`. The
 * target is the last segment either way.
 */
export function overrideTarget(key: string): string | null {
    const match = /(?:^|[/>])(@(?:corabase|rebasepro)\/[^/@>\s]+)(?:@[^/>]*)?$/.exec(key);
    return match ? match[1] : null;
}

/** An override key whose target is on the old scope, aimed at the same package on the new one. */
function currentOverrideKey(key: string): string {
    return key.replace(/(^|[/>])@rebasepro\/([^/@>\s]+)((?:@[^/>]*)?)$/, "$1@corabase/$2$3");
}

/**
 * A peer range on the old scope, as the range the same peer takes on the new
 * one. A plain version moves to the target, keeping its prefix, like a pin. A
 * wildcard or an open floor (`>=0.38`) already admits the target and is kept.
 * Any other version range (`^0.38`, `>=0.38 <0.39`, a union) names releases the
 * new scope never published, and becomes the target's caret. A spec that is not
 * a version range — a tag, a `workspace:` or local link — is kept as written.
 */
function peerRangeAtTarget(spec: string, cls: SpecClass, target: string): string {
    if (cls.kind === "movable") return `${cls.prefix}${target}`;
    if (cls.kind !== "other") return spec;
    const trimmed = spec.trim();
    if (trimmed === "" || trimmed === "*" || /^[xX]$/.test(trimmed)) return spec;
    if (/^>=?\s*v?\d[0-9A-Za-z.+-]*$/.test(trimmed)) return spec;
    if (/^[\^~<>=]|^v?\d/.test(trimmed) || trimmed.includes("||")) return `^${target}`;
    return spec;
}

/* ─── finding the files ────────────────────────────────────────────────────── */

export interface ProjectFiles {
    /** Absolute paths, in a stable order. */
    packageJsons: string[];
    workspaceYamls: string[];
}

/**
 * Directories the walk never enters: installed packages, build output (`dist`,
 * `dist-bundle`, `dist-bundle-admin`, …) and anything hidden (`.git`,
 * `.corabase`, an editor's worktrees). None of them hold a manifest anybody
 * authored for this project, and `dist-bundle/package.json` in particular is a
 * generated copy that `cora build` rewrites anyway. They are skipped whether
 * or not git ignores them.
 */
function skipDirectory(name: string): boolean {
    return name === "node_modules" || isBuildOutput(name) || name.startsWith(".");
}

/**
 * `dist` and the build outputs named after it (`dist-bundle`,
 * `dist-bundle-admin`, `dist_types`, `dist.old`). Not every name that starts
 * with the letters: `distribution/`, `distributors/` and `districts/` are
 * source somebody wrote.
 */
function isBuildOutput(name: string): boolean {
    return /^dist(?:$|[-_.])/.test(name);
}

/** `git -C <cwd> …`, returning stdout. Throws when git is missing or refuses. */
export type GitRunner = (cwd: string, args: string[]) => string;

const runGit: GitRunner = (cwd, args) => execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    // `ls-files` on a large monorepo is megabytes; the default 1 MiB buffer
    // would kill it and silently fall back to the walk.
    maxBuffer: 256 * 1024 * 1024
});

/**
 * The files git counts as part of the project — tracked, or untracked and not
 * ignored — relative to `projectRoot`, POSIX. Null when git has no say: no git,
 * no repository, or a repository that lists nothing under the project root.
 *
 * Listing nothing means the repository ignores the project as a whole: a copy
 * of it under a gitignored scratch directory, say. Running the upgrade in that
 * copy is asking for the copy to move, and the repository's rules would leave
 * nothing in it to move. Asked with `git ls-files` rather than
 * `git check-ignore`, which answers differently across git versions for a
 * directory and for a negated pattern.
 */
function gitProjectFiles(projectRoot: string, git: GitRunner): Set<string> | null {
    let listed: string;
    try {
        listed = git(projectRoot, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
    } catch {
        return null;
    }
    const files = new Set(listed.split("\0").filter(Boolean));
    return files.size > 0 ? files : null;
}

/**
 * Every `package.json` and `pnpm-workspace.yaml` under the project root that
 * belongs to the project.
 *
 * In a git repository that means what git lists: a gitignored build context,
 * scratch copy or vendored package is not the project's, and rewriting it
 * would change files nobody committed. The walk enters only directories that
 * hold a listed file, so an ignored tree is not read at all. Outside a
 * repository every directory is walked. {@link skipDirectory} applies either
 * way.
 */
export function discoverProjectFiles(projectRoot: string, git: GitRunner = runGit): ProjectFiles {
    const found: ProjectFiles = { packageJsons: [], workspaceYamls: [] };
    const listed = gitProjectFiles(projectRoot, git);
    /** Every directory a listed file sits in, at any depth. */
    const listedDirectories = new Set<string>();
    for (const file of listed ?? []) {
        for (let dir = path.posix.dirname(file); dir !== "." && !listedDirectories.has(dir); dir = path.posix.dirname(dir)) {
            listedDirectories.add(dir);
        }
    }

    const walk = (dir: string, relativeDir: string): void => {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
            // `isDirectory()` is false for a symlink, so a linked workspace
            // package is not walked twice and a cycle cannot form.
            if (entry.isDirectory()) {
                if (!skipDirectory(entry.name) && (!listed || listedDirectories.has(relative))) walk(full, relative);
            } else if (entry.isFile() && (!listed || listed.has(relative))) {
                if (entry.name === "package.json") found.packageJsons.push(full);
                else if (entry.name === "pnpm-workspace.yaml") found.workspaceYamls.push(full);
            }
        }
    };
    walk(projectRoot, "");
    return found;
}

/* ─── the result ───────────────────────────────────────────────────────────── */

/** Where a catalog pin sits: `catalog`, or `catalogs.<name>` for a named one. */
export type CatalogField = "catalog" | `catalogs.${string}`;

export interface ChangedPin {
    /** Relative to the project root, POSIX separators. */
    file: string;
    name: string;
    field: PinField | typeof PEER_FIELD | CatalogField;
    from: string;
    to: string;
}

export interface SkippedSpec {
    file: string;
    name: string;
    /** A dependency block, or the override block the entry sits in. */
    field: string;
    spec: string;
    reason: string;
}

export type OverrideAction = "bumped" | "kept-local" | "removed-local";

export interface OverrideFinding {
    file: string;
    /** The override key as written — `@corabase/types`, or a narrowed one — or as renamed. */
    name: string;
    /** The key as it was written, when it named the scope from before the rename and was renamed. */
    renamedFrom?: string;
    spec: string;
    action: OverrideAction;
    /** The new value, for a bumped override. */
    to?: string;
}

export interface UnreadableFile {
    file: string;
    reason: string;
}

export interface UpgradePlan {
    target: string;
    changed: ChangedPin[];
    skipped: SkippedSpec[];
    overrides: OverrideFinding[];
    unreadable: UnreadableFile[];
    /** The files whose content changes, with the new content. */
    writes: Array<{ file: string; absolute: string; content: string }>;
    /** Pins, overrides and catalog entries that were already on the target. */
    unchanged: number;
    /**
     * Every framework package a dependency block installs at the target once
     * the plan is written — moved or already there — under its current name,
     * with the `package.json` that pins it. What {@link pinsNotInstalled}
     * checks `node_modules` against.
     */
    installs: Array<{ file: string; name: string }>;
}

/**
 * The `catalog:` references a plan met, and the catalog entries it found.
 *
 * A reference names no version, so it is not a pin to move: the catalog entry
 * it resolves to is. But the catalog may not be anywhere this looked — a
 * project inside a larger workspace keeps it above the project root — and a
 * reference to an entry nobody moved must be reported, not passed over.
 */
interface CatalogLedger {
    refs: Array<{ file: string; name: string; field: string; spec: string; catalog: string; pkg: string }>;
    /**
     * `catalogKey(catalog, package)` for every framework entry of every catalog
     * read, under the name it has after the rewrite: an old-scope entry that
     * was renamed counts under its new name, one left alone under its old.
     */
    defined: Set<string>;
}

function catalogKey(catalog: string, pkg: string): string {
    return `${catalog}\u0000${pkg}`;
}

export interface PlanOptions {
    /** Remove `link:`/`file:` overrides of framework packages instead of reporting them. */
    dropLocalOverrides?: boolean;
}

/** Project-relative, POSIX. What every file path in the output looks like. */
function relativeTo(projectRoot: string, absolute: string): string {
    return path.relative(projectRoot, absolute).split(path.sep).join("/");
}

/**
 * Work out every change the upgrade makes, without writing anything.
 *
 * `--dry-run` prints this; a real run writes `writes` and nothing else.
 */
export function planUpgrade(projectRoot: string, target: string, options: PlanOptions = {}): UpgradePlan {
    if (!isExactVersion(target)) {
        throw new UpgradeError(`"${target}" is not an exact version.`, "target_invalid");
    }
    const plan: UpgradePlan = { target, changed: [], skipped: [], overrides: [], unreadable: [], writes: [], unchanged: 0, installs: [] };
    const ledger: CatalogLedger = { refs: [], defined: new Set() };
    const files = discoverProjectFiles(projectRoot);

    // Catalogs first, every one of them: whether a `catalog:` reference on the
    // old scope is renamed depends on what the catalog it resolves to is called
    // once it has been rewritten.
    const yamls = files.workspaceYamls.map(absolute => ({
        absolute,
        file: relativeTo(projectRoot, absolute),
        original: fs.readFileSync(absolute, "utf8")
    }));
    const cataloged = yamls.map(yaml => planYamlCatalogs(yaml.file, yaml.original, target, plan, ledger));
    yamls.forEach((yaml, index) => {
        const content = planYamlOverrides(yaml.file, cataloged[index], target, options, plan, ledger);
        if (content !== yaml.original) plan.writes.push({ file: yaml.file, absolute: yaml.absolute, content });
    });

    for (const absolute of files.packageJsons) {
        const file = relativeTo(projectRoot, absolute);
        const original = fs.readFileSync(absolute, "utf8");
        const content = planPackageJson(file, original, target, options, plan, ledger);
        if (content !== null && content !== original) plan.writes.push({ file, absolute, content });
    }

    // Refused before anything is written: every `@rebasepro/x` this plan
    // renames would be pinned to a `@corabase/x` version that does not exist,
    // and the install would fail with "No matching version" after the files
    // (imports included) had moved.
    const renames = plan.changed.some(pin => pin.from.startsWith(LEGACY_FRAMEWORK_SCOPE))
        || plan.overrides.some(override => override.renamedFrom !== undefined);
    if (renames && isDowngrade(`${FIRST_CORABASE_RELEASE}-0`, target)) {
        throw new UpgradeError(
            `@corabase/* starts at ${FIRST_CORABASE_RELEASE}: ${target} was published only as @rebasepro/*, ` +
                "and this project's @rebasepro packages would be renamed to versions that do not exist.",
            "target_before_rename",
            `Pass --to ${FIRST_CORABASE_RELEASE} or later, or change the @rebasepro pins by hand to stay on ${target}.`
        );
    }

    for (const ref of ledger.refs) {
        if (ledger.defined.has(catalogKey(ref.catalog, ref.pkg))) continue;
        plan.skipped.push({
            file: ref.file,
            name: ref.name,
            field: ref.field,
            spec: ref.spec,
            reason: `a pnpm catalog: reference, and no catalog under this project defines it — move the version where the "${ref.catalog}" catalog is declared`
        });
    }

    return plan;
}

/**
 * The framework packages the plan pins that `node_modules` does not hold at
 * the target: absent, or on an older release. Empty once an install of the
 * pins has completed.
 *
 * An upgrade writes the pins first and installs second. When the install
 * fails — a registry that cannot be reached — the pins are on the target and
 * `node_modules` is not, and the next run finds nothing to move. This is how
 * that run knows the install is still owed, and with it everything after it.
 *
 * Each package is looked up the way Node resolves it, from the directory of
 * the `package.json` that pins it upwards. A Yarn Plug'n'Play project keeps
 * no `node_modules` to read, and is taken as installed.
 */
export function pinsNotInstalled(projectRoot: string, plan: UpgradePlan): string[] {
    if (fs.existsSync(path.join(projectRoot, ".pnp.cjs")) || fs.existsSync(path.join(projectRoot, ".pnp.js"))) return [];
    const missing = new Set<string>();
    for (const pin of plan.installs) {
        const version = installedVersion(path.dirname(path.join(projectRoot, pin.file)), pin.name);
        if (version === null || isDowngrade(plan.target, version)) missing.add(pin.name);
    }
    return [...missing].sort();
}

/** The version of `name` that Node resolves from `dir`, or null when none is installed. */
function installedVersion(dir: string, name: string): string | null {
    let current = path.resolve(dir);
    for (;;) {
        const manifest = path.join(current, "node_modules", ...name.split("/"), "package.json");
        if (fs.existsSync(manifest)) {
            try {
                const parsed: unknown = JSON.parse(fs.readFileSync(manifest, "utf8"));
                return isRecord(parsed) && typeof parsed.version === "string" ? parsed.version : null;
            } catch {
                return null;
            }
        }
        const parent = path.dirname(current);
        if (parent === current) return null;
        current = parent;
    }
}

/** Write what the plan changes. Nothing else on disk is touched. */
export function applyUpgradePlan(plan: UpgradePlan): void {
    for (const write of plan.writes) fs.writeFileSync(write.absolute, write.content, "utf8");
}

/* ─── package.json ─────────────────────────────────────────────────────────── */

/** Override blocks in a `package.json`, as paths from the root object. */
const JSON_OVERRIDE_BLOCKS: ReadonlyArray<readonly string[]> = [["pnpm", "overrides"], ["overrides"], ["resolutions"]];

function planPackageJson(
    file: string,
    original: string,
    target: string,
    options: PlanOptions,
    plan: UpgradePlan,
    ledger: CatalogLedger
): string | null {
    const bom = original.startsWith("﻿") ? "﻿" : "";
    const text = original.slice(bom.length);

    let parsed: unknown;
    let tree: JsonNode;
    try {
        parsed = JSON.parse(text);
        tree = scanJson(text);
    } catch (err) {
        plan.unreadable.push({ file, reason: `not valid JSON: ${err instanceof Error ? err.message : String(err)}` });
        return null;
    }
    if (!isRecord(parsed) || tree.kind !== "object") {
        plan.unreadable.push({ file, reason: "not a JSON object" });
        return null;
    }

    const expected = structuredClone(parsed);
    const edits: TextEdit[] = [];
    /** Override members to remove, as [block path, key]. */
    const removals: Array<[readonly string[], string]> = [];

    /** Give `member` the key `key` and the value `value`, editing only the bytes that change. */
    const rewriteMember = (member: JsonMember, blockPath: readonly string[], key: string, value: string): void => {
        if (key !== member.key) {
            edits.push({ start: member.keyStart, end: member.keyStart + JSON.stringify(member.key).length, replacement: JSON.stringify(key) });
            deletePath(expected, [...blockPath, member.key]);
        }
        if (member.value.kind === "string" && member.value.value !== value) {
            edits.push({ start: member.value.start, end: member.value.end, replacement: JSON.stringify(value) });
        }
        setPath(expected, [...blockPath, key], value);
    };

    for (const field of [...PIN_FIELDS, PEER_FIELD] as const) {
        const block = memberValue(tree, [field]);
        if (block?.kind !== "object") continue;
        for (const member of block.members) {
            const legacy = member.key.startsWith(LEGACY_FRAMEWORK_SCOPE);
            const framework = member.key.startsWith(FRAMEWORK_SCOPE) || legacy;
            if (field === PEER_FIELD ? !legacy : !framework) continue;
            if (member.value.kind !== "string") {
                plan.skipped.push({ file, name: member.key, field, spec: text.slice(member.value.start, member.value.end), reason: "not a string" });
                continue;
            }
            const spec = member.value.value;
            const cls = classifySpec(spec);
            const name = currentPackageName(member.key);
            if (field === PEER_FIELD) {
                const to = peerRangeAtTarget(spec, cls, target);
                rewriteMember(member, [field], name, to);
                plan.changed.push({ file, name, field, from: `${member.key}@${spec}`, to });
            } else if (cls.kind === "movable") {
                plan.installs.push({ file, name });
                const to = `${cls.prefix}${target}`;
                if (to === spec && !legacy) {
                    plan.unchanged++;
                    continue;
                }
                // Under its new name, at the same place in the file.
                rewriteMember(member, [field], name, to);
                plan.changed.push({ file, name, field, from: legacy ? `${member.key}@${spec}` : spec, to });
            } else if (cls.kind === "catalog") {
                if (legacy && ledger.defined.has(catalogKey(cls.catalog, name))) {
                    rewriteMember(member, [field], name, spec);
                    plan.changed.push({ file, name, field, from: `${member.key}@${spec}`, to: spec });
                } else {
                    ledger.refs.push({ file, name: member.key, field, spec, catalog: cls.catalog, pkg: member.key });
                }
            } else {
                plan.skipped.push({ file, name: member.key, field, spec, reason: leftAloneReason(cls) });
            }
        }
    }

    for (const blockPath of JSON_OVERRIDE_BLOCKS) {
        const block = memberValue(tree, blockPath);
        if (block?.kind !== "object") continue;
        const field = blockPath.join(".");
        for (const member of block.members) {
            const pkg = overrideTarget(member.key);
            if (!pkg) continue;
            if (member.value.kind !== "string") {
                plan.skipped.push({
                    file,
                    name: member.key,
                    field,
                    spec: text.slice(member.value.start, member.value.end),
                    reason: "a nested override, which has no single version to move; edit it by hand"
                });
                continue;
            }
            const spec = member.value.value;
            const cls = classifySpec(spec);
            const legacy = pkg.startsWith(LEGACY_FRAMEWORK_SCOPE);
            const key = legacy ? currentOverrideKey(member.key) : member.key;
            const renamed = legacy ? { renamedFrom: member.key } : {};
            if (cls.kind === "movable") {
                const to = `${cls.prefix}${target}`;
                if (to === spec && !legacy) {
                    plan.unchanged++;
                    continue;
                }
                rewriteMember(member, blockPath, key, to);
                plan.overrides.push({ file, name: key, ...renamed, spec, action: "bumped", to });
            } else if (cls.kind === "catalog") {
                if (legacy && ledger.defined.has(catalogKey(cls.catalog, currentPackageName(pkg)))) {
                    rewriteMember(member, blockPath, key, spec);
                    plan.overrides.push({ file, name: key, ...renamed, spec, action: "bumped", to: spec });
                } else {
                    ledger.refs.push({ file, name: member.key, field, spec, catalog: cls.catalog, pkg });
                }
            } else if (cls.kind === "local") {
                if (options.dropLocalOverrides) {
                    removals.push([blockPath, member.key]);
                    deletePath(expected, [...blockPath, member.key]);
                    plan.overrides.push({ file, name: member.key, spec, action: "removed-local" });
                } else {
                    plan.overrides.push({ file, name: member.key, spec, action: "kept-local" });
                }
            } else {
                plan.skipped.push({ file, name: member.key, field, spec, reason: leftAloneReason(cls) });
            }
        }
    }

    if (edits.length === 0 && removals.length === 0) return original;

    let next = applyEdits(text, edits);
    for (const [blockPath, key] of removals) {
        next = removeJsonMember(next, blockPath, key);
    }
    // An override block that only held local links is removed with them, and
    // `pnpm` with it when nothing else was in it — an empty `{}` left behind is
    // a line of diff that says nothing.
    for (const blockPath of JSON_OVERRIDE_BLOCKS) {
        if (!removals.some(([removedFrom]) => removedFrom === blockPath)) continue;
        for (let depth = blockPath.length; depth > 0; depth--) {
            const containerPath = blockPath.slice(0, depth);
            const node = memberValue(scanJson(next), containerPath);
            if (node?.kind !== "object" || node.members.length > 0) break;
            next = removeJsonMember(next, containerPath.slice(0, -1), containerPath[containerPath.length - 1]);
            deletePath(expected, containerPath);
        }
    }

    // The rewrite is only kept if it says exactly what was meant — every value
    // that was supposed to change, and nothing else.
    let reparsed: unknown;
    try {
        reparsed = JSON.parse(next);
    } catch {
        reparsed = undefined;
    }
    if (!isDeepStrictEqual(reparsed, expected)) {
        throw new UpgradeError(
            `Could not rewrite ${file} without disturbing it; nothing was written.`,
            "rewrite_failed",
            "Move its @corabase versions by hand, then run `cora upgrade` again."
        );
    }
    return bom + next;
}

/* ─── a JSON scanner that keeps byte offsets ───────────────────────────────── */

interface JsonMember {
    key: string;
    keyStart: number;
    value: JsonNode;
}

type JsonNode =
    | { kind: "object"; start: number; end: number; members: JsonMember[] }
    | { kind: "array"; start: number; end: number }
    | { kind: "string"; start: number; end: number; value: string }
    | { kind: "scalar"; start: number; end: number };

/**
 * The structure of a JSON document, with where each value starts and ends.
 *
 * `JSON.parse` answers what a file says; this answers where it says it, which is
 * what a rewrite that leaves every other byte alone needs. Throws on anything
 * that is not JSON — callers have already parsed the same text, so that never
 * happens in practice.
 */
function scanJson(text: string): JsonNode {
    let i = 0;
    const WHITESPACE = " \t\n\r";
    const skipWhitespace = (): void => {
        while (i < text.length && WHITESPACE.includes(text[i])) i++;
    };
    const unexpected = (): never => {
        throw new Error(`unexpected ${i < text.length ? `"${text[i]}"` : "end of input"} at offset ${i}`);
    };
    const readString = (): { kind: "string"; start: number; end: number; value: string } => {
        const start = i;
        if (text[i] !== "\"") unexpected();
        i++;
        while (i < text.length && text[i] !== "\"") i += text[i] === "\\" ? 2 : 1;
        if (i >= text.length) unexpected();
        i++;
        return { kind: "string", start, end: i, value: JSON.parse(text.slice(start, i)) as string };
    };
    const readValue = (): JsonNode => {
        skipWhitespace();
        const start = i;
        if (text[i] === "{") {
            i++;
            const members: JsonMember[] = [];
            skipWhitespace();
            if (text[i] === "}") {
                i++;
                return { kind: "object", start, end: i, members };
            }
            for (;;) {
                skipWhitespace();
                const key = readString();
                skipWhitespace();
                if (text[i] !== ":") unexpected();
                i++;
                members.push({ key: key.value, keyStart: key.start, value: readValue() });
                skipWhitespace();
                if (text[i] === ",") {
                    i++;
                    continue;
                }
                if (text[i] === "}") {
                    i++;
                    return { kind: "object", start, end: i, members };
                }
                unexpected();
            }
        }
        if (text[i] === "[") {
            i++;
            skipWhitespace();
            if (text[i] === "]") {
                i++;
                return { kind: "array", start, end: i };
            }
            for (;;) {
                readValue();
                skipWhitespace();
                if (text[i] === ",") {
                    i++;
                    continue;
                }
                if (text[i] === "]") {
                    i++;
                    return { kind: "array", start, end: i };
                }
                unexpected();
            }
        }
        if (text[i] === "\"") return readString();
        while (i < text.length && !",:{}[]\"".includes(text[i]) && !WHITESPACE.includes(text[i])) i++;
        if (i === start) unexpected();
        return { kind: "scalar", start, end: i };
    };
    const root = readValue();
    skipWhitespace();
    if (i !== text.length) unexpected();
    return root;
}

/** The value at a path of object keys, or undefined. The last duplicate wins, as in `JSON.parse`. */
function memberValue(root: JsonNode, keys: readonly string[]): JsonNode | undefined {
    let node: JsonNode | undefined = root;
    for (const key of keys) {
        if (node?.kind !== "object") return undefined;
        const members: JsonMember[] = node.members.filter(m => m.key === key);
        node = members[members.length - 1]?.value;
    }
    return node;
}

interface TextEdit {
    start: number;
    end: number;
    replacement: string;
}

/** Apply non-overlapping edits, last first so the earlier offsets stay valid. */
function applyEdits(text: string, edits: TextEdit[]): string {
    let out = text;
    for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
        out = out.slice(0, edit.start) + edit.replacement + out.slice(edit.end);
    }
    return out;
}

/**
 * Remove one member from the object at `objectPath`, taking its comma with it.
 *
 * Rescans rather than trusting offsets from before an earlier edit. A middle or
 * first member takes everything up to the next key, so the next member inherits
 * its indentation; the last takes the comma and whitespace after the previous
 * value, so the closing brace keeps its line; an only member leaves `{}`.
 */
function removeJsonMember(text: string, objectPath: readonly string[], key: string): string {
    const container = memberValue(scanJson(text), objectPath);
    if (container?.kind !== "object") return text;
    const index = container.members.findIndex(m => m.key === key);
    if (index === -1) return text;
    const members = container.members;
    const member = members[index];
    if (members.length === 1) {
        return text.slice(0, container.start + 1) + text.slice(container.end - 1);
    }
    if (index < members.length - 1) {
        return text.slice(0, member.keyStart) + text.slice(members[index + 1].keyStart);
    }
    return text.slice(0, members[index - 1].value.end) + text.slice(member.value.end);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function setPath(root: Record<string, unknown>, keys: string[], value: unknown): void {
    let node: Record<string, unknown> = root;
    for (const key of keys.slice(0, -1)) {
        const next = node[key];
        if (!isRecord(next)) return;
        node = next;
    }
    node[keys[keys.length - 1]] = value;
}

function deletePath(root: Record<string, unknown>, keys: readonly string[]): void {
    let node: Record<string, unknown> = root;
    for (const key of keys.slice(0, -1)) {
        const next = node[key];
        if (!isRecord(next)) return;
        node = next;
    }
    delete node[keys[keys.length - 1]];
}

/* ─── pnpm-workspace.yaml ──────────────────────────────────────────────────── */

interface YamlOverride {
    /** Index into the file's lines. */
    line: number;
    key: string;
    value: string;
    /** Where the key's text sits within the line, quotes excluded. */
    keyStart: number;
    keyEnd: number;
    /** Where the value's text sits within the line, quotes excluded. */
    valueStart: number;
    valueEnd: number;
}

interface YamlOverridesBlock {
    /** The block's key line — `overrides:`, `catalog:`. */
    keyLine: number;
    /** The block's lines, `keyLine` excluded: indented, blank or comment-only. */
    lines: number[];
    entries: YamlOverride[];
    /** Lines in the block that are neither an entry, nor blank, nor a comment. */
    otherContent: number;
}

/** Lines, each without its `\r`, and whether the file used them. */
function splitLines(text: string): string[] {
    return text.split("\n").map(line => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

/**
 * A YAML scalar at the start of `rest`: its text, and where that text sits.
 *
 * Double- and single-quoted and plain scalars, which is every shape an override
 * value is written in. A double-quoted one with an escape in it is refused
 * rather than decoded: no version or path needs one, and getting the decoding
 * wrong would rewrite a value this does not understand.
 */
function readYamlScalar(rest: string): { value: string; start: number; end: number } | null {
    if (rest.startsWith("\"")) {
        const close = rest.indexOf("\"", 1);
        if (close === -1 || rest.slice(1, close).includes("\\")) return null;
        if (!/^\s*(#.*)?$/.test(rest.slice(close + 1))) return null;
        return { value: rest.slice(1, close), start: 1, end: close };
    }
    if (rest.startsWith("'")) {
        const close = rest.indexOf("'", 1);
        if (close === -1 || rest[close + 1] === "'") return null;
        if (!/^\s*(#.*)?$/.test(rest.slice(close + 1))) return null;
        return { value: rest.slice(1, close), start: 1, end: close };
    }
    const comment = rest.search(/\s#/);
    const plain = (comment === -1 ? rest : rest.slice(0, comment)).trimEnd();
    if (plain === "" || /^[[{&*!|>%@`]/.test(plain)) return null;
    return { value: plain, start: 0, end: plain.length };
}

/**
 * A top-level block mapping of a `pnpm-workspace.yaml` — `overrides:`,
 * `catalog:` — read line by line.
 *
 * Deliberately narrow. The file is YAML, and the CLI carries no YAML parser; the
 * shape pnpm documents and every project writes is a block mapping of one
 * scalar per line, which a line reader handles exactly. Anything else in the
 * block is counted rather than guessed at, and an inline `overrides: { … }` is
 * reported as not handled.
 */
function readYamlBlock(lines: string[], key: "overrides" | "catalog"): YamlOverridesBlock | null {
    const keyLine = lines.findIndex(line => new RegExp(`^${key}:\\s*(#.*)?$`).test(line));
    if (keyLine === -1) return null;

    const block: YamlOverridesBlock = { keyLine, lines: [], entries: [], otherContent: 0 };
    for (let index = keyLine + 1; index < lines.length; index++) {
        const line = lines[index];
        if (line.trim() !== "" && !/^\s/.test(line) && !line.startsWith("#")) break;
        block.lines.push(index);
        if (line.trim() === "" || /^\s*#/.test(line)) continue;

        const entry = readYamlEntry(line, index);
        if (entry) block.entries.push(entry);
        else block.otherContent++;
    }
    return block;
}

/** One `key: scalar` line of a block mapping, or null when it is anything else. */
function readYamlEntry(line: string, index: number): YamlOverride | null {
    const entry = /^(\s+)("[^"]*"|'[^']*'|[^\s"'#][^:#]*?)\s*:(\s+|$)/.exec(line);
    const valueOffset = entry ? entry[0].length : -1;
    const scalar = entry ? readYamlScalar(line.slice(valueOffset)) : null;
    if (!entry || !scalar) return null;
    const rawKey = entry[2];
    const quoted = /^["']/.test(rawKey);
    const keyStart = entry[1].length + (quoted ? 1 : 0);
    return {
        line: index,
        key: quoted ? rawKey.slice(1, -1) : rawKey,
        keyStart,
        keyEnd: entry[1].length + rawKey.length - (quoted ? 1 : 0),
        value: scalar.value,
        valueStart: valueOffset + scalar.start,
        valueEnd: valueOffset + scalar.end
    };
}

/** `line` with `entry`'s key and value replaced, quotes, spacing and comment kept. */
function rewriteYamlEntry(line: string, entry: YamlOverride, key: string, value: string): string {
    return line.slice(0, entry.keyStart) + key + line.slice(entry.keyEnd, entry.valueStart) + value + line.slice(entry.valueEnd);
}

/** One pnpm catalog: `catalog:` is the one named "default". */
interface YamlCatalog {
    name: string;
    field: CatalogField;
    entries: YamlOverride[];
}

/**
 * Every catalog a `pnpm-workspace.yaml` declares: the top-level `catalog:`
 * block, and each named block under `catalogs:`.
 *
 * `catalogs:` is one level deeper — a header line per catalog, its entries
 * indented under it — and is read with the same one-scalar-per-line rule.
 */
function readYamlCatalogs(lines: string[]): YamlCatalog[] {
    const catalogs: YamlCatalog[] = [];
    const single = readYamlBlock(lines, "catalog");
    if (single) catalogs.push({ name: "default", field: "catalog", entries: single.entries });

    const keyLine = lines.findIndex(line => /^catalogs:\s*(#.*)?$/.test(line));
    if (keyLine === -1) return catalogs;

    let current: YamlCatalog | null = null;
    let headerIndent = -1;
    for (let index = keyLine + 1; index < lines.length; index++) {
        const line = lines[index];
        if (line.trim() !== "" && !/^\s/.test(line) && !line.startsWith("#")) break;
        if (line.trim() === "" || /^\s*#/.test(line)) continue;

        const indent = line.length - line.trimStart().length;
        const header = /^\s+("[^"]*"|'[^']*'|[^\s"'#][^:#]*?)\s*:\s*(#.*)?$/.exec(line);
        if (header && (headerIndent === -1 || indent === headerIndent)) {
            headerIndent = indent;
            const name = /^["']/.test(header[1]) ? header[1].slice(1, -1) : header[1];
            current = { name, field: `catalogs.${name}`, entries: [] };
            catalogs.push(current);
            continue;
        }
        if (!current || indent <= headerIndent) continue;
        const entry = readYamlEntry(line, index);
        if (entry) current.entries.push(entry);
    }
    return catalogs;
}

/**
 * Move the framework entries of every catalog. Entries are rewritten in place
 * — a catalog loses no line — and the result is read back and held to what was
 * meant, like every other rewrite here. An entry on the scope from before the
 * rename is renamed to the new scope as it moves; the `catalog:` references to
 * it follow in `planPackageJson`.
 */
function planYamlCatalogs(
    file: string,
    original: string,
    target: string,
    plan: UpgradePlan,
    ledger: CatalogLedger
): string {
    const lines = splitLines(original);
    const catalogs = readYamlCatalogs(lines);

    for (const key of ["catalog", "catalogs"]) {
        const inline = lines.find(line => new RegExp(`^${key}:\\s*[^\\s#]`).test(line));
        if (inline && (inline.includes(FRAMEWORK_SCOPE) || inline.includes(LEGACY_FRAMEWORK_SCOPE))) {
            plan.skipped.push({
                file,
                name: key,
                field: key,
                spec: inline.slice(key.length + 1).trim(),
                reason: `an inline ${key} map, which this does not rewrite; write it as a block, or edit it by hand`
            });
        }
    }
    if (catalogs.length === 0) return original;

    const next = [...lines];
    const expected: Array<[string, string, string]> = [];
    for (const catalog of catalogs) {
        for (const entry of catalog.entries) {
            const meant: [string, string, string] = [catalog.field, entry.key, entry.value];
            expected.push(meant);
            const legacy = entry.key.startsWith(LEGACY_FRAMEWORK_SCOPE);
            if (!entry.key.startsWith(FRAMEWORK_SCOPE) && !legacy) continue;
            const name = currentPackageName(entry.key);

            const cls = classifySpec(entry.value);
            if (cls.kind !== "movable") {
                ledger.defined.add(catalogKey(catalog.name, entry.key));
                plan.skipped.push({ file, name: entry.key, field: catalog.field, spec: entry.value, reason: leftAloneReason(cls) });
                continue;
            }
            if (legacy && catalog.entries.some(other => other.key === name)) {
                ledger.defined.add(catalogKey(catalog.name, entry.key));
                plan.skipped.push({
                    file,
                    name: entry.key,
                    field: catalog.field,
                    spec: entry.value,
                    reason: `the catalog also declares ${name}, which replaces this entry; remove it by hand`
                });
                continue;
            }
            ledger.defined.add(catalogKey(catalog.name, name));
            const to = `${cls.prefix}${target}`;
            if (to === entry.value && !legacy) {
                plan.unchanged++;
                continue;
            }
            meant[1] = name;
            meant[2] = to;
            next[entry.line] = rewriteYamlEntry(next[entry.line], entry, name, to);
            plan.changed.push({ file, name, field: catalog.field, from: legacy ? `${entry.key}@${entry.value}` : entry.value, to });
        }
    }

    const content = next.join(original.includes("\r\n") ? "\r\n" : "\n");
    const after = readYamlCatalogs(splitLines(content))
        .flatMap(catalog => catalog.entries.map(e => [catalog.field, e.key, e.value]));
    if (!isDeepStrictEqual(after, expected)) {
        throw new UpgradeError(
            `Could not rewrite ${file} without disturbing it; nothing was written.`,
            "rewrite_failed",
            "Move its @corabase catalog entries by hand, then run `cora upgrade` again."
        );
    }
    return content;
}

function planYamlOverrides(
    file: string,
    original: string,
    target: string,
    options: PlanOptions,
    plan: UpgradePlan,
    ledger: CatalogLedger
): string {
    const lines = splitLines(original);
    const crlf = original.includes("\r\n");
    const block = readYamlBlock(lines, "overrides");

    if (!block) {
        const inline = lines.find(line => /^overrides:\s*[^\s#]/.test(line));
        if (inline && (inline.includes(FRAMEWORK_SCOPE) || inline.includes(LEGACY_FRAMEWORK_SCOPE))) {
            plan.skipped.push({
                file,
                name: "overrides",
                field: "overrides",
                spec: inline.slice("overrides:".length).trim(),
                reason: "an inline overrides map, which this does not rewrite; write it as a block, or edit it by hand"
            });
        }
        return original;
    }

    const next = [...lines];
    const removed = new Set<number>();
    const expected = new Map<string, string>();

    for (const entry of block.entries) {
        const pkg = overrideTarget(entry.key);
        if (!pkg) {
            expected.set(entry.key, entry.value);
            continue;
        }
        const cls = classifySpec(entry.value);
        const legacy = pkg.startsWith(LEGACY_FRAMEWORK_SCOPE);
        const key = legacy ? currentOverrideKey(entry.key) : entry.key;
        const renamed = legacy ? { renamedFrom: entry.key } : {};
        if (cls.kind === "movable") {
            const to = `${cls.prefix}${target}`;
            expected.set(key, to);
            if (to === entry.value && !legacy) {
                plan.unchanged++;
                continue;
            }
            next[entry.line] = rewriteYamlEntry(lines[entry.line], entry, key, to);
            plan.overrides.push({ file, name: key, ...renamed, spec: entry.value, action: "bumped", to });
        } else if (cls.kind === "catalog") {
            if (legacy && ledger.defined.has(catalogKey(cls.catalog, currentPackageName(pkg)))) {
                expected.set(key, entry.value);
                next[entry.line] = rewriteYamlEntry(lines[entry.line], entry, key, entry.value);
                plan.overrides.push({ file, name: key, ...renamed, spec: entry.value, action: "bumped", to: entry.value });
            } else {
                expected.set(entry.key, entry.value);
                ledger.refs.push({ file, name: entry.key, field: "overrides", spec: entry.value, catalog: cls.catalog, pkg });
            }
        } else if (cls.kind === "local") {
            if (options.dropLocalOverrides) {
                removed.add(entry.line);
                plan.overrides.push({ file, name: entry.key, spec: entry.value, action: "removed-local" });
            } else {
                expected.set(entry.key, entry.value);
                plan.overrides.push({ file, name: entry.key, spec: entry.value, action: "kept-local" });
            }
        } else {
            expected.set(entry.key, entry.value);
            plan.skipped.push({ file, name: entry.key, field: "overrides", spec: entry.value, reason: leftAloneReason(cls) });
        }
    }

    // A block the removals emptied goes too, key line included: `overrides:`
    // with nothing under it is `overrides: null`, which pnpm reads as a value.
    const survivors = block.entries.filter(entry => !removed.has(entry.line)).length + block.otherContent;
    if (removed.size > 0 && survivors === 0) removed.add(block.keyLine);

    const kept = next.filter((_, index) => !removed.has(index));
    const content = kept.join(crlf ? "\r\n" : "\n");

    // Read back with the same reader, and hold it to what was meant: the same
    // entries, in the same order, with only the intended values changed, and
    // every line outside the block untouched.
    const after = readYamlBlock(splitLines(content), "overrides");
    const afterEntries = after ? after.entries.map(e => [e.key, e.value]) : [];
    if (!isDeepStrictEqual(afterEntries, [...expected.entries()])) {
        throw new UpgradeError(
            `Could not rewrite ${file} without disturbing it; nothing was written.`,
            "rewrite_failed",
            "Move its @corabase overrides by hand, then run `cora upgrade` again."
        );
    }
    return content;
}

/* ─── the install ──────────────────────────────────────────────────────────── */

export type Installer = "pnpm" | "npm" | "yarn" | "bun";

/** Lockfiles, in the order they are looked for in each directory. */
const LOCKFILES: ReadonlyArray<[string, Installer]> = [
    ["pnpm-lock.yaml", "pnpm"],
    ["package-lock.json", "npm"],
    ["yarn.lock", "yarn"],
    ["bun.lockb", "bun"],
    ["bun.lock", "bun"]
];

/**
 * The package manager this project installs with, from what is on disk.
 *
 * A lockfile is the project's own statement, so it wins. The search starts at
 * the project root and walks up, because a project inside a workspace has its
 * lockfile at the workspace root; it stops at the repository's root, so a stray
 * lockfile in a home directory is never read as this project's choice. With no
 * lockfile anywhere, a `pnpm-workspace.yaml` still says pnpm; otherwise npm,
 * the one every Node install has.
 */
export function detectInstaller(projectRoot: string): Installer {
    let dir = path.resolve(projectRoot);
    let workspaceYaml = false;
    for (;;) {
        for (const [lockfile, installer] of LOCKFILES) {
            if (fs.existsSync(path.join(dir, lockfile))) return installer;
        }
        if (fs.existsSync(path.join(dir, "pnpm-workspace.yaml"))) workspaceYaml = true;
        const parent = path.dirname(dir);
        if (parent === dir || fs.existsSync(path.join(dir, ".git"))) break;
        dir = parent;
    }
    return workspaceYaml ? "pnpm" : "npm";
}

/**
 * The install command for each package manager — pnpm's and npm's from the
 * helpers every other command uses, yarn's and bun's spelled the same way.
 */
export function installCommand(installer: Installer): [string, string[]] {
    const [bin, ...args] = installer === "pnpm" || installer === "npm"
        ? getPMCommands(installer).install
        : [installer, "install"];
    return [bin, args];
}

/* ─── the target ───────────────────────────────────────────────────────────── */

/**
 * The exact version `--to` names.
 *
 * An exact version is used as written, with no network call: the control plane
 * passes one when it rebuilds a project, and that rebuild must not depend on a
 * registry lookup succeeding for anything but the install itself. Anything
 * else is a dist-tag, asked of the registry through `npmView` — which runs npm
 * in the project, so its `.npmrc` and the user's registry config apply.
 */
export async function resolveTarget(
    requested: string,
    npmView: (spec: string) => Promise<string>
): Promise<string> {
    const trimmed = requested.trim();
    const bare = trimmed.replace(/^v(?=\d)/, "");
    if (isExactVersion(bare)) return bare;

    if (!/^[A-Za-z][\w.-]*$/.test(trimmed)) {
        throw new UpgradeError(
            `"${requested}" is neither an exact version nor a dist-tag.`,
            "target_invalid",
            "Pass an exact version such as 0.21.0, or a dist-tag such as latest or canary."
        );
    }

    let answer: string;
    try {
        answer = (await npmView(`${RELEASE_PACKAGE}@${trimmed}`)).trim();
    } catch (err) {
        const detail = err instanceof Error ? firstLine(err.message) : String(err);
        throw new UpgradeError(
            `Could not resolve "${trimmed}" on the npm registry${detail ? `: ${detail}` : "."}`,
            "target_unresolved",
            "Check the tag and your registry access, or pass an exact version with --to."
        );
    }
    if (!isExactVersion(answer)) {
        throw new UpgradeError(
            `The registry has no single version for ${RELEASE_PACKAGE}@${trimmed}` +
                `${answer ? ` (it answered "${firstLine(answer)}")` : ""}.`,
            "target_unresolved",
            "Check the tag, or pass an exact version with --to."
        );
    }
    return answer;
}

function firstLine(text: string): string {
    return text.split("\n").map(line => line.trim()).filter(Boolean)[0] ?? "";
}

/**
 * The version of a pin: `0.38.1` for `^0.38.1`, and for
 * `@rebasepro/server@^0.38.1`, as a pin from before the rename is reported.
 */
export const pinnedVersion = (pin: string): string => pin.replace(/^@[^@]+@/, "").replace(/^[\^~]/, "");

/**
 * Whether moving from `from` to `to` goes backwards — the note the summary
 * prints, and what `cora upgrade` refuses without `--allow-downgrade`.
 *
 * Prerelease identifiers compare as SemVer orders them: a release outranks its
 * own prereleases, numbers compare as numbers, and the channel (`alpha` <
 * `beta` < `rc`) compares as text. One case SemVer orders and this does not:
 * two builds on one channel told apart by a non-numeric identifier. A canary
 * is `0.24.1-canary.g<git hash>`, and hashes sort in no order at all — so
 * `canary.gcb918fc` → `canary.g8c5a265` is neither forwards nor backwards as
 * far as the version can say, and the `canary` tag, which points at the newest
 * build, is the only thing that knows.
 */
export function isDowngrade(from: string, to: string): boolean {
    const a = SEMVER.exec(pinnedVersion(from));
    const b = SEMVER.exec(pinnedVersion(to));
    if (!a || !b) return false;
    for (let i = 1; i <= 3; i++) {
        const diff = Number(a[i]) - Number(b[i]);
        if (diff !== 0) return diff > 0;
    }
    const preA = a[4];
    const preB = b[4];
    if (preA === preB) return false;
    if (preA === undefined) return true;
    if (preB === undefined) return false;
    const partsA = preA.split(".");
    const partsB = preB.split(".");
    for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
        const x = partsA[i];
        const y = partsB[i];
        if (x === undefined) return false;
        if (y === undefined) return true;
        if (x === y) continue;
        const nx = /^\d+$/.test(x) ? Number(x) : NaN;
        const ny = /^\d+$/.test(y) ? Number(y) : NaN;
        if (!Number.isNaN(nx) && !Number.isNaN(ny)) return nx > ny;
        if (!Number.isNaN(nx)) return false;
        if (!Number.isNaN(ny)) return true;
        // Past the channel, two words are a build id, not an order.
        if (i > 0) return false;
        return x > y;
    }
    return false;
}

/**
 * The prerelease channel a project's pins are on — `canary` for
 * `0.24.1-canary.gcb918fc` — or null when none is on a prerelease, or they are
 * on more than one channel.
 *
 * The channel is the prerelease's first identifier, which is also the dist-tag
 * it is published under. `cora upgrade` with no `--to` stays on it rather than
 * defaulting to `latest`, which for a canary project is usually older than the
 * build it already has.
 */
export function prereleaseChannel(versions: readonly string[]): string | null {
    const channels = new Set<string>();
    for (const version of versions) {
        const prerelease = SEMVER.exec(pinnedVersion(version))?.[4];
        const channel = prerelease?.split(".")[0];
        if (channel && /^[A-Za-z][0-9A-Za-z-]*$/.test(channel)) channels.add(channel);
    }
    return channels.size === 1 ? [...channels][0] : null;
}

/** The pins a plan moves to an older release. */
export function downgradedPins(plan: UpgradePlan): ChangedPin[] {
    return plan.changed.filter(pin => isDowngrade(pin.from, pin.to));
}

/* ─── imports from before the rename ───────────────────────────────────────── */

/**
 * The files whose text can name a framework package: source, where an import
 * does; a stylesheet, where `@import "@rebasepro/ui/index.css"` and Tailwind's
 * `@source "../node_modules/@rebasepro"` do; and an HTML entry.
 */
const IMPORT_SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|css|scss|sass|less|html?)$/;

/** `tsconfig*.json` and `jsconfig*.json`, for `paths`. */
const COMPILER_CONFIG = /^[jt]sconfig.*\.json$/;

/**
 * The old scope where it names a package: right after a quote — a module
 * specifier, a `paths` entry — or as the `node_modules/@rebasepro` segment of a
 * path, which a stylesheet's `@source` and a config's `path.resolve` write
 * without a quote in front. The scope only counts when a package name or the
 * end of the path follows, so `@rebaseproish` and prose stay as written.
 */
const LEGACY_SPECIFIER = /(["'`])@rebasepro\/|(node_modules\/)@rebasepro(?=[/"'`)\s;,]|$)/gm;

/**
 * The files that tell a coding assistant how to write this project's code, as
 * `cora init` scaffolds them: `CLAUDE.md`, `AGENTS.md`, `.cursorrules`,
 * `.windsurfrules`, `ai-instructions.md`, and `copilot-instructions.md` in
 * `.github/`. They name the packages to import from, so they follow the
 * rename the way an import does: the next import an assistant writes from
 * them must name a package the project installs.
 */
const AGENT_INSTRUCTION_FILES = new Set(["CLAUDE.md", "AGENTS.md", ".cursorrules", ".windsurfrules", "ai-instructions.md"]);

function isAgentInstructions(name: string, dir: string): boolean {
    return AGENT_INSTRUCTION_FILES.has(name) || (name === "copilot-instructions.md" && path.basename(dir) === ".github");
}

/**
 * The old scope anywhere it is the scope in prose: `@rebasepro/server/schema`
 * in backticks or bare, and `the @rebasepro scope`. Not a longer name
 * (`@rebaseproish`), a domain (`@rebasepro.dev`) or an address
 * (`ops@rebasepro…`).
 */
const LEGACY_SCOPE_IN_PROSE = /(?<![\w.-])@rebasepro(?![\w-]|\.\w)/g;

/**
 * Hidden directories the import walk never enters: version control, the CLI's
 * own state, and the build output and caches of the frameworks a frontend is
 * built with. Every other hidden directory — `.storybook`, `.config`,
 * `.vitepress` — holds source somebody wrote, and is walked.
 */
const GENERATED_DOT_DIRECTORIES = new Set([
    ".git", ".hg", ".svn", ".rebase", ".corabase",
    ".next", ".nuxt", ".output", ".svelte-kit", ".astro", ".angular", ".expo", ".docusaurus",
    ".turbo", ".vercel", ".netlify", ".cache", ".parcel-cache", ".vite", ".wrangler",
    ".yarn", ".pnpm-store", ".npm"
]);

/**
 * Whether the import walk enters `dir`: not an install or build output
 * ({@link skipDirectory}'s rule without its blanket on hidden directories), not
 * a generated hidden directory, and not a nested checkout — a directory with
 * its own `.git`, which is another repository or another worktree of this one
 * (`.claude/worktrees/<name>`), and not this project's source.
 */
function walkForImports(name: string, dir: string): boolean {
    if (name === "node_modules" || isBuildOutput(name) || GENERATED_DOT_DIRECTORIES.has(name)) return false;
    return !fs.existsSync(path.join(dir, ".git"));
}

/**
 * Every file the rewrite passes may read, as `visit(full, name, dir)`: the
 * directories {@link walkForImports} enters, and — in a git repository — only
 * what git counts as the project, the rule {@link discoverProjectFiles} keeps
 * for the package.json files. A gitignored vendored snapshot or scratch export
 * that names the old packages on purpose is left as it is, and an ignored
 * tree is not read at all.
 */
function walkProjectSource(
    projectRoot: string,
    git: GitRunner,
    visit: (full: string, name: string, dir: string) => void
): void {
    const listed = gitProjectFiles(projectRoot, git);
    const listedDirectories = new Set<string>();
    for (const file of listed ?? []) {
        for (let dir = path.posix.dirname(file); dir !== "." && !listedDirectories.has(dir); dir = path.posix.dirname(dir)) {
            listedDirectories.add(dir);
        }
    }
    const walk = (dir: string, relativeDir: string): void => {
        let entries: fs.Dirent[];
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const entry of entries) {
            const full = path.join(dir, entry.name);
            const relative = relativeDir ? `${relativeDir}/${entry.name}` : entry.name;
            if (entry.isDirectory()) {
                if (walkForImports(entry.name, full) && (!listed || listedDirectories.has(relative))) walk(full, relative);
                continue;
            }
            if (entry.isFile() && (!listed || listed.has(relative))) visit(full, entry.name, dir);
        }
    };
    walk(projectRoot, "");
}

/** One line that runs the CLI under its pre-rename package name, as {@link findLegacyCliCommands} reports it. */
export interface LegacyCommandLine {
    /** Relative to the project root, POSIX separators. */
    file: string;
    /** 1-based. */
    line: number;
    /** The line as written, trimmed (and without a trailing comma). */
    text: string;
}

/** The CLI's package from before the rename, as a command line names it: `npx @rebasepro/cli@latest …`. */
const LEGACY_CLI_PACKAGE = /@rebasepro\/cli(?![\w-])/;

/** A CI definition: GitHub Actions, GitLab, Bitbucket, CircleCI, Azure Pipelines. */
function isCiDefinition(name: string, dir: string): boolean {
    if (/\.ya?ml$/.test(name) && path.basename(dir) === "workflows" && path.basename(path.dirname(dir)) === ".github") return true;
    if (/\.ya?ml$/.test(name) && path.basename(dir) === ".circleci") return true;
    return /^(?:\.gitlab-ci|bitbucket-pipelines|azure-pipelines)\.ya?ml$/.test(name);
}

const DOCKERFILE = /^(?:Dockerfile[\w.-]*|[\w.-]+\.Dockerfile)$/;

/**
 * The command lines that still run `@rebasepro/cli`: a `package.json` script,
 * a CI step, a Dockerfile `RUN`. Reported, never rewritten.
 *
 * `@rebasepro/*` stops at 0.38, so after the upgrade each of these still
 * fetches that CLI, which looks for `@rebasepro/server-*` in a project that
 * now pins `@corabase/*` and refuses — in CI, after a local upgrade that
 * reported success. They are not rewritten because a command line is the
 * project's own decision (a pinned version, a cache key, a mirror), and a
 * text substitution inside one cannot tell what else it changes.
 */
export function findLegacyCliCommands(projectRoot: string, git: GitRunner = runGit): LegacyCommandLine[] {
    const found: LegacyCommandLine[] = [];
    const lineAt = (text: string, offset: number): number => text.slice(0, offset).split("\n").length;
    const lineText = (text: string, line: number): string =>
        (text.split(/\r?\n/)[line - 1] ?? "").trim().replace(/,$/, "");
    walkProjectSource(projectRoot, git, (full, name, dir) => {
        const manifest = name === "package.json";
        if (!manifest && !isCiDefinition(name, dir) && !DOCKERFILE.test(name)) return;
        let text: string;
        try {
            text = fs.readFileSync(full, "utf8");
        } catch {
            return;
        }
        if (!LEGACY_CLI_PACKAGE.test(text)) return;
        const file = relativeTo(projectRoot, full);
        if (manifest) {
            // Scripts only: the dependency itself is the pin pass's to rename.
            let scripts: JsonNode | undefined;
            try {
                scripts = memberValue(scanJson(text), ["scripts"]);
            } catch {
                return;
            }
            if (scripts?.kind !== "object") return;
            for (const member of scripts.members) {
                if (member.value.kind !== "string" || !LEGACY_CLI_PACKAGE.test(member.value.value)) continue;
                const line = lineAt(text, member.keyStart);
                found.push({ file, line, text: lineText(text, line) });
            }
            return;
        }
        text.split(/\r?\n/).forEach((content, index) => {
            if (LEGACY_CLI_PACKAGE.test(content) && !/^\s*#/.test(content)) found.push({ file, line: index + 1, text: content.trim() });
        });
    });
    return found.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
}

/** `cora api … --field`, `cora functions invoke … --raw-field`, the CLI run by its command or its package. */
const TYPED_FIELD_COMMAND = /(?:(?<![\w/.-])(?:cora|corabase|rebase)|@(?:corabase|rebasepro)\/cli(?:@[\w.-]+)?)\s(?:.*\s)?(?:api|functions\s+invoke)\s.*--(?:raw-)?field\b/;
const SHELL_SCRIPT = /(?:\.(?:sh|bash|zsh)|^(?:Makefile|makefile|GNUmakefile|[Jj]ustfile))$/;

/**
 * The command lines that pass `--field` or `--raw-field`, whose meanings 0.44
 * swapped: a `package.json` script, a CI step, a Dockerfile, a shell script, a
 * Makefile. Reported by the line the command starts on, never rewritten: once
 * written the new way, such a line looks the same as before.
 */
export function findSwappedFieldFlags(projectRoot: string, git: GitRunner = runGit): NameLeftoverInFile[] {
    const found: NameLeftoverInFile[] = [];
    walkProjectSource(projectRoot, git, (full, name, dir) => {
        if (name !== "package.json" && !isCiDefinition(name, dir) && !DOCKERFILE.test(name) && !SHELL_SCRIPT.test(name)) return;
        let text: string;
        try {
            text = fs.readFileSync(full, "utf8");
        } catch {
            return;
        }
        let command = "";
        let start = 0;
        text.split(/\r?\n/).forEach((content, index) => {
            if (command === "") start = index + 1;
            command += content.replace(/\\$/, " ");
            if (content.endsWith("\\")) return;
            if (TYPED_FIELD_COMMAND.test(command) && !/^\s*#/.test(command)) {
                found.push({
                    file: relativeTo(projectRoot, full),
                    line: start,
                    message: "`--field` is typed now and `--raw-field` sends a string: swap the two names in this command. `-F` and `-f` are as they were (upgrade guide, section 208)."
                });
            }
            command = "";
        });
    });
    return found;
}

/**
 * The places that meet what 0.44 answers differently under the same name: the
 * calls ({@link findChangedCalls}) and the command lines
 * ({@link findSwappedFieldFlags}). Nothing in the project says whether one was
 * seen to already, so this is asked once, on the move to that release.
 */
export async function findChangedBehaviour(projectRoot: string, git: GitRunner = runGit, drafts: SourceDrafts = new Map()): Promise<NameLeftoverInFile[]> {
    const { source } = readProjectSource(projectRoot, git, drafts);
    const calls = findChangedCalls(source, await import("ts-morph"));
    return [
        ...[...calls].flatMap(([file, found]) => found.map(leftover => ({ file, ...leftover }))),
        ...findSwappedFieldFlags(projectRoot, git)
    ];
}

/** A compose file that takes the runtime image's tag from a variable, as {@link findRuntimeVersionPins} reports it. */
export interface RuntimeVersionPin {
    /** Relative to the project root, POSIX separators. */
    file: string;
    /** 1-based: the first line that reads the variable. */
    line: number;
    variable: "REBASE_VERSION" | "CORABASE_VERSION";
    /** What the project's `.env` sets it to, or null when it sets nothing. */
    value: string | null;
}

const COMPOSE_FILE = /^(?:docker-)?compose[\w.-]*\.ya?ml$/;
const RUNTIME_VERSION = /\$\{?(REBASE_VERSION|CORABASE_VERSION)(?![A-Za-z0-9_])/;

/**
 * The compose files whose runtime image stays behind when `target` is
 * installed: the tag comes from a variable, `.env` holds its value, and the
 * upgrade moves the packages and not that value. Reported, never rewritten:
 * which release the self-hosted runtime runs is the project's decision, so
 * this says where it is set and what to change.
 *
 * `CORABASE_VERSION` is what a scaffold writes, `.env` pinned to the release it
 * was made with; it is reported when that release is older than `target`.
 * `REBASE_VERSION`, from the scaffolds before 0.39, is reported whatever it
 * holds: compose does not read one name for the other, so a reader who follows
 * the docs and changes `CORABASE_VERSION` changes nothing.
 */
export function findRuntimeVersionPins(projectRoot: string, target: string, git: GitRunner = runGit): RuntimeVersionPin[] {
    let env = "";
    try {
        env = fs.readFileSync(path.join(projectRoot, ".env"), "utf8");
    } catch {
        // No .env: compose falls back to the file's own default.
    }
    const valueOf = (variable: RuntimeVersionPin["variable"]): string | null =>
        new RegExp(`^[ \\t]*(?:export[ \\t]+)?${variable}[ \\t]*=[ \\t]*["']?([^"'\\s#]+)`, "m").exec(env)?.[1] ?? null;
    const found: RuntimeVersionPin[] = [];
    walkProjectSource(projectRoot, git, (full, name) => {
        if (!COMPOSE_FILE.test(name)) return;
        let text: string;
        try {
            text = fs.readFileSync(full, "utf8");
        } catch {
            return;
        }
        const lines = text.split(/\r?\n/);
        const index = lines.findIndex(line => RUNTIME_VERSION.test(line) && !/^\s*#/.test(line));
        if (index === -1) return;
        const variable = RUNTIME_VERSION.exec(lines[index])?.[1] === "REBASE_VERSION" ? "REBASE_VERSION" : "CORABASE_VERSION";
        const value = valueOf(variable);
        // `latest`, a digest or a tag of the project's own says no release to compare.
        if (variable === "CORABASE_VERSION" && !(value && /^\d+\.\d+\.\d+/.test(value) && isDowngrade(target, value))) return;
        found.push({ file: relativeTo(projectRoot, full), line: index + 1, variable, value });
    });
    return found.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

/**
 * The legacy project-file names in prose — `.rebase/state.json`,
 * `.corabase-dev-url`, `corabase.resources.json` — as the scaffold's agent
 * instruction files name them. Not a longer word ending in `.corabase`.
 */
function renameProjectFilesInProse(text: string): string {
    return text
        .replace(/(?<![\w-])\.rebase(?=\/|-dev-(?:url|port|secrets\.json))/g, ".corabase")
        .replace(/(?<![\w.-])rebase\.resources\.json/g, "corabase.resources.json");
}

/**
 * The files that name the runtime image: compose files, Dockerfiles, `.env*`
 * files and Helm values.
 */
const RUNTIME_IMAGE_FILE = /^(?:(?:docker-)?compose[\w.-]*\.ya?ml|Dockerfile[\w.-]*|[\w.-]+\.Dockerfile|\.env[\w.-]*|values[\w.-]*\.ya?ml)$/;

/**
 * The Docker Hub repository the runtime image was published under before it
 * was `corabase/server`, bare or behind Docker Hub's own address: a registry path that ends in
 * it (`…/rebase-saas-images/rebasepro/server`) is another registry's, and stays.
 */
const LEGACY_RUNTIME_IMAGE = /(?<![\w./-])((?:(?:index\.)?docker\.io\/)?)rebasepro\/server(?![\w-])/g;

/**
 * Rewrite the project's references to the runtime image `rebasepro/server`
 * (`image:` in a compose file, `FROM` in a Dockerfile, an `.env` tag or a Helm
 * `repository:`) to `corabase/server`, the name it is published under. A
 * comment is left as it is: it may say what the image was called before.
 *
 * Returns the files changed (or that would change, under `dryRun`), relative
 * to the project root with forward slashes.
 */
export function rewriteLegacyRuntimeImage(projectRoot: string, dryRun = false, git: GitRunner = runGit): string[] {
    const changed: string[] = [];
    walkProjectSource(projectRoot, git, (full, name) => {
        if (!RUNTIME_IMAGE_FILE.test(name)) return;
        let text: string;
        try {
            text = fs.readFileSync(full, "utf8");
        } catch {
            return;
        }
        const next = text.split("\n").map(line => {
            // A `#` in a quoted value starts none.
            const unquoted = line.replace(/(?<!\w)(["']).*?\1/g, quoted => "_".repeat(quoted.length));
            const comment = /(?:^|\s)#/.exec(unquoted)?.index ?? line.length;
            return line.slice(0, comment).replace(LEGACY_RUNTIME_IMAGE, "$1corabase/server") + line.slice(comment);
        }).join("\n");
        if (next === text) return;
        if (!dryRun) fs.writeFileSync(full, next);
        changed.push(relativeTo(projectRoot, full));
    });
    return changed.sort();
}

/**
 * What the passes of a dry run have written so far, by full path: nothing goes
 * to disk, and the next pass still reads what the one before it would have
 * left there, so the run reports what a real one does.
 */
export type SourceDrafts = Map<string, string>;

function writeSource(full: string, text: string, dryRun: boolean, drafts: SourceDrafts): void {
    if (dryRun) drafts.set(full, text);
    else fs.writeFileSync(full, text);
}

/**
 * Rewrite every `@rebasepro/…` specifier in the project's own source to
 * `@corabase/…`: the packages were renamed with Corabase (2026-11-30), and an
 * upgrade that moved the pins but left the imports would leave the project
 * importing packages it no longer installs. Stylesheets and HTML are included,
 * and `tsconfig*.json` / `jsconfig*.json`, for `paths`; so are the agent
 * instruction files ({@link AGENT_INSTRUCTION_FILES}), where only the scope
 * changes, whatever else they say and whether or not skills are installed.
 *
 * The project files `cora upgrade` renames (`.rebase/` to `.corabase/`,
 * `.rebase-dev-url` to `.corabase-dev-url`, ...) follow in the same files:
 * as string literals in source, which is how a scaffold's `scripts/seed.ts`
 * reads `.corabase-dev-url`, and in the instruction files' prose.
 *
 * Returns the files changed (or that would change, under `dryRun`), relative
 * to the project root with forward slashes.
 */
export function rewriteLegacyImports(projectRoot: string, dryRun = false, git: GitRunner = runGit, drafts: SourceDrafts = new Map()): string[] {
    const changed: string[] = [];
    walkProjectSource(projectRoot, git, (full, name, dir) => {
        const instructions = isAgentInstructions(name, dir);
        if (!(instructions || IMPORT_SOURCE.test(name) || COMPILER_CONFIG.test(name))) return;
        let text: string;
        try {
            text = drafts.get(full) ?? fs.readFileSync(full, "utf8");
        } catch {
            return;
        }
        if (!/@rebasepro|rebase/.test(text)) return;
        const next = instructions
            ? renameProjectFilesInProse(text.replace(LEGACY_SCOPE_IN_PROSE, "@corabase"))
            : renameProjectFileLiterals(text.replace(LEGACY_SPECIFIER, (_match, quote: string | undefined, segment: string | undefined) => `${quote ?? segment ?? ""}@corabase${quote ? "/" : ""}`));
        if (next === text) return;
        writeSource(full, next, dryRun, drafts);
        changed.push(relativeTo(projectRoot, full));
    });
    return changed.sort();
}

/** The source files the Row rename reads: what ts-morph parses. */
const ROW_NAMES_SOURCE = /\.(?:[cm]?[jt]sx?)$/;
/** The component formats whose imports are read, and reported, but not rewritten. */
const COMPONENT_SOURCE = /\.(?:vue|svelte|astro)$/;

/**
 * Rewrite the admin names renamed for 1.0 (Entity and Record became Row) in
 * the project's own source, its agent instruction files and its stored UI
 * preferences file:
 *
 * - source: imports of the renamed exports and their uses, the
 *   `customizeTable` options and `<CorabaseCMS>` props of the family,
 *   `CollectionPanel`'s `rowActions` render prop (now `renderRowActions`) and
 *   the slot names ({@link rewriteRowNamesInSource});
 * - `AGENTS.md`, `ai-instructions.md` and the other instruction files: the
 *   names as words ({@link rewriteRowNamesInProse});
 * - `ui-config.json`: each table's preferences under the renamed keys, as the
 *   server already reads them ({@link upgradeUiTablePreferences}).
 *
 * Returns the files changed (or that would change, under `dryRun`), relative
 * to the project root with forward slashes.
 */
export async function rewriteRowNames(projectRoot: string, dryRun = false, git: GitRunner = runGit, drafts: SourceDrafts = new Map()): Promise<string[]> {
    const candidates: { full: string; kind: "source" | "prose" | "preferences" }[] = [];
    walkProjectSource(projectRoot, git, (full, name, dir) => {
        if (isAgentInstructions(name, dir)) candidates.push({ full, kind: "prose" });
        else if (ROW_NAMES_SOURCE.test(name)) candidates.push({ full, kind: "source" });
        else if (name === "ui-config.json") candidates.push({ full, kind: "preferences" });
    });
    let tsm: TsMorph | undefined;
    const changed: string[] = [];
    for (const { full, kind } of candidates) {
        let text: string;
        try {
            text = drafts.get(full) ?? fs.readFileSync(full, "utf8");
        } catch {
            continue;
        }
        let next = text;
        if (kind === "source") {
            if (!/@corabase\//.test(text)) continue;
            tsm ??= await import("ts-morph");
            try {
                next = rewriteRowNamesInSource(text, path.basename(full), tsm);
            } catch {
                continue;
            }
        } else if (kind === "prose") {
            next = rewriteRowNamesInProse(text);
        } else {
            next = upgradeUiConfigFile(text);
        }
        if (next === text) continue;
        writeSource(full, next, dryRun, drafts);
        changed.push(relativeTo(projectRoot, full));
    }
    return changed.sort();
}

/** Something a rewrite left for the project: where, and what to do. */
export interface NameLeftoverInFile {
    file: string;
    line: number;
    message: string;
}

/** The same, of the slots rewrite. */
export type SlotLeftoverInFile = NameLeftoverInFile;

/** A rewrite of the names 0.43 removed: the files it changed, and what it left by file and line. */
export interface RemovedNamesRewrite {
    changed: string[];
    leftovers: NameLeftoverInFile[];
}

/** The project's source as the passes that read across files take it (path from the root → text), and the instruction files. */
function readProjectSource(projectRoot: string, git: GitRunner, drafts: SourceDrafts): { source: Map<string, string>; prose: Map<string, string> } {
    const source = new Map<string, string>();
    const prose = new Map<string, string>();
    walkProjectSource(projectRoot, git, (full, name, dir) => {
        const instructions = isAgentInstructions(name, dir);
        if (!instructions && !ROW_NAMES_SOURCE.test(name) && !COMPONENT_SOURCE.test(name)) return;
        try {
            (instructions ? prose : source).set(relativeTo(projectRoot, full), drafts.get(full) ?? fs.readFileSync(full, "utf8"));
        } catch {
            // Unreadable: left as it is, like every other pass leaves it.
        }
    });
    return { source, prose };
}

/**
 * Rewrite what 0.43 removed in the project's own source: the exports a file
 * imports ({@link rewriteRemovedExports}: `createRebaseClient`, the `rebase`
 * singleton, `EntityFormPanel`), then the members and arguments
 * ({@link rewriteRemovedMembers}: `ctx.rebase`, a factory's positional
 * arguments, `entityId`). The agent instruction files take the names as words.
 *
 * `positional` says the project comes from a release whose factories still
 * took positional arguments. `target` is the release it moves to: what a later
 * one renamed keeps its name.
 *
 * Returns the files changed (or that would change, under `dryRun`) and what is
 * left for the project, relative to the project root with forward slashes.
 */
export async function rewriteRemovedNames(
    projectRoot: string,
    { dryRun = false, git = runGit, drafts = new Map(), positional = true, target }: { dryRun?: boolean; git?: GitRunner; drafts?: SourceDrafts; positional?: boolean; target: string }
): Promise<RemovedNamesRewrite> {
    const { source, prose } = readProjectSource(projectRoot, git, drafts);
    const changed = new Set<string>();
    const write = (file: string, text: string): void => {
        writeSource(path.join(projectRoot, file), text, dryRun, drafts);
        changed.add(file);
    };
    for (const [file, text] of prose) {
        const next = rewriteRemovedNamesInProse(text);
        if (next !== text) write(file, next);
    }
    const leftovers: NameLeftoverInFile[] = [];
    if ([...source.values()].some(text => text.includes("@corabase/"))) {
        const tsm = await import("ts-morph");
        const has = (version: string): boolean => !isDowngrade(`${version}-0`, target);
        for (const pass of [rewriteRemovedExports, rewriteRemovedMembers]) {
            const result = pass(source, tsm, { positional, has });
            for (const [file, text] of result.texts) {
                source.set(file, text);
                write(file, text);
            }
            for (const [file, found] of result.leftovers) for (const leftover of found) leftovers.push({ file, ...leftover });
        }
    }
    leftovers.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    return { changed: [...changed].sort(), leftovers };
}

/**
 * Type the wrappers {@link rewriteSlots} just put in slots as the slot hands
 * them their props ({@link rewriteSlotWrappers}); what it cannot is left.
 */
async function typeSlotWrappers(projectRoot: string, dryRun: boolean, git: GitRunner, drafts: SourceDrafts): Promise<RemovedNamesRewrite> {
    const { source } = readProjectSource(projectRoot, git, drafts);
    if (![...source.values()].some(text => text.includes("OriginalComponent"))) return { changed: [], leftovers: [] };
    const result = rewriteSlotWrappers(source, await import("ts-morph"));
    for (const [file, text] of result.texts) writeSource(path.join(projectRoot, file), text, dryRun, drafts);
    return {
        changed: [...result.texts.keys()],
        leftovers: [...result.leftovers].flatMap(([file, found]) => found.map(leftover => ({ file, ...leftover })))
    };
}

/**
 * Rewrite the ways the project put a component in a place to slots, the one
 * way 1.0 keeps ({@link rewriteSlotsInSource}): override maps become slot
 * lists, `components` becomes `slots`, the element props (`appBar`,
 * `homePage`, `loginView`, …) move into `<Corabase slots>`, and
 * `useComponentOverride` is `useSlotComponent`. A wrapper that typed the part it
 * wraps by hand takes the slot's own props ({@link rewriteSlotWrappers}). The
 * agent instruction files follow ({@link rewriteSlotsInProse}).
 *
 * Returns the files changed (or that would change, under `dryRun`) and what
 * was left for the project, relative to the project root with forward slashes.
 */
export async function rewriteSlots(projectRoot: string, dryRun = false, git: GitRunner = runGit, drafts: SourceDrafts = new Map()): Promise<{ changed: string[]; leftovers: SlotLeftoverInFile[] }> {
    const candidates: { full: string; kind: "source" | "prose" }[] = [];
    walkProjectSource(projectRoot, git, (full, name, dir) => {
        if (isAgentInstructions(name, dir)) candidates.push({ full, kind: "prose" });
        else if (ROW_NAMES_SOURCE.test(name)) candidates.push({ full, kind: "source" });
    });
    let tsm: TsMorph | undefined;
    const changed: string[] = [];
    const leftovers: SlotLeftoverInFile[] = [];
    for (const { full, kind } of candidates) {
        let text: string;
        try {
            text = drafts.get(full) ?? fs.readFileSync(full, "utf8");
        } catch {
            continue;
        }
        let next = text;
        if (kind === "source") {
            if (!/@corabase\//.test(text)) continue;
            tsm ??= await import("ts-morph");
            try {
                const result = rewriteSlotsInSource(text, path.basename(full), tsm);
                next = result.text;
                for (const leftover of result.leftovers) leftovers.push({ file: relativeTo(projectRoot, full), ...leftover });
            } catch {
                continue;
            }
        } else {
            next = rewriteSlotsInProse(text);
        }
        if (next === text) continue;
        writeSource(full, next, dryRun, drafts);
        changed.push(relativeTo(projectRoot, full));
    }
    const wrappers = await typeSlotWrappers(projectRoot, dryRun, git, drafts);
    leftovers.push(...wrappers.leftovers);
    leftovers.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    return { changed: [...new Set([...changed, ...wrappers.changed])].sort(), leftovers };
}

/** A `ui-config.json` (`{ tables: { <slug>: preferences } }`) with every table's preferences upgraded; the text as it was when nothing changes or it is not that file. */
function upgradeUiConfigFile(text: string): string {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return text;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || !("tables" in parsed)) return text;
    const tables = parsed.tables;
    if (typeof tables !== "object" || tables === null || Array.isArray(tables)) return text;
    const upgraded = Object.fromEntries(Object.entries(tables).map(([slug, preferences]) => [slug, upgradeUiTablePreferences(preferences)]));
    if (JSON.stringify(upgraded) === JSON.stringify(tables)) return text;
    const indent = /\n([ \t]+)"/.exec(text)?.[1] ?? "  ";
    return JSON.stringify({ ...parsed, tables: upgraded }, null, indent) + (text.endsWith("\n") ? "\n" : "");
}
