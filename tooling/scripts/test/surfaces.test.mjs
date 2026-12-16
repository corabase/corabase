/**
 * Tests for `surfaces-lib.mjs`, the readers and the verdict behind
 * `check:surfaces` and `check:surfaces:exports`.
 *
 * Each reader test feeds a shape the CLI, the config schema or an env module
 * really has, and that a narrower reader dropped in silence while the
 * baselines were first rendered: a conditional spec, a command named by a
 * template, flags spread from another table's keys, a `z.object` key validated
 * by a shared helper, an error message quoting `process.env.NAME`.
 *
 * Run: node --test tooling/scripts/test/
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import {
    cliFlags, compareSurface, configKeyPaths, decide, deprecatedReexports,
    envNames, mustBeEmptyViolations, parseSurface, queryParamNames, renderSurface
} from "../surfaces-lib.mjs";

// ── the verdict ────────────────────────────────────────────────────────────

test("report mode banks a local removal and never fails", () => {
    const diff = { removed: ["flags: cora build --out String"],
added: [] };
    assert.deepEqual(decide(diff, { enforced: false,
ci: false,
write: false,
strict: false }), { bank: true,
fail: false,
warn: false });
});

test("report mode in CI warns about an unbanked change and never fails", () => {
    const diff = { removed: ["routes: GET /api/x"],
added: ["routes: GET /api/y"] };
    assert.deepEqual(decide(diff, { enforced: false,
ci: true,
write: false,
strict: true }), { bank: false,
fail: false,
warn: true });
});

test("an enforced surface fails on a removal and does not bank it", () => {
    const diff = { removed: ["routes: GET /api/x"],
added: [] };
    assert.deepEqual(decide(diff, { enforced: true,
ci: false,
write: false,
strict: false }), { bank: false,
fail: true,
warn: false });
});

test("an enforced surface banks an addition, and refuses it only under --strict", () => {
    const diff = { removed: [],
added: ["routes: GET /api/y"] };
    assert.equal(decide(diff, { enforced: true,
ci: false,
write: false,
strict: false }).fail, false);
    assert.equal(decide(diff, { enforced: true,
ci: false,
write: false,
strict: false }).bank, true);
    assert.equal(decide(diff, { enforced: true,
ci: true,
write: false,
strict: true }).fail, true);
});

test("--write banks a removal on an enforced surface", () => {
    const diff = { removed: ["routes: GET /api/x"],
added: [] };
    assert.deepEqual(decide(diff, { enforced: true,
ci: false,
write: true,
strict: false }), { bank: true,
fail: false,
warn: false });
});

test("no difference: nothing to bank, warn or fail", () => {
    assert.deepEqual(decide({ removed: [],
added: [] }, { enforced: true,
ci: true,
write: false,
strict: true }), { bank: false,
fail: false,
warn: false });
});

// ── render and compare ─────────────────────────────────────────────────────

test("a rendered surface is sorted and de-duplicated, and parses back to its lines", () => {
    const text = renderSurface({ title: "T",
intro: "i",
sections: [{ name: "s",
lines: ["b", "a", "b"] }] });
    assert.match(text, /## s\na\nb\n$/);
    assert.deepEqual([...parseSurface(text)], ["s: a", "s: b"]);
});

test("the same line under another section is a change, not the same line", () => {
    const before = renderSurface({ title: "T",
intro: "i",
sections: [{ name: "headers",
lines: ["x-a"] }] });
    const after = renderSurface({ title: "T",
intro: "i",
sections: [{ name: "cookies",
lines: ["x-a"] }] });
    assert.deepEqual(compareSurface(before, after), { removed: ["headers: x-a"],
added: ["cookies: x-a"] });
});

test("a missing baseline reads as everything added", () => {
    const after = renderSurface({ title: "T",
intro: "i",
sections: [{ name: "s",
lines: ["a"] }] });
    assert.deepEqual(compareSurface(null, after), { removed: [],
added: ["s: a"] });
});

// ── the CLI reader ─────────────────────────────────────────────────────────

const flags = (source, resolve) => cliFlags(source, "fixture.ts", resolve).map(f => f.join(" "));

test("an inline spec: types and aliases", () => {
    const src = "parseCommandArgs({ command: \"dev\", spec: { \"--port\": Number, \"-P\": \"--port\", \"--only\": [String] } });";
    assert.deepEqual(flags(src), ["dev --port Number", "dev -P --port", "dev --only [String]"]);
});

test("a named spec, and a spread resolved in another file", () => {
    const src = "const BUILD_FLAGS = { ...SHARED_FLAGS, \"--out\": String };\nparseCommandArgs({ command: \"build\", spec: BUILD_FLAGS });";
    const resolve = name => name === "SHARED_FLAGS" ? "{ \"--project\": String, \"-p\": \"--project\" }" : undefined;
    assert.deepEqual(flags(src, resolve).sort(), ["build --out String", "build --project String", "build -p --project"]);
});

test("a conditional spec counts every branch", () => {
    const src = "const TRANSFER_FLAGS = { \"--to-org\": String };\nparseCloudArgs({ spec: action === \"transfer\" ? TRANSFER_FLAGS : {}, command: `cloud projects ${action}` });";
    assert.deepEqual(flags(src), ["cloud projects <action> --to-org String"]);
});

test("a conditional command name takes its shortest literal", () => {
    const src = "parseCloudArgs({ spec: { \"--cpu\": String }, command: action === \"set\" ? \"cloud compute set\" : \"cloud compute\" });";
    assert.deepEqual(flags(src), ["cloud compute --cpu String"]);
});

test("flags spread from another table's keys take the mapped type", () => {
    const src = "const DIALS = { \"--cpu\": 1, \"--memory\": 2 };\nconst SET = { ...Object.fromEntries(Object.keys(DIALS).map((flag) => [flag, String])), \"--yes\": Boolean };\nparseCloudArgs({ command: \"cloud compute set\", spec: SET });";
    assert.deepEqual(flags(src).sort(), ["cloud compute set --cpu String", "cloud compute set --memory String", "cloud compute set --yes Boolean"]);
});

test("a helper forwarding its caller's options is not a command", () => {
    const src = "export function parseCloudArgs(opts) { const spec = { ...opts.spec }; return parseCommandArgs({ ...opts, spec }); }";
    assert.deepEqual(flags(src), []);
});

test("a command named by a variable with an empty spec records nothing", () => {
    assert.deepEqual(flags("parseCloudArgs({ spec: {}, rawArgs, command, maxPositionals: 1 });"), []);
});

test("a commented-out flag is not a flag", () => {
    assert.deepEqual(flags("parseCommandArgs({ command: \"x\", spec: { /* \"--old\": String, */ \"--new\": String } });"), ["x --new String"]);
});

