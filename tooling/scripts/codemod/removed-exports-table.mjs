#!/usr/bin/env node
/**
 * Write `cora upgrade`'s table of the names 0.43 removed, from the published packages.
 *
 *   node tooling/scripts/codemod/removed-exports-table.mjs            # write it
 *   node tooling/scripts/codemod/removed-exports-table.mjs --check    # exit 1 when it is stale
 *   … --packages <dir>   where the releases are unpacked, or already are: <dir>/<version>/<package>
 *
 * The rename to Corabase kept every `Rebase*` export as an alias, and 0.43
 * removed them with everything else that was deprecated or unused. A project
 * that upgrades has to be told about each one it imports, so the list is not
 * written by hand: this script reads the declarations of every entry point of
 * the last release that had the old names (0.42.0, and 0.38.1 for a project
 * that skips to 0.43) and of 0.43.0, and every name the second lacks goes in
 * the table — with the name it has now, where it has one.
 *
 * The new name comes from, in this order: {@link RENAMED} below; the Entity and
 * Record table (`row-names.ts`), the slots table (`slots.ts`); the same
 * name at another entry point ({@link MOVED}); `Rebase` spelled `Corabase`. Each is
 * checked against 0.43.0: a name that is not exported there is an error, so
 * the codemod never writes an import that does not resolve.
 *
 * The packages come from npm (`npm pack`), read only. What to write instead of
 * a name that has no new one is prose, and lives with the codemod:
 * `REMOVED_EXPORT_HINTS` in `packages/cli/src/codemod/removed-names.ts`.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CODEMOD = path.join(ROOT, "packages/cli/src/codemod");
const OUTPUT = path.join(CODEMOD, "removed-exports.generated.ts");
const BEFORE = [{ version: "0.38.1", scope: "@rebasepro" }, { version: "0.42.0", scope: "@corabase" }];
const AFTER = { version: "0.43.0", scope: "@corabase" };
const PACKAGES = [
    "app", "cli", "client", "cms", "cms-types", "codegen", "common", "firebase", "forms", "inference", "mcp",
    "plugin-ai", "plugin-insights", "rls-check", "server", "server-postgres", "studio", "types", "ui", "utils"
];

/** Renames that are neither a respelling nor in the two tables. */
const RENAMED = {
    rebaseEdits: "replayEdits",
    excludesRebaseSchema: "excludesCorabaseSchema",
    rewriteRebaseRlsFunctions: "rewriteLegacySchemaRlsFunctions",
    usesRebaseRlsFunctions: "usesLegacySchemaRlsFunctions"
};

/** The entry points a name that left one is looked for at, the first that has it. */
const MOVED = [
    "@corabase/server/testing", "@corabase/server/functions", "@corabase/types", "@corabase/utils", "@corabase/common",
    "@corabase/server-postgres", "@corabase/app", "@corabase/cms"
];

/** The same name at another entry point, and another thing: the driver's Drizzle row, and a smaller page. */
const ANOTHER_THING = new Set(["@corabase/server-postgres#User", "@corabase/common#DEFAULT_PAGE_SIZE"]);

/** `Rebase` as `Corabase`, in each case it was written in; `Firebase` is another word. */
const respelled = name => name
    .replace(/REBASE/g, (match, at) => (name.slice(at - 2, at) === "FI" ? match : "CORABASE"))
    .replace(/(?<!Fi)rebase/g, "corabase")
    .replace(/Rebase/g, "Corabase");

function argument(flag) {
    const at = process.argv.indexOf(flag);
    return at === -1 ? undefined : process.argv[at + 1];
}

/** `npm pack` each package of a release into `<dir>/<version>/node_modules/<scope>/<package>`, unless it is there. */
function unpack(dir, { version, scope }) {
    const modules = path.join(dir, version, "node_modules", scope);
    for (const name of PACKAGES) {
        const target = path.join(modules, name);
        if (fs.existsSync(path.join(target, "package.json"))) continue;
        fs.mkdirSync(target, { recursive: true });
        const tarball = execFileSync("npm", ["pack", `${scope}/${name}@${version}`, "--silent"], { cwd: path.join(dir, version), encoding: "utf8" }).trim().split("\n").at(-1);
        execFileSync("tar", ["-xzf", path.join(dir, version, tarball), "--strip-components", "1", "-C", target]);
        fs.rmSync(path.join(dir, version, tarball));
    }
    return modules;
}

/** The `.d.ts` a condition object of `exports` names. */
function declaration(condition) {
    if (typeof condition === "string") return condition.endsWith(".d.ts") ? condition : undefined;
    if (condition === null || typeof condition !== "object") return undefined;
    return declaration(condition.types) ?? Object.values(condition).map(declaration).find(Boolean);
}

/** Every entry point of the packages in `modules`, under its Corabase name, and the names it exports. */
function exportedNames(modules) {
    const entries = new Map();
    for (const name of PACKAGES) {
        const dir = path.join(modules, name);
        const pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
        const add = (subpath, file) => {
            if (file && fs.existsSync(path.join(dir, file))) entries.set(`@corabase/${name}${subpath === "." ? "" : subpath.slice(1)}`, path.join(dir, file));
        };
        for (const [subpath, condition] of Object.entries(pkg.exports ?? {})) add(subpath, declaration(condition));
        if (!entries.has(`@corabase/${name}`)) add(".", pkg.types);
    }
    const program = ts.createProgram([...entries.values()], {
        module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ESNext,
        skipLibCheck: true, noEmit: true, types: [], jsx: ts.JsxEmit.ReactJSX, preserveSymlinks: true
    });
    const checker = program.getTypeChecker();
    return new Map([...entries].map(([entry, file]) => {
        const symbol = checker.getSymbolAtLocation(program.getSourceFile(file));
        return [entry, new Set(symbol ? checker.getExportsOfModule(symbol).map(({ name }) => name) : [])];
    }));
}

