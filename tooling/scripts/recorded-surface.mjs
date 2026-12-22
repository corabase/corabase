/**
 * Baselines for the surfaces only a running server can show.
 *
 * `surfaces.mts` renders its baselines from source text and built types. What a
 * response body holds, what a `--json` command prints and which columns a
 * booted server keeps in `cora` are in neither, so a test boots the server,
 * looks, and hands what it saw to this script on stdin. This script turns it
 * into sorted lines of shapes, never values, and compares them with the
 * committed file:
 *
 *   - `responses`    HTTP and socket bodies
 *                    (packages/server-postgres/test/surface-responses.test.ts)
 *   - `cora-tables`  the tables Corabase creates in the `cora` schema
 *                    (packages/server-postgres/test/surface-cora-tables.test.ts)
 *   - `cli-json`     what the CLI prints under `--json`
 *                    (packages/cli/src/surface-json.test.ts)
 *
 * A line that went or changed fails. A line that is only new passes, and the
 * run says how to record it; with STRICT_SURFACES=1 it fails too, for a canary,
 * which commits nothing back. A missing baseline fails: compared with nothing,
 * every line is new. WRITE_SURFACES=1 records.
 *
 * `pnpm test` runs the three tests with their packages' suites. To run only
 * them:
 *
 *     pnpm check:surfaces:recorded [--strict]
 *     pnpm write:surfaces:recorded     # record all three on purpose
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { compareSurface, decide, parseSurface, renderSurface } from "./surfaces-lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const WRITE = "pnpm write:surfaces:recorded";
/** How many lost lines a failure lists. */
const SHOW = 40;

/**
 * @typedef {{
 *   section: string,
 *   subject: string,
 *   caller?: string,
 *   body?: unknown,
 *   media?: string,
 *   opaque?: string[],
 *   maps?: string[]
 * }} Observation
 * One thing the test saw. With neither `body` nor `media`, `subject` is a
 * finished line; in the section `NOTES` it is a comment under the file's
 * introduction, for what the test could not see. `media` names a body that is not JSON. `opaque` are key paths
 * whose contents are not part of the shape, and `maps` are objects whose keys
 * are data (a slug, an id), written `<key>`.
 */

/**
 * The recorded surfaces: what each file says at its top, and what a lost line
 * means to whoever holds the other end of it.
 *
 * @type {Record<string, { title: string, intro: string, holders: string, remedy: string, key: (line: string) => string }>}
 */
export const RECORDED_SURFACES = {
    responses: {
        title: "Response shapes: the keys and JSON types the server answers with.",
        intro: `
A line is \`METHOD route (case) status key.path type\`. \`(body)\` is the body
itself, \`[]\` an array's items, \`?\` a key only some items have, \`a|b\` a key
seen as both. \`<key>\` is a key the data chooses. A line marked [below 0.43] or
[0.43 and later] is answered only to an SDK of that version
(packages/server/src/api/wire-shapes.ts); every other line is answered to both.
\`null\` alone means the recording only ever saw null there.
The rows are those of the fixed tables in
packages/server-postgres/test/helpers/surface-stand.ts, one column per type.
\`admin\` is outside the 1.0 promise (docs/compatibility.md).
Not recorded, for want of a client in the test that speaks them: /mcp, the
/api/oauth flow, resumable uploads (/api/storage/tus), sign-in through a
provider (/api/auth/:provider), /metrics, materialized views (…/refresh), and
the rest of /api/admin.`,
        holders: "Clients already deployed read these keys",
        remedy: "Put the key back with the type it had. A changed shape goes behind packages/server/src/api/wire-shapes.ts, so older SDKs keep the one they read.",
        key: line => line.replace(/ \S+$/, "")
    },
    "cli-json": {
        title: "CLI `--json` output: the keys and JSON types each command prints when it succeeds.",
        intro: `
A line is \`cora <command> key.path type\`, in the notation of responses.txt.
\`not recorded\` names a command that takes --json and has no line here, with
the reason; the test fails for one that has neither. \`cora cloud\` is
experimental (docs/compatibility.md).
`,
        holders: "Scripts and CI jobs parse these keys",
        remedy: "Put the key back with the type it had, and add the new one beside it.",
        key: line => line.replace(/ \S+$/, "")
    },
    "cora-tables": {
        title: "The tables and columns Corabase creates in the `cora` schema.",
        intro: `
A line is \`table.column type null|not null\`, read from the catalog after a full
boot and every store that creates its table on first use. These tables are
internal: no application is promised them. They are held because during a rolling
deploy, and after a rollback, a server of the version before this one runs on
the same database.`,
        holders: "A running older server still reads this column",
        remedy: "Keep the column as it is and add the new one beside it; drop the old one in a later release, once no supported server reads it.",
        key: line => line.split(" ")[0]
    }
};

