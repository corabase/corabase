/**
 * The parts of the surface baselines that need no TypeScript: reading the
 * source, rendering a baseline, and comparing one with the last committed copy.
 * `surfaces.mts` gathers the surfaces and runs the check; this file is what the
 * gate's own tests (`tooling/scripts/test/surfaces.test.mjs`) can reach under
 * plain `node --test`.
 */
import fs from "node:fs";
import path from "node:path";

/**
 * Source with comments blanked, so a commented-out flag, header or variable is
 * not counted. `//` after a `:` or a quote is left alone: it is a URL.
 *
 * @param {string} source
 * @returns {string}
 */
export function stripComments(source) {
    return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

/**
 * {@link stripComments} for a reader that must not lose a file: it walks the
 * source and blanks a comment only outside a string, a template or a regular
 * expression, so a route string such as `"/api/*"` does not open a comment that
 * swallows the rest of the file. Line breaks are kept.
 *
 * @param {string} source
 * @returns {string}
 */
export function stripCommentsLexically(source) {
    let out = "";
    let i = 0;
    /** The last significant character outside a comment: decides whether `/` opens a regular expression. */
    let previous = "";
    const regexMayFollow = () => previous === "" || /[(,=:[!&|?{};+\-*%<>~^]/.test(previous) || /\b(?:return|typeof|case|in|of|delete|void|throw|new|yield|await)$/.test(out.trimEnd());
    while (i < source.length) {
        const c = source[i];
        const next = source[i + 1];
        if (c === "/" && next === "/") {
            while (i < source.length && source[i] !== "\n") i++;
            continue;
        }
        if (c === "/" && next === "*") {
            const end = source.indexOf("*/", i + 2);
            const stop = end < 0 ? source.length : end + 2;
            out += source.slice(i, stop).replace(/[^\n]/g, " ");
            i = stop;
            continue;
        }
        if (c === "\"" || c === "'" || c === "`" || (c === "/" && regexMayFollow())) {
            let j = i + 1;
            let inClass = false;
            while (j < source.length) {
                const d = source[j];
                if (d === "\\") { j += 2; continue; }
                if (c === "/") {
                    if (d === "\n") break;
                    if (d === "[") inClass = true;
                    else if (d === "]") inClass = false;
                    else if (d === "/" && !inClass) break;
                } else if (d === c || (d === "\n" && c !== "`")) {
                    break;
                }
                j++;
            }
            out += source.slice(i, j + 1);
            previous = c === "/" ? ")" : "\"";
            i = j + 1;
            continue;
        }
        out += c;
        if (!/\s/.test(c)) previous = c;
        i++;
    }
    return out;
}

/**
 * Every file under `dir` with one of `extensions`, tests and fixtures left out.
 *
 * @param {string} dir
 * @param {string[]} [extensions]
 * @returns {string[]}
 */
export function sourceFiles(dir, extensions = [".ts", ".tsx"]) {
    const out = [];
    if (!fs.existsSync(dir)) return out;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (["node_modules", "dist", "test", "tests", "__tests__", "__test_support__", "__fixtures__", "fixtures"].includes(entry.name)) continue;
            out.push(...sourceFiles(full, extensions));
        } else if (extensions.some(ext => entry.name.endsWith(ext)) && !/\.(test|spec|stories)\.[cm]?[jt]sx?$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
            out.push(full);
        }
    }
    return out.sort();
}

/**
 * The text of the `{ … }` that opens at `open`, braces balanced.
 *
 * @param {string} source
 * @param {number} open
 * @returns {string}
 */
export function braced(source, open) {
    let depth = 0;
    for (let i = open; i < source.length; i++) {
        if (source[i] === "{") depth++;
        else if (source[i] === "}" && --depth === 0) return source.slice(open, i + 1);
    }
    throw new Error("unbalanced braces");
}

/**
 * The command a parser call names: a literal, a template with its holes kept
 * as `<name>` (`cloud env <action>`), or the shortest literal of a
 * conditional (`action === "set" ? "cloud compute set" : "cloud compute"`).
 */
function property(body, key) {
    const at = new RegExp(`\\b${key}:\\s*`).exec(body);
    if (!at) return undefined;
    let end = at.index + at[0].length;
    for (let depth = 0; end < body.length; end++) {
        const ch = body[end];
        if ("([{".includes(ch)) depth++;
        else if (")]}".includes(ch)) { if (depth === 0) break; depth--; }
        else if (ch === "," && depth === 0) break;
    }
    return body.slice(at.index + at[0].length, end).trim();
}

function commandName(body) {
    const expr = property(body, "command");
    if (expr === undefined) return undefined;
    const template = /^`([^`]*)`$/.exec(expr);
    if (template) return template[1].replace(/\$\{\s*([^}]*?)\s*\}/g, "<$1>");
    // In a conditional, only the branches name a command: the condition's
    // `"set"` in `action === "set" ? … : …` is not one.
    const branches = expr.includes("?") ? expr.slice(expr.indexOf("?") + 1) : expr;
    const literals = [...branches.matchAll(/"([^"]+)"/g)].map(m => m[1]);
    return literals.sort((a, b) => a.length - b.length)[0];
}

/**
 * The flags of every `parseCommandArgs({ … })` and `parseCloudArgs({ … })` call
 * in one file, as `[command, flag, value]`: the value is the type the parser
 * reads (`String`, `Boolean`, `[String]`, …) or, for an alias, the flag it
 * stands for (`-p` → `--project`). A spec named by a constant is looked up in
 * this file, then through `resolveNamed` (the other files of the CLI), and a
 * `...SPREAD` inside one is followed the same way.
 *
 * Throws on a call it cannot read, so a new shape of call fails the gate
 * instead of dropping out of the baseline.
 *
 * @param {string} source
 * @param {string} file
 * @param {(name: string) => string | undefined} [resolveNamed]
 * @returns {[string, string, string][]}
 */
export function cliFlags(source, file, resolveNamed = () => undefined) {
    const text = stripComments(source);
    const out = [];
    const named = name => {
        const declared = new RegExp(`(?:export\\s+)?const\\s+${name}\\b[^=]*=\\s*\\{`).exec(text);
        if (declared) return braced(text, declared.index + declared[0].length - 1);
        return resolveNamed(name);
    };
    const expand = (spec, seen = new Set()) => {
        let body = spec;
        // `...Object.fromEntries(Object.keys(DIAL_FLAGS).map(flag => [flag, String]))`:
        // every key of another table, all with one type.
        for (const m of spec.matchAll(/\.\.\.Object\.fromEntries\(\s*Object\.keys\(([A-Z_][A-Z0-9_]*)\)\.map\(\s*\(?\s*(\w+)\s*\)?\s*=>\s*\[\s*\2\s*,\s*([A-Za-z]+)\s*\]\s*\)\s*\)/g)) {
            const table = named(m[1]);
            if (table === undefined) throw new Error(`${file}: cannot find ${m[1]}, whose keys are spread into a flag spec`);
            for (const key of table.matchAll(/"(--?[a-zA-Z][a-zA-Z0-9-]*)"\s*:/g)) body += `"${key[1]}": ${m[3]},`;
        }
        for (const spread of spec.matchAll(/\.\.\.([A-Z_][A-Z0-9_]*)(?![\w$.])/g)) {
            if (seen.has(spread[1])) continue;
            seen.add(spread[1]);
            const inner = named(spread[1]);
            if (inner === undefined) throw new Error(`${file}: cannot find ${spread[1]}, spread into a flag spec`);
            body += expand(inner, seen);
        }
        return body;
    };
    for (const call of text.matchAll(/\bparse(?:Command|Cloud)Args\(\{/g)) {
        const body = braced(text, (call.index ?? 0) + call[0].length - 1);
        let command = commandName(body);
        // A command named by a variable (one call for `cloud rollback` and
        // `cloud cancel`): nothing to record when its spec is empty, and its
        // file names it when it is not.
        const variable = /\bcommand\s*[,}\n]/.test(body) && !command;
        if (variable && /spec:\s*\{\s*\}/.test(body)) continue;
        if (variable) command = `<${path.basename(file, path.extname(file))}>`;
        if (!command) {
            // A helper that forwards its caller's options (`parseCloudArgs`
            // hands `{ ...opts, spec }` on) is not a command: its callers are.
            if (/\.\.\.[a-z][A-Za-z0-9]*\b/.test(body)) continue;
            throw new Error(`${file}: a parser call names no command`);
        }
        // The spec: an object literal, a constant, or a conditional over
        // either (`action === "transfer" ? TRANSFER_PROJECT_FLAGS : {}`),
        // whose branches are all flags the command can take.
        const expr = property(body, "spec");
        if (expr === undefined) throw new Error(`${file}: cannot read the spec of "${command}"`);
        let spec = "";
        let parts = 0;
        for (let i = 0; i < expr.length; i++) {
            if (expr[i] === "{") {
                const block = braced(expr, i);
                spec += block;
                i += block.length - 1;
                parts++;
            } else {
                const name = /^[A-Z_][A-Z0-9_]*\b/.exec(expr.slice(i));
                if (name && (i === 0 || !/[\w$.]/.test(expr[i - 1]))) {
                    const declared = named(name[0]);
                    if (declared === undefined) throw new Error(`${file}: ${name[0]}, the spec of "${command}", is declared nowhere in the CLI`);
                    spec += declared;
                    i += name[0].length - 1;
                    parts++;
                }
            }
        }
        if (parts === 0) throw new Error(`${file}: cannot read the spec of "${command}" (\`${expr}\`)`);
        for (const m of expand(spec).matchAll(/"(--?[a-zA-Z][a-zA-Z0-9-]*)"\s*:\s*("[^"]+"|\[[A-Za-z]+\]|[A-Za-z.]+(?:\([^)]*\))?)/g)) {
            out.push([command, m[1], m[2].replace(/"/g, "")]);
        }
    }
    return out;
}

/**
 * A flag line, `cora <command> -x --long`, marked `(deprecated)` when `-x` is
 * one of the CLI-wide short flags and names a different long flag here.
 *
 * @param {string} line
 * @param {Readonly<Record<string, string>>} shortFlags letter → its CLI-wide long flag
 * @returns {string}
 */
export function markDeprecatedShortFlag(line, shortFlags) {
    const m = /\s(-[a-zA-Z])\s(--[a-z][a-z0-9-]*)$/.exec(line);
    if (!m) return line;
    const meaning = shortFlags[m[1]];
    return meaning !== undefined && meaning !== m[2] ? `${line} (deprecated)` : line;
}

/**
 * Every key path `corabase.json` accepts, from its published JSON Schema:
 * `apps.<name>.type: "backend" | "static"`. Follows `$ref`, merges the
 * branches of `allOf` / `anyOf` / `if…then`, and writes a map's keys as
 * `<name>`. A `deprecated` key says so on its line.
 *
 * @param {Record<string, any>} schema a parsed JSON Schema
 * @returns {string[]}
 */
export function configKeyPaths(schema) {
    const lines = new Set();
    const deref = node => {
        let current = node;
        for (let i = 0; i < 10 && current?.$ref; i++) {
            const ref = current.$ref.replace(/^#\/\$defs\//, "");
            current = schema.$defs?.[ref];
            if (!current) throw new Error(`corabase.json schema: $ref ${ref} names nothing in $defs`);
        }
        return current ?? {};
    };
    const typeOf = node => {
        if (node.enum) return node.enum.map(v => JSON.stringify(v)).join(" | ");
        if (node.const !== undefined) return JSON.stringify(node.const);
        if (Array.isArray(node.type)) return node.type.join(" | ");
        return node.type ?? (node.properties || node.additionalProperties ? "object" : "any");
    };
    const visit = (raw, prefix) => {
        const node = deref(raw);
        const branches = [
            ...(node.allOf ?? []), ...(node.anyOf ?? []), ...(node.oneOf ?? []),
            ...(node.then ? [node.then] : []), ...(node.else ? [node.else] : [])
        ];
        for (const [key, childRaw] of Object.entries(node.properties ?? {})) {
            const child = deref(childRaw);
            const at = prefix ? `${prefix}.${key}` : key;
            lines.add(`${at}: ${typeOf(child)}${child.deprecated ? " (deprecated)" : ""}`);
            visit(child, at);
        }
        if (node.additionalProperties && typeof node.additionalProperties === "object") {
            const at = `${prefix}.<name>`;
            const child = deref(node.additionalProperties);
            lines.add(`${at}: ${typeOf(child)}`);
            visit(child, at);
        }
        if (node.items && typeof node.items === "object") visit(node.items, `${prefix}[]`);
        for (const branch of branches) visit(branch, prefix);
    };
    visit(schema, "");
    // A key two branches declare with different types is one key with a union.
    const byPath = new Map();
    for (const line of lines) {
        const [at, type] = line.split(/: (.*)/s);
        byPath.set(at, [...new Set([...(byPath.get(at) ?? []), type])]);
    }
    // Branches narrow a key (`type` is `"backend" | "static"`, then `"backend"`
    // in one branch): the key accepts the union of what they say.
    return [...byPath].map(([at, types]) => {
        const atoms = [...new Set(types.flatMap(t => t.replace(/ \(deprecated\)$/, "").split(" | ")))].sort();
        const deprecated = types.some(t => t.endsWith(" (deprecated)")) ? " (deprecated)" : "";
        return `${at}: ${atoms.join(" | ")}${deprecated}`;
    });
}

/**
 * The environment variables one file reads. Five spellings count: a
 * `process.env` read (dotted or bracketed), a read of an environment passed in
 * as `env` (`env.X`, `env["X"]`), a call whose name says env (`getEnv("X")`,
 * `requireEnv("X")`, `readEnvFlag("X")`, …), a key of a `z.object` in an env
 * schema module, and any quoted `CORABASE_*` / `REBASE_*` name — the alias
 * tables and `__<KEY>` builders spell them as strings.
 *
 * @param {string} source
 * @param {{ envSchemaModule?: boolean }} [options]
 * @returns {Set<string>}
 */
export function envNames(source, { envSchemaModule = false } = {}) {
    // A string with a space in it is prose — an error message quoting
    // `process.env.NAME` as an example — and reads no variable.
    const text = stripCommentsLexically(source).replace(/(["'`])(?:(?!\1)[^\\\n]|\\.)*?[ \t](?:(?!\1)[^\\\n]|\\.)*?\1/g, '""');
    const names = new Set();
    const NAME = "[A-Z][A-Z0-9]*_[A-Z0-9_]*[A-Z0-9]|[A-Z]{2,}";
    for (const m of text.matchAll(new RegExp(`process\\.env\\.(${NAME})\\b`, "g"))) names.add(m[1]);
    for (const m of text.matchAll(new RegExp(`process\\.env\\[\\s*["'\`](${NAME})["'\`]\\s*\\]`, "g"))) names.add(m[1]);
    for (const m of text.matchAll(new RegExp(`(?<![\\w.$])env\\.(${NAME})\\b`, "g"))) names.add(m[1]);
    for (const m of text.matchAll(new RegExp(`(?<![\\w.$])env\\[\\s*["'\`](${NAME})["'\`]\\s*\\]`, "g"))) names.add(m[1]);
    for (const m of text.matchAll(new RegExp(`\\b[a-z][A-Za-z]*Env[A-Za-z]*\\(\\s*["'\`](${NAME})["'\`]`, "g"))) names.add(m[1]);
    for (const m of text.matchAll(/["'`]((?:CORABASE|REBASE)_[A-Z0-9_]*[A-Z0-9])["'`]/g)) names.add(m[1]);
    if (envSchemaModule) {
        // Every key of the module's `z.object({ … })`, whatever validates it
        // (`z.string()`, or a shared `boolString`).
        for (const open of text.matchAll(/\bz\.object\(\s*\{/g)) {
            const block = braced(text, open.index + open[0].length - 1);
            for (const m of block.matchAll(new RegExp(`^\\s+(${NAME})\\s*:`, "gm"))) names.add(m[1]);
        }
    }
    return names;
}

/**
 * The query parameters a route file reads by name: `c.req.query("on_conflict")`
 * and `queryDict.searchString` (or `queryDict["searchString"]`).
 *
 * `RESERVED_QUERY_KEYS` lists the names a listing skips when it collects
 * filters, which is not every name a route reads: `?on_conflict=` turns a
 * create into an upsert, is read straight off the request, and was missing
 * from the baseline because it is no filter's business.
 *
 * @param {string} source
 * @returns {Set<string>}
 */
export function queryParamNames(source) {
    const text = stripComments(source);
    const names = new Set();
    for (const m of text.matchAll(/\breq\.query\(\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\s*\)/g)) names.add(m[1]);
    for (const m of text.matchAll(/\bqueryDict\.([A-Za-z_][A-Za-z0-9_]*)\b/g)) names.add(m[1]);
    for (const m of text.matchAll(/\bqueryDict\[\s*["'`]([A-Za-z_][A-Za-z0-9_]*)["'`]\s*\]/g)) names.add(m[1]);
    return names;
}

/**
 * The cookies, and browser storage keys, a file names. Three ways, because a
 * browser that holds one keeps it, whatever it is called: a literal with one of
 * our prefixes, behind `__Host-` or `__Secure-` or not; a constant that says it
 * is a cookie's name; and a name written where the cookie is set.
 *
 * The first alone let `__Host-corabase_refresh` arrive without a word.
 *
 * @param {string} source
 * @returns {Set<string>}
 */
export function cookieNames(source) {
    const text = stripComments(source);
    const names = new Set();
    for (const m of text.matchAll(/["'`]((?:__(?:Host|Secure)-_{0,2}|__)(?:rb|cora|corabase)_[A-Za-z0-9_]+)["'`]/g)) names.add(m[1]);
    for (const m of text.matchAll(/\b[A-Z0-9_]*COOKIE_NAME\s*(?::\s*string\s*)?=\s*["'`]([^"'`$\s]+)["'`]/g)) names.add(m[1]);
    for (const m of text.matchAll(/\bset(?:Signed)?Cookie\(\s*[\w.]+\s*,\s*["'`]([^"'`$\s]+)["'`]/g)) names.add(m[1]);
    for (const m of text.matchAll(/(?:["'`]set-cookie["'`]\s*[,:]|\bdocument\.cookie\s*=)\s*["'`]([^"'`$\s=]+)=/gi)) names.add(m[1]);
    return names;
}

/**
 * `/** @deprecated … *\/ export { A as B }` — an alias whose deprecation lives
 * on an export specifier, where TypeScript does not read it: editors show no
 * strike-through and the checker reports nothing. Returns `[alias, target]`.
 *
 * @param {string} source
 * @returns {[string, string][]}
 */
export function deprecatedReexports(source) {
    const out = [];
    for (const m of source.matchAll(/\/\*\*(?:(?!\*\/)[\s\S])*?@deprecated(?:(?!\*\/)[\s\S])*?\*\/\s*export\s+(?:type\s+)?\{([^}]*)\}/g)) {
        for (const spec of m[1].split(",")) {
            const parts = /^\s*(?:type\s+)?([A-Za-z_$][\w$]*)\s+as\s+([A-Za-z_$][\w$]*)\s*$/.exec(spec);
            if (parts) out.push([parts[2], parts[1]]);
        }
    }
    return out;
}

/**
 * The lines of a surface that must stay empty, each named with its section.
 * `deprecated` is one: 1.0 removed every alias it listed, so a line in it is a
 * new alias, and that fails the gate locally and in CI, `--write` included,
 * instead of being banked like a change to the other surfaces.
 *
 * @param {{ name: string, lines: string[] }[]} sections
 * @returns {string[]}
 */
export function mustBeEmptyViolations(sections) {
    return sections.flatMap(section => [...new Set(section.lines)].sort().map(line => `${section.name}: ${line}`));
}

/**
 * A surface as a baseline file: the header, then one `## section` per group of
 * lines, each sorted and de-duplicated so the file only changes when the
 * surface does.
 *
 * @param {{ title: string, intro: string, sections: { name: string, lines: string[] }[], writer?: { script: string, command: string } }} surface
 * @returns {string}
 */
export function renderSurface({ title, intro, sections, writer = { script: "tooling/scripts/surfaces.mts", command: "pnpm write:surfaces" } }) {
    let out = `# ${title}\n# GENERATED by ${writer.script}. Do not hand-edit: run \`${writer.command}\`.\n#\n`;
    out += intro.trim().split("\n").map(line => `# ${line}`.trimEnd()).join("\n") + "\n";
    for (const { name, lines } of sections) {
        const sorted = [...new Set(lines)].sort((a, b) => a.localeCompare(b, "en"));
        out += `\n## ${name}\n${sorted.join("\n")}\n`;
    }
    return out;
}

/**
 * The lines of a baseline, keyed `section: line`; comments and blanks drop out.
 *
 * @param {string} text
 * @returns {Set<string>}
 */
export function parseSurface(text) {
    const keys = new Set();
    let section = "";
    for (const raw of text.split("\n")) {
        const line = raw.trimEnd();
        const header = /^##\s+(.+)$/.exec(line);
        if (header) { section = header[1]; continue; }
        if (!line.trim() || line.startsWith("#")) continue;
        keys.add(section ? `${section}: ${line}` : line);
    }
    return keys;
}

/**
 * What changed between the committed baseline and the surface as it is now.
 *
 * @param {string | null} baselineText
 * @param {string} currentText
 * @returns {{ removed: string[], added: string[] }}
 */
export function compareSurface(baselineText, currentText) {
    const before = parseSurface(baselineText ?? "");
    const after = parseSurface(currentText);
    return {
        removed: [...before].filter(key => !after.has(key)),
        added: [...after].filter(key => !before.has(key))
    };
}

/**
 * What one run does with a surface's difference, as data so it can be tested.
 *
 *   - report mode (a surface not yet settled): a local run banks the whole difference,
 *     removals too, so a cut shows in the same diff as the code that made it;
 *     a CI run, which cannot commit, warns about a difference nobody banked.
 *     Neither fails.
 *   - enforced (the switch `surfaces.mts` flips per surface once 1.0's surface
 *     is decided): a removal fails until `pnpm write:surfaces` banks it on
 *     purpose; an addition is banked as before, and fails only under
 *     `--strict`, as `check:api-surface` does.
 *
 * @param {{ removed: string[], added: string[] }} diff
 * @param {{ enforced: boolean, ci: boolean, write: boolean, strict: boolean }} mode
 * @returns {{ bank: boolean, fail: boolean, warn: boolean }}
 */
export function decide({ removed, added }, { enforced, ci, write, strict }) {
    if (!removed.length && !added.length) return { bank: false,
fail: false,
warn: false };
    if (write) return { bank: true,
fail: false,
warn: false };
    if (!enforced) return { bank: !ci,
fail: false,
warn: ci };
    const fail = removed.length > 0 || (strict && added.length > 0);
    return { bank: !ci && !fail,
fail,
warn: ci && !fail };
}

/**
 * A generated table of the names packages used to export, `CORABASE_SCHEMA`
 * among them. It is data `cora upgrade` looks names up in, and reads nothing.
 */
const EXPORT_NAMES_TABLE = "packages/cli/src/codemod/removed-exports.generated.ts";

/**
 * Every environment variable the shipped code reads: {@link envNames} over each
 * package's `src` and the runtime image's entrypoint (`infra/docker`).
 *
 * @param {string} root
 * @returns {Set<string>}
 */
export function codeEnvNames(root) {
    const names = new Set();
    const packages = fs.readdirSync(path.join(root, "packages")).filter(name => fs.existsSync(path.join(root, "packages", name, "src"))).sort();
    const files = [
        ...packages.flatMap(pkg => sourceFiles(path.join(root, "packages", pkg, "src"), [".ts", ".tsx", ".mts", ".mjs", ".js"])),
        ...sourceFiles(path.join(root, "infra/docker"), [".mjs", ".js", ".ts"])
    ];
    for (const file of files) {
        const text = fs.readFileSync(file, "utf8");
        if (path.relative(root, file) === EXPORT_NAMES_TABLE && !/\benv\b/.test(text)) continue;
        const envSchemaModule = /(^|\/)env\.ts$/.test(file) && text.includes("z.object(");
        for (const name of envNames(text, { envSchemaModule })) names.add(name);
    }
    return names;
}

/** The English docs pages, the upgrade guides and changelogs left out: they describe names past releases read. */
const DOCS_DIR = "website/src/content/docs/docs";
/** The page whose tables are the environment reference: the first cell of each row there is a variable. */
const ENV_REFERENCE_PAGE = "getting-started/configuration.md";

/**
 * The environment variables the docs name, and the ones they mention.
 *
 * Named is what a reader is told to set or read: `NAME=…`, `env.NAME`,
 * `$NAME` / `${NAME}`, and a row of the environment reference
 * (`getting-started/configuration.md`). Mentioned is any of those, or the name
 * in code formatting anywhere (`` `NAME` ``, `` `NAME__<KEY>` ``,
 * `` `NAME=true` ``), which is how a page documents a variable in prose.
 *
 * @param {string} root
 * @returns {{ named: Map<string, string[]>, mentioned: Set<string> }}
 */
export function docsEnvNames(root) {
    const NAME = "[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+";
    const NAMED = [
        new RegExp(`(?<![\\w.$/-])(${NAME})=`, "g"),
        new RegExp(`(?<![\\w$])env\\.(${NAME})\\b`, "g"),
        new RegExp(`\\$\\{(${NAME})(?::?[-?=][^}]*)?\\}`, "g"),
        new RegExp(`\\$(${NAME})\\b`, "g")
    ];
    const ROW = new RegExp(`^\\|\\s*\`(${NAME})(?:__<?[A-Z]*>?)?\`\\s*\\|`, "gm");
    const CODE = /`([A-Z][A-Z0-9_]*[A-Z0-9])(?:__<?[A-Z]*>?)?(?:=[^`]*)?`/g;
    const named = new Map();
    const mentioned = new Set();
    const pages = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === "upgrading" ? [] : pages(full);
        return /\.mdx?$/.test(entry.name) && !/changelog/i.test(entry.name) ? [full] : [];
    });
    for (const file of pages(path.join(root, DOCS_DIR)).sort()) {
        const page = path.relative(path.join(root, DOCS_DIR), file).split(path.sep).join("/");
        const text = fs.readFileSync(file, "utf8");
        const name = (found) => {
            mentioned.add(found);
            const where = named.get(found) ?? [];
            if (!where.includes(page)) where.push(page);
            named.set(found, where);
        };
        for (const pattern of NAMED) for (const m of text.matchAll(pattern)) name(m[1]);
        if (page === ENV_REFERENCE_PAGE) for (const m of text.matchAll(ROW)) name(m[1]);
        for (const m of text.matchAll(CODE)) mentioned.add(m[1]);
    }
    return { named, mentioned };
}

/**
 * @typedef {{ name: string, visibility: "public" | "internal", aliasOf?: string, note?: string }} EnvEntry
 * @typedef {{ name: string, why: string }} ForeignEnvName
 */

/**
 * What keeps the environment registry, the code and the docs in agreement.
 * Every name the code reads is registered; every name the docs name is
 * registered or listed as foreign (the reader's own variable in an example,
 * another tool's); a public name is one the docs mention and an internal one
 * is one they do not; an alias names a registered variable; and no entry is
 * left that nothing reads or documents.
 *
 * @param {{ registry: readonly EnvEntry[], foreign: readonly ForeignEnvName[], code: Set<string>, docs: { named: Map<string, string[]>, mentioned: Set<string> } }} input
 * @returns {string[]}
 */
export function envRegistryProblems({ registry, foreign, code, docs }) {
    const problems = [];
    const FILE = "tooling/scripts/env-registry.mjs";
    const registered = new Map();
    for (const entry of registry) {
        if (registered.has(entry.name)) problems.push(`${entry.name} is registered twice in ${FILE}`);
        registered.set(entry.name, entry);
    }
    const names = registry.map(entry => entry.name);
    const sorted = [...names].sort();
    if (names.join("\n") !== sorted.join("\n")) problems.push(`${FILE}: keep ENV_REGISTRY sorted by name`);
    const foreignNames = new Set(foreign.map(entry => entry.name));
    for (const name of [...code].sort()) {
        if (!registered.has(name)) problems.push(`${name} is read by the code but not registered in ${FILE}`);
        if (foreignNames.has(name)) problems.push(`${name} is read by the code, so it is not foreign: move it to ENV_REGISTRY`);
    }
    for (const [name, pages] of [...docs.named].sort(([a], [b]) => a.localeCompare(b))) {
        if (!registered.has(name) && !foreignNames.has(name)) {
            problems.push(`${name} is named in the docs (${pages.join(", ")}) but is neither registered nor listed as foreign in ${FILE}`);
        }
    }
    for (const entry of registry) {
        if (foreignNames.has(entry.name)) problems.push(`${entry.name} is both registered and listed as foreign`);
        const documented = docs.mentioned.has(entry.name);
        if (entry.visibility === "public" && !documented) {
            problems.push(`${entry.name} is public but no docs page mentions it: document it, or mark it internal`);
        }
        if (entry.visibility === "internal" && documented) {
            problems.push(`${entry.name} is internal but the docs mention it: mark it public, or take it out of the docs`);
        }
        if (entry.aliasOf !== undefined && !registered.has(entry.aliasOf)) {
            problems.push(`${entry.name} is an alias of ${entry.aliasOf}, which is not registered`);
        }
        if (!code.has(entry.name) && !documented) {
            problems.push(`${entry.name} is registered, but nothing reads it and no docs page mentions it: remove it`);
        }
    }
    return problems;
}