/** The string entries of a `const NAME: … = { a: "b" }` in a codemod module. */
function table(file, name) {
    const source = ts.createSourceFile(file, fs.readFileSync(path.join(CODEMOD, file), "utf8"), ts.ScriptTarget.ESNext, true);
    const found = {};
    source.forEachChild(function visit(node) {
        if (ts.isVariableDeclaration(node) && node.name.getText() === name && ts.isObjectLiteralExpression(node.initializer)) {
            for (const property of node.initializer.properties) found[property.name.text] = property.initializer.text;
        }
        ts.forEachChild(node, visit);
    });
    if (Object.keys(found).length === 0) throw new Error(`${name} was not found in ${file}`);
    return found;
}

function build() {
    const dir = argument("--packages") ?? fs.mkdtempSync(path.join(os.tmpdir(), "removed-exports-"));
    try {
        const after = exportedNames(unpack(dir, AFTER));
        const before = new Map();
        for (const release of BEFORE) {
            for (const [entry, names] of exportedNames(unpack(dir, release))) before.set(entry, new Set([...before.get(entry) ?? [], ...names]));
        }
        const renamed = {
            ...table("row-names.ts", "ROW_RENAMED_EXPORTS"),
            ...table("slots.ts", "SLOT_RENAMED_EXPORTS"),
            ...table("slots.ts", "FORMS_RENAMED_EXPORTS"),
            ...RENAMED
        };
        const problems = [];
        const out = {};
        for (const [entry, names] of [...before].sort(([a], [b]) => (a < b ? -1 : 1))) {
            const now = after.get(entry);
            if (!now) { problems.push(`${entry} is no entry point of ${AFTER.version}`); continue; }
            const to = {};
            const gone = [];
            for (const name of [...names].sort()) {
                if (now.has(name) || name === "default") continue;
                const next = Object.hasOwn(renamed, name) ? renamed[name] : respelled(name);
                if (next !== name && now.has(next)) { to[name] = next; continue; }
                if (Object.hasOwn(renamed, name)) { problems.push(`${entry}: ${name} → ${next}, which ${AFTER.version} does not export there`); continue; }
                const elsewhere = ANOTHER_THING.has(`${entry}#${name}`) ? undefined : MOVED.find(other => other !== entry && after.get(other)?.has(next));
                if (elsewhere) to[name] = `${elsewhere}#${next}`;
                else gone.push(name);
            }
            if (Object.keys(to).length > 0 || gone.length > 0) out[entry] = { to, gone };
        }
        if (problems.length > 0) throw new Error(problems.join("\n"));
        return render(out);
    } finally {
        if (argument("--packages") === undefined) fs.rmSync(dir, { recursive: true, force: true });
    }
}

function render(entries) {
    const count = Object.values(entries).reduce((sum, { to, gone }) => sum + Object.keys(to).length + gone.length, 0);
    const lines = [
        "/**",
        " * GENERATED by tooling/scripts/codemod/removed-exports-table.mjs from the published",
        ` * packages — do not edit by hand. The ${count} names an entry point exported in ${BEFORE.map(({ version }) => version).join(" or ")} and`,
        ` * does not in ${AFTER.version}.`,
        " */",
        "",
        "/** What became of the names an entry point no longer exports. */",
        "export interface RemovedExports {",
        "    /** Old name → the name it has now, or `entry#name` where it is another entry point's. */",
        "    readonly to: Readonly<Record<string, string>>;",
        "    /** The names nothing replaces one for one. */",
        "    readonly gone: readonly string[];",
        "}",
        "",
        `/** The release that removed them. */`,
        `export const REMOVED_IN = ${JSON.stringify(AFTER.version)};`,
        "",
        "/** By entry point. */",
        "export const REMOVED_EXPORTS: Readonly<Record<string, RemovedExports>> = {"
    ];
    const blocks = Object.entries(entries).map(([entry, { to, gone }]) => {
        const renames = Object.entries(to).map(([from, next]) => `            ${from}: ${JSON.stringify(next)}`);
        const names = gone.map(name => `            ${JSON.stringify(name)}`);
        return [
            `    ${JSON.stringify(entry)}: {`,
            renames.length > 0 ? `        to: {\n${renames.join(",\n")}\n        },` : "        to: {},",
            names.length > 0 ? `        gone: [\n${names.join(",\n")}\n        ]` : "        gone: []",
            "    }"
        ].join("\n");
    });
    return `${lines.join("\n")}\n${blocks.join(",\n")}\n};\n`;
}

const text = build();
if (process.argv.includes("--check")) {
    if (fs.existsSync(OUTPUT) && fs.readFileSync(OUTPUT, "utf8") === text) process.exit(0);
    console.error(`${path.relative(ROOT, OUTPUT)} is stale: run node tooling/scripts/codemod/removed-exports-table.mjs`);
    process.exit(1);
}
fs.writeFileSync(OUTPUT, text);
console.log(`wrote ${path.relative(ROOT, OUTPUT)}`);