/** The section whose lines are comments: they are compared with nothing. */
export const NOTES = "notes";

/** @param {string} name */
export const recordedFile = name => `contracts/surfaces/${name}.txt`;

/** @param {unknown} value */
const isObject = value => typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value */
const typeOf = value => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

/**
 * The key paths of a JSON value with their types, as `path type` strings.
 *
 * The items of an array are described together: a key every item has is plain,
 * one some items lack is `key?`, and a key seen with two types carries both.
 *
 * @param {unknown} body
 * @param {{ opaque?: string[], maps?: string[] }} [options]
 * @returns {string[]}
 */
export function bodyShape(body, { opaque = [], maps = [] } = {}) {
    /** @type {string[]} */
    const lines = [];
    /**
     * @param {string} at The path as written, `?` marks included.
     * @param {string} plain The path without them, which `opaque` and `maps` name.
     * @param {unknown[]} values Every value seen at the path.
     */
    const walk = (at, plain, values) => {
        lines.push(`${at || "(body)"} ${[...new Set(values.map(typeOf))].sort().join("|")}`);
        if (opaque.includes(plain)) return;
        const items = values.flatMap(value => Array.isArray(value) ? value : []);
        if (items.length) walk(`${at}[]`, `${plain}[]`, items);
        const objects = values.filter(isObject);
        if (maps.includes(plain)) {
            const held = objects.flatMap(object => Object.values(object));
            if (held.length) walk(join(at, "<key>"), join(plain, "<key>"), held);
            return;
        }
        for (const key of new Set(objects.flatMap(object => Object.keys(object)))) {
            const holders = objects.filter(object => Object.hasOwn(object, key));
            walk(`${join(at, key)}${holders.length < objects.length ? "?" : ""}`, join(plain, key), holders.map(object => object[key]));
        }
    };
    walk("", "", [body]);
    return lines;
}

/** @param {string} at @param {string} key */
const join = (at, key) => at ? `${at}.${key}` : key;

/**
 * The sections of a baseline from what a test saw. A line every caller of its
 * subject got is written once; one only some got names them.
 *
 * @param {Observation[]} observations
 * @returns {{ name: string, lines: string[] }[]}
 */
export function sectionsOf(observations) {
    /** @type {Map<string, Map<string, { subject: string, callers: Map<string, Set<string>> }>>} */
    const sections = new Map();
    for (const seen of observations) {
        const subjects = sections.get(seen.section) ?? new Map();
        sections.set(seen.section, subjects);
        const subject = subjects.get(seen.subject) ?? { subject: seen.subject, callers: new Map() };
        subjects.set(seen.subject, subject);
        const caller = seen.caller ?? "";
        if (subject.callers.has(caller)) {
            throw new Error(`recorded surface: "${seen.subject}" was recorded twice${caller ? ` for the caller ${caller}` : ""}. Name the case, so each has its own lines.`);
        }
        const finished = !("body" in seen) && seen.media === undefined;
        subject.callers.set(caller, new Set(finished ? [""] : seen.media !== undefined ? [`(body) ${seen.media}`] : bodyShape(seen.body, seen)));
    }
    return [...sections].map(([name, subjects]) => ({
        name,
        lines: [...subjects.values()].flatMap(({ subject, callers }) => {
            const all = new Set([...callers.values()].flatMap(lines => [...lines]));
            return [...all].flatMap(line => {
                const holders = [...callers].filter(([, lines]) => lines.has(line)).map(([caller]) => caller);
                if (line === "") return [subject];
                return holders.length === callers.size ? [`${subject} ${line}`] : holders.map(caller => `${subject} [${caller}] ${line}`);
            });
        })
    }));
}

/**
 * Compare what was seen with the baseline, or record it.
 *
 * @param {string} name
 * @param {Observation[]} observations
 * @param {{ write: boolean, strict: boolean, ci: boolean, root?: string }} mode
 * @returns {{ ok: boolean, message: string }}
 */