test("a spec the reader cannot find fails instead of dropping out", () => {
    assert.throws(() => flags("parseCommandArgs({ command: \"x\", spec: MISSING_FLAGS });"), /MISSING_FLAGS/);
});

// ── the config reader ──────────────────────────────────────────────────────

test("config: $ref, a map of named entries, branch-narrowed types and a deprecated key", () => {
    const schema = {
        properties: {
            rebase: { type: "string",
deprecated: true },
            apps: {
                type: "object",
                additionalProperties: {
                    type: "object",
                    properties: { type: { enum: ["backend", "static"] } },
                    allOf: [{ if: {},
then: { $ref: "#/$defs/backend" } }]
                }
            }
        },
        $defs: { backend: { properties: { type: { const: "backend" },
port: { type: "integer" } } } }
    };
    assert.deepEqual(configKeyPaths(schema).sort(), [
        "apps.<name>.port: integer",
        "apps.<name>.type: \"backend\" | \"static\"",
        "apps.<name>: object",
        "apps: object",
        "rebase: string (deprecated)"
    ]);
});

test("config: a $ref to nothing fails", () => {
    assert.throws(() => configKeyPaths({ properties: { a: { $ref: "#/$defs/gone" } },
$defs: {} }), /gone/);
});

// ── the env reader ─────────────────────────────────────────────────────────

