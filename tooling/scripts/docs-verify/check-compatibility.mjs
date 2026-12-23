/**
 * `docs/compatibility.md` and the surface baselines name the same things.
 *
 * The page says what is frozen at 1.0 and `contracts/surfaces/` holds it, and
 * nothing compared the two. A route in neither column of the page was frozen to
 * one reader and free to change to the next, `aggregate` and the webhook
 * headers among them, and the page said `AUTH_SCHEMA_VERSION` was 2 when the
 * code had 3.
 *
 * What is compared:
 *
 *   - every route of `http.txt` falls under a path of the page's route table,
 *     and every path of the table has a route
 *   - the webhook headers and body keys are those of `wire.txt`
 *   - every command the page freezes is in `cli.txt`
 *   - every name the page freezes is exported by the package it is listed for
 *   - the versions in the contract headings are the constants in the source
 *
 * Whether a thing *should* be frozen is a decision, and no concern of this file.
 *
 * Run: node --test tooling/scripts/test/compatibility.test.mjs
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { stripComments } from "../surfaces-lib.mjs";

const PAGE = "docs/compatibility.md";
/** The contracts one by one, split from {@link PAGE}. */
const CONTRACTS_PAGE = "docs/compatibility-contracts.md";
const FROZEN_NAMES = "### The frozen names";
const ROUTES = "#### The HTTP routes, path by path";

/**
 * Where the names of each row are held: a baseline and its section, or a source
 * file. A column's `.transform()` is a member of a class the types package owns.
 * The SDK's sign-in calls and `rpc` are inferred from what a function returns,
 * which no baseline lists the members of, so the source is read for them.
 */
const EXPORT_ROWS = {
    "Schema (`@corabase/server/schema`)": [
        ["contracts/server.api.txt", "@corabase/server/schema"],
        ["contracts/server.api.txt", "@corabase/types"]
    ],
    "Functions (`@corabase/server/functions`)": [["contracts/server.api.txt", "@corabase/server/functions"]],
    "Server root (`@corabase/server`)": [["contracts/server.api.txt", "@corabase/server"]],
    "Postgres (`@corabase/server-postgres`)": [["contracts/surfaces/exports.txt", "@corabase/server-postgres"]],
    "Client SDK (`@corabase/client`)": [
        ["contracts/server.api.txt", "@corabase/client"],
        ["packages/client/src/index.ts"],
        ["packages/client/src/auth.ts"],
        ["packages/client/src/functions.ts"]
    ],
    "Admin (`@corabase/app`, `@corabase/cms`)": [
        ["contracts/surfaces/exports.txt", "@corabase/app"],
        ["contracts/surfaces/exports.txt", "@corabase/cms"]
    ],
    "UI kit (`@corabase/ui`)": [["contracts/surfaces/exports.txt", "@corabase/ui"]]
};

/** The rows of the first table under `heading`, each as its cells. */
export function tableUnder(markdown, heading) {
    const lines = markdown.split("\n");
    const at = lines.indexOf(heading);
    if (at === -1) throw new Error(`${PAGE} has no "${heading}" section, so nothing compares it.`);
    const start = lines.findIndex((line, i) => i > at && line.startsWith("|"));
    const rows = [];
    for (let i = start + 2; start !== -1 && lines[i]?.startsWith("|"); i++) {
        rows.push(lines[i].slice(1, lines[i].lastIndexOf("|")).split(/(?<!\\)\|/).map(cell => cell.trim()));
    }
    if (rows.length === 0) throw new Error(`${PAGE} has no table under "${heading}", so nothing compares it.`);
    return rows;
}

/** The lines of one `## ` section of a baseline. */
export function baselineSection(text, name) {
    const lines = text.split("\n");
    const at = lines.indexOf(`## ${name}`);
    if (at === -1) return [];
    const end = lines.findIndex((line, i) => i > at && line.startsWith("## "));
    return lines.slice(at + 1, end === -1 ? undefined : end).filter(line => line.trim() !== "");
}

const codeSpans = cell => [...cell.matchAll(/`([^`]+)`/g)].map(m => m[1]);

/** Whether `pattern` (`/a/*` is `/a` and all below it) covers `route`. */
export const covers = (pattern, route) => pattern.endsWith("/*")
    ? route === pattern.slice(0, -2) || route.startsWith(pattern.slice(0, -1))
    : route === pattern;

/**
 * Compare the page with the baselines.
 *
 * @param {(file: string) => string} read a file of the repository, by its path from the root
 * @returns {string[]} one sentence per disagreement
 */