export function checkRecorded(name, observations, { write, strict, ci, root = ROOT }) {
    const surface = RECORDED_SURFACES[name];
    if (!surface) return { ok: false, message: `✗ "${name}" is not a recorded surface (${Object.keys(RECORDED_SURFACES).join(", ")}).` };
    const sections = sectionsOf(observations.filter(seen => seen.section !== NOTES));
    const notes = observations.filter(seen => seen.section === NOTES).map(seen => `\n${seen.subject}`).join("");
    if (!sections.length || sections.some(section => !section.lines.length)) {
        return { ok: false, message: `✗ ${name}: the test saw nothing, so it is checking nothing.` };
    }
    const text = renderSurface({ title: surface.title, intro: surface.intro.replace(/^\n/, "") + notes, sections, writer: { script: "tooling/scripts/recorded-surface.mjs", command: WRITE } });
    const relative = recordedFile(name);
    const file = path.join(root, relative);
    const baseline = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    if (!write && (baseline === null || parseSurface(baseline).size === 0)) {
        return { ok: false, message: `✗ ${name}: ${relative} is missing or empty, so nothing holds this surface. Restore it (\`git checkout -- ${relative}\`), or record a new one with \`${WRITE}\`.` };
    }
    const diff = compareSurface(baseline, text);
    if (write) {
        fs.writeFileSync(file, text);
        return { ok: true, message: `✓ ${name}: wrote ${relative} (${diff.removed.length} removed or changed, ${diff.added.length} added). Commit it with the change.` };
    }
    // `ci: true`: a test run never writes the file, wherever it runs.
    const verdict = decide(diff, { enforced: true, ci: true, write: false, strict });
    if (verdict.fail) {
        const split = /** @param {string} line */ line => { const at = line.indexOf(": "); return [line.slice(0, at), line.slice(at + 2)]; };
        const now = new Map(diff.added.map(line => { const [section, rest] = split(line); return [`${section}: ${surface.key(rest)}`, rest.slice(surface.key(rest).length).trim()]; }));
        const lost = diff.removed.map(line => {
            const [section, rest] = split(line);
            const is = now.get(`${section}: ${surface.key(rest)}`);
            return `    - ${line}${is === undefined ? "   (gone)" : `   (now: ${is})`}`;
        });
        const reason = lost.length
            ? `${surface.holders}, and ${lost.length} went or changed:\n${lost.slice(0, SHOW).join("\n")}${lost.length > SHOW ? `\n    … and ${lost.length - SHOW} more` : ""}\n    ${surface.remedy}`
            : `${diff.added.length} lines are not recorded, and this run publishes them:\n${diff.added.map(line => `    + ${line}`).join("\n")}`;
        const record = lost.length
            ? `If the change is meant, record it with \`${WRITE}\` and commit ${relative}; the release then has to say it is breaking.`
            : `Record them with \`${WRITE}\` and commit ${relative}, so losing them later fails.`;
        return { ok: false, message: `✗ ${name}: ${reason}\n    ${record}` };
    }
    if (diff.added.length) {
        const shown = diff.added.slice(0, 10).map(line => `    + ${line}`);
        if (diff.added.length > 10) shown.push(`    … and ${diff.added.length - 10} more`);
        const note = `• ${name}: ${diff.added.length} lines are new and not recorded yet.\n${shown.join("\n")}\n    Record them with \`${WRITE}\` and commit ${relative}, so losing them later fails.`;
        const warning = `\n::warning file=${relative},title=${name} baseline is behind the server::${diff.added.length} lines are not recorded. Run \`${WRITE}\` and commit ${relative}.`;
        return { ok: true, message: ci ? note + warning : note };
    }
    return { ok: true, message: `✓ ${name}: ${text.split("\n").filter(line => line && !line.startsWith("#")).length} lines, unchanged` };
}

/** The tests that see the surfaces, and what runs each. */
const RECORDERS = [
    { cwd: "packages/server-postgres", args: ["exec", "jest", "--runInBand", "test/surface-responses.test.ts", "test/surface-cora-tables.test.ts"], env: { NODE_OPTIONS: "--experimental-vm-modules" } },
    { cwd: "packages/cli", args: ["exec", "vitest", "run", "src/surface-json.test.ts"], env: {} }
];

/** @param {string[]} flags */
function runRecorders(flags) {
    const mode = {
        ...(flags.includes("--write") ? { WRITE_SURFACES: "1" } : {}),
        ...(flags.includes("--strict") ? { STRICT_SURFACES: "1" } : {})
    };
    let failed = false;
    for (const { cwd, args, env } of RECORDERS) {
        const run = spawnSync("pnpm", args, { cwd: path.join(ROOT, cwd), stdio: "inherit", env: { ...process.env, ...env, ...mode } });
        failed ||= run.status !== 0;
    }
    return failed ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const [name = "", ...rest] = process.argv.slice(2);
    if (name === "--run") process.exit(runRecorders(rest));
    const { ok, message } = checkRecorded(name, JSON.parse(fs.readFileSync(0, "utf8")), {
        write: process.env.WRITE_SURFACES === "1",
        strict: process.env.STRICT_SURFACES === "1",
        ci: process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true"
    });
    console.log(message);
    process.exit(ok ? 0 : 1);
}