test("env: every spelling of a read", () => {
    const src = [
        "const a = process.env.DATABASE_URL;",
        "const b = process.env[\"JWT_SECRET\"];",
        "const c = requireEnv(\"SMTP_HOST\");",
        "const aliases = { \"REBASE_PORT\": \"CORABASE_PORT\" };"
    ].join("\n");
    assert.deepEqual([...envNames(src)].sort(), ["CORABASE_PORT", "DATABASE_URL", "JWT_SECRET", "REBASE_PORT", "SMTP_HOST"]);
});

test("env: an example inside an error message is prose, not a read", () => {
    const src = "throw new Error(\"give it a fallback (`process.env.NAME ?? ''`)\");";
    assert.deepEqual([...envNames(src)], []);
});

test("env: every key of an env schema, whatever validates it", () => {
    const src = "const boolString = z.string();\nexport const schema = z.object({\n    ALLOW_REGISTRATION: boolString,\n    PORT: z.coerce.number(),\n});";
    assert.deepEqual([...envNames(src, { envSchemaModule: true })].sort(), ["ALLOW_REGISTRATION", "PORT"]);
    assert.deepEqual([...envNames(src)], []);
});

// ── the query-parameter reader ─────────────────────────────────────────────

test("query: a parameter read straight off the request is a parameter", () => {
    const src = [
        "const onConflict = resolveConflictTarget(",
        "    c.req.query(\"onConflict\") ?? c.req.query(\"on_conflict\"),",
        "    table);",
        "const s = Array.isArray(queryDict.searchString) ? queryDict.searchString[0] : undefined;",
        "const g = queryDict[\"groupBy\"];",
        "// c.req.query(\"commented\") is not a read"
    ].join("\n");
    assert.deepEqual([...queryParamNames(src)].sort(), ["groupBy", "onConflict", "on_conflict", "searchString"]);
});

test("query: a header or a route parameter is not a query parameter", () => {
    const src = "const id = c.req.param(\"id\"); const h = c.req.header(\"x-corabase-client\");";
    assert.deepEqual([...queryParamNames(src)], []);
});

// ── deprecated aliases ─────────────────────────────────────────────────────

test("an alias deprecated on its export specifier is listed; one deprecated on a declaration is not", () => {
    const src = [
        "/** @deprecated Renamed to `Corabase` in 0.39. */",
        "export { Corabase as Rebase };",
        "/** @deprecated Renamed in 0.39. */",
        "export type { CorabaseProps as RebaseProps, CorabaseUser as RebaseUser };",
        "/** @deprecated Renamed in 0.39. */",
        "export const createRebaseClient = createCorabaseClient;"
    ].join("\n");
    assert.deepEqual(deprecatedReexports(src), [["Rebase", "Corabase"], ["RebaseProps", "CorabaseProps"], ["RebaseUser", "CorabaseUser"]]);
});

test("an export with no @deprecated is not listed", () => {
    assert.deepEqual(deprecatedReexports("/** The client. */\nexport { createCorabaseClient as createClient };"), []);
});

test("the deprecated list must stay empty: an empty one passes, any alias in it fails", () => {
    assert.deepEqual(mustBeEmptyViolations([{ name: "aliases editors do not see as deprecated", lines: [] }]), []);
    const src = "/** @deprecated Renamed to `Corabase` in 0.39. */\nexport { Corabase as Rebase };";
    const lines = deprecatedReexports(src).map(([alias, target]) => `@corabase/app: ${alias} → ${target}`);
    assert.deepEqual(mustBeEmptyViolations([{ name: "aliases editors do not see as deprecated", lines: [...lines, ...lines] }]),
        ["aliases editors do not see as deprecated: @corabase/app: Rebase → Corabase"]);
});