export function checkCompatibility(read) {
    const page = read(PAGE);
    const findings = [];

    // Routes.
    const routes = [...new Set(baselineSection(read("contracts/surfaces/http.txt"), "routes").map(line => line.split(" ")[1]))];
    if (routes.length === 0) throw new Error("contracts/surfaces/http.txt has no routes, so nothing is compared.");
    const patterns = tableUnder(page, ROUTES).flatMap(([where, promise]) => codeSpans(where).map(pattern => ({
        pattern,
        promise
    })));
    for (const { pattern, promise } of patterns) {
        if (promise !== "Frozen" && promise !== "Outside") {
            findings.push(`${pattern} is "${promise}" in the route table: write Frozen or Outside.`);
        }
        const decided = routes.filter(route => covers(pattern, route)
            && !patterns.some(other => other.pattern.length > pattern.length && covers(other.pattern, route)));
        if (decided.length === 0) findings.push(`${pattern} is in the route table, and no route of the server falls to it.`);
    }
    for (const route of routes) {
        if (!patterns.some(({ pattern }) => covers(pattern, route))) {
            findings.push(`${route} is served and is under no path of the route table: say whether it is frozen.`);
        }
    }

    // The frozen names.
    const names = new Map(tableUnder(page, FROZEN_NAMES).map(([surface, frozen]) => [surface, codeSpans(frozen ?? "")]));
    const row = surface => {
        const spans = names.get(surface);
        if (!spans) throw new Error(`${PAGE} has no "${surface}" row in the frozen-names table, so nothing compares it.`);
        return spans;
    };

    const delivered = baselineSection(read("contracts/surfaces/wire.txt"), "webhook delivery").map(line => line.replace(/^body\./, ""));
    const promised = row("Webhook deliveries").filter(span => /^(X-Webhook-[A-Za-z]+|[a-z_]+)$/.test(span));
    for (const name of delivered) {
        if (!promised.includes(name)) findings.push(`A webhook delivery carries ${name}, and the frozen names do not say so.`);
    }
    for (const name of promised) {
        if (!delivered.includes(name)) findings.push(`${name} is frozen for webhook deliveries, and wire.txt has no such name.`);
    }

    const commands = new Set(baselineSection(read("contracts/surfaces/cli.txt"), "commands"));
    for (const command of row("CLI")) {
        if (!commands.has(`cora ${command}`)) findings.push(`\`cora ${command}\` is frozen, and cli.txt has no such command.`);
    }

    for (const [surface, sources] of Object.entries(EXPORT_ROWS)) {
        const text = sources.map(([file, section]) => {
            const held = section ? baselineSection(read(file), section).join("\n") : stripComments(read(file));
            if (held === "") throw new Error(`${file} holds nothing for ${surface}, so nothing is compared.`);
            return held;
        }).join("\n");
        for (const span of row(surface)) {
            // `col.*`, `get*` and `.transform()` name a family or a member:
            // the word they start from is what can be looked up.
            const word = /^\.?([A-Za-z]\w*)/.exec(span)?.[1];
            // A file (`database.types.ts`, `theme.css`) is no export.
            if (!word || /\.(ts|css)$/.test(span)) continue;
            const found = span.endsWith("*") && !span.endsWith(".*")
                ? new RegExp(`\\b${word}[A-Z]`)
                : new RegExp(`\\b${word}\\b`);
            if (!found.test(text)) findings.push(`\`${span}\` is frozen for ${surface}, and nothing by that name is held for it.`);
        }
    }

    // The versioned contracts.
    const contracts = read(CONTRACTS_PAGE);
    for (const [constant, file] of [
        ["BUNDLE_FORMAT_VERSION", "packages/types/src/types/project_manifest.ts"],
        ["RUNTIME_CONTRACT_VERSION", "packages/types/src/types/project_manifest.ts"],
        ["AUTH_SCHEMA_VERSION", "packages/server-postgres/src/auth/schema-version.ts"]
    ]) {
        const said = new RegExp(`^## .*\`${constant}\` \\(currently (\\d+)\\)`, "m").exec(contracts)?.[1];
        const is = new RegExp(`\\b${constant}(?::\\s*number)?\\s*=\\s*(\\d+)`).exec(read(file))?.[1];
        if (!said || !is) throw new Error(`Could not read ${constant} from ${said ? file : CONTRACTS_PAGE}, so nothing is compared.`);
        if (said !== is) findings.push(`${CONTRACTS_PAGE} says ${constant} is ${said}; ${file} has ${is}.`);
    }

    return findings;
}

/** {@link checkCompatibility} over a checkout. */
export const checkCompatibilityOf = root => checkCompatibility(file => readFileSync(path.join(root, file), "utf8"));
